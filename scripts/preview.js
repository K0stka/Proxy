// Synthetic routing only; Discord DMs use real user-configured bot credentials.
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';
import { LogStore, logQuery, logBounds } from '../shared/log-store.js';
import { Monitor } from '../shared/monitor.js';
import { effectivePolicy, defaultSettings, routeSchema, snapshotHash, policyHash, settingsFromPolicy } from '../shared/model.js';

if (process.env.PROXY_CONTROL_GENERATION || process.env.PROXY_EDGE_MANAGED)
  throw new Error('The mock preview cannot run in a managed deployment.');
const port = Number(process.env.PROXY_PREVIEW_PORT ?? 4180);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid preview port');
const origin = `http://127.0.0.1:${port}`, directory = resolve('.local/preview');
await mkdir(directory, { recursive: true });
const dist = join(directory, 'ui');
await cp(resolve('dist'), dist, { recursive: true });
const html = await readFile(join(dist, 'index.html'), 'utf8');
await writeFile(join(dist, 'index.html'), html.replace('<head>', '<head><meta name="proxy-preview" content="true">'));
let policy = effectivePolicy({ origin, ingressIPs: ['203.0.113.10'] }, {
  ...defaultSettings, domains: [{ name: 'example.net', subdomains: true }],
  certificates: { ...defaultSettings.certificates, email: 'preview@example.net' },
}, { development: true });
const store = new Store(join(directory, 'control.db'));
const routes = [
  { name: 'Home dashboard', kind: 'http', hostname: 'home.example.net', targetPort: 8080 },
  { name: 'Media server', kind: 'http', hostname: 'media.example.net', targetPort: 8096 },
  { name: 'Game server', kind: 'udp', ports: '25565', targetPort: 25565 },
].map((r, i) => routeSchema.parse({ id: `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}`, targetHost: '100.101.102.103', ingressIP: '203.0.113.10', published: true, ...r }));
store.set('settings', settingsFromPolicy(policy));
store.set('snapshot', { routes, sites: [] });
const archive = new LogStore(join(directory, 'edge-trace-logs.db'));
if (archive.status().count < 100) for (let i = 0; i < 380; i++) {
  const suspicious = i % 31 === 0;
  archive.append({ type: suspicious ? 'alert' : 'traffic', time: new Date(Date.now() - (380 - i) * 6500000).toISOString(),
    service: suspicious ? 'catch-all' : routes[i % routes.length].id,
    protocol: 'http', status: suspicious ? 404 : 200, source: `203.0.113.${40 + i % 9}`,
    url: `https://${suspicious ? 'unknown' : 'home'}.example.net${suspicious ? '/.env?scan=1' : '/dashboard?view=traffic'}`, method: 'GET',
    severity: suspicious ? 'warning' : 'info', event: suspicious ? 'Catch-all scanning' : 'Request / session completed', bytes: 1200 });
}
if (archive.status().count < 1000) for (let minute = 59; minute >= 1; minute--) {
  const count = 8 + Math.round(14 * (1 + Math.sin(minute / 6))) + (minute >= 18 && minute <= 24 ? 28 : 0);
  for (let i = 0; i < count; i++) {
    const status = minute >= 18 && minute <= 24 && i % 3 === 0 ? 403 : i % 19 === 0 ? 502 : 200;
    archive.append({ type: 'traffic', time: new Date((Math.floor(Date.now() / 60000) - minute) * 60000 + i * 700).toISOString(),
      service: status === 403 ? 'catch-all' : routes[i % routes.length].id, protocol: 'http', status,
      source: `203.0.113.${40 + i % 9}`, url: `https://${status === 403 ? 'unknown' : 'home'}.example.net${status === 403 ? '/.git/config' : '/dashboard'}`, method: 'GET', severity: status >= 400 ? 'warning' : 'info',
      event: status === 403 ? 'Exploit-path probe' : 'Request / session completed', bytes: 1200 });
  }
}
archive.flush();
for (const sample of [
  { action: 'IP ban issued', event: 'HTTP probing', source: '203.0.113.48', ruleUrl: 'https://app.crowdsec.net/hub/author/crowdsecurity/scenarios/http-probing' },
  { action: 'Request blocked', event: 'OWASP CRS · RCE score 10 · total anomaly score 10', source: '203.0.113.49', ruleUrl: 'https://docs.crowdsec.net/docs/appsec/crs/intro/' },
]) if (!archive.history({ kind: 'alert', source: sample.source }).events.length)
  archive.append({ type: 'alert', time: new Date().toISOString(), service: 'catch-all', severity: 'warning', protocol: 'http', status: 403, method: 'GET', url: 'https://unknown.example.net/.env', ...sample });
