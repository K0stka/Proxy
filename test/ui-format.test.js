import test from 'node:test';
import assert from 'node:assert/strict';
import { collapseEvents, duration, groupSources, percent, splitUrl, threatName } from '../ui/format.js';
import { LogStore } from '../shared/log-store.js';

test('only consecutive identical events collapse, keeping every event', () => {
  const time = new Date().toISOString();
  const event = (id, source) => ({ id, time, type: 'traffic', service: 'catch-all', source, status: 200, url: 'https://a.test/x' });
  const groups = collapseEvents([event(1, 'a'), event(2, 'a'), event(3, 'b'), event(4, 'a')]);
  assert.deepEqual(groups.map((group) => group.events.map((e) => e.id)), [[1, 2], [3], [4]]);
});

test('sources group decisions by address with banned sources first', () => {
  const decision = (ip, requests, banned, reason) => ({ ip, requests, banned, reason, engine: 'Behavior', host: 'a.test', action: 'Blocked', time: '2026-01-01T00:00:00Z' });
  const sources = groupSources([decision('a', 9, false, 'crowdsecurity/http-probing'), decision('b', 1, true, 'x'), decision('a', 2, false, 'y')]);
  assert.deepEqual(sources.map((s) => [s.ip, s.requests, s.banned, s.decisions.length]), [['b', 1, true, 1], ['a', 11, false, 2]]);
});

test('rule names, addresses and figures read plainly', () => {
  assert.equal(threatName('anomaly score block: sqli: 15, anomaly: 15,'), 'SQL injection · score 15');
  assert.equal(threatName('crowdsecurity/http-probing'), 'HTTP probing');
  assert.deepEqual(splitUrl('https://a.test/b?c=1'), { host: 'a.test', path: '/b?c=1' });
  assert.equal(percent(1, 100000), '<0.1%');
  assert.equal(percent(872, 1000), '87.2%');
  assert.equal(duration('2h41m12.5s'), '2 h 41 min');
});

test('each service reports a trend per chart bucket and security reports targeted services', (t) => {
  const archive = new LogStore(':memory:'); t.after(() => archive.close());
  const now = Date.now(), service = '11111111-1111-4111-8111-111111111111';
  for (const [ago, status] of [[1000, 200], [2000, 502], [3000, 403]]) archive.append({ type: 'traffic', service,
    time: new Date(now - ago).toISOString(), status, source: '192.0.2.1', securityInspected: true, securityAction: status === 403 ? 'Blocked' : 'Allowed' });
  const summary = archive.summary();
  const [item] = summary.serviceBreakdown;
  assert.equal(item.series.length, summary.buckets.length);
  assert.deepEqual(item.series.reduce((sum, [requests, errors]) => [sum[0] + requests, sum[1] + errors], [0, 0]), [3, 2]);
  assert.deepEqual(archive.securitySummary({ from: new Date(now - 60000).toISOString(), to: new Date(now).toISOString() }).services,
    [{ service, inspected: 3, blocked: 1, detected: 0 }]);
});
