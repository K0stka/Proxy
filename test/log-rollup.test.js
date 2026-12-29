import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { LogStore } from '../shared/log-store.js';
import { unixRequest } from '../shared/http.js';

const HOUR = 3600000, DAY = 24 * HOUR;
const now = Date.parse('2026-10-19T14:37:12.345Z');
const iso = (time) => new Date(time).toISOString();
const service = '00000001-1111-2222-3333-444444444444';
const pick = (values, i) => values[i % values.length];
function event(i, time) {
  const type = pick(['traffic', 'traffic', 'traffic', 'traffic', 'traffic', 'alert', 'audit', 'operation'], i);
  return { time: iso(time), type, service: pick(['catch-all', 'management', service], i % 7),
    event: pick(['Request / session completed', 'Exploit-path probe', 'Other'], i % 11),
    ...(i % 13 ? { status: pick([101, 200, 302, 403, 404, 502], i % 17) } : {}),
    ...(i % 5 ? { source: `203.0.113.${i % 9}`, url: `https://site.example.net/${i % 4}`, method: pick(['GET', 'POST'], i % 3) } : {}),
    severity: pick(['info', 'warning'], i), suspicious: i % 19 === 0, uptimeKuma: i % 6 === 0, cs2Renderer: i % 23 === 0,
    ...(type === 'traffic' && i % 4 ? { securityInspected: true, securityAction: pick(['Allowed', 'Blocked', 'Detected'], i % 10),
      securityEngine: pick(['', 'WAF', 'Behavior'], i % 8), securityReason: `rule ${i % 3}` } : {}),
    ...(type === 'operation' ? { role: 'edge', generation: 'rev-1', details: 'PID: 1' } : {}) };
}
// Spread over 30 days, with some events exactly on and next to hour boundaries.
function events(count) {
  const hour = Math.floor(now / HOUR) * HOUR;
  return Array.from({ length: count }, (_, i) => event(i, i % 50 < 3 ? hour - (i % 29) * DAY + (i % 50) - 1
    : now - Math.floor((i / count) * 30 * DAY) - 1000));
}
const periods = [
  [now - 30 * DAY, now], [now - 7 * DAY, now], [now - 48 * HOUR, now],
  [now - 20 * DAY + 1234567, now - 3 * DAY - 7654321],
  [Math.floor(now / HOUR) * HOUR - 10 * DAY, Math.floor(now / HOUR) * HOUR - DAY],
].map(([from, to]) => ({ from: iso(from), to: iso(to) }));
const queries = [{}, { kind: 'traffic', hideUptimeKuma: true, hideCS2Renderer: true, hideManagement: true },
  { kind: 'administration' }, { services: [service, 'catch-all'] }, { services: [] }, { service },
  ...[['service', 'equals', service], ['event', 'contains', 'probe'], ['status', 'in', ['403', '502']], ['status', 'empty', ''],
    ['method', 'excludes', 'get'], ['severity', 'equals', 'WARNING'], ['role', 'present', ''], ['suspicious', 'equals', 'Suspicious']]
    .map(([name, op, value]) => ({ columns: { [name]: { op, value } } })),
  // Hidden values, alone and combined with what is shown; host and path are answered from the events.
  { columns: { '!status': { op: 'not', value: ['403', '502'] }, '!service': { op: 'not', value: ['management'] } } },
  { columns: { method: { op: 'in', value: ['GET', 'POST'] }, '!method': { op: 'not', value: ['post'] }, '!event': { op: 'not', value: [], contains: ['PROBE'] } } },
  { columns: { '!host': { op: 'not', value: ['site.example.net'] } } }, { columns: { path: { op: 'in', value: ['/1'] } } }];

// The same report computed from hourly counts and from the events themselves.
function compare(archive, method, query) {
  const run = (below) => {
    archive.db.prepare('UPDATE log_hour_pending SET below=?').run(below);
    archive.summaryCache = null;
    const value = archive[method](query);
    value.buckets.forEach((bucket) => delete bucket.sources);
    return value;
  };
  const raw = run(Number.MAX_SAFE_INTEGER), rolled = run(0);
  assert.deepEqual(rolled, raw, JSON.stringify(query));
  return rolled;
}
function compareAll(archive) {
  for (const period of periods) {
    for (const query of queries) compare(archive, 'summary', { ...query, ...period });
    compare(archive, 'securitySummary', period);
  }
}
const counted = (archive) => archive.db.prepare('SELECT COALESCE(SUM(n),0) AS n FROM log_hour').get().n;

test('hourly counts report the same as the events for filtered and custom periods, through retention', (t) => {
  let time = now;
  const archive = new LogStore(':memory:', { now: () => time }); t.after(() => archive.close());
  const list = events(3000);
  for (const item of list) archive.append(item);
  compareAll(archive);
  const [from, to] = [now - 30 * DAY, now];
  const summary = compare(archive, 'summary', { from: iso(from), to: iso(to), kind: 'traffic' });
  assert.equal(summary.totals.requests, list.filter((e) => e.type === 'traffic' && Date.parse(e.time) >= from && Date.parse(e.time) < to).length);
  assert.equal(Date.parse(summary.from) % HOUR, 0);
  assert(compare(archive, 'securitySummary', periods[0]).counts.blocked > 0);
  // Time and byte limits both delete events.
  time += 5 * DAY; archive.maxBytes = 400_000; archive.lastCleanup = undefined; archive.flush();
  assert(archive.status().count < 3000);
  assert.equal(counted(archive), archive.status().count);
  compareAll(archive);
});

