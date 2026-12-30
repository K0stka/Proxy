import React from 'react';
import { ActionIcon, Switch, Tooltip, UnstyledButton } from '@mantine/core';
import {
  Activity, ArrowRight, BellOff, Cable, ChevronRight, CircleAlert, CircleCheck, CornerUpRight, ExternalLink,
  FolderOpen, Globe, Pencil, Plus, Radio, SearchX, Trash2, Waypoints,
} from 'lucide-react';
import { Button } from './controls.jsx';
import { useRemembered } from './resource.js';
import { EmptyState, ListSearch, RowMenu, Segments, Status } from './list.jsx';
import { attention, destination, destinationLabel, isProbed, isWebsite, kindName, listener, routeStatus } from './routes.js';

const icons = { http: Globe, static: FolderOpen, redirect: CornerUpRight, tcp: Cable, udp: Radio };
const types = [['all', 'All'], ['http', 'Services'], ['static', 'Static'], ['redirect', 'Redirects'], ['tcp', 'TCP'], ['udp', 'UDP']];

/** One glance: how much is published and whether anything is wrong. */
function Health({ routes, problems, edgeReady, onEdit, onCheck, setPage }) {
  const published = routes.filter((r) => r.published).length;
  const tone = !edgeReady || problems.some((p) => p.tone === 'bad') ? 'bad' : problems.length ? 'warn' : 'ok';
  const Icon = tone === 'ok' ? CircleCheck : CircleAlert;
  return (
    <section className={`health ${tone}`} aria-label="Status">
      <div className="health-summary">
        <span className="health-icon"><Icon size={20} /></span>
        <div>
          <h2>{!edgeReady ? 'Edge unavailable' : problems.length
            ? `${problems.length} ${problems.length === 1 ? 'thing needs' : 'things need'} attention`
            : 'No problems found'}</h2>
          <p>{published} of {routes.length} routes enabled</p>
        </div>
      </div>
      {problems.length > 0 && (
        <ul>
          {problems.map((item) => (
            <li key={item.key}>
              <UnstyledButton className={item.tone} onClick={() => (item.route ? onEdit(item.route) : setPage(item.page))}>
                <strong>{item.title}</strong><span>{item.detail}</span><ChevronRight size={15} />
              </UnstyledButton>
              {item.unreachable && (
                <Button className="secondary small" aria-label={`Don't check ${item.title}`} onClick={() => onCheck(item.route, false)}>
                  <BellOff size={14} />Don’t check this route
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default function RoutesPage({ state, routes, pending, edgeReady, onCreate, onEdit, onToggle, onDelete, onCheck, setPage }) {
  const [type, setType] = useRemembered('routes:filter', 'all'),
    [only, setOnly] = useRemembered('routes:only', null),
    [search, setSearch] = useRemembered('routes:search', '');
  if (!routes.length)
    return (
      <EmptyState icon={Waypoints} title="Nothing published yet"
        action={<Button className="primary" onClick={onCreate}><Plus size={16} />Create route</Button>}>
        A route connects a public address to a service, folder or another URL.
      </EmptyState>
    );
  const context = { edge: state.edge, domains: state.domains, unchecked: state.unchecked };
  const problems = attention(routes, context);
  const rows = routes.map((route) => ({ route, status: routeStatus(route, context), target: destinationLabel(route, state.discovery) }));
  const flags = { problems: (row) => ['bad', 'warn'].includes(row.status.tone), disabled: (row) => !row.route.published };
  const query = search.trim().toLowerCase();
  const found = rows.filter(({ route, target }) =>
    !query || [route.name, listener(route), target, destination(route)].some((text) => text.toLowerCase().includes(query)));
  const shown = found.filter((row) => (type === 'all' || row.route.kind === type) && (!only || flags[only](row)));
  const reset = () => { setType('all'); setOnly(null); setSearch(''); };
  return (
    <>
      <Health routes={routes} problems={problems} edgeReady={edgeReady} onEdit={onEdit} onCheck={onCheck} setPage={setPage} />
      <div className="toolbar">
        <ListSearch label="Search routes" value={search} onChange={setSearch} />
        <Segments label="Route type" value={type} onChange={setType}
          options={types.map(([id, name]) => [id, name, found.filter((row) => id === 'all' || row.route.kind === id).length])} />
        <div className="quick-filters" role="group" aria-label="Quick filters">
          {[['problems', 'Failing'], ['disabled', 'Disabled']].map(([id, name]) => (
            <button key={id} type="button" aria-pressed={only === id} disabled={only !== id && !rows.some(flags[id])}
              onClick={() => setOnly(only === id ? null : id)}>{name}</button>
          ))}
        </div>
      </div>
      {shown.length ? (
        <div className="data-list route-list">
          <div className="data-head" aria-hidden="true">
            <span>Status</span><span>Name</span><span>Public address</span><span>Points to</span><span />
          </div>
          {shown.map(({ route, status, target }) => {
            const Icon = icons[route.kind];
            const forwarding = !isWebsite(route);
            const busy = Boolean(pending[route.id]);
            return (
              <article className={`data-row route-row${route.published ? '' : ' is-off'}${busy ? ' is-pending' : ''}`}
                aria-busy={busy} key={route.id}>
                <div className="cell-status">
                  <Status tone={status.tone} title={status.problem}>{busy ? 'Applying…' : status.label}</Status>
                </div>
                <div className="cell-name">
                  <UnstyledButton className="row-open" onClick={() => onEdit(route)}>{route.name}</UnstyledButton>
                  <small><Icon size={13} />{kindName[route.kind]}</small>
                </div>
                <div className="cell-address">{listener(route, true)}</div>
                <div className="cell-target">
                  <ArrowRight size={15} aria-label="to" />
                  <span>
                    {target}
                    {/* A container name hides the port; the machine is already named. */}
                    {!forwarding && route.kind === 'http' && target.endsWith(')') && <small>Port {route.targetPort}</small>}
                  </span>
                </div>
                <div className="cell-actions">
                  <Switch checked={route.published} disabled={busy || !edgeReady}
                    aria-label={`${route.published ? 'Disable' : 'Enable'} ${route.name}`}
                    onChange={() => onToggle(route)} />
                  <span className="action-slot">
                    {route.published && route.hostname && !forwarding && (
                      <Tooltip label={`Open ${route.hostname}`}>
                        <ActionIcon variant="subtle" color="gray" size="lg" component="a" href={`https://${route.hostname}`}
                          target="_blank" rel="noreferrer" aria-label={`Open ${route.name}`}>
                          <ExternalLink size={16} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </span>
                  <RowMenu label={`Actions for ${route.name}`} items={[
                    { label: 'Edit', icon: Pencil, onClick: () => onEdit(route) },
                    ...(!isProbed(route) ? [] : [state.unchecked?.includes(route.id)
                      ? { label: 'Check availability', icon: Activity, onClick: () => onCheck(route, true) }
                      : { label: 'Don’t check this route', icon: BellOff, onClick: () => onCheck(route, false) }]),
                    { label: 'Delete', icon: Trash2, danger: true, disabled: busy || (route.published && !edgeReady), onClick: () => onDelete(route) },
                  ]} />
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState icon={SearchX} title="No matching routes"
          action={<Button className="secondary" onClick={reset}>Clear filters</Button>} />
      )}
    </>
  );
}
