import test from 'node:test';
import assert from 'node:assert/strict';
import { attention, domainStatus, routeStatus, routesOnDomain } from '../ui/routes.js';

const now = Date.parse('2026-06-01T00:00:00Z');
const inDays = (days) => new Date(now + days * 86400000).toISOString();
const domains = [{ name: 'example.com', ready: true, expires: inDays(60) }];
const route = { id: 'a', name: 'Media', kind: 'http', published: true, hostname: 'media.example.com', targetHost: '100.64.0.2', targetPort: 8096 };
const edge = (backends = {}) => ({ available: true, health: { backends } });

test('a route is online only when its backend was probed', () => {
  assert.equal(routeStatus(route, { edge: edge({ a: true }), domains }, now).label, 'Online');
  assert.equal(routeStatus(route, { edge: edge(), domains }, now).label, 'Enabled');
  assert.equal(routeStatus(route, { edge: { available: false }, domains }, now).label, 'Unknown');
  assert.equal(routeStatus({ ...route, published: false }, { edge: edge({ a: false }), domains }, now).label, 'Disabled');
});

test('unreachable backends and certificate problems are listed for attention', () => {
  const broken = [...domains, { name: 'new.dev', ready: false }];
  const items = attention([route], { edge: { ...edge({ a: false }), health: { backends: { a: false }, logError: 'disk full' } }, domains: broken }, now);
  assert.deepEqual(items.map((item) => item.title), ['Media', 'Logs', 'new.dev']);
  assert.match(items[0].detail, /100\.64\.0\.2:8096/);
  assert.deepEqual(attention([route], { edge: edge({ a: true }), domains }, now), []);
});

test('certificate status reports the worst state first', () => {
  const label = (domain) => domainStatus(domain, now).label;
  assert.equal(label(domains[0]), 'Valid');
  assert.equal(label({ ready: true, expires: inDays(9) }), 'Expiring');
  assert.equal(label({ ready: true, expires: inDays(9), error: 'DNS' }), 'Renewal failing');
  assert.equal(label({ ready: true, expires: inDays(-1), error: 'DNS' }), 'Expired');
  assert.equal(label({ ready: false }), 'Pending');
});

test('routes belong to the longest matching domain', () => {
  const nested = [...domains, { name: 'lab.example.com' }];
  const deeper = { ...route, hostname: 'git.lab.example.com' };
  assert.deepEqual(routesOnDomain([route, deeper], nested[0], nested), [route]);
  assert.deepEqual(routesOnDomain([route, deeper], nested[1], nested), [deeper]);
});

test('a route excluded from availability checks is neutral but still reports certificate problems', () => {
  const context = { edge: edge({ a: false }), domains, unchecked: ['a'] };
  assert.deepEqual(routeStatus(route, context, now), { tone: 'neutral', label: 'Not checked' });
  assert.deepEqual(attention([route], context, now), []);
  assert.equal(routeStatus(route, { ...context, domains: [{ ...domains[0], ready: false }] }, now).label, 'No certificate');
});
