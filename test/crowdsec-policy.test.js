import test from 'node:test';
import assert from 'node:assert/strict';
import { Security } from '../edge/security.js';
import { defaultSecurityPolicy } from '../shared/security-policy.js';
import { Monitor } from '../shared/monitor.js';
import { LogStore } from '../shared/log-store.js';

test('IP enforcement filters origins, supports IPv6 exceptions, honors overrides and reports unavailable decisions', async () => {
  let p = structuredClone(defaultSecurityPolicy), fail = false;
  assert.deepEqual(p.appsecExceptions, { socketIo: true, immichMethods: true });
  const engine = new Security({ enabled: true, policy: () => ({ security: p }), request: async () => {
    if (fail) throw Error();
    return new Response(JSON.stringify([{ type: 'ban', origin: 'CAPI', scenario: 'reputation' }]));
  } });
  engine.key = async () => 'test-key';
  const input = { ip: '2001:db8::1', service: 'catch-all' };
  assert.equal((await engine.check(input)).action, 'Blocked');
  p.reputation = false;
  assert.equal((await engine.check(input)).action, 'Allowed');
  p.reputation = true; p.mode = 'monitor';
  assert.equal((await engine.check(input)).action, 'Detected');
  p.exceptions = [{ ip: '2001:db8:0:0:0:0:0:1', note: '' }];
  assert.equal((await engine.check(input)).mode, 'off');
  p.exceptions = []; p.routes = { 'catch-all': 'off' };
  assert.equal((await engine.check(input)).mode, 'off');
  p.routes = {}; fail = true; engine.cache.clear();
  assert.match((await engine.check(input)).error, /unavailable/);
  await assert.rejects(engine.release('bad-ip'), /IPv4 or IPv6/);
  await assert.rejects(engine.check({ ip: {}, service: 'catch-all' }), /Invalid/);
});

test('security counts actual inspected traffic, does not count alert duplicates and respects selected bounds', (t) => {
  const archive = new LogStore(':memory:'), monitor = new Monitor({ archive });
  t.after(() => archive.close());
  const engine = new Security({ archive, monitor });
  const time = new Date().toISOString();
  for (const [action, source] of [['Blocked', 'WAF'], ['Detected', 'WAF'], ['Allowed', ''], ['Blocked', 'Behavior'], ['Blocked', 'Availability']])
    monitor.ingest(JSON.stringify({ protocol: 'http', service: 'catch-all', address: '198.51.100.7', status: '403', bytes: '10', signal: 'none',
      url: 'https://example.net/path', method: 'POST', securityInspected: true, securityAction: action, securityEngine: source, securityReason: 'Test' }));
  const result = engine.summary({ from: new Date(Date.now() - 60000).toISOString(), to: new Date(Date.now() + 60000).toISOString() });
  assert.equal(result.counts.inspected, 5);
  assert.equal(result.counts.blocked, 3);
  assert.equal(result.counts.detected, 3);
  assert.equal(result.counts.sources.WAF, 1);
  assert.equal(result.buckets.reduce((a, b) => a + b.blocked, 0), 3);
  assert.equal(result.buckets.reduce((a, b) => a + b.total, 0), 5);
  assert.equal(result.decisions.reduce((sum, d) => sum + d.requests, 0), 3);
  assert.equal(result.decisions[0].method, 'POST');
  assert.equal(engine.summary({ from: '2000-01-01T00:00:00.000Z', to: '2000-01-02T00:00:00.000Z' }).counts.inspected, 0);
});

test('banned addresses count expired bans, skip removed ones and tell which are still banned', async (t) => {
  const archive = new LogStore(':memory:'), monitor = new Monitor({ archive });
  t.after(() => archive.close());
  const engine = new Security({ archive, monitor, enabled: true, policy: () => ({ security: defaultSecurityPolicy }),
    request: async () => new Response(JSON.stringify([{ type: 'ban', value: '198.51.100.1' }, { type: 'ban', value: '203.0.113.0/24' }])) });
  engine.key = async () => 'test-key';
  engine.admin = async (path) => path === '/status'
    ? { available: true, alerts: [], decisions: [{ type: 'ban', origin: 'crowdsec', value: '198.51.100.9' }] } : { ok: true };
  const hit = (address, securityEngine) => monitor.ingest(JSON.stringify({ protocol: 'http', service: 'catch-all', address, status: '403', bytes: '1',
    signal: 'none', url: 'https://example.net/', method: 'GET', securityInspected: true, securityAction: 'Blocked', securityEngine, securityReason: 'Test' }));
  hit('198.51.100.1', 'Reputation'); hit('203.0.113.7', 'Reputation'); hit('198.51.100.2', 'Behavior'); hit('198.51.100.3', 'Behavior');
  hit('198.51.100.4', 'WAF');
  monitor.add({ type: 'alert', service: 'catch-all', event: 'Scan', action: 'IP ban issued', source: '198.51.100.5' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await engine.release('198.51.100.3');
  const bounds = { from: new Date(Date.now() - 60000).toISOString(), to: new Date(Date.now() + 60000).toISOString() };
  const status = await engine.status(bounds);
  // .1, .7 (by range) and the own ban .9 are active; .2 and .5 have expired.
  assert.equal(status.currentBans, 3);
  assert.equal(status.periodBans, 5);
  // The period changes what was banned then, never what is banned now.
  const earlier = await engine.status({ from: '2000-01-01T00:00:00.000Z', to: '2000-01-02T00:00:00.000Z' });
  assert.equal(earlier.currentBans, 3);
  assert.equal(earlier.periodBans, 3);
});

test('overlapping edge generations import a CrowdSec alert once without changing normal log retention', (t) => {
  const archive = new LogStore(':memory:');
  t.after(() => archive.close());
  const event = { type: 'alert', service: 'catch-all', event: 'CrowdSec detection', time: new Date().toISOString(), crowdsecAlertId: 7 };
  archive.append(event); archive.append(event);
  archive.append({ ...event, crowdsecAlertId: 8 });
  archive.append({ ...event, type: 'traffic' });
  archive.flush();
  assert.equal(archive.history().events.length, 3);
  assert.equal(archive.history().events.filter((e) => e.type === 'alert').length, 2);
  assert.equal(new Security({ archive }).lastAlert, 8);
});

test('planned CrowdSec updates stay quiet while an outage after the update still alerts', async (t) => {
  const archive = new LogStore(':memory:'), monitor = new Monitor({ archive });
  t.after(() => archive.close());
  const engine = new Security({ archive, monitor, enabled: true,
    policy: () => ({ security: defaultSecurityPolicy }) });
  let mode = 'healthy';
  engine.admin = async (path) => {
    if (path === '/update-status') return { updating: mode === 'planned-timeout' };
    if (mode === 'planned-timeout' || mode === 'unplanned') throw Error('status unavailable');
    return { available: mode === 'healthy', updating: mode === 'planned',
      error: mode === 'healthy' ? null : 'CrowdSec is unavailable', decisions: [], alerts: [] };
  };
  const events = () => { archive.flush(); return archive.history({ kind: 'alert' }).events.map((event) => event.event).reverse(); };
  const check = async (next) => { mode = next; engine.engineCache = null; await engine.status(); };
  await check('healthy');
  await check('planned');
  await check('healthy');
  await check('planned-timeout');
  assert.deepEqual(events(), []);
  await check('unplanned');
  assert.deepEqual(events(), ['CrowdSec is unavailable']);
  await check('healthy');
  assert.deepEqual(events(), ['CrowdSec is unavailable', 'CrowdSec recovered']);
});