test('an existing database is counted in chunks while older generations keep writing to it', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'proxy-rollup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'logs.db');
  // The schema and statements of a generation without hourly counts.
  const old = new DatabaseSync(file);
  old.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE log_stats (id INTEGER PRIMARY KEY, written INTEGER, bytes INTEGER, count INTEGER);
    INSERT INTO log_stats VALUES (1,0,0,0);
    CREATE TABLE logs (id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL, service TEXT NOT NULL,
      kind TEXT NOT NULL, position INTEGER NOT NULL, bytes INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE TRIGGER log_added AFTER INSERT ON logs BEGIN UPDATE log_stats SET bytes=bytes+NEW.bytes, count=count+1 WHERE id=1; END;
    CREATE TRIGGER log_removed AFTER DELETE ON logs BEGIN UPDATE log_stats SET bytes=bytes-OLD.bytes, count=count-1 WHERE id=1; END;`);
  t.after(() => old.close());
  const insert = old.prepare('INSERT INTO logs(time,service,kind,position,bytes,data) VALUES (?,?,?,?,?,?)');
  const write = (list) => { old.exec('BEGIN'); for (const e of list) insert.run(e.time, e.service, e.type, 0, 1, JSON.stringify(e)); old.exec('COMMIT'); };
  write(events(7000));
  const archive = new LogStore(file, { now: () => now }); t.after(() => archive.close());
  assert(counted(archive) > 0 && counted(archive) < archive.status().count);
  // Summaries stay complete while counting is unfinished.
  const partial = archive.summary(periods[0]);
  assert.equal(partial.totals.count, archive.db.prepare('SELECT COUNT(*) AS n FROM logs WHERE time>=? AND time<?').get(partial.from, partial.to).n);
  assert(Date.parse(partial.from) - Date.parse(periods[0].from) < HOUR);
  assert.equal(partial.buckets.length, 60);
  write(events(100));
  old.exec('DELETE FROM logs WHERE id%7=0');
  clearTimeout(archive.backfillTimer);
  for (let i = 0; i < 10; i++) { archive.backfill(); clearTimeout(archive.backfillTimer); }
  write(events(100));
  old.exec('DELETE FROM logs WHERE id%11=0');
  assert.equal(archive.db.prepare('SELECT below FROM log_hour_pending').get().below, 0);
  assert.equal(counted(archive), archive.status().count);
  compareAll(archive);
});

test('worker reads match direct reads and see queued events', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'proxy-log-worker-'));
  const archive = new LogStore(join(dir, 'logs.db'), { now: () => now });
  t.after(async () => { archive.close(); await rm(dir, { recursive: true, force: true }); });
  for (const item of events(500)) archive.append(item);
  const query = { ...periods[0], columns: { url: { op: 'contains', value: '/1' } } };
  const [summary, history, security] = await Promise.all([archive.read('summary', query), archive.read('history', query), archive.read('securitySummary', periods[0])]);
  // Rows from node:sqlite have no prototype, which copying between threads does not preserve.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(summary), plain(archive.summary(query)));
  assert.deepEqual(plain(history), plain(archive.history(query)));
  assert.deepEqual(plain(security), plain(archive.securitySummary(periods[0])));
  await assert.rejects(archive.read('summary', { columns: { nope: { op: 'empty', value: '' } } }), /Invalid column filter/);
});

test('a rolling period is cached briefly although its bounds move', (t) => {
  let time = now;
  const archive = new LogStore(':memory:', { now: () => time }); t.after(() => archive.close());
  const rolling = () => archive.summary({ from: iso(time - 7 * DAY), to: iso(time) });
  const first = rolling();
  time += 2000;
  assert.equal(rolling(), first);
  time += 4000;
  assert.notEqual(rolling(), first);
});

test('a batch that could not be written is retried, keeping at most the newest events', (t) => {
  const archive = new LogStore(':memory:'); t.after(() => archive.close());
  const exec = archive.db.exec.bind(archive.db);
  let attempts = 0;
  archive.db.exec = (sql) => { if (sql === 'BEGIN IMMEDIATE') { attempts++; throw new Error('database is locked'); } return exec(sql); };
  for (let i = 0; i < 5000; i++) archive.append({ time: iso(Date.now()), type: 'traffic', service: 'catch-all', event: `Event ${i}` });
  assert.equal(attempts, 1);
  archive.flush();
  assert.equal(archive.pending.length, 4096);
  archive.db.exec = exec;
  archive.flush();
  assert.equal(archive.status().count, 4096);
  assert.equal(archive.status().error, null);
  assert.equal(archive.history().events[0].event, 'Event 4999');
});

test('the request timeout also applies on a reused keep-alive connection', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'proxy-http-'));
  const socket = join(dir, 'edge.sock');
  const server = http.createServer((req, res) => setTimeout(() => res.end('{}'), req.url === '/slow' ? 4500 : 0));
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); });
  await unixRequest(socket, '/fast');
  assert.deepEqual(await unixRequest(socket, '/slow'), {});
});
