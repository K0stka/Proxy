import { samePorts } from '../shared/ports.js';
import http from 'node:http';
import { gzip, brotliCompress, constants as zlib } from 'node:zlib';
import { promisify } from 'node:util';
import { readFile, mkdir, writeFile, rename, statfs } from 'node:fs/promises';
import { join, resolve, extname, sep } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { Auth } from './auth.js';
import { clientSource } from './client-source.js';
import { auditEvent } from './audit.js';
import { Monitor } from '../shared/monitor.js';
import { LogStore, logQuery } from '../shared/log-store.js';
import { DiscordAlerts } from './discord.js';
import { logView, logPage, logCursor, logParameters, filteredLogQuery } from './logs.js';
import { forwardHandoff, activeController } from './handoff.js';
import { Discovery } from './komodo.js';
import {
  Problem,
  parse,
  routeSchema,
  validateSnapshot,
  snapshotHash,
  staticSiteSchema,
  siteDirectory,
  settingsSchema,
  settingsFromPolicy,
  effectivePolicy,
  policyHash,
  domainSchema,
  routeFields,
  redirectURL,
  safeTarget,
  safeAddress,
} from '../shared/model.js';
import { bodyJSON, unixRequest } from '../shared/http.js';

const gzipAsync = promisify(gzip), brotliAsync = promisify(brotliCompress);
const compressible = new Set(['.js', '.css', '.svg', '.json', '.webmanifest']);

function accepts(req, coding) {
  return String(req.headers['accept-encoding'] ?? '').split(',').some((item) => {
    const [name, ...params] = item.split(';').map((part) => part.trim().toLowerCase());
    return name === coding && !params.some((param) => /^q=0(\.0*)?$/.test(param));
  });
}

// Same response shape as the shared helper, gzipped when large enough to benefit.
function json(res, value, status = 200) {
  const body = JSON.stringify(value);
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  const send = (bytes) => { res.writeHead(status, headers); res.end(bytes); };
  if (body.length < 1400) { send(body); return; }
  headers.vary = 'Accept-Encoding';
  if (!accepts(res.req, 'gzip')) { send(body); return; }
  gzip(body, (error, compressed) => {
    if (!error) headers['content-encoding'] = 'gzip';
    send(error ? body : compressed);
  });
}

