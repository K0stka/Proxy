import React, { useState } from 'react';
import { Alert, Paper, Tooltip } from '@mantine/core';
import { ArrowUpRight, ChevronLeft, ChevronRight, ChevronsLeft, Download } from 'lucide-react';
import { Button } from './controls.jsx';
import Help from './help.jsx';
import { useToast } from './toasts.jsx';
import { api } from './api.js';
import { ServiceTable, TrafficChart } from './log-charts.jsx';
import { logPeriod, logPeriods } from './log-period.js';
import { ago, formatDateTime, isSuspicious, number, percent, statusTone } from './format.js';
import { recall, remember, useDelayed, useHeld, useRemembered, useResource } from './resource.js';
import { LoadError, ProgressBar } from './status.jsx';
import { Chip, FilterChips, FilterMenu, PeriodPicker, SearchBox, ServicePicker } from './filters.jsx';
import EventList from './event-list.jsx';
import DetailDrawer, { Fields } from './drawer.jsx';
import AllowDialog from './allow-dialog.jsx';
import { allowAddress, releaseBan, securityStatus } from './addresses.js';

const choiceColumns = ['event', 'action', 'suspicious', 'method', 'status', 'severity', 'role'];
const fieldLabels = { event: 'Event', action: 'Action', suspicious: 'Classification', source: 'Client IP', method: 'Method',
  url: 'Request URL', status: 'Status', severity: 'Severity', generation: 'Generation', role: 'Role', details: 'Details' };
const kindFields = {
  traffic: ['status', 'source', 'url', 'method', 'suspicious'],
  alert: ['event', 'action', 'severity', 'source', 'url', 'method', 'status'],
  audit: ['event', 'status', 'severity', 'source', 'url', 'method', 'generation', 'role', 'details'],
};

function alertDescription(event) {
  return ({
    'Repeated exploit-path probes': 'The proxy saw at least five requests from this source to common discovery paths, such as .env, .git, wp-login, or phpMyAdmin, for this service within 60 seconds. This suggests scanning; it does not show that access succeeded. This alert by itself does not block requests.',
    'Traffic burst': 'The proxy saw an unusually high number of requests or sessions for this service within 60 seconds. A burst can be suspicious, but legitimate load can also trigger this alert. The alert itself does not block traffic.',
    'Repeated server / upstream failures': 'At least 20 requests failed with server or upstream errors, and at least half of the requests in the monitoring window failed. This points to a service or upstream health issue; it does not indicate an attack by itself.',
    'Repeated denied access': 'The proxy recorded at least 20 denied requests in the monitoring window. These may be unauthorized attempts or repeated requests blocked by an existing policy.',
    'Catch-all scanning': 'At least 60 requests reached unmatched hostnames and returned not found responses in the monitoring window. This often indicates automated host or path discovery.',
    'Repeated missing resources': 'At least 60 requests to this service returned not found, and at least 80% of the requests in the monitoring window were missing resources. This can indicate automated path discovery or broken links.'
  })[event] ?? 'The proxy recorded this security event. Review the source, request, and action below to see what was observed and whether a blocking action was recorded.';
}

const extraNames = new Map();
const initialView = (audit) => ({ period: 'today', services: null, custom: null, kind: audit ? 'administration' : 'traffic', columns: {}, page: null, previous: [] });

