import { compareNames } from './order.js';
import { portRanges, formatPorts, samePorts } from '../shared/ports.js';
export const isWebsite = (route) => ['http', 'static', 'redirect'].includes(route.kind);
export const routeSubdomain = (name) =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
    .replace(/-+$/g, '');
export function listener(route, compact = false) {
  if (isWebsite(route))
    return route.hostname + (['static', 'redirect'].includes(route.kind) && route.path !== '/' ? (route.path ?? '') : '');
  const ports = route.ports || formatPorts(portRanges(route));
  return `${route.ingressIP.includes(':') ? `[${route.ingressIP}]` : route.ingressIP}:${compact && ports.length > 20 ? `${ports.slice(0, 20)}…` : ports}`;
}
export const destination = (route) =>
  route.kind === 'redirect' ? route.redirectURL : route.kind === 'static'
    ? `/sites/${route.staticSite?.directory ?? ''}`
    : `${route.targetHost.includes(':') ? `[${route.targetHost}]` : route.targetHost}:${samePorts(route) ? (route.ports || formatPorts(portRanges(route))) : route.targetPort}`;
export const kindName = { http: 'Service', static: 'Static site', redirect: 'Redirect', tcp: 'TCP', udp: 'UDP' };
export const portLabel = (port) =>
  `${port.hostPort ? port.hostPort + ':' : ''}${port.containerPort} (${port.protocol.toUpperCase()})`;
export const visibleServicePorts = (service) =>
  service.ports
    .filter((port) => port.hostPort > 0 && port.usable && !port.restricted)
    .sort(
      (a, b) =>
        a.hostPort - b.hostPort ||
        a.containerPort - b.containerPort ||
        compareNames(a.protocol, b.protocol),
    );
export function serviceProxies(routes, service, port) {
  return routes.filter((route) => {
    if (['static', 'redirect'].includes(route.kind) || (route.kind === 'udp') !== (port.protocol === 'udp'))
      return false;
    if (
      samePorts(route)
        ? !portRanges(route).some(({ start, end }) => port.hostPort >= start && port.hostPort <= end)
        : route.targetPort !== port.hostPort
    )
      return false;
    if (route.source)
      return (
        route.source.server === service.server &&
        (route.source.containerId === service.containerId ||
          route.source.container === service.name) &&
        route.source.containerPort === port.containerPort
      );
    return route.targetHost === port.targetHost;
  });
}
export const machineName = (discovery, address) => discovery.servers.find((server) => server.address === address)?.name;
// Where a route points: the service behind it when known, and the machine and port.
export function destinationLabel(route, discovery) {
  if (['static', 'redirect'].includes(route.kind)) return { name: destination(route) };
  const service = discovery.services.find((service) =>
    visibleServicePorts(service).some((port) => serviceProxies([route], service, port).length),
  );
  const name = service?.name ?? route.source?.container;
  const server = name && discovery.servers.find((server) => server.id === (service?.server ?? route.source?.server));
  const host = (name ? server?.name ?? service?.serverName ?? route.source?.server : machineName(discovery, route.targetHost))
    ?? (route.targetHost.includes(':') ? `[${route.targetHost}]` : route.targetHost);
  const all = samePorts(route) && (route.ports || formatPorts(portRanges(route)));
  const address = `${host}:${all ? (all.length > 20 ? `${all.slice(0, 20)}…` : all) : route.targetPort}`;
  // Without a service, repeating the public ports says nothing more than the machine does.
  return name ? { name, address } : { name: all ? host : address };
}
export function serviceEndpoints(services, kind) {
  const protocol = kind === 'udp' ? 'udp' : 'tcp';
  return services
    .flatMap((service) =>
      visibleServicePorts(service)
        .filter((port) => port.protocol === protocol)
        .map((port) => ({
          key: JSON.stringify([
            service.server,
            service.containerId,
            service.name,
            port.protocol,
            port.hostPort,
            port.containerPort,
          ]),
          service,
          port,
          reason:
            service.state !== 'running'
              ? `Container is ${service.state}`
              : !port.usable
                ? port.reason
                : '',
        })),
    )
    .sort(
      (a, b) =>
        compareNames(a.service.serverName, b.service.serverName) ||
        compareNames(a.service.name, b.service.name) ||
        a.port.hostPort - b.port.hostPort,
    );
}
export const blankSite = (directory) => ({
  directory,
  include: [],
  exclude: [
    '**/node_modules/**',
    '**/*.pem',
    '**/*.key',
    '**/*.db',
    '**/*.sqlite*',
    '**/*.map',
    '**/*~',
  ],
});
export function folderRules(state, directory) {
  return (
    state.sites.find((site) => site.directory === directory) ??
    state.routes.find((route) => route.staticSite?.directory === directory)?.staticSite ??
    blankSite(directory)
  );
}
export function freshRoute(state) {
  return {
    name: '',
    kind: 'http',
    path: '/',
    redirectURL: '',
    redirectStatus: 302,
    hostname: '',
    ingressIP: state.policy.ingressIPs[0],
    portStart: 51413,
    portEnd: 51413,
    ports: '',
    targetHost: '',
    targetPort: 80,
    staticSite: null,
    upstreamTLS: false,
    upstreamServerName: '',
    streamTLS: false,
    tlsDomain: '',
    proxyProtocol: false,
    sourceCIDRs: [],
    timeout: 60,
    uploadMB: 100,
    published: false,
    source: null,
  };
}