export function createApp({
  policy,
  store,
  certificatePolicyStore,
  stateDir,
  logPath = join(stateDir, 'logs.db'),
  bootstrapToken,
  edgeSocket,
  certStatusDir,
  certRequestDir,
  development = false,
  discovery = new Discovery({
    localAddresses: async () => (await edgeRequest(edgeSocket, '/network')).addresses,
  }),
  edgeRequest = unixRequest,
  filesRequest = unixRequest,
  filesSocket = '/files-ipc/files.sock',
  distDir = resolve('dist'),
  auditLog = (record) => console.info(JSON.stringify(record)),
  notificationRequest = fetch,
  eventTiming = { heartbeat: 20000, retry: 1000, maxRetry: 30000 },
  statusTiming = { fresh: 3000, stale: 30000 },
  errorLog = (message) => console.error(message),
}) {
  const deployment = { origin: policy.origin, ingressIPs: policy.ingressIPs };
  const eventClients = new Set();
  const publishUpdate = (type) => { for (const client of eventClients) client.write(`event: ${type}\ndata: {}\n\n`); };
  discovery.onUpdate = () => publishUpdate('state');
  if (!store.get('settings')) store.set('settings', settingsFromPolicy(policy));
  const auth = new Auth(store, { origin: policy.origin, bootstrapToken, development });
  const publicAuth = new Map();
  const archive = new LogStore(logPath);
  const monitoring = new Monitor({ archive });
  let queue = Promise.resolve();
  const serial = (fn) => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };
  const edge = (path, options) => edgeRequest(edgeSocket, path, options);
  const discord = new DiscordAlerts({ store, archive, edge, routes: () => store.snapshot().routes, origin: policy.origin, request: notificationRequest,
    certificates: () => certStatus(), failureMode: () => policy.security?.failure,
    disk: async () => { const fs = await statfs(stateDir); return fs.bavail * fs.bsize; } });
  const notificationTimer = setInterval(() => activeController().then(async (active) => {
    if (!active) return;
    await discord.checkEdge();
    const before = JSON.stringify(discord.status());
    await discord.tick();
    if (JSON.stringify(discord.status()) !== before) publishUpdate('notifications');
  }).catch(() => {}), 10000);
  notificationTimer.unref();
  function setChecked(id, check) {
    const others = store.get('unchecked', []).filter((other) => other !== id);
    store.set('unchecked', check ? others : [...others, id]);
  }
  function configuredFolders() {
    const snapshot = store.snapshot();
    const folders = new Map(snapshot.sites.map((site) => [site.directory, site]));
    for (const site of snapshot.routes.map((route) => route.staticSite))
      if (site && !folders.has(site.directory)) folders.set(site.directory, site);
    return [...folders.values()];
  }
  function domainPolicy(input, previous) {
    if (previous && !policy.domains.some((d) => d.name === previous))
      throw new Problem(404, 'Domain not found');
    const domains = [...policy.domains.filter((d) => d.name !== previous), ...(input ? [input] : [])];
    const nextPolicy = effectivePolicy(deployment, { ...settingsFromPolicy(policy), domains }, { development });
    validateSnapshot(nextPolicy, store.snapshot());
    return nextPolicy;
  }
  function folderSnapshot(spec, previous) {
    const old = store.snapshot();
    if (previous !== spec.directory && old.sites.some((site) => site.directory === spec.directory))
      throw new Problem(409, 'That folder is already configured');
    const update = (site) => site?.directory === previous ? spec : site;
    return validateSnapshot(policy, {
      ...old,
      routes: old.routes.map((route) => ({ ...route, staticSite: update(route.staticSite) })),
      sites: [...old.sites.filter((site) => site.directory !== previous), spec],
    });
  }
  // Edge status is cached so /api/state does not wait on a slow or busy edge.
  // Anything that changes the edge drops it; inSync is always computed per request.
  let statusCache = null, statusPending = null, statusGeneration = 0;
  const invalidateStatus = () => { statusGeneration++; statusCache = statusPending = null; };
  function refreshStatus() {
    if (statusPending) return statusPending;
    const generation = statusGeneration;
    const pending = (async () => {
      let value;
      try { value = await edge('/status', { timeout: 1500 }); }
      catch { value = { available: false }; }
      if (generation === statusGeneration) {
        const summary = (status) => JSON.stringify([status.available, status.hash, status.policyHash, status.error, status.readyDomains,
          status.health?.backends, status.health?.logError, status.health?.crowdsec?.available]);
        const changed = statusCache && summary(statusCache.value) !== summary(value);
        statusCache = { value, time: Date.now() };
        if (changed) publishUpdate('state');
      }
      return value;
    })().finally(() => { if (statusPending === pending) statusPending = null; });
    return statusPending = pending;
  }
  async function edgeState() {
    const cached = statusCache, age = cached ? Date.now() - cached.time : Infinity;
    if (age >= statusTiming.stale) return refreshStatus();
    if (age >= statusTiming.fresh) refreshStatus();
    return cached.value;
  }
  async function apply(next, nextPolicy = policy, expected) {
    try { return await applyChange(next, nextPolicy, expected); }
    finally { invalidateStatus(); }
  }
  async function applyChange(next, nextPolicy, expected) {
    next = validateSnapshot(nextPolicy, next);
    const old = store.snapshot(),
      oldPolicy = policy;
    let result;
    try {
      result = await edge('/apply', {
        method: 'POST',
        body: { ...next, settings: settingsFromPolicy(nextPolicy),
          expectedHash: expected?.hash ?? snapshotHash(old),
          expectedPolicyHash: expected?.policyHash ?? policyHash(oldPolicy) },
        timeout: 35000,
      });
    } catch (error) {
      // A lost reply can follow a successful reload; reconcile by content, not a signal.
      if (error.status === 503) {
        try {
          const status = await edge('/status', { timeout: 1500 });
          if (
            status.available &&
            status.hash === snapshotHash(next) &&
            status.policyHash === policyHash(nextPolicy)
          )
            result = status;
        } catch {}
      }
      if (!result) {
        throw error;
      }
    }
    try {
      store.transaction(() => {
        store.set('snapshot', next);
        store.set('applied', result);
        store.set('settings', settingsFromPolicy(nextPolicy));
        certificatePolicyStore?.set('policy', {
          domains: nextPolicy.domains,
          certificates: nextPolicy.certificates,
        });
      });
    } catch {
      try {
        certificatePolicyStore?.set('policy', {
          domains: oldPolicy.domains,
          certificates: oldPolicy.certificates,
        });
        await edge('/apply', {
          method: 'POST',
          body: { ...old, settings: settingsFromPolicy(oldPolicy),
            expectedHash: snapshotHash(next), expectedPolicyHash: policyHash(nextPolicy) },
          timeout: 35000,
        });
      } catch {
        throw new Problem(
          503,
          'State persistence and edge rollback failed. Check the edge before making changes.',
        );
      }
      throw new Problem(503, 'Could not persist change; previous configuration restored');
    }
    policy = nextPolicy;
    return result;
  }
  async function certStatus() {
    return Promise.all(
      policy.domains.map(async (d) => {
        let status = {};
        try {
          status = JSON.parse(await readFile(join(certStatusDir, `${d.name}.json`), 'utf8'));
        } catch {}
        return {
          name: d.name,
          subdomains: d.subdomains,
          staging: policy.certificates.staging,
          ready:
            Boolean(status.ready) &&
            status.staging === policy.certificates.staging &&
            (status.subdomains ?? true) === d.subdomains &&
            Date.parse(status.expires) > Date.now(),
          expires: status.expires ?? null,
          lastCheck: status.lastCheck ?? null,
          error: status.error ?? null,
          fingerprint: status.fingerprint ?? null,
        };
      }),
    );
  }
  const compressedAssets = new Map();
  function compressedAsset(path, bytes, coding) {
    const key = `${coding}:${path}`;
    if (!compressedAssets.has(key)) {
      const result = coding === 'br'
        ? brotliAsync(bytes, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length } })
        : gzipAsync(bytes, { level: 9 });
      compressedAssets.set(key, result);
      result.catch(() => compressedAssets.delete(key));
    }
    return compressedAssets.get(key);
  }
  // Keeps the browser stream open while the edge stream is refused or restarting.
  function relayEvents(res) {
    let upstream, timer, delay = eventTiming.retry, connected = false, interrupted = false;
    const heartbeat = setInterval(() => { if (!connected) res.write(': keep-alive\n\n'); }, eventTiming.heartbeat);
    const connect = () => {
      upstream = http.request({ socketPath: edgeSocket, path: '/events' }, (stream) => {
        stream.on('error', () => {});
        if (stream.statusCode !== 200) { upstream.destroy(); return; }
        connected = true; delay = eventTiming.retry;
        stream.pipe(res, { end: false });
        if (interrupted) {
          // Events may have been missed while disconnected.
          interrupted = false; invalidateStatus();
          res.write('event: state\ndata: {}\n\n');
        }
      });
      upstream.on('error', () => {});
      upstream.on('close', () => {
        if (res.destroyed) return;
        // Terminate any partially relayed event before writing anything else.
        if (connected) { res.write('\n\n'); invalidateStatus(); }
        connected = false; interrupted = true;
        timer = setTimeout(connect, delay);
        delay = Math.min(delay * 2, eventTiming.maxRetry);
      });
      upstream.end();
    };
    res.on('close', () => {
      clearInterval(heartbeat); clearTimeout(timer);
      eventClients.delete(res); upstream.destroy();
    });
    connect();
  }
  const server = http.createServer({ maxHeaderSize: 16384 }, async (req, res) => {
    const styleNonce = randomBytes(18).toString('base64');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader(
      'content-security-policy',
      `default-src 'self'; script-src 'self'; style-src 'self' 'nonce-${styleNonce}'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
    );
    if (!development) res.setHeader('strict-transport-security', 'max-age=31536000');
    try {
      if (await forwardHandoff(req, res)) return;
      if (process.env.PROXY_CONTROL_GENERATION)
        policy = effectivePolicy(deployment, store.get('settings'), { development });
      if (req.url === '/healthz' && req.method === 'GET') {
        json(res, { ok: true });
        return;
      }
      const origin = req.headers.host === new URL(policy.origin).host ? policy.origin
        : policy.adminHostname && req.headers.host === policy.adminHostname ? `https://${policy.adminHostname}` : null;
      if (!origin)
        throw new Problem(403, 'Unrecognized management host');
      let requestAuth = auth;
      if (origin !== policy.origin) {
        if (!publicAuth.has(origin)) publicAuth.set(origin, new Auth(store, {
          origin, bootstrapToken, development, legacyRPID: new URL(policy.origin).hostname,
        }));
        requestAuth = publicAuth.get(origin);
      }
      const url = new URL(req.url, origin),
        path = url.pathname;
      // NGINX picks its rate limit and WAF rules from its own reading of the path, so
      // accept only API paths that both of them read the same way.
      if (path.startsWith('/api/') && path !== req.url.split('?')[0])
        throw new Problem(400, 'Unsupported API path');
      const event = auditEvent(path, req.method);
      if (event) res.once('finish', () => {
        try {
          const record = { type: 'audit', time: new Date().toISOString(), event,
            method: req.method, origin, status: res.statusCode, source: clientSource(req),
            url: `${origin}${req.url}` };
          monitoring.audit(record);
          publishUpdate('logs');
          publishUpdate('state');
          if (event === 'admin.security.changed') publishUpdate('security');
          if (event === 'admin.notifications.changed') publishUpdate('notifications');
          auditLog(record);
        } catch { console.error('Audit log unavailable'); }
      });
      if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method))
        throw new Problem(405, 'Method not allowed');
      const mutation = req.method !== 'GET';
      if (mutation && req.headers.origin !== origin)
        throw new Problem(403, 'Unrecognized request origin');
      if (path.startsWith('/api/auth/')) {
        json(res, await requestAuth.handle(path, req, res, mutation ? await bodyJSON(req) : {}));
        return;
      }
      if (path.startsWith('/api/')) {
        requestAuth.require(req, mutation);
        if (path === '/api/events' && req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
          res.write(': connected\n\n'); eventClients.add(res);
          relayEvents(res); return;
        }
        if (path === '/api/security' && req.method === 'GET') {
          // Reuse log period validation, including the 32-day ceiling.
          logQuery(url.searchParams);
          json(res, await edge('/security' + url.search)); return;
        }
        if (path === '/api/security/policy' && req.method === 'PUT') {
          const security = parse(settingsSchema, { ...settingsFromPolicy(policy), security: await bodyJSON(req) }).security;
          json(res, await serial(async () => {
            const previous = policy.security;
            await edge('/security/configure', { method: 'POST', body: security, timeout: 35000 });
            try {
              const next = effectivePolicy(deployment, { ...settingsFromPolicy(policy), security }, { development });
              await apply(store.snapshot(), next);
            } catch (e) {
              await edge('/security/configure', { method: 'POST', body: previous, timeout: 35000 }).catch(() => {});
              throw e;
            }
            return { ok: true };
          })); return;
        }
        if (['/api/security/release', '/api/security/update'].includes(path) && req.method === 'POST') {
          const input = await bodyJSON(req);
          json(res, await serial(() => edge(path.slice(4), { method: 'POST', body: input }))); return;
        }
        if (path === '/api/logs/view' && req.method === 'GET') {
          json(res, await logView(archive, edge, url.searchParams, policy.logFilters)); return;
        }
        if (path === '/api/logs/download' && req.method === 'GET') {
          const query = filteredLogQuery(url.searchParams, policy.logFilters);
          let cursor = {}, page = await logPage(archive, edge, query, cursor, { strict: true });
          res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store',
            'content-disposition': `attachment; filename="proxy-logs-${(query.from ?? new Date().toISOString()).slice(0, 10)}.ndjson"` });
          while (!res.destroyed) {
            for (const event of page.events) {
              if (res.destroyed) return;
              if (!res.write(JSON.stringify(event) + '\n')) await new Promise((resolve) => {
                const finish = () => { res.off('drain', finish); res.off('close', finish); resolve(); };
                res.once('drain', finish); res.once('close', finish);
              });
            }
            if (!page.next) break;
            cursor = logCursor(page.next);
            page = await logPage(archive, edge, query, cursor, { strict: true });
          }
          res.end(); return;
        }
        if (path === '/api/logs' && req.method === 'GET') {
          const query = logQuery(url.searchParams), component = url.searchParams.get('component') ?? 'edge';
          if (!['edge', 'control'].includes(component)) throw new Problem(400, 'Invalid log component');
          json(res, component === 'control' ? archive.history(query) : await edge(`/logs?${logParameters(query)}`, { timeout: 15000 }));
          return;
        }
        if (path === '/api/notifications/discord' && req.method === 'GET') {
          json(res, discord.status()); return;
        }
        if (path === '/api/notifications/discord' && req.method === 'PUT') {
          const input = await bodyJSON(req);
          json(res, await serial(() => discord.save(input))); return;
        }
        if (path === '/api/notifications/discord' && req.method === 'DELETE') {
          await bodyJSON(req); json(res, await serial(() => discord.remove())); return;
        }
        if (path === '/api/notifications/discord/test' && req.method === 'POST') {
          await bodyJSON(req); json(res, await serial(() => discord.test())); return;
        }
        if (path === '/api/monitoring' && req.method === 'GET') {
          let traffic = null;
          try { traffic = await edge('/monitoring', { timeout: 1500 }); } catch {}
          json(res, { traffic, audit: monitoring.snapshot(), notifications: discord.status() });
          return;
        }
        if (path === '/api/state' && req.method === 'GET') {
          const edgeStatus = { ...await edgeState() };
          edgeStatus.inSync =
            edgeStatus.available === true &&
            edgeStatus.hash === snapshotHash(store.snapshot()) &&
            edgeStatus.policyHash === policyHash(policy);
          json(res, {
            ...store.snapshot(),
            settings: settingsFromPolicy(policy),
            // Routes whose backend the owner does not want checked; kept outside the route schema.
            unchecked: store.get('unchecked', []),

            discovery: discovery.status(),
            domains: await certStatus(),
            edge: edgeStatus,
            policy: {
              origin: policy.origin,
              ingressIPs: policy.ingressIPs,
            },
            development,
          });
          return;
        }
        if (path === '/api/settings' && req.method === 'PUT') {
          const settings = parse(settingsSchema, await bodyJSON(req));
          json(
            res,
            await serial(async () => {
              const nextPolicy = effectivePolicy(deployment, settings, { development });
              await apply(store.snapshot(), nextPolicy);
              return settingsFromPolicy(policy);
            }),
          );
          return;
        }
        if (path === '/api/preferences' && req.method === 'PUT') {
          const raw = await bodyJSON(req);
          const parsed = parse(settingsSchema.omit({ domains: true }).partial(), raw);
          // Partial Zod objects still apply defaults; update only explicitly submitted fields.
          const input = Object.fromEntries(Object.keys(raw).map((key) => [key, parsed[key]]));
          json(res, await serial(async () => {
            await apply(store.snapshot(), effectivePolicy(deployment, {
              ...settingsFromPolicy(policy), ...input,
            }, { development }));
            return settingsFromPolicy(policy);
          }));
          return;
        }
        if (path === '/api/validate' && req.method === 'POST') {
          const input = await bodyJSON(req), value = input?.value;
          if (input?.kind === 'domain') domainPolicy(parse(domainSchema, value), input.previous);
          else if (input?.kind === 'folder') {
            const spec = parse(staticSiteSchema, value);
            const previous = input.previousDirectory === undefined ? spec.directory : parse(siteDirectory, input.previousDirectory);
            const next = folderSnapshot(spec, previous);
            await edge('/sites/inspect', { method: 'POST', body: spec });
          } else if (input?.kind === 'route' && [0, 1, 2].includes(input.step)) {
            const base = parse(routeFields.pick({ name: true, kind: true }).strip(), value);
            if (input.step === 1) {
              if (base.kind === 'static') {
                const spec = parse(staticSiteSchema, value.staticSite);
                await edge('/sites/inspect', { method: 'POST', body: spec });
              } else if (base.kind === 'redirect') {
                parse(redirectURL, value.redirectURL);
              } else {
                const endpoint = parse(routeFields.pick({ targetHost: true, targetPort: true, upstreamTLS: true, upstreamServerName: true, source: true }).strip(), value);
                if (samePorts(value) ? !safeAddress(endpoint.targetHost) : !safeTarget(endpoint.targetHost, endpoint.targetPort))
                  throw new Problem(400, 'Choose a safe destination IP and host port');
                if (endpoint.upstreamTLS && !endpoint.upstreamServerName)
                  throw new Problem(400, 'HTTPS backend requires its certificate hostname');
              }
            } else if (input.step === 2) {
              const route = parse(routeSchema, { ...value, id: value.id ?? randomUUID(), published: true });
              const old = store.snapshot();
              validateSnapshot(policy, { ...old, routes: [...old.routes.filter((r) => r.id !== route.id), route] });
            }
          } else throw new Problem(400, 'Unknown validation step');
          json(res, { ok: true });
          return;
        }
        const domainMatch = path.match(/^\/api\/domains(?:\/([^/]+))?$/);
        if (domainMatch && ['POST', 'PUT', 'DELETE'].includes(req.method)) {
          const previous = domainMatch[1] ? decodeURIComponent(domainMatch[1]) : null;
          const input = req.method === 'DELETE' ? null : parse(domainSchema, await bodyJSON(req));
          if (req.method === 'DELETE') await bodyJSON(req);
          if ((req.method === 'POST') !== !previous) throw new Problem(405, 'Method not allowed');
          json(res, await serial(async () => {
            await apply(store.snapshot(), domainPolicy(input, previous));
            return input ?? { ok: true };
          }));
          return;
        }
        if (path === '/api/discovery/refresh' && req.method === 'POST') {
          await bodyJSON(req);
          await discovery.refresh();
          json(res, discovery.status());
          return;
        }
        if (path === '/api/sites' && req.method === 'GET') {
          const folders = configuredFolders();
          let repositories = [], gitAvailable = false;
          try {
            repositories = await filesRequest(filesSocket, '/repositories', { method: 'POST', body: { directories: folders.map((folder) => folder.directory) }, timeout: 3000, service: 'Files updater' });
            gitAvailable = true;
          } catch {}
          json(res, { folders, repositories, gitAvailable });
          return;
        }
        if (path === '/api/sites/pull' && req.method === 'POST') {
          const directory = parse(siteDirectory, (await bodyJSON(req)).directory);
          const result = await serial(async () => {
            if (!configuredFolders().some((folder) => folder.directory === directory))
              throw new Problem(404, 'Folder not configured');
            const result = await filesRequest(filesSocket, '/pull', { method: 'POST', body: { directory }, timeout: 130000, service: 'Files updater' });
            try { await apply(store.snapshot()); }
            catch { throw new Problem(502, 'Git pull completed, but proxy file synchronization failed. Reapply the configuration before retrying.'); }
            return result;
          });
          json(res, result);
          return;
        }
        if (path === '/api/sites/config' && req.method === 'PUT') {
          const { previousDirectory, ...raw } = (await bodyJSON(req)) ?? {},
            spec = parse(staticSiteSchema, raw);
          const previous =
            previousDirectory === undefined
              ? spec.directory
              : parse(siteDirectory, previousDirectory);
          const result = await serial(async () => {
            await edge('/sites/inspect', { method: 'POST', body: spec });
            const old = store.snapshot();
            const next = folderSnapshot(spec, previous);
            if (snapshotHash(next) !== snapshotHash(old)) await apply(next);
            else store.set('snapshot', next);
            return spec;
          });
          json(res, result);
          return;
        }
        if (path === '/api/sites/config' && req.method === 'DELETE') {
          const directory = parse(siteDirectory, (await bodyJSON(req))?.directory);
          await serial(() => {
            const old = store.snapshot();
            if (old.routes.some((route) => route.staticSite?.directory === directory))
              throw new Problem(409, 'Folder is still used by a route');
            if (!old.sites.some((site) => site.directory === directory))
              throw new Problem(404, 'Folder not found');
            store.set('snapshot', {
              ...old,
              sites: old.sites.filter((site) => site.directory !== directory),
            });
          });
          json(res, { ok: true });
          return;
        }
        if (path === '/api/sites/inspect' && req.method === 'POST') {
          const spec = parse(staticSiteSchema, await bodyJSON(req));
          json(res, await edge('/sites/inspect', { method: 'POST', body: spec }));
          return;
        }
        if (path === '/api/routes' && req.method === 'POST') {
          const input = await bodyJSON(req);
          const route = parse(routeSchema, { ...input, id: randomUUID(), published: false });
          await serial(() => {
            const next = validateSnapshot(policy, {
              ...store.snapshot(),
              routes: [...store.snapshot().routes, route],
            });
            store.transaction(() => {
              store.set('snapshot', next);
            });
          });
          json(res, route);
          return;
        }
        const match = path.match(
          /^\/api\/routes\/([0-9a-f-]{36})(?:\/(publish|disable|probe|sync|check))?$/,
        );
        if (match) {
          const [, id, operation] = match,
            input = mutation ? await bodyJSON(req) : {};
          const result = await serial(async () => {
            const snapshot = store.snapshot(),
              route = snapshot.routes.find((r) => r.id === id);
            if (!route) throw new Problem(404, 'Route not found');
            if (operation === 'probe' && req.method === 'POST') {
              if (route.kind === 'static')
                return edge('/sites/inspect', { method: 'POST', body: route.staticSite });
              if (route.kind === 'redirect')
                return { reachable: null, message: 'Redirects do not use an upstream connection' };
              if (route.kind === 'udp')
                return { reachable: null, message: 'UDP needs a protocol-specific external check' };
              return edge('/probe', {
                method: 'POST',
                body: { host: route.targetHost, port: route.targetPort },
                timeout: 5000,
              });
            }
            if (operation === 'check' && req.method === 'PUT') {
              if (typeof input.check !== 'boolean') throw new Problem(400, 'Choose whether to check this route');
              setChecked(id, input.check);
              if (!input.check) discord.forget(id);
              return { ok: true };
            }
            if (operation === 'sync' && req.method === 'POST') {
              if (route.kind !== 'static' || !route.published)
                throw new Problem(400, 'Publish a static site before syncing');
              return apply(snapshot);
            }
            if ((operation === 'publish' || operation === 'disable') && req.method === 'POST') {
              const next = {
                ...snapshot,
                routes: snapshot.routes.map((r) =>
                  r.id === id ? { ...r, published: operation === 'publish' } : r,
                ),
              };
              return apply(next);
            }
            if (!operation && req.method === 'PUT') {
              const replacement = parse(routeSchema, { ...input, id, published: route.published });
              const next = validateSnapshot(policy, {
                ...snapshot,
                routes: snapshot.routes.map((r) => (r.id === id ? replacement : r)),
              });
              if (route.published) {
                await apply(next);
                return replacement;
              }
              store.transaction(() => {
                store.set('snapshot', next);
              });
              return replacement;
            }
            if (!operation && req.method === 'DELETE') {
              const next = {
                ...snapshot,
                routes: snapshot.routes.filter((r) => r.id !== id),
              };
              if (route.published) await apply(next);
              else store.transaction(() => {
                store.set('snapshot', next);
              });
              setChecked(id, true);
              return { ok: true };
            }
            throw new Problem(405, 'Method not allowed');
          });
          json(res, result);
          return;
        }
        if (path === '/api/reconcile' && req.method === 'POST') {
          await bodyJSON(req);
          json(res, await serial(async () => {
            // Drift means the edge no longer matches the saved hashes; expect what is live.
            let live;
            try { live = await edge('/status', { timeout: 5000 }); } catch {}
            return apply(store.snapshot(), policy, live);
          }));
          return;
        }
        if (path === '/api/certificates/retry' && req.method === 'POST') {
          const input = await bodyJSON(req),
            domain = policy.domains.find((d) => d.name === input.domain);
          if (!domain) throw new Problem(400, 'Domain is not configured');
          await mkdir(certRequestDir, { recursive: true });
          const file = join(certRequestDir, `${domain.name}.json`),
            temp = `${file}.${randomUUID()}.tmp`;
          await writeFile(temp, JSON.stringify({ requested: new Date().toISOString() }), {
            mode: 0o660,
          });
          await rename(temp, file);
          json(res, { ok: true });
          return;
        }
        throw new Problem(404, 'Not found');
      }
      if (req.method !== 'GET') throw new Problem(405, 'Method not allowed');
      const decoded = decodeURIComponent(path);
      if (decoded.includes('\0') || decoded.includes('\\')) throw new Problem(400, 'Invalid path');
      const file = resolve(distDir, `.${decoded}`);
      if (file !== distDir && !file.startsWith(`${distDir}${sep}`))
        throw new Problem(403, 'Invalid path');
      const isAsset = decoded.startsWith('/assets/'),
        isAppFile = ['/favicon.svg', '/manifest.webmanifest', '/icons/proxy-180.png',
          '/icons/proxy-192.png', '/icons/proxy-512.png', '/icons/proxy-maskable-512.png'].includes(decoded),
        isDocument = !isAsset && !isAppFile,
        destination = isDocument ? join(distDir, 'index.html') : file;
      let bytes;
      try {
        bytes = await readFile(destination);
        if (isDocument) bytes = Buffer.from(bytes.toString('utf8').replaceAll('__PROXY_STYLE_NONCE__', styleNonce));
      } catch {
        // A tab left open across an upgrade requests assets that no longer exist.
        throw new Problem(404, isDocument ? 'Build the interface with npm run build first' : 'Not found');
      }
      const headers = {};
      if (isAsset && compressible.has(extname(destination))) {
        headers.vary = 'Accept-Encoding';
        const coding = ['br', 'gzip'].find((value) => accepts(req, value));
        if (coding) {
          bytes = await compressedAsset(destination, bytes, coding);
          headers['content-encoding'] = coding;
        }
      }
      res.writeHead(200, {
        ...headers,
        'content-type':
          {
            '.js': 'text/javascript',
            '.css': 'text/css',
            '.svg': 'image/svg+xml',
            '.png': 'image/png',
            '.webmanifest': 'application/manifest+json',
            '.html': 'text/html; charset=utf-8',
          }[extname(destination)] ?? 'application/octet-stream',
        'cache-control': isAsset ? 'public, max-age=31536000, immutable' : 'no-store',
      });
      res.end(bytes);
    } catch (e) {
      // Messages can carry request data or secrets, so log only the type, code and stack frames.
      if (!(e instanceof Problem)) errorLog([
        `Request failed: ${req.method} ${req.url.split('?')[0]} ${e?.name ?? 'Error'}${e?.code ? ` ${e.code}` : ''}`,
        ...String(e?.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line)),
      ].join('\n'));
      if (!res.headersSent)
        json(
          res,
          {
            error:
              e instanceof Problem ? e.message : 'Request failed. Check the service configuration.',
          },
          e instanceof Problem ? e.status : 500,
        );
      else res.destroy();
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.on('close', () => { clearInterval(notificationTimer); archive.close(); });
  return { server, auth, discovery, apply };
}
