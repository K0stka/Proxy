import React from 'react';
import { Alert, UnstyledButton } from '@mantine/core';
import { Plus, SearchX, Server } from 'lucide-react';
import { Button } from './controls.jsx';
import { useRemembered } from './resource.js';
import { EmptyState, ListSearch, Segments, Status } from './list.jsx';
import { listener, portLabel, serviceProxies, visibleServicePorts } from './routes.js';

export default function ServicesPage({ discovery, routes, onEdit, onConnect }) {
  const [search, setSearch] = useRemembered('services:search', ''),
    [show, setShow] = useRemembered('services:show', 'all');
  const entries = discovery.services.flatMap((service) => visibleServicePorts(service).map((port) =>
    ({ service, port, proxies: serviceProxies(routes, service, port) })));
  const query = search.trim().toLowerCase();
  const found = entries.filter(({ service, port, proxies }) => !query
    || [service.name, portLabel(port), ...proxies.flatMap((route) => [route.name, listener(route)])]
      .some((text) => text.toLowerCase().includes(query)));
  const matches = { all: () => true, published: (e) => e.proxies.length > 0, unpublished: (e) => !e.proxies.length };
  const shown = found.filter(matches[show]);
  return (
    <>
      {discovery.error && <Alert className="notice" color="blue" variant="light">{discovery.error}</Alert>}
      {discovery.stale && <p className="inventory-status">Discovery out of date</p>}
      {discovery.servers.filter((server) => server.error).map((server) => (
        <Alert key={server.id} className="notice" color="blue" variant="light">{server.name}: {server.error}</Alert>
      ))}
      {entries.length > 0 && (
        <div className="toolbar">
          <ListSearch label="Search services" value={search} onChange={setSearch} />
          <Segments label="Show services" value={show} onChange={setShow} options={[
            ['all', 'All', found.length],
            ['published', 'With route', found.filter(matches.published).length],
            ['unpublished', 'Without route', found.filter(matches.unpublished).length],
          ]} />
        </div>
      )}
      {discovery.servers.filter((host) => shown.some(({ service }) => service.server === host.id)).map((host) => (
        <section className="host-group" key={host.id} aria-label={host.name}>
          <h2><Server size={16} />{host.name}<code>{host.address}</code></h2>
          <div className="data-list service-list">
            <div className="data-head" aria-hidden="true">
              <span>Container</span><span>Service</span><span>Port</span><span>Routes</span>
            </div>
            {shown.filter(({ service }) => service.server === host.id).map(({ service, port, proxies }) => (
              <article className="data-row service-row"
                key={`${service.containerId}:${service.name}:${port.hostPort}:${port.containerPort}:${port.protocol}`}>
                <div className="cell-status">
                  <Status tone={service.state === 'running' ? 'ok' : 'warn'}>
                    {service.state.replace(/^./, (letter) => letter.toUpperCase())}
                  </Status>
                </div>
                <div className="cell-name"><strong>{service.name}</strong></div>
                <code className="cell-port">{portLabel(port)}</code>
                <div className="cell-routes">
                  {proxies.map((route) => (
                    <UnstyledButton key={route.id} className="route-link" onClick={() => onEdit(route)}
                      aria-label={`Edit proxy for ${service.name} ${portLabel(port)}: ${route.name}`}>
                      {listener(route, true)}
                      {!route.published && <small>disabled</small>}
                    </UnstyledButton>
                  ))}
                  {!proxies.length && (
                    <Button className="secondary small" disabled={service.state !== 'running'}
                      aria-label={`Create proxy for ${service.name} ${portLabel(port)}`} onClick={() => onConnect(service, port)}>
                      <Plus size={14} />Create route
                    </Button>
                  )}
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
      {!entries.length && !discovery.error && (
        <EmptyState icon={Server} title="No services with published ports">
          Containers appear here once a server publishes a port for them.
        </EmptyState>
      )}
      {entries.length > 0 && !shown.length && (
        <EmptyState icon={SearchX} title="No matching services"
          action={<Button className="secondary" onClick={() => { setSearch(''); setShow('all'); }}>Clear filters</Button>} />
      )}
    </>
  );
}