const monitor = new Monitor({ archive });
// Security decisions come from inspected traffic, so seed a few attacking addresses once.
if (!archive.securitySummary({}).decisions.length) [
  ['WAF', 'anomaly score block: rce: 10, anomaly: 10,', '/?exec=whoami'], ['Behavior', 'crowdsecurity/http-probing', '/wp-login.php'],
  ['Reputation', 'Community reputation decision', '/login'], ['WAF', 'CrowdSec application security rule', '/.env'],
].forEach(([engine, reason, path], k) => {
  for (let i = 0; i < 40 - k * 8; i++) archive.append({ type: 'traffic', time: new Date(Date.now() - (k * 9 + i) * 60000).toISOString(),
    service: routes[k % 2].id, protocol: 'http', status: 403, source: `198.51.100.${24 + k * 17}`, method: 'GET', url: `https://${routes[k % 2].hostname}${path}`,
    severity: 'warning', event: 'Request / session completed', securityInspected: true, securityAction: 'Blocked', securityEngine: engine, securityReason: reason });
});
archive.flush();
const released = new Set(), bannedSources = ['198.51.100.41'];
const applied = () => ({ available: true, hash: snapshotHash(store.snapshot()), policyHash: policyHash(policy),
  readyDomains: ['example.net'], wildcardDomains: ['example.net'], routes: store.snapshot().routes.filter((r) => r.published).map((r) => r.id),
  // One backend is down so the Routes summary has something to show.
  health: { logError: null, backends: Object.fromEntries(store.snapshot().routes.filter((r) => r.published && ['http', 'tcp'].includes(r.kind))
    .map((r) => [r.id, r.name !== 'Media server'])) } });
await writeFile(join(directory, 'example.net.json'), JSON.stringify({ ready: true, staging: false, subdomains: true,
  expires: new Date(Date.now() + 70 * 86400000).toISOString(), lastCheck: new Date().toISOString() }));
const app = createApp({ policy, store, stateDir: directory, distDir: dist, development: true,
  bootstrapToken: '', edgeSocket: 'mock-only', certStatusDir: directory, certRequestDir: join(directory, 'requests'),
  discovery: { status: () => ({ configured: true, servers: [{ id: 'demo', name: 'Demo home server', address: '100.101.102.103' }],
    services: routes.map((r) => ({ name: r.name, server: 'demo', serverName: 'Demo home server', containerId: r.id,
      state: 'running', ports: [{ protocol: r.kind === 'udp' ? 'udp' : 'tcp', hostPort: r.targetPort, containerPort: r.targetPort, targetHost: r.targetHost, usable: true }] })),
    stale: false, error: null, lastSuccess: new Date().toISOString() }), refresh: async () => {} },
  auditLog: () => {},
  filesRequest: async () => [],
  edgeRequest: async (_socket, path, options) => {
    const url = new URL(path, origin);
    if (url.pathname === '/status') return applied();
    if (url.pathname === '/security') {
      const summary = archive.securitySummary(logBounds(url.searchParams)), allowed = policy.security.exceptions.map((item) => item.ip);
      return { ...summary, policy: policy.security, available: true, updated: new Date(Date.now() - 19 * 60000).toISOString(),
        activeBans: bannedSources.filter((ip) => !released.has(ip)).length, observedBans: bannedSources.filter((ip) => !released.has(ip)).length,
        decisions: summary.decisions.map((d) => {
          const banned = bannedSources.includes(d.ip) && !released.has(d.ip);
          return { ...d, banned, expires: banned ? '3h0m0s' : null,
            action: allowed.includes(d.ip) ? 'Allowed' : released.has(d.ip) ? 'Ban removed' : d.action };
        }) };
    }
    if (url.pathname === '/security/release') { released.add(options.body.ip); return { ok: true }; }
    if (url.pathname === '/monitoring') return monitor.snapshot();
    if (url.pathname === '/logs') return archive.history(logQuery(url.searchParams));
    if (url.pathname === '/log-summary') return archive.summary(logQuery(url.searchParams));
    if (url.pathname === '/alerts') return { events: archive.alertsAfter(Number(url.searchParams.get('after') ?? 0)), latest: archive.latestId() };
    if (url.pathname === '/apply') { policy = effectivePolicy({ origin, ingressIPs: policy.ingressIPs }, options.body.settings, { development: true }); return { ...applied(), hash: snapshotHash(options.body), policyHash: policyHash(policy) }; }
    if (url.pathname === '/probe') return { reachable: true, message: 'Simulated backend connection succeeded' };
    if (url.pathname === '/sites/inspect') return { files: [], exposed: [], count: 0 };
    return { ok: true };
  },
});
let cookie;
const issue = () => app.auth.issue({}, { getHeader: () => [], setHeader: (_key, value) => { cookie = value[0].split(';')[0]; } });
issue();
app.server.prependListener('request', (req) => {
  if (!app.auth.session({ headers: { cookie } })) issue();
  req.headers.cookie = cookie;
});
const feed = () => {
  for (let i = 0; i < 8; i++) {
    const route = i % 4 ? routes[(i - 1) % routes.length] : null;
    monitor.ingest(JSON.stringify({ protocol: route?.kind === 'udp' ? 'udp' : 'http', service: route?.id ?? 'catch-all',
      address: '203.0.113.44', status: route ? '200' : '404', bytes: '1200', signal: route ? 'none' : 'probe',
      ...(route?.kind === 'udp' ? {} : { url: `https://${route?.hostname ?? 'unknown.example.net'}${route ? '/dashboard?view=traffic' : '/.env?scan=1'}`, method: 'GET' }) }));
  }
};
feed();
const timer = setInterval(feed, 5000);
app.server.listen(port, '127.0.0.1', () => console.log(`LOCAL PREVIEW: ${origin}/logs — synthetic traffic; configure a real Discord bot and DM recipient in Settings.`));
app.server.on('close', () => { clearInterval(timer); archive.close(); store.close(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { app.server.closeAllConnections(); app.server.close(); });
