import test from 'node:test';
import assert from 'node:assert/strict';
import { probeBackends } from '../edge/backends.js';

test('only published proxied backends are probed, on the port traffic uses', async () => {
  const probed = [];
  const route = (id, kind, extra = {}) => ({ id, kind, published: true, targetHost: '100.64.0.2', targetPort: 80, ...extra });
  const result = await probeBackends([route('a', 'http'), route('b', 'static', { targetHost: '' }), route('c', 'udp'),
    route('d', 'http', { published: false })], async (host, port) => { probed.push(`${host}:${port}`); return false; });
  assert.deepEqual(result, { a: false });
  assert.deepEqual(probed, ['100.64.0.2:80']);
});
