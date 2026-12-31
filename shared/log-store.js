import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { Problem } from './model.js';
import { isIP } from 'node:net';
import { Worker } from 'node:worker_threads';
import { advanceRollup, dimensions, hourlyCells, presence, rollupReady, suspicious } from './log-rollup.js';

export const LOG_DAYS = 30, LOG_BYTES = 128 * 1024 * 1024;
const PENDING_EVENTS = 4096, HOUR = 3600000, HOURLY_PERIOD = 48 * HOUR;
// Host and path are read from the request URL; audit entries may hold only a path.
const requestURL = "COALESCE(json_extract(data,'$.url'),'')";
const afterScheme = `substr(${requestURL},instr(${requestURL},'://')+3)`;
const hostColumn = `CASE WHEN instr(${requestURL},'://')=0 THEN '' WHEN instr(${afterScheme},'/')>0 THEN substr(${afterScheme},1,instr(${afterScheme},'/')-1) ELSE ${afterScheme} END`;
const pathQuery = `CASE WHEN instr(${requestURL},'://')=0 THEN ${requestURL} WHEN instr(${afterScheme},'/')>0 THEN substr(${afterScheme},instr(${afterScheme},'/')) ELSE '/' END`;
const pathColumn = `CASE WHEN instr(${pathQuery},'?')>0 THEN substr(${pathQuery},1,instr(${pathQuery},'?')-1) ELSE ${pathQuery} END`;
const filterColumns = {
  host: hostColumn, path: pathColumn,
  time: 'time', service: 'service', event: "json_extract(data,'$.event')",
  action: "json_extract(data,'$.action')",
  source: "json_extract(data,'$.source')", url: "json_extract(data,'$.url')",
  method: "json_extract(data,'$.method')", status: "json_extract(data,'$.status')",
  severity: "json_extract(data,'$.severity')", generation: "json_extract(data,'$.generation')",
  role: "json_extract(data,'$.role')", details: "json_extract(data,'$.details')",
  suspicious: suspicious(''),
};
const rawColumns = { ...filterColumns,
  uptimeKumaShown: "COALESCE(json_extract(data,'$.uptimeKuma'),0)=0", cs2RendererShown: "COALESCE(json_extract(data,'$.cs2Renderer'),0)=0" };
// The filter columns that hourly counts can answer; they are stored under the same names.
const rollupColumns = Object.fromEntries([...Object.keys(filterColumns), 'uptimeKumaShown', 'cs2RendererShown']
  .filter((key) => Object.hasOwn(dimensions, key)).map((key) => [key, key]));