/** Everything known about one event, with the filters and address actions it can start. */
function EventDetail({ event, kind, names, audit, onClose, onFilter, onService }) {
  const report = useToast();
  const [allowing, setAllowing] = useState(false), [busy, setBusy] = useState(false);
  const addressable = Boolean(event.source && /[.:]/.test(event.source));
  const security = useResource('security:today', securityStatus, { enabled: addressable });
  const policy = security.data?.policy;
  const allowed = policy?.exceptions.some((item) => item.ip === event.source);
  const banned = security.data?.decisions.some((d) => d.ip === event.source && d.banned);
  const act = (patch) => { patch(); onClose(); };
  const filters = (field, value) => onFilter && value !== undefined && value !== null && value !== '' && <>
    <button type="button" onClick={() => act(() => onFilter(field, String(value), 'only'))}>Only this</button>
    <button type="button" onClick={() => act(() => onFilter(field, String(value), 'hide'))}>Hide</button>
  </>;
  const row = (label, field, value, shown = value) => value !== undefined && value !== null && value !== '' && [label, shown, field && filters(field, value)];
  const details = typeof event.details === 'object' && event.details ? JSON.stringify(event.details) : event.details;
  async function release() {
    setBusy(true);
    try { await releaseBan(event.source); await security.reload(); report('IP ban removed'); }
    catch (e) { report(e.message, true); }
    setBusy(false);
  }
  return (
    <DetailDrawer title={kind === 'traffic' ? 'Request' : kind === 'alert' ? event.event || 'Alert details' : event.event || 'Audit event'} onClose={onClose}>
      <div className="detail-summary">
        {event.status ? <span className={`pill tone-${statusTone(event.status)}`}>{event.status}</span> : null}
        {event.action && <span className="pill tone-warn">{event.action}</span>}
        {kind === 'traffic' && isSuspicious(event) && <span className="pill tone-warn">Suspicious</span>}
        <span className="muted">{ago(event.time)}</span>
      </div>
      {kind === 'alert' && <p>{alertDescription(event.event)}</p>}
      {event.ruleUrl && <p><a href={event.ruleUrl} target="_blank" rel="noreferrer">About this rule <ArrowUpRight size={14} /></a></p>}
      <Fields items={[
        ['Time', formatDateTime(event.time)],
        !audit && ['Service', names.get(event.service) ?? 'Previous route', onService && <>
          <button type="button" onClick={() => act(() => onService(event.service, 'only'))}>Only this</button>
          <button type="button" onClick={() => act(() => onService(event.service, 'hide'))}>Hide</button>
        </>],
        row('Client IP', 'source', event.source, <code>{event.source}</code>),
        row('Method', 'method', event.method),
        row('Request URL', 'url', event.url, <code>{event.url}</code>),
        row('HTTP status', 'status', event.status),
        row('Event', 'event', event.event),
        row('Action', 'action', event.action),
        row('Severity', 'severity', event.severity),
        kind === 'traffic' && ['Classification', isSuspicious(event) ? 'Suspicious' : 'Normal', filters('suspicious', isSuspicious(event) ? 'Suspicious' : 'Normal')],
        row('Security check', null, event.securityInspected ? event.securityAction : null),
        row('Decided by', null, event.securityEngine),
        row('Rule', null, event.securityReason, <code>{event.securityReason}</code>),
        row('Protocol', null, event.protocol?.toUpperCase()),
        row('Bytes sent', null, event.bytes, number(event.bytes)),
        row('Generation', 'generation', event.generation, <code>{event.generation}</code>),
        row('Role', 'role', event.role),
        row('Details', 'details', details),
        row('Recorded by', null, event.component),
      ]} />
      {addressable && policy && (
        <div className="detail-actions">
          <span className="muted">{allowed ? 'This address is on the allow list.' : banned ? 'This address is currently banned.' : 'No active ban seen today.'}</span>
          {!allowed && <Button className="secondary" onClick={() => setAllowing(true)}>Allow address</Button>}
          {banned && <Button className="primary" loading={busy} onClick={release}>Remove ban</Button>}
        </div>
      )}
      {allowing && <AllowDialog address={event.source} onClose={() => setAllowing(false)} onAllow={async (ip, note) => {
        await allowAddress(policy, ip, note); await security.reload(); report('Address allowed');
      }} />}
    </DetailDrawer>
  );
}

