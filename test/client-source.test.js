import test from 'node:test';
import assert from 'node:assert/strict';
import { clientSource } from '../server/client-source.js';

const request = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers });

test('the forwarded client address is believed only from the local proxies', () => {
  const forwarded = { 'x-forwarded-for': '203.0.113.7' };
  assert.equal(clientSource(request('127.0.0.1', forwarded)), '203.0.113.7');
  assert.equal(clientSource(request('198.51.100.2', forwarded)), '198.51.100.2');
  assert.equal(clientSource(request('127.0.0.1')), '127.0.0.1');
  assert.equal(clientSource(request('127.0.0.1', { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })), '127.0.0.1');
  assert.equal(clientSource(request('127.0.0.1', { 'x-forwarded-for': 'nonsense' })), '127.0.0.1');
});

test('a draining controller is trusted only in handoff mode', (t) => {
  const previous = process.env.PROXY_CONTROL_GENERATION;
  t.after(() => { if (previous === undefined) delete process.env.PROXY_CONTROL_GENERATION; else process.env.PROXY_CONTROL_GENERATION = previous; });
  const hop = request('10.254.240.9', { 'x-forwarded-for': '203.0.113.7', 'x-proxy-handoff-hop': '1' });
  delete process.env.PROXY_CONTROL_GENERATION;
  assert.equal(clientSource(hop), '10.254.240.9');
  process.env.PROXY_CONTROL_GENERATION = 'a';
  assert.equal(clientSource(hop), '203.0.113.7');
});

test('one client cannot keep others from starting a sign-in', async () => {
  const { Auth } = await import('../server/auth.js');
  const { Store } = await import('../shared/store.js');
  const auth = new Auth(new Store(':memory:'), { origin: 'https://proxy.example.net', bootstrapToken: 'x'.repeat(32) });
  const res = () => { const headers = {}; return { getHeader: (n) => headers[n], setHeader: (n, v) => (headers[n] = v) }; };
  const start = (peer) => auth.challenge(request('127.0.0.1', { 'x-forwarded-for': peer }), res(), { type: 'login' });
  start('198.51.100.1');
  for (let i = 0; i < 300; i++) start('203.0.113.7');
  const pending = () => auth.store.get('authChallenges', []);
  assert.equal(pending().filter((p) => p.source === '203.0.113.7').length, 10);
  assert.equal(pending().filter((p) => p.source === '198.51.100.1').length, 1);
  for (let i = 0; i < 300; i++) start(`203.0.113.${i % 40}`);
  assert.equal(pending().length, 100);
});