// A `!field` entry hides values and combines with the `field` entry that keeps them.
const column = (key) => key.replace(/^!/, '');
const texts = (value, limit) => Array.isArray(value) && value.length <= limit && value.every((v) => typeof v === 'string' && v.length <= 500);
function validFilter(key, f) {
  if (!Object.hasOwn(filterColumns, column(key)) || !f) return false;
  if (key.startsWith('!')) return f.op === 'not' && texts(f.value, 512) && (f.contains === undefined || texts(f.contains, 32));
  if (f.op === 'in') return texts(f.value, 512);
  return ['contains', 'equals', 'excludes', 'empty', 'present'].includes(f.op) && typeof f.value === 'string' && f.value.length <= 500;
}
export function columnFilters(value = '{}') {
  try {
    if (value.length > 8192) throw Error();
    const filters = JSON.parse(value);
    if (!filters || typeof filters !== 'object' || Array.isArray(filters) ||
        Object.entries(filters).some(([key, f]) => !validFilter(key, f))) throw Error();
    return filters;
  } catch { throw new Problem(400, 'Invalid column filter'); }
}
function columnWhere(filters, columns = filterColumns) {
  const clauses = [], values = [];
  for (const [key, { op, value, contains = [] }] of Object.entries(columnFilters(JSON.stringify(filters)))) {
    const expression = `COALESCE(CAST(${columns[column(key)]} AS TEXT),'')`;
    if (op === 'not') {
      if (value.length) {
        clauses.push(`${expression} COLLATE NOCASE NOT IN (SELECT value FROM json_each(?))`);
        values.push(JSON.stringify(value));
      }
      for (const part of contains) {
        clauses.push(`instr(lower(${expression}),lower(?))=0`);
        values.push(part);
      }
    } else if (op === 'in') {
      clauses.push(`${expression} IN (SELECT value FROM json_each(?))`);
      values.push(JSON.stringify(value));
    } else if (op === 'empty' || op === 'present') clauses.push(`${expression}${op === 'empty' ? '=' : '!='}''`);
    else {
      clauses.push(op === 'contains' ? `instr(lower(${expression}),lower(?))>0` : `${expression}${op === 'equals' ? '=' : '!='}? COLLATE NOCASE`);
      values.push(value);
    }
  }
  return { sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', values };
}
export function logBounds(params) {
  const from = params.get('from'), to = params.get('to');
  if (from === null && to === null) return {};
  if (![from, to].every((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))) ||
      Date.parse(to) <= Date.parse(from) || Date.parse(to) - Date.parse(from) > 32 * 86400000)
    throw new Problem(400, 'Invalid log period');
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}
export function logQuery(params) {
  const before = params.get('before'), service = params.get('service') ?? 'all', kind = params.get('kind') ?? 'all';
  const source = params.get('source') ?? '';
  const hideUptimeKuma = params.get('hideUptimeKuma') ?? 'false';
  const hideCS2Renderer = params.get('hideCS2Renderer') ?? 'false';
  const hideManagement = params.get('hideManagement') ?? 'false';
  const beforeTime = params.get('beforeTime');
  const services = params.has('services') ? (params.get('services') ? params.get('services').split(',') : []) : null;
  if ((before !== null && (!/^\d+$/.test(before) || !Number.isSafeInteger(Number(before)))) ||
      !/^(all|catch-all|management|[0-9a-f-]{36})$/.test(service) ||
      !['all', 'traffic', 'alert', 'audit', 'operation', 'administration'].includes(kind) || (source && !isIP(source)) ||
      !['true', 'false'].includes(hideUptimeKuma) || !['true', 'false'].includes(hideCS2Renderer) || !['true', 'false'].includes(hideManagement) ||
      (services && (services.length > 512 || services.some((id) => !/^(catch-all|management|[0-9a-f-]{36})$/.test(id)))) ||
      (beforeTime !== null && (before === null || !Number.isFinite(Date.parse(beforeTime)))))
    throw new Problem(400, 'Invalid log filter');
  return { before: before === null ? null : Number(before), beforeTime: beforeTime === null ? null : new Date(beforeTime).toISOString(), service, services, kind, source, columns: columnFilters(params.get('columns') ?? '{}'), hideUptimeKuma: hideUptimeKuma === 'true', hideCS2Renderer: hideCS2Renderer === 'true', hideManagement: hideManagement === 'true', ...logBounds(params) };
}

