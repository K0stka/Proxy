import { Button } from './controls.jsx';
import { Alert, NavLink } from '@mantine/core';
import React, { useState, useEffect, useRef } from 'react';
import {
  Waypoints,
  Settings as SettingsIcon,
  Plus,
  Server,
  Globe,
  FolderOpen,
  RefreshCw,
  LogOut,
  Activity,
  ShieldCheck,
} from 'lucide-react';
import { api } from './api.js';
import { useToast } from './toasts.jsx';
import { byName } from './order.js';
import { freshRoute } from './routes.js';
import { PageHeader } from './list.jsx';
import RoutesPage from './routes-page.jsx';
import ServicesPage from './services-page.jsx';
import DomainsPage from './domains-page.jsx';
import { ConfirmDialog } from './dialog.jsx';
import Folders from './folders.jsx';
import Settings from './settings.jsx';
import { useNavigation } from './navigation.js';
import { mutate, reload, useResource } from './resource.js';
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
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const loadSites = async (signal) => {
  const next = await api('/sites', { signal });
  return { ...next, folders: next.folders.toSorted(byName) };
};
export default function Workspace({ onLogout, ready = true }) {
  const { page, setPage, wizard, setWizard } = useNavigation();
  const [confirmation, setConfirmation] = useState(null),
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
  const editRoute = (route) => setWizard({ kind: 'route', initial: route });
  const createRoute = () => setWizard({ kind: 'route', initial: freshRoute(state) });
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
        <PageHeader title={page} />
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
  const creators = {
    Routes: ['Create route', createRoute],
    Domains: ['Add domain', () => setWizard({ kind: 'domains' })],
    Folders: ['Add folder', () => setWizard({ kind: 'folder' })],
  };
  return shell(
    <>
        {flow ?? (
          <main className={page === 'Settings' ? 'settings-main' : undefined}>
            <PageHeader title={page} summary={
              page === 'Domains' && state.domains.length ? count(state.domains.length, 'domain')
                : page === 'Folders' && sites.data?.folders.length ? count(sites.data.folders.length, 'folder')
                  : page === 'Services' && state.discovery.servers.length ? count(state.discovery.servers.length, 'server')
                    : null
            }>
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
              {creators[page] && (
                <Button className="primary" onClick={creators[page][1]}>
                  <Plus size={17} />
                  {creators[page][0]}
                </Button>
              )}
            </PageHeader>
            <LoadError title="Showing the last known data." error={stateResource.error} onRetry={refresh} busy={stateResource.fetching} />
            {page === 'Logs' && <Monitoring state={state} view="traffic" />}
            {page === 'Security' && <Security state={state} />}
            {state.edge.error && (
              <Alert className="notice error" role="alert" color="red" variant="light">
                {state.edge.error}
              </Alert>
            )}
            {!edgeReady && !state.edge.error && page !== 'Routes' && (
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
              <RoutesPage state={state} routes={routes} pending={pending} edgeReady={edgeReady} setPage={setPage}
                onCreate={createRoute} onEdit={editRoute} onDelete={setConfirmation}
                onCheck={(route, check) => perform(`availability:${route.id}`, async () => {
                  await api(`/routes/${route.id}/check`, { method: 'PUT', body: { check } });
                  mutate('state', (old) => ({ ...old, unchecked: [...(old.unchecked ?? []).filter((id) => id !== route.id), ...(check ? [] : [route.id])] }));
                  report(check ? `Checking ${route.name} again` : `${route.name} is no longer checked. Turn it back on from its ⋯ menu.`);
                })}
                onToggle={(route) => action(route, route.published ? 'disable' : 'publish')} />
            )}
            {page === 'Services' && (
              <ServicesPage discovery={state.discovery} routes={routes} onEdit={editRoute} onConnect={connect} />
            )}
            {page === 'Folders' && (
              <Folders
                resource={sites}
                routes={routes}
                onAdd={creators.Folders[1]}
                onEdit={(initial) => setWizard({ kind: 'folder', initial })}
                onEditRoute={editRoute}
                onSaved={async (message) => {
                  await Promise.all([refresh(), sites.reload()]);
                  report(message);
                }}
              />
            )}
            {page === 'Domains' && (
              <DomainsPage domains={state.domains} routes={routes} working={working} onEditRoute={editRoute}
                onAdd={creators.Domains[1]}
                onEdit={(d) => setWizard({ kind: 'domains', initial: { name: d.name, subdomains: d.subdomains } })}
                onDelete={(d) => setConfirmation({ domain: d.name })}
                onCheck={(d) => perform(`check:${d.name}`, async () => {
                  await api('/certificates/retry', { method: 'POST', body: { domain: d.name } });
                  report('Check queued');
                })} />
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