export default function Monitoring({ state, audit = false, view = null, serviceFilter = false }) {
  const viewKey = `logs-view:${audit ? 'audit' : view ?? 'logs'}`;
  const [filters, setFilters] = useRemembered(viewKey, () => initialView(audit));
  const [selected, setSelected] = useState(null);
  const { period, services, custom: customInterval, columns, page, previous } = filters;
  const kind = view ?? filters.kind, type = audit ? 'audit' : kind === 'alert' ? 'alert' : 'traffic';
  // Any change of what is being looked at starts again from the newest page.
  const change = (patch) => setFilters((old) => ({ ...old, page: null, previous: [], ...(typeof patch === 'function' ? patch(old) : patch) }));
  const setColumn = (field, filter) => change((old) => {
    const next = { ...old.columns };
    if (filter) next[field] = filter; else delete next[field];
    return { columns: next };
  });
  const setServices = (next) => change((old) => ({ services: typeof next === 'function' ? next(old.services) : next }));
  const selection = services === null ? null : services.join(',');
  const scope = JSON.stringify([period, selection, kind, columns, customInterval]);
  const long = !customInterval && ['week', 'month'].includes(period);
  const resource = useResource(`logs:${scope}:${page?.cursor ?? ''}`, async (signal) => {
    const bounds = page?.bounds ?? customInterval ?? logPeriod(period);
    const query = new URLSearchParams({ ...bounds, kind, columns: JSON.stringify(columns),
      ...(selection === null ? {} : { services: selection }), ...(page?.cursor ? { cursor: page.cursor } : {}) });
    const next = await api(`/logs/view?${query}`, { signal });
    for (const e of next.events) if (!['catch-all', 'management'].includes(e.service))
      extraNames.set(e.service, `Previous route · ${e.service.slice(0, 8)}`);
    return { ...next, chartable: !customInterval && kind === 'traffic' };
    // Older pages and fixed intervals do not move, so only the live view is refreshed.
  }, { events: page ? [] : ['logs'], every: long ? 30000 : 4000, poll: page || customInterval ? 0 : long ? 60000 : 12000 });
  const { data, previous: stale, error } = resource;
  const skeleton = useDelayed(!data && !error);
  // Rows follow every refresh; totals and charts move more slowly so the page stays calm.
  const summary = useHeld(data?.summary, resource.dataKey, long ? 30000 : 10000);
  if (data?.chartable && summary) remember(`${viewKey}:chart`, summary);
  const chartSummary = customInterval ? recall(`${viewKey}:chart`) : summary;
  const names = new Map([...extraNames, ['catch-all', 'Wildcard / unmatched'], ['management', 'Management'],
    ...state.routes.map((r) => [r.id, r.name])]);
  const totals = summary?.totals, options = data?.summary?.options ?? {}, present = data?.summary?.fields ?? [];
  const presetLabel = logPeriods.find(([id]) => id === period)[1];
  const periodLabel = customInterval ? 'Custom interval' : presetLabel;
  const download = new URLSearchParams({ ...(data?.period ?? customInterval ?? logPeriod(period)), kind, columns: JSON.stringify(columns),
    ...(selection === null ? {} : { services: selection }) });

  const fields = kindFields[type]
    .filter((field) => !['generation', 'role', 'details'].includes(field) || present.includes(field) || columns[field])
    .map((field) => ({ field, label: fieldLabels[field], choices: !choiceColumns.includes(field) ? null
      : field === 'action' ? ['', 'Detection only', 'IP ban issued', 'Request blocked'] : options[field] ?? [] }));
  const statuses = (test) => (options.status ?? []).filter((value) => value && test(Number(value)));
  const quick = type === 'traffic' ? [
    ['Errors', 'status', statuses((s) => s >= 400)], ['4xx', 'status', statuses((s) => s >= 400 && s < 500)],
    ['5xx', 'status', statuses((s) => s >= 500)], ['Suspicious', 'suspicious', ['Suspicious']],
  ] : type === 'alert' ? [['IP bans', 'action', ['IP ban issued']], ['Blocked', 'action', ['Request blocked']]]
    : [['Warnings', 'severity', ['warning']], ['Failed', 'status', statuses((s) => s >= 400)]];
  const same = (field, values) => columns[field]?.op === 'in' && values.length > 0 && columns[field].value.join() === values.join();
  const toggle = (field, values) => setColumn(field, same(field, values) ? null : { op: 'in', value: values });
  const quickActive = quick.filter(([, field, values]) => same(field, values)).map(([, field]) => field);

  // Clicking a value keeps only it; the drawer can also hide it.
  const filterValue = (field, value, mode = 'only') => {
    if (mode === 'only') return setColumn(field, { op: 'equals', value });
    const choices = fields.find((f) => f.field === field)?.choices;
    if (!choices) return setColumn(field, { op: 'excludes', value });
    const current = columns[field]?.op === 'in' ? columns[field].value : choices;
    setColumn(field, { op: 'in', value: current.filter((v) => v !== value) });
  };
  const filterService = (id, mode = 'only') => setServices((old) => mode === 'only' ? [id] : [...(old ?? names.keys())].filter((v) => v !== id));
  const search = (text) => {
    if (/^\d{3}$/.test(text)) setColumn('status', { op: 'equals', value: text });
    else if (/^(\d{1,3}\.){3}\d{1,3}$/.test(text) || /^[0-9a-f]*:[0-9a-f:]+$/i.test(text)) setColumn('source', { op: 'equals', value: text });
    else if (type === 'audit' && !text.includes('/')) setColumn('event', { op: 'contains', value: text });
    else setColumn('url', { op: 'contains', value: text });
  };
  const hasFilters = services !== null || Object.keys(columns).length > 0 || Boolean(customInterval);
  const chipColumns = Object.fromEntries(Object.entries(columns).filter(([field]) => !quickActive.includes(field)));
  const withServices = !audit || serviceFilter;

  const failures = totals ? totals.clientErrors + totals.serverErrors : 0;
  const stats = [
    ['Completed', totals ? number(totals.requests) : '—', 'requests and sessions', null],
    ['Success rate', totals?.requests ? percent(totals.success, totals.requests) : '—', totals ? `${number(totals.success)} successful` : '', null],
    ['Client errors', totals ? number(totals.clientErrors) : '—', totals ? `${percent(totals.clientErrors, totals.requests)} · ${number(failures)} errors in all` : '', quick[1]],
    ['Server errors', totals ? number(totals.serverErrors) : '—', totals ? `${percent(totals.serverErrors, totals.requests)} of responses` : '', quick[2]],
  ];

  return <section className="monitoring logs-dashboard" aria-label={audit ? 'Audit logs' : kind === 'alert' ? 'Alerts' : 'Traffic logs'}>
    <ProgressBar active={(stale || !data) && !error} label={`Loading ${periodLabel.toLowerCase()}…`} />
    <div className="filter-bar">
      <div className="filter-row">
        <PeriodPicker label="Log period" periods={logPeriods} value={period} custom={Boolean(customInterval)} onChange={(value) => change({ custom: null, period: value })} />
        {withServices && <ServicePicker names={names} services={services} onChange={setServices} />}
        <SearchBox placeholder={type === 'audit' ? 'Search event, URL or IP' : 'Search URL, IP or status'} onSearch={search} />
        <FilterMenu fields={fields} filters={columns} onChange={setColumn} />
        <Tooltip label="Download all matching events">
          <Button className="secondary logs-download" component="a" aria-label="Download all" href={data?.edgeAvailable ? `/api/logs/download?${download}` : undefined} download
            aria-disabled={!data?.edgeAvailable} disabled={!data?.edgeAvailable}><Download size={15} /><span>Download</span></Button>
        </Tooltip>
      </div>
      <div className="filter-chips">
        <div className="quick-filters" role="group" aria-label="Quick filters">
          {quick.map(([label, field, values]) => <button key={label} type="button" aria-pressed={same(field, values)}
            disabled={!values.length && !same(field, values)} onClick={() => toggle(field, values)}>{label}</button>)}
        </div>
        {services !== null && <Chip label="Services" onRemove={() => setServices(null)}>
          {services.length === 0 ? 'No services' : services.length <= 2 ? `Service: ${services.map((id) => names.get(id)).join(', ')}` : `${services.length} of ${names.size} services`}
        </Chip>}
        {customInterval && <Chip label="Time interval" onRemove={() => change({ custom: null })}>{formatDateTime(customInterval.from)} – {formatDateTime(customInterval.to)}</Chip>}
        <FilterChips fields={fields} filters={chipColumns} onChange={setColumn} />
        {hasFilters && <button type="button" className="clear-filters" onClick={() => change({ columns: {}, services: null, custom: null })}>Clear all</button>}
      </div>
    </div>
    <LoadError error={error} onRetry={resource.reload} busy={resource.fetching} />
    {data && !stale && !data.edgeAvailable && <Alert color="yellow">Edge logs unavailable. Showing available records; complete download is unavailable.</Alert>}
    {type === 'traffic' && <>
      <Paper withBorder className={`panel overview${stale ? ' is-stale' : ''}`}>
        <div className="stats">
          {stats.map(([label, value, detail, filter]) => {
            const body = <><span>{label}</span><strong>{value}</strong><small>{detail}</small></>;
            return filter
              ? <button type="button" key={label} aria-pressed={same(filter[1], filter[2])} disabled={!filter[2].length && !same(filter[1], filter[2])} onClick={() => toggle(filter[1], filter[2])}>{body}</button>
              : <div key={label}>{body}</div>;
          })}
        </div>
        <div className="outcome-bar" role="img" aria-label={totals ? `Successful ${totals.success}, client errors ${totals.clientErrors}, server errors ${totals.serverErrors}` : 'Loading'}>
          {totals?.requests > 0 && [['ok', totals.success], ['warn', totals.clientErrors], ['bad', totals.serverErrors]].map(([tone, value]) =>
            value > 0 && <i key={tone} className={tone} style={{ flexGrow: value }} />)}
        </div>
        <div className="chart-title"><h2>Traffic</h2>
          <Help label="About the traffic chart">Completed requests and TCP/UDP sessions. Successful includes redirects; client errors are 4xx and server errors 5xx. Rejected TLS handshakes before HTTP and unproxied traffic are not included. Hover or tap for counts. Drag to select an interval; drag its handles to resize, or its middle to move it. Only retained events are counted.</Help>
        </div>
        <TrafficChart summary={chartSummary} periodLabel={presetLabel} selection={customInterval} onSelectionChange={(custom) => change({ custom })} />
      </Paper>
      <Paper withBorder className={`panel${stale ? ' is-stale' : ''}`}>
        <div className="panel-head"><h2>Services</h2><span className="muted">{periodLabel} · small percentages are each service’s share of that column</span></div>
        <ServiceTable breakdown={summary?.serviceBreakdown} names={names} onSelect={filterService} />
      </Paper>
    </>}
    <Paper withBorder className="panel events-panel">
      <div className="panel-head"><h2>{audit ? 'Audit events' : kind === 'alert' ? 'Alerts' : 'Requests'}</h2>
        <span className="muted">{data ? `${number(data.events.length)} of ${number(data.summary.totals.count)} matching events` : error ? '' : 'Loading events…'}</span></div>
      <div className={stale ? 'is-stale' : undefined}>
        <EventList events={data?.events} kind={type} names={names} onOpen={setSelected} onFilter={filterValue} onService={withServices ? filterService : null} skeleton={skeleton}
          empty={data?.events.length === 0 ? `No matching ${audit ? 'audit events' : kind === 'alert' ? 'alerts' : 'traffic logs'}.` : null} />
      </div>
      <div className="pagination" aria-label="Event pages">
        <span className="muted">Page {previous.length + 1}</span>
        <Tooltip label="Newest events"><Button className="secondary page-button" aria-label="Newest events" disabled={!page} onClick={() => change({})}><ChevronsLeft size={18} /></Button></Tooltip>
        <Tooltip label="Newer events"><Button className="secondary page-button" aria-label="Newer events" disabled={previous.length === 0} onClick={() => setFilters((old) => ({ ...old, page: old.previous.at(-1) ?? null, previous: old.previous.slice(0, -1) }))}><ChevronLeft size={18} /></Button></Tooltip>
        {/* While a page loads, the known cursor is the old one: ignore the click rather than blink the button. */}
        <Tooltip label="Older events"><Button className="secondary page-button" aria-label="Older events" disabled={!data?.next} onClick={() => { if (!stale) setFilters((old) => ({ ...old, previous: [...old.previous, old.page], page: { cursor: data.next, bounds: data.period } })); }}><ChevronRight size={18} /></Button></Tooltip>
      </div>
    </Paper>
    {selected && <EventDetail event={selected} kind={type} audit={audit} names={names} onClose={() => setSelected(null)} onFilter={filterValue} onService={withServices ? filterService : null} />}
  </section>;
}
