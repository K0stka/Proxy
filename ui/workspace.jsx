import { Button } from './controls.jsx';
import { ActionIcon, Alert, Paper, NavLink, Menu, Switch, Tooltip } from '@mantine/core';
import React, { useState, useEffect, useRef } from 'react';
import {
  Waypoints,
  Settings as SettingsIcon,
  Plus,
  Server,
  Globe,
  FolderOpen,
  Cable,
  Radio,
  RefreshCw,
  LogOut,
  Trash2,
  Pencil,
  ArrowRight,
  CornerUpRight,
  Activity,
  ShieldCheck,
  ExternalLink,
} from 'lucide-react';
import { api } from './api.js';
import { useToast } from './toasts.jsx';
import { byName } from './order.js';
import {
  freshRoute,
  listener,
  destination,
  destinationLabel,
  portLabel,
  visibleServicePorts,
  serviceProxies,
} from './routes.js';
import { ConfirmDialog } from './dialog.jsx';
import Folders from './folders.jsx';
import Settings from './settings.jsx';
import { useNavigation } from './navigation.js';
import { formatDateTime as when } from './date-time.js';
import { mutate, reload, useRemembered, useResource } from './resource.js';
import { ListSkeleton, LoadError, lazyView } from './status.jsx';
const WizardFallback = () => <main><ListSkeleton label="Loading form" /></main>;
const Monitoring = lazyView(() => import('./monitoring.jsx'));
const Security = lazyView(() => import('./security.jsx'));
const RouteWizard = lazyView(() => import('./wizards.jsx'), () => <WizardFallback />);
const FolderWizard = lazyView(() => import('./folder-wizard.jsx'), () => <WizardFallback />);
const DomainWizard = lazyView(() => import('./domains-wizard.jsx'), () => <WizardFallback />);
const lazyPages = [Monitoring, Security, RouteWizard, FolderWizard, DomainWizard];
const preload = { Logs: Monitoring, Security };
export const loadState = async (signal) => {
  const next = await api('/state', { signal });
  return {
    ...next,
    routes: next.routes.toSorted(byName),
    sites: next.sites.toSorted(byName),
    domains: next.domains.toSorted(byName),
    discovery: {
      ...next.discovery,
      servers: next.discovery.servers.toSorted(byName),
      services: next.discovery.services.toSorted(byName),
    },
  };
};
const loadSites = async (signal) => {
  const next = await api('/sites', { signal });
  return { ...next, folders: next.folders.toSorted(byName) };
};
const icons = {
  http: Globe,
  static: FolderOpen,
  redirect: CornerUpRight,
  tcp: Cable,
  udp: Radio,
};
export default function Workspace({ onLogout, ready = true }) {
  const { page, setPage, wizard, setWizard } = useNavigation();
  const [filter, setFilter] = useRemembered('routes:filter', 'all'),
    [confirmation, setConfirmation] = useState(null),
    // Optimistic route changes, laid over the server state until it confirms them.
    [pending, setPending] = useState({}),
    [working, setWorking] = useState({});
  const report = useToast();
  const content = useRef(null);
  const stateResource = useResource('state', loadState, { events: ['state'] });
  const sites = useResource('sites', loadSites, { events: ['state'], enabled: page === 'Folders' });
  const state = ready ? stateResource.data : undefined;
  const refresh = stateResource.reload;
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((task) => setTimeout(task, 800));
    idle(() => lazyPages.forEach((view) => view.preload()));
  }, []);
  useEffect(() => {
    content.current?.scrollTo({
      top: 0,
      behavior: 'instant',
    });
  }, [page, wizard]);
  // One flag per action, so other rows and buttons stay usable.
  async function perform(key, task) {
    setWorking((old) => ({ ...old, [key]: true }));
    try {
      await task();
    } catch (e) {
      report(e.message, true);
    } finally {
      setWorking(({ [key]: _done, ...rest }) => rest);
    }
  }
  async function change(route, patch, request, apply, message) {
    setPending((old) => ({ ...old, [route.id]: patch }));
    try {
      await request();
      mutate('state', (old) => ({ ...old, routes: apply(old.routes) }));
      report(message);
    } catch (e) {
      report(e.message, true);
    }
    // Success is now in the cache; on failure the cache still has the old row, which rolls it back.
    setPending(({ [route.id]: _done, ...rest }) => rest);
    refresh();
  }
  function action(route, op) {
    const published = op === 'publish';
    return change(route, { published },
      () => api(`/routes/${route.id}/${op}`, { method: 'POST' }),
      (routes) => routes.map((r) => (r.id === route.id ? { ...r, published } : r)),
      published ? 'Proxy enabled' : 'Proxy disabled');
  }
  function remove() {
    const route = confirmation;
    setConfirmation(null);
    return change(route, { deleted: true },
      () => api(`/routes/${route.id}`, { method: 'DELETE' }),
      (routes) => routes.filter((r) => r.id !== route.id),
      'Route deleted');
  }
  function connect(service, port) {
    setWizard({
      kind: 'route',
      initial: {
        ...freshRoute(state),
        name: service.name,
        kind: port.protocol === 'udp' ? 'udp' : 'http',
        targetHost: port.targetHost,
        targetPort: port.hostPort,
        portStart: port.hostPort,
        portEnd: port.hostPort,
        source: {
          server: service.server,
          container: service.name,
          containerId: service.containerId,
          containerPort: port.containerPort,
        },
      },
    });
  }
  async function saved(message) {
    await Promise.all([refresh(), reload('sites')]);
    setWizard(null);
    report(message);
  }
  const shell = (children) => (
    <Shell page={page} setPage={setPage} content={content} onSignOut={() => perform('signout', async () => {
      await api('/auth/logout', { method: 'POST' });
      onLogout();
    })}>
      {children}
    </Shell>
  );
  if (!state)
    return shell(
      <main>
        <div className="page-heading"><h1>{page}</h1></div>
        {stateResource.error
          ? <LoadError title="Could not load the workspace." error={stateResource.error} onRetry={refresh} busy={stateResource.fetching} />
          : <ListSkeleton rows={4} label="Loading workspace" />}
      </main>,
    );
  let flow = null;
  if (wizard?.kind === 'route')
    flow = (
      <RouteWizard
        initial={wizard.initial ?? freshRoute(state)}
        state={state}
        publishOnly={wizard.publishOnly}
        onClose={() => setWizard(null)}
        onSaved={saved}
      />
    );
  if (wizard?.kind === 'folder')
    flow = (
      <FolderWizard
        initial={wizard.initial}
        onClose={() => setWizard(null)}
        onSaved={saved}
      />
    );
  if (wizard?.kind === 'domains')
    flow = (
      <DomainWizard
        initial={wizard.initial ?? state.settings.domains.find((d) => d.name === wizard.domainName)}
        emailConfigured={Boolean(state.settings.certificates.email)}
        onClose={() => setWizard(null)}
        onSaved={saved}
      />
    );
  const edgeReady = state.edge.available === true;
  const routes = state.routes
    .filter((r) => !pending[r.id]?.deleted)
    .map((r) => (pending[r.id] ? { ...r, ...pending[r.id] } : r));
  const changing = Object.keys(pending).length > 0;
  const portServices = state.discovery.services
    .map((service) => ({ ...service, ports: visibleServicePorts(service) }))
    .filter((service) => service.ports.length > 0);
  return shell(
    <>
        {flow ?? (
          <main className={page === 'Settings' ? 'settings-main' : undefined}>
            <div className="page-heading">
              <h1>{page}</h1>
              {page === 'Routes' && routes.length > 0 && (
                <span className="heading-summary">
                  {routes.filter((r) => r.published).length} of {routes.length} enabled
                </span>
              )}
              {page === 'Routes' && (
                <div className="routes-toolbar">
                  <div className="filter-tabs" aria-label="Route filter">
                    {[
                      ['all', 'All'],
                      ['http', 'Services'],
                      ['static', 'Static'],
                      ['redirect', 'Redirects'],
                      ['tcp', 'TCP'],
                      ['udp', 'UDP'],
                    ].map(([value, label]) => (
                      <Button
                        key={value}
                        aria-pressed={filter === value}
                        onClick={() => setFilter(value)}
                      >
                        {label}
                        <small className="tab-count">{routes.filter((r) => value === 'all' || r.kind === value).length}</small>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {page === 'Routes' && (
                <Button
                  className="primary"
                  onClick={() =>
                    setWizard({
                      kind: 'route',
                      initial: freshRoute(state),
                    })
                  }
                >
                  <Plus size={17} />
                  Create route
                </Button>
              )}
              {page === 'Domains' && (
                <Button
                  className="primary"
                  onClick={() =>
                    setWizard({
                      kind: 'domains',
                    })
                  }
                >
                  <Plus size={17} />
                  Add domain
                </Button>
              )}
              {page === 'Folders' && (
                <Button className="primary" onClick={() => setWizard({ kind: 'folder' })}>
                  <Plus size={17} /> Add folder
                </Button>
              )}
              {['Services', 'Folders'].includes(page) && (
                <Button
                  className="secondary"
                  aria-label="Refresh"
                  loading={working.refresh}
                  onClick={() => perform('refresh', async () => {
                    if (page === 'Folders') return sites.reload();
                    await api('/discovery/refresh', { method: 'POST' });
                    await refresh();
                  })}
                >
                  <RefreshCw size={15} />
                  <span>Refresh</span>
                </Button>
              )}
            </div>
            <LoadError title="Showing the last known data." error={stateResource.error} onRetry={refresh} busy={stateResource.fetching} />
            {page === 'Logs' && <Monitoring state={state} view="traffic" />}
            {page === 'Security' && <Security state={state} />}
            {state.edge.error && (
              <Alert className="notice error" role="alert" color="red" variant="light">
                {state.edge.error}
              </Alert>
            )}
            {!edgeReady && !state.edge.error && (
              <Alert className="notice error" role="alert" color="red" variant="light">
                Edge unavailable
              </Alert>
            )}
            {edgeReady && !state.edge.inSync && !changing && (
              <Alert className="notice error" role="alert" color="red" variant="light">
                Configuration out of sync.
                <Button
                  className="secondary small"
                  loading={working.reconcile}
                  onClick={() => perform('reconcile', async () => {
                    await api('/reconcile', { method: 'POST' });
                    await refresh();
                  })}
                >
                  Retry
                </Button>
              </Alert>
            )}
            {page === 'Routes' && (
              <>
                <div className="route-list">
                  {routes
                    .filter((r) => filter === 'all' || r.kind === filter)
                    .map((route) => {
                      const Icon = icons[route.kind];
                      const forwarding = ['tcp', 'udp'].includes(route.kind);
                      return (
                        <Paper
                          className={`route-row ${route.published ? 'proxy-enabled' : 'proxy-disabled'}${pending[route.id] ? ' is-pending' : ''}`}
                          aria-busy={Boolean(pending[route.id])}
                          key={route.id}
                          component="article"
                          withBorder={true}
                        >
                          <div className="service-icon">
                            <Icon size={20} />
                          </div>
                          <Button
                            className="route-info"
                            onClick={() =>
                              setWizard({
                                kind: 'route',
                                initial: route,
                              })
                            }
                          >
                            <strong>{route.name}</strong>
                            <span className="route-endpoints">
                              <span title={listener(route)}>
                                {listener(route, true)}
                              </span>
                              <ArrowRight className="inline-arrow" size={20} aria-label="to" />
                              <span title={destination(route)}>
                                {destinationLabel(route, state.discovery)}
                                {forwarding && <small className="route-protocol"> ({route.kind.toUpperCase()})</small>}
                              </span>
                            </span>
                          </Button>
                          <div className="route-footer">
                            <Switch
                              checked={route.published}
                              disabled={Boolean(pending[route.id]) || !edgeReady}
                              aria-label={`${route.published ? 'Disable' : 'Enable'} ${route.name}`}
                              onChange={() => action(route, route.published ? 'disable' : 'publish')}
                            />
                            <div className="route-actions">
                              {route.published && route.hostname && !forwarding && (
                                <Tooltip label={`Open ${route.hostname}`}>
                                  <ActionIcon variant="subtle" size="lg" component="a" href={`https://${route.hostname}`}
                                    target="_blank" rel="noreferrer" aria-label={`Open ${route.name}`}>
                                    <ExternalLink size={17} />
                                  </ActionIcon>
                                </Tooltip>
                              )}
                              <Tooltip label="Edit proxy">
                                <Button
                                  className="icon-button"
                                  onClick={() =>
                                    setWizard({
                                      kind: 'route',
                                      initial: route,
                                    })
                                  }
                                  aria-label={`Edit ${route.name}`}
                                >
                                  <Pencil size={17} />
                                </Button>
                              </Tooltip>
                              <Tooltip label="Delete proxy">
                                <Button
                                  className="icon-button"
                                  color="red.6"
                                  disabled={Boolean(pending[route.id]) || (route.published && !edgeReady)}
                                  onClick={() => setConfirmation(route)}
                                  aria-label={`Delete ${route.name}`}
                                >
                                  <Trash2 size={17} />
                                </Button>
                              </Tooltip>
                            </div>
                          </div>
                        </Paper>
                      );
                    })}
                  {!routes.some((r) => filter === 'all' || r.kind === filter) && (
                    <div className="empty-state">
                      <Waypoints size={28} />
                      <h2>No routes</h2>
                      <Button
                        className="secondary"
                        onClick={() =>
                          setWizard({
                            kind: 'route',
                            initial: freshRoute(state),
                          })
                        }
                      >
                        <Plus size={15} />
                        Create route
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )}
            {page === 'Services' && (
              <>
                {state.discovery.error && (
                  <Alert className="notice" color="blue" variant="light">
                    {state.discovery.error}
                  </Alert>
                )}
                {state.discovery.stale && (
                  <p className="inventory-status">Discovery out of date</p>
                )}
                {state.discovery.servers.filter((server) => server.error).map((server) => (
                  <Alert key={server.id} className="notice" color="blue" variant="light">
                    {server.name}: {server.error}
                  </Alert>
                ))}
                {state.discovery.servers.filter((host) => portServices.some((service) => service.server === host.id)).map((host) => (
                  <section className="service-host-group" key={host.id} aria-label={host.name}>
                    <h2><Server size={18} />{host.name}<code>{host.address}</code></h2>
                    <div className="service-list">
                      {portServices.filter((service) => service.server === host.id).flatMap((service) => service.ports.map((port) => {
                        const proxies = serviceProxies(state.routes, service, port);
                        const edit = (route) => setWizard({ kind: 'route', initial: route });
                        const button = (
                          <Button
                            className="icon-button"
                            aria-label={`${proxies.length ? 'Edit' : 'Create'} proxy for ${service.name} ${portLabel(port)}`}
                            disabled={!proxies.length && service.state !== 'running'}
                            onClick={proxies.length > 1 ? undefined : () =>
                              proxies.length ? edit(proxies[0]) : connect(service, port)}
                          >
                            {proxies.length ? <Pencil size={17} /> : <Plus size={17} />}
                          </Button>
                        );
                        return (
                          <Paper className="service-row" component="article" withBorder
                            key={`${service.server}:${service.containerId}:${service.name}:${port.hostPort}:${port.containerPort}:${port.protocol}`}>
                            <div className="service-icon"><Server size={20} /></div>
                            <div className="service-name">
                              <strong>{service.name}</strong>
                              {service.state !== 'running' && <span className="status-text">{service.state}</span>}
                            </div>
                            <code className="service-port">{portLabel(port)}</code>
                            <div className="service-actions">
                              {proxies.length > 1 ? (
                                <Menu position="bottom-end" withinPortal>
                                  <Menu.Target>{button}</Menu.Target>
                                  <Menu.Dropdown>
                                    {proxies.map((route) => (
                                      <Menu.Item key={route.id} onClick={() => edit(route)}>
                                        {route.name} · {listener(route)}
                                      </Menu.Item>
                                    ))}
                                  </Menu.Dropdown>
                                </Menu>
                              ) : <Tooltip label={proxies.length ? 'Edit proxy' : 'Create proxy'}>{button}</Tooltip>}
                            </div>
                          </Paper>
                        );
                      }))}
                    </div>
                  </section>
                ))}
                {!portServices.length && !state.discovery.error && (
                  <div className="empty-state">
                    <Server size={28} />
                    <h2>No services with published ports</h2>
                  </div>
                )}
              </>
            )}
            {page === 'Folders' && (
              <div className="folders-layout">
                <Folders
                  resource={sites}
                  onEdit={(initial) =>
                    setWizard({
                      kind: 'folder',
                      initial,
                    })
                  }
                  onSaved={async (message) => {
                    await Promise.all([refresh(), sites.reload()]);
                    report(message);
                  }}
                />
              </div>
            )}
            {page === 'Domains' && !state.domains.length && (
              <div className="empty-state">
                <Globe size={28} />
                <h2>No domains</h2>
              </div>
            )}
            {page === 'Domains' && (
              <div className="domain-list">
                {state.domains.map((d) => (
                  <Paper
                    className="domain-row"
                    key={d.name}
                    component="section"
                    withBorder={true}
                  >
                    <div className="service-icon"><Globe size={20} /></div>
                    <div className="domain-identity">
                      <h2>{d.name}</h2>
                      <code>{d.subdomains ? `${d.name}, *.${d.name}` : d.name}</code>
                      {!d.ready && <span className="status-text">{d.staging ? 'Staging' : 'Pending'}</span>}
                    </div>
                    <div className="domain-facts">
                      <div>
                        <span>Expires</span>
                        <strong>{when(d.expires)}</strong>
                      </div>
                      <div>
                        <span>Last check</span>
                        <strong>{when(d.lastCheck)}</strong>
                      </div>
                    </div>
                    {d.staging && (
                      <p className="hint domain-note">
                        Test certificate. Disable staging in Settings to enable routes.
                      </p>
                    )}
                    {d.error && (
                      <p className="error-text domain-note" role="alert">
                        {d.error}
                      </p>
                    )}
                    <div className="domain-actions">
                      <Button
                        className="icon-button"
                        aria-label={`Edit ${d.name}`}
                        onClick={() =>
                          setWizard({
                            kind: 'domains',
                            initial: {
                              name: d.name,
                              subdomains: d.subdomains,
                            },
                          })
                        }
                      >
                        <Pencil size={17} />
                      </Button>
                      <Button
                        className="icon-button"
                        aria-label={`Check certificate for ${d.name}`}
                        loading={working[`check:${d.name}`]}
                        onClick={() => perform(`check:${d.name}`, async () => {
                          await api('/certificates/retry', { method: 'POST', body: { domain: d.name } });
                          report('Check queued');
                        })}
                      >
                        <RefreshCw size={17} />
                      </Button>
                      <Button
                        className="icon-button"
                        color="red.6"
                        aria-label={`Delete ${d.name}`}
                        onClick={() => setConfirmation({ domain: d.name })}
                      >
                        <Trash2 size={15} />
                      </Button>
                    </div>
                  </Paper>
                ))}
              </div>
            )}
            {page === 'Settings' && (
              <Settings
                state={state}
                refresh={refresh}
                report={report}
                onLogout={onLogout}
              />
            )}
          </main>
        )}
      {confirmation?.domain && (
        <ConfirmDialog title="Delete domain?" subject={confirmation.domain} busy={working.domain}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => perform('domain', async () => {
            await api(`/domains/${encodeURIComponent(confirmation.domain)}`, { method: 'DELETE' });
            await refresh();
            setConfirmation(null);
            report('Domain deleted');
          })} />
      )}
      {confirmation && !confirmation.domain && (
        <ConfirmDialog title="Delete route?" subject={confirmation.name}
          onCancel={() => setConfirmation(null)} onConfirm={remove} />
      )}
    </>,
  );
}
function Shell({ page, setPage, content, onSignOut, children }) {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <Waypoints />
          </span>
          Proxy
        </div>
        <nav aria-label="Main navigation">
          {[
            ['Routes', Waypoints],
            ['Services', Server],
            ['Folders', FolderOpen],
            ['Domains', Globe],
            ['Logs', Activity],
            ['Security', ShieldCheck],
            ['Settings', SettingsIcon],
          ].map(([name, Icon]) => (
            <NavLink
              component="button"
              type="button"
              key={name}
              className={name === 'Settings' ? 'desktop-settings' : name === 'Security' ? 'security-nav' : undefined}
              label={name}
              leftSection={<Icon size={18} />}
              active={page === name}
              aria-current={page === name ? 'page' : undefined}
              onPointerEnter={() => preload[name]?.preload()}
              onFocus={() => preload[name]?.preload()}
              onClick={() => setPage(name)}
            />
          ))}
        </nav>
        <div className="sidebar-bottom">
          <Button className="text-button phone-settings" aria-label="Settings"
            aria-current={page === 'Settings' ? 'page' : undefined} onClick={() => setPage('Settings')}>
            <SettingsIcon size={18} />
          </Button>
          <Button className="text-button" aria-label="Sign out" onClick={onSignOut}>
            <LogOut size={14} />
            <span>Sign out</span>
          </Button>
        </div>
      </aside>
      <div className="workspace" ref={content}>
        {children}
      </div>
    </div>
  );
}