/** The edge opens a connection to these; other kinds have nothing to probe. */
export const isProbed = (route) => ['http', 'tcp'].includes(route.kind);

const DAY = 86400000;
/** The configured domain that serves this hostname: the longest match wins. */
export const domainFor = (hostname, domains) => domains
  .filter((d) => hostname === d.name || hostname.endsWith(`.${d.name}`))
  .sort((a, b) => b.name.length - a.name.length)[0];
export const routesOnDomain = (routes, domain, domains) => routes.filter((route) =>
  isWebsite(route) ? domainFor(route.hostname, domains)?.name === domain.name
    : route.streamTLS && route.tlsDomain === domain.name);

export const daysLeft = (expires, now = Date.now()) => {
  const time = Date.parse(expires);
  return Number.isFinite(time) ? Math.floor((time - now) / DAY) : null;
};
/** Certificate state of one domain, worst first. Tones: bad, warn, ok. */
export function domainStatus(domain, now = Date.now()) {
  const days = daysLeft(domain.expires, now);
  if (days !== null && days < 0) return { tone: 'bad', label: 'Expired' };
  if (domain.error)
    return domain.ready ? { tone: 'warn', label: 'Renewal failing' } : { tone: 'bad', label: 'Failed' };
  if (domain.staging) return { tone: 'warn', label: 'Staging' };
  if (!domain.ready) return { tone: 'warn', label: 'Pending' };
  // Certificates renew with about a month to spare, so three weeks left means renewal is not happening.
  if (days !== null && days < 21) return { tone: 'warn', label: 'Expiring' };
  return { tone: 'ok', label: 'Valid' };
}

/**
 * What the owner needs to know about one route. `problem` marks the states that need attention;
 * a backend is only called online when the edge actually probed it.
 */
export function routeStatus(route, { edge, domains, unchecked }, now = Date.now()) {
  if (!route.published) return { tone: 'off', label: 'Disabled' };
  if (edge.available !== true) return { tone: 'warn', label: 'Unknown' };
  const checked = !unchecked?.includes(route.id);
  if (checked && edge.health?.backends?.[route.id] === false)
    return { tone: 'bad', label: 'Unreachable', problem: `${destination(route)} is not accepting connections` };
  const name = isWebsite(route) ? domainFor(route.hostname, domains)?.name : route.streamTLS ? route.tlsDomain : null;
  const domain = name && domains.find((d) => d.name === name);
  if (domain) {
    const certificate = domainStatus(domain, now);
    // A valid certificate can still be serving traffic while its domain has something to report.
    if (certificate.tone === 'bad' || !domain.ready) return { tone: 'bad', label: 'No certificate' };
  }
  if (!checked && isProbed(route)) return { tone: 'neutral', label: 'Not checked' };
  return edge.health?.backends?.[route.id] ? { tone: 'ok', label: 'Online' } : { tone: 'ok', label: 'Enabled' };
}

/** Everything that is currently wrong, for the Routes summary. */
export function attention(routes, { edge, domains, unchecked }, now = Date.now()) {
  const items = [];
  for (const route of routes) {
    const status = routeStatus(route, { edge, domains, unchecked }, now);
    if (status.problem) items.push({ key: route.id, tone: status.tone, title: route.name, detail: status.problem, route, unreachable: status.label === 'Unreachable' });
  }
  for (const domain of domains) {
    const status = domainStatus(domain, now);
    if (status.tone === 'ok') continue;
    const days = daysLeft(domain.expires, now);
    items.push({
      key: `domain:${domain.name}`, tone: status.tone, title: domain.name, page: 'Domains',
      detail: status.label === 'Expiring' ? `Certificate expires in ${days} days`
        : status.label === 'Pending' ? 'No certificate yet'
          : status.label === 'Staging' ? 'Using a test certificate'
            : status.label === 'Expired' ? 'Certificate has expired'
              : status.label === 'Failed' ? 'Certificate could not be issued'
                : 'Certificate renewal is failing',
    });
  }
  if (edge.health?.logError) items.push({ key: 'logs', tone: 'bad', title: 'Logs', detail: 'Requests are not being saved', page: 'Logs' });
  if (edge.health?.crowdsec?.enabled !== false && edge.health?.crowdsec?.available === false)
    items.push({ key: 'crowdsec', tone: 'bad', title: 'CrowdSec', detail: 'Protection service is unavailable', page: 'Security' });
  return items.sort((a, b) => Number(b.tone === 'bad') - Number(a.tone === 'bad'));
}