function decisionRow(row) {
  const d = JSON.parse(row.data); let host = d.service;
  try { host = new URL(d.url).hostname; } catch {}
  return { id: `${d.source}:${d.securityEngine}:${d.securityReason}`, ip: d.source, action: d.securityAction, engine: d.securityEngine,
    method: d.method,
    reason: d.securityReason || 'CrowdSec match', rule: d.securityReason || 'CrowdSec match',
    host, service: d.service, path: d.url ?? '', requests: row.requests, time: row.time };
}
export class LogStore {
  constructor(file, { now = Date.now, maxBytes = LOG_BYTES, onAppend = () => {}, readOnly = false } = {}) {
    this.file = file; this.now = now; this.maxBytes = maxBytes; this.onAppend = onAppend; this.pending = []; this.error = null;
    this.readOnly = readOnly; this.reads = new Map(); this.readId = 0;
    if (readOnly) {
      this.db = new DatabaseSync(file, { readOnly });
      this.db.exec('PRAGMA busy_timeout=1000');
      return;
    }
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=1000; PRAGMA max_page_count=131072; PRAGMA wal_autocheckpoint=256;
      PRAGMA journal_size_limit=4194304;
      CREATE TABLE IF NOT EXISTS log_stats (id INTEGER PRIMARY KEY, written INTEGER, bytes INTEGER, count INTEGER);
      INSERT OR IGNORE INTO log_stats VALUES (1,0,0,0);
      CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, time TEXT NOT NULL,
        service TEXT NOT NULL, kind TEXT NOT NULL, position INTEGER NOT NULL, bytes INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS log_time ON logs(time);
      CREATE INDEX IF NOT EXISTS log_position ON logs(position);
      CREATE INDEX IF NOT EXISTS log_kind ON logs(kind,id);
      CREATE TRIGGER IF NOT EXISTS log_added AFTER INSERT ON logs BEGIN
        UPDATE log_stats SET bytes=bytes+NEW.bytes, count=count+1 WHERE id=1; END;
      CREATE TRIGGER IF NOT EXISTS log_removed AFTER DELETE ON logs BEGIN
        UPDATE log_stats SET bytes=bytes-OLD.bytes, count=count-1 WHERE id=1; END;`);
    this.flush();
    this.backfill();
    this.timer = setInterval(() => this.flush(), 1000);
    this.timer.unref();
  }
  backfill() {
    let delay = 100;
    // Reports read the events until counting completes, so a busy or full database only delays it.
    try { if (advanceRollup(this.db)) return; } catch { delay = 5000; }
    this.backfillTimer = setTimeout(() => this.backfill(), delay).unref();
  }
  append(event) {
    const data = JSON.stringify(event);
    if (Buffer.byteLength(data) > 32768) return;
    this.pending.push(event);
    this.onAppend(event);
    // After a failure, leave retries to the timer instead of blocking on every event.
    if (this.pending.length >= 256 && !this.error) this.flush();
  }
  flush() {
    if (this.readOnly || !this.pending.length && this.lastCleanup !== undefined && this.now() - this.lastCleanup < 60000) return;
    const batch = this.pending.splice(0);
    try {
      this.db.exec('BEGIN IMMEDIATE');
      let { written } = this.db.prepare('SELECT written FROM log_stats WHERE id=1').get();
      const insert = this.db.prepare('INSERT INTO logs(time,service,kind,position,bytes,data) VALUES (?,?,?,?,?,?)');
      const insertDetection = this.db.prepare(`INSERT INTO logs(time,service,kind,position,bytes,data)
        SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM logs WHERE kind='alert' AND json_extract(data,'$.crowdsecAlertId')=?)`);
      for (const e of batch) {
        const data = JSON.stringify(e), bytes = Buffer.byteLength(data);
        const detection = e.type === 'alert' && Number.isSafeInteger(e.crowdsecAlertId) && e.crowdsecAlertId > 0;
        const result = detection ? insertDetection.run(e.time, e.service, e.type, written, bytes, data, e.crowdsecAlertId)
          : insert.run(e.time, e.service, e.type, written, bytes, data);
        if (result.changes) written += bytes;
      }
      this.db.prepare('UPDATE log_stats SET written=? WHERE id=1').run(written);
      this.db.prepare('DELETE FROM logs WHERE position<?').run(written - this.maxBytes);
      this.db.prepare('DELETE FROM logs WHERE time<?').run(new Date(this.now() - LOG_DAYS * 86400000).toISOString());
      this.db.exec('COMMIT');
      if (batch.length || !this.error) this.error = null;
      this.lastCleanup = this.now();
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      // Constraint violations would fail again; anything else is retried.
      if ((e.errcode & 0xff) !== 19) this.pending = batch.concat(this.pending).slice(-PENDING_EVENTS);
      this.error = 'Log persistence failed; recent events may be missing. Check disk space and permissions.';
    }
  }
  history({ before = null, beforeTime = null, service = 'all', services = null, kind = 'all', source = '', columns = {}, from = null, to = null, hideUptimeKuma = false, hideCS2Renderer = false, hideManagement = false } = {}) {
    this.flush();
    const selection = services === null ? service === 'all' ? null : JSON.stringify([service]) : JSON.stringify(services);
    const filter = columnWhere(columns);
    const rows = this.db.prepare(`SELECT id,data FROM logs WHERE
      ((? IS NULL AND (? IS NULL OR id<?)) OR (? IS NOT NULL AND (time<? OR (time=? AND id<?))))
      AND (? IS NULL OR service IN (SELECT value FROM json_each(?))) AND (?='all' OR kind=? OR (?='administration' AND kind IN ('audit','operation')))
      AND (?='' OR json_extract(data,'$.source')=?)
      AND (kind!='traffic' OR ((?=0 OR service!='management') AND (?=0 OR COALESCE(json_extract(data,'$.uptimeKuma'),0)=0) AND (?=0 OR COALESCE(json_extract(data,'$.cs2Renderer'),0)=0)))
      AND (? IS NULL OR time>=?) AND (? IS NULL OR time<?)${filter.sql} ORDER BY time DESC,id DESC LIMIT 101`)
      .all(beforeTime, before, before, beforeTime, beforeTime, beforeTime, before, selection, selection, kind, kind, kind, source, source, Number(hideManagement), Number(hideUptimeKuma), Number(hideCS2Renderer), from, from, to, to, ...filter.values);
    const page = rows.slice(0, 100);
    return { events: page.map((r) => ({ ...JSON.parse(r.data), id: r.id })),
      next: rows.length > 100 ? page.at(-1).id : null, storage: this.status() };
  }
  alertsAfter(id) {
    this.flush();
    return this.db.prepare("SELECT id,data FROM logs WHERE kind='alert' AND id>? ORDER BY id LIMIT 100")
      .all(id).map((r) => ({ ...JSON.parse(r.data), id: r.id }));
  }
  latestId() {
    this.flush();
    return this.db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM logs').get().id;
  }
  summary({ from = new Date((Math.floor(this.now() / 60000) - 59) * 60000).toISOString(),
    to = new Date(this.now() + 1).toISOString(), service = 'all', services = null, kind = 'all', source = '', columns = {}, hideUptimeKuma = false, hideCS2Renderer = false, hideManagement = false } = {}) {
    const selection = services === null ? service === 'all' ? null : JSON.stringify([service]) : JSON.stringify(services);
    const span = Date.parse(to) - Date.parse(from), hourly = span >= HOURLY_PERIOD;
    // A period ending now moves with every request, so it is cached by length.
    const live = Math.abs(this.now() - Date.parse(to)) < 60000;
    const key = JSON.stringify([live ? Math.round(span / 1000) : [from, to], selection, kind, source, columns, hideUptimeKuma, hideCS2Renderer, hideManagement]);
    if (this.summaryCache?.key === key && this.now() - this.summaryCache.at < 5000) return this.summaryCache.value;
    this.flush();
    const unit = hourly ? HOUR : 60000, step = Math.max(unit, Math.ceil(span / 60 / unit) * unit);
    // Long periods start on a whole hour so that hourly counts fit inside the chart buckets.
    const end = Date.parse(to);
    let start = hourly ? Math.floor(Date.parse(from) / HOUR) * HOUR : Date.parse(from);
    // A rolling period covers parts of two extra hours; drop the oldest so the newest bucket is not nearly empty.
    if (hourly && (Math.ceil(end / HOUR) * HOUR - start) % step === HOUR) start += HOUR;
    const since = hourly ? new Date(start).toISOString() : from;
    const value = this.snapshot(() => {
      const rolled = hourly && !source && Object.keys(columns).every((name) => Object.hasOwn(rollupColumns, name.replace(/^!/, ''))) && rollupReady(this.db);
      const cells = rolled ? hourlyCells(since, to) : null;
      const column = rolled ? rollupColumns : rawColumns, n = rolled ? 'n' : '1';
      const status = `CAST(NULLIF(${column.status},'') AS INTEGER)`;
      const filter = columnWhere(columns, column);
      const where = `FROM ${rolled ? 'cells' : 'logs'} WHERE ${rolled ? '1' : 'time>=? AND time<?'} AND (? IS NULL OR service IN (SELECT value FROM json_each(?))) AND (?='all' OR kind=? OR (?='administration' AND kind IN ('audit','operation')))
        ${source ? "AND json_extract(data,'$.source')=?" : ''}
        AND (kind!='traffic' OR ((?=0 OR service!='management') AND (?=0 OR ${column.uptimeKumaShown}) AND (?=0 OR ${column.cs2RendererShown})))`;
      const query = (sql) => this.db.prepare(`${cells?.sql ?? ''} ${sql}`);
      const table = cells?.values ?? [];
      const bounds = [...(rolled ? [] : [since, to]), selection, selection, kind, kind, kind, ...(source ? [source] : []),
        Number(hideManagement), Number(hideUptimeKuma), Number(hideCS2Renderer)];
      // Distinct sources are not kept per hour, so long periods answered from hourly counts omit them.
      const rows = query(`SELECT CAST((CAST(strftime('%s',time) AS INTEGER)*1000-?)/? AS INTEGER) AS bucket,
        SUM(${n}) AS count, ${rolled ? '' : "COUNT(DISTINCT json_extract(data,'$.source')) AS sources,"}
        SUM(${n}*(kind='traffic')) AS requests, SUM(${n}*(kind='alert')) AS alerts,
        SUM(${n}*(kind='traffic' AND ${status}<400)) AS success,
        SUM(${n}*(kind='traffic' AND ${status} BETWEEN 400 AND 499)) AS clientErrors,
        SUM(${n}*(kind='traffic' AND ${status}>=500)) AS serverErrors
        ${where}${filter.sql} GROUP BY bucket ORDER BY bucket`)
        .all(...table, start, step, ...bounds, ...filter.values);
      const grouped = new Map(rows.map((r) => [r.bucket, r]));
      const buckets = Array.from({ length: Math.ceil((end - start) / step) }, (_, i) => ({ minute: (start + i * step) / 60000, requests: 0,
        count: 0, alerts: 0, success: 0, clientErrors: 0, serverErrors: 0, ...grouped.get(i) }));
      const totals = buckets.reduce((sum, bucket) => {
        for (const key of ['count', 'requests', 'alerts', 'success', 'clientErrors', 'serverErrors']) sum[key] += bucket[key] ?? 0;
        return sum;
      }, { count: 0, requests: 0, alerts: 0, success: 0, clientErrors: 0, serverErrors: 0 });
      // Each service also gets its requests and errors per chart bucket, for its trend line.
      const services = new Map();
      for (const row of query(`SELECT service, CAST((CAST(strftime('%s',time) AS INTEGER)*1000-?)/? AS INTEGER) AS bucket,
        SUM(${n}) AS requests,
        SUM(${n}*(${status}<400)) AS success,
        SUM(${n}*(${status} BETWEEN 400 AND 499)) AS clientErrors,
        SUM(${n}*(${status}>=500)) AS serverErrors
        ${where} AND kind='traffic'${filter.sql} GROUP BY service, bucket`).all(...table, start, step, ...bounds, ...filter.values)) {
        let item = services.get(row.service);
        if (!item) services.set(row.service, item = { service: row.service, success: 0, clientErrors: 0, serverErrors: 0,
          series: buckets.map(() => [0, 0]) });
        for (const key of ['success', 'clientErrors', 'serverErrors']) item[key] += row[key] ?? 0;
        const point = item.series[row.bucket];
        if (point) { point[0] += row.requests; point[1] += (row.clientErrors ?? 0) + (row.serverErrors ?? 0); }
      }
      const serviceBreakdown = [...services.values()];
      const choiceFields = ['event', 'action', 'suspicious', 'method', 'status', 'severity', 'role'];
      const optionalFields = ['generation', 'role', 'details', 'severity', 'source', 'method', 'url', 'status', 'action'];
      const has = (field) => rolled && presence[field] ? `present&${presence[field]}` : `COALESCE(CAST(${column[field]} AS TEXT),'')!=''`;
      const choices = query(`SELECT ${choiceFields.map((field) =>
        `json_group_array(DISTINCT COALESCE(CAST(${column[field]} AS TEXT),'')) AS ${field}`).concat(optionalFields.map((field) =>
        `MAX(${has(field)}) AS has_${field}`)).join(',')} ${where}`).get(...table, ...bounds);
      const options = Object.fromEntries(choiceFields.map((field) => [field, JSON.parse(choices[field]).sort()]));
      const fields = optionalFields.filter((field) => choices[`has_${field}`]);
      return { buckets, totals, serviceBreakdown, from: since, to, step, options, fields };
    });
    this.summaryCache = { at: this.now(), key, value };
    return value;
  }
  bannedAddresses({ from = new Date(this.now() - 86400000).toISOString(), to = new Date(this.now()).toISOString() } = {}) {
    this.flush();
    // Addresses under one of our own bans: traffic it stopped, and the bans CrowdSec issued.
    return this.db.prepare(`SELECT ip, MAX(time) AS time FROM (
      SELECT json_extract(data,'$.source') AS ip, time FROM logs ${rollupReady(this.db) ? 'INDEXED BY log_security' : ''}
        WHERE kind='traffic' AND time>=? AND time<? AND json_extract(data,'$.securityInspected')=1
        AND json_extract(data,'$.securityAction') IN ('Blocked','Detected') AND json_extract(data,'$.securityEngine')='Behavior'
      UNION ALL SELECT json_extract(data,'$.source'), time FROM logs
        WHERE kind='alert' AND time>=? AND time<? AND json_extract(data,'$.action')='IP ban issued'
      ) WHERE ip IS NOT NULL GROUP BY ip`).all(from, to, from, to);
  }
  // The latest stopped request of each address, however old, with its blocks inside the period.
  decisionsFor(sources, { from = new Date(this.now() - 86400000).toISOString(), to = new Date(this.now()).toISOString() } = {}) {
    this.flush();
    return this.db.prepare(`SELECT data, MAX(time) AS time,
      SUM(json_extract(data,'$.securityAction')='Blocked' AND time>=? AND time<?) AS requests FROM logs ${rollupReady(this.db) ? 'INDEXED BY log_security' : ''}
      WHERE kind='traffic' AND json_extract(data,'$.securityInspected')=1 AND json_extract(data,'$.securityAction') IN ('Blocked','Detected')
      AND json_extract(data,'$.source') IN (SELECT value FROM json_each(?)) GROUP BY json_extract(data,'$.source')`)
      .all(from, to, JSON.stringify(sources)).map(decisionRow);
  }
  securitySummary({ from = new Date(this.now() - 86400000).toISOString(), to = new Date(this.now()).toISOString() } = {}) {
    this.flush();
    return this.snapshot(() => {
      const ready = rollupReady(this.db), start = Date.parse(from), span = Date.parse(to) - start;
      const cells = ready && span >= HOURLY_PERIOD
        ? hourlyCells(from, to, Array.from({ length: 35 }, (_, i) => Math.ceil(start + span * (i + 1) / 36))) : null;
      const column = cells ? { n: 'n', inspected: 'inspected', action: 'securityAction', engine: 'securityEngine' }
        : { n: '1', inspected: "json_extract(data,'$.securityInspected')", action: "json_extract(data,'$.securityAction')", engine: "json_extract(data,'$.securityEngine')" };
      const where = `FROM ${cells ? 'cells' : 'logs'} WHERE kind='traffic' AND ${cells ? '1' : 'time>=? AND time<?'} AND ${column.inspected}=1`;
      const table = cells?.values ?? [], bounds = cells ? [] : [from, to];
      const query = (sql) => this.db.prepare(`${cells?.sql ?? ''} ${sql}`);
      const rows = query(`SELECT ${column.action} AS action,
        ${column.engine} AS engine, service, SUM(${column.n}) AS count ${where} GROUP BY 1,2,3`).all(...table, ...bounds);
      const targets = new Map();
      const counts = { blocked: 0, detected: 0, inspected: 0, sources: { WAF: 0, Behavior: 0, Reputation: 0, Availability: 0 } };
      for (const row of rows) {
        counts.inspected += row.count;
        let target = targets.get(row.service);
        if (!target) targets.set(row.service, target = { service: row.service, inspected: 0, blocked: 0, detected: 0 });
        target.inspected += row.count;
        if (row.action === 'Blocked') target.blocked += row.count;
        if (row.action === 'Detected' && row.engine !== 'Availability') target.detected += row.count;
        if (row.engine !== 'Availability' && ['Blocked', 'Detected'].includes(row.action)) counts.detected += row.count;
        if (row.action === 'Blocked') { counts.blocked += row.count; counts.sources[row.engine] = row.count + (counts.sources[row.engine] ?? 0); }
      }
      const buckets = Array.from({ length: 36 }, () => ({ blocked: 0, total: 0 }));
      for (const row of query(`SELECT CAST((julianday(time)-julianday(?))/(julianday(?)-julianday(?))*36 AS INTEGER) AS bucket,
        SUM(${column.n}) AS total, SUM(${column.n}*(${column.action}='Blocked')) AS blocked ${where}
        GROUP BY bucket`).all(...table, from, to, from, ...bounds)) {
        const bucket = buckets[Math.max(0, Math.min(35, row.bucket))];
        bucket.total += row.total; bucket.blocked += row.blocked ?? 0;
      }
      const decisions = this.db.prepare(`SELECT data, MAX(time) AS time,
        SUM(json_extract(data,'$.securityAction')='Blocked') AS requests FROM logs ${ready ? 'INDEXED BY log_security' : ''}
        WHERE kind='traffic' AND time>=? AND time<? AND json_extract(data,'$.securityInspected')=1
        AND json_extract(data,'$.securityAction') IN ('Blocked','Detected') GROUP BY json_extract(data,'$.source'), json_extract(data,'$.securityEngine'), json_extract(data,'$.securityReason') ORDER BY time DESC LIMIT 100`)
        .all(from, to).map(decisionRow);
      return { counts, buckets, decisions, services: [...targets.values()] };
    });
  }
  // Keeps the statements of one report consistent while other generations write.
  snapshot(read) {
    this.db.exec('BEGIN');
    try { return read(); } finally { this.db.exec('COMMIT'); }
  }
  // Runs a query method on a worker thread; an in-memory database can only be read here.
  async read(method, ...args) {
    this.flush();
    if (this.file === ':memory:') return this[method](...args);
    const value = await new Promise((resolve, reject) => {
      const worker = this.worker ?? this.startWorker(), id = ++this.readId;
      clearTimeout(this.idleTimer);
      worker.ref();
      this.reads.set(id, { resolve, reject });
      worker.postMessage({ id, method, args });
    });
    // Only this thread knows about write failures.
    if (value.storage) value.storage = this.status();
    return value;
  }
  startWorker() {
    const worker = new Worker(new URL('./log-worker.js', import.meta.url), { workerData: { file: this.file } });
    const fail = (error) => {
      if (this.worker !== worker) return;
      this.worker = null;
      for (const { reject } of this.reads.values()) reject(error);
      this.reads.clear();
    };
    worker.on('message', ({ id, value, error }) => {
      const read = this.reads.get(id);
      this.reads.delete(id);
      if (error) read?.reject(new Error(error)); else read?.resolve(value);
      if (this.reads.size) return;
      worker.unref();
      this.idleTimer = setTimeout(() => this.stopWorker(), 60000).unref();
    });
    worker.on('error', fail);
    worker.on('exit', () => fail(new Error('Log query worker stopped')));
    return this.worker = worker;
  }
  stopWorker() {
    const worker = this.worker;
    this.worker = null;
    clearTimeout(this.idleTimer);
    for (const { reject } of this.reads.values()) reject(new Error('Log query worker stopped'));
    this.reads.clear();
    worker?.terminate();
  }
  status() {
    const totals = this.db.prepare('SELECT bytes,count FROM log_stats WHERE id=1').get();
    const oldest = this.db.prepare('SELECT time FROM logs ORDER BY id LIMIT 1').get()?.time ?? null;
    let diskBytes = 0;
    if (this.file !== ':memory:') for (const suffix of ['', '-wal', '-shm'])
      try { diskBytes += statSync(this.file + suffix).size; } catch {}
    return { ...totals, diskBytes, oldest, maxBytes: this.maxBytes, days: LOG_DAYS, error: this.error };
  }
  close() { clearInterval(this.timer); clearTimeout(this.backfillTimer); this.stopWorker(); this.flush(); this.db.close(); }
}
