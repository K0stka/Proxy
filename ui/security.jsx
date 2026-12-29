import React, { useState } from 'react';
import { Alert, Group, Paper, Select, Stack, Switch, Tooltip } from '@mantine/core';
import {
  ShieldCheck, ShieldOff, RefreshCw, Plus, Trash2, ArrowUpRight, ChevronRight, Bug, Cpu, Gavel, Globe, Hash, Monitor, Server, Clock,
} from 'lucide-react';
import { Value, ValueMenu } from './values.jsx';
import { Button } from './controls.jsx';
import Modal from './dialog.jsx';
import Help from './help.jsx';
import { useToast } from './toasts.jsx';
import { logPeriod, logPeriods } from './log-period.js';
import Monitoring from './monitoring.jsx';
import { decisionAction, decisionFilterValue, filterDecisions } from '../shared/security-filters.js';
import { api } from './api.js';
import { mutate, useDelayed, useHeld, useRemembered, useResource } from './resource.js';
import { ListSkeleton, LoadError, ProgressBar } from './status.jsx';
import { ago, duration, formatDateTime, groupSources, number, percent, threatName } from './format.js';
import { Chip, FilterChips, FilterMenu, PeriodPicker, SearchBox } from './filters.jsx';
import DetailDrawer, { Fields } from './drawer.jsx';
import AllowDialog from './allow-dialog.jsx';
import { allowAddress, releaseBan } from './addresses.js';

const modes = [{ value: 'block', label: 'Monitor & block' }, { value: 'monitor', label: 'Monitor only' }, { value: 'off', label: 'Off' }];
const crowdsecAppsecGuide = 'https://docs.crowdsec.net/docs/appsec/crs/intro/';
const anomalyGuide = 'https://coreruleset.org/docs/concepts/anomaly_scoring/';
function explainDecision(decision) {
  const rule = String(decision.rule ?? '');
  const score = [rule, String(decision.reason ?? '')].map((value) => value.match(/^anomaly score block:\s*(?:(rce|sqli|xss|lfi):\s*(\d+),\s*)?anomaly:\s*(\d+)/i)).find(Boolean);
  if (score) {
    const category = score[1]?.toLowerCase();
    const names = { rce: 'remote code execution (RCE)', sqli: 'SQL injection', xss: 'cross-site scripting (XSS)', lfi: 'local file inclusion' };
    return {
      threat: `OWASP CRS detected patterns associated with ${names[category] ?? 'a web attack'}.`,
      rule: `${category ? `${category.toUpperCase()} score: ${score[2]} · ` : ''}Total anomaly score: ${score[3]}.`,
      detail: 'CRS adds points when request rules match and blocks when the total reaches its threshold. A score indicates suspicious patterns; it does not prove that code ran.',
      link: crowdsecAppsecGuide, linkLabel: 'CrowdSec guide to AppSec and CRS',
      secondaryLink: anomalyGuide, secondaryLinkLabel: 'How OWASP CRS anomaly scoring works',
    };
  }
  if (decision.engine === 'WAF' && rule && !/^(crowdsec(?: application security rule| match)|crowdsecurity\/appsec-native)$/i.test(rule)) return {
    threat: decision.reason, rule,
    detail: 'The request was stopped at the edge before reaching the service.',
    link: crowdsecAppsecGuide, linkLabel: 'About CrowdSec AppSec and OWASP CRS',
  };
  if (decision.engine === 'WAF') return {
    threat: 'CrowdSec’s web application firewall matched this request to an attack pattern.',
    rule: 'The AppSec verdict does not include the individual matched rule name, so it is not available in this record.',
    detail: 'The request was stopped at the edge before reaching the service.',
    link: crowdsecAppsecGuide, linkLabel: 'About CrowdSec AppSec and OWASP CRS',
  };
  const scenario = rule.match(/^([a-z0-9_-]+)\/([a-z0-9_-]+)$/i);
  if (scenario) return {
    threat: threatName(rule), rule,
    link: `https://app.crowdsec.net/hub/author/${encodeURIComponent(scenario[1])}/scenarios/${encodeURIComponent(scenario[2])}`,
    linkLabel: 'View this detection on CrowdSec Hub',
  };
  return { threat: decision.reason, rule: rule || decision.reason, link: crowdsecAppsecGuide, linkLabel: 'Browse CrowdSec rules and documentation' };
}

const engines = [['WAF', 'WAF rules'], ['Behavior', 'Behavioral detection'], ['Reputation', 'IP reputation'], ['Availability', 'Engine unavailable']];
const decisionFields = [['source', 'Source', Monitor], ['name', 'Threat', Bug], ['host', 'Host', Globe], ['service', 'Service', Server],
  ['engine', 'Detected by', Cpu], ['action', 'Action', Gavel], ['requests', 'Blocked requests', Hash], ['expires', 'Expires', Clock],
  ['threat', 'Threat or host', Bug]];
const tone = (decision) => (decision.banned ? 'bad' : decision.action === 'Blocked' ? 'warn' : decision.action === 'Allowed' ? 'ok' : 'none');

function BlockedChart({ buckets, from, to }) {
  const format = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const step = (to - from) / Math.max(1, buckets.length);
  const rows = [['Blocked', 'blocked', 'warn'], ['Inspected', 'total', 'requests']];
  return (
    <div className="blocked-chart">
      {rows.map(([label, key, color]) => {
        const peak = Math.max(1, ...buckets.map((b) => b[key]));
        return (
          <div key={key} className={`slots ${color}`}>
            <span className="muted">{label} <small>peak {number(peak === 1 && !buckets.some((b) => b[key]) ? 0 : peak)}</small></span>
            <div>
              {buckets.map((bucket, i) => (
                <Tooltip key={i} withArrow events={{ hover: true, focus: true, touch: true }}
                  label={<>{format.format(from + i * step)} – {format.format(from + (i + 1) * step)}<br />{number(bucket.blocked)} blocked of {number(bucket.total)} inspected</>}>
                  <span tabIndex={key === 'blocked' ? 0 : -1} aria-label={`${bucket.blocked} blocked of ${bucket.total} inspected requests`}>
                    <i style={{ height: `${bucket[key] ? Math.max(4, bucket[key] / peak * 100) : 0}%` }} />
                  </span>
                </Tooltip>
              ))}
            </div>
          </div>
        );
      })}
      <div className="slots-axis muted"><span>{format.format(from)}</span><span>Now</span></div>
    </div>
  );
}

function SourceDrawer({ source, allowed, busy, onClose, onAllow, onRelease }) {
  return (
    <DetailDrawer title={<code className="drawer-ip">{source.ip}</code>} onClose={onClose}>
      <div className="detail-summary">
        <span className={`pill tone-${source.banned ? 'bad' : 'none'}`}>{source.banned ? 'IP ban active' : allowed ? 'Allowed' : 'No active ban'}</span>
        <span className="muted">Last seen {ago(source.time)} · {number(source.requests)} blocked requests</span>
      </div>
      {source.decisions.map((decision) => {
        const explanation = explainDecision(decision);
        return (
          <section className="decision" key={decision.id}>
            <h3>{threatName(decision.reason, decision.engine)}</h3>
            <Fields items={[
              ['Outcome', <span className={`pill tone-${tone(decision)}`}>{decisionAction(decision)}</span>],
              ['Threat', explanation.threat], ['Rule', explanation.rule], ['Decided by', decision.engine], ['Service', decision.host],
              ['Request', <code>{`${decision.method || 'Request'} ${decision.path}`}</code>],
              ['Enforcement', decision.banned ? 'Active IP ban · requests stopped at the edge' : decision.action === 'Blocked' ? 'This request received HTTP 403 at the edge' : 'Request allowed'],
              ['Blocked requests', number(decision.requests)], ['Last seen', formatDateTime(decision.time)],
              ['Expires', decision.expires ? duration(decision.expires) : '—'],
            ]} />
            {explanation.detail && <p>{explanation.detail}</p>}
            <p className="decision-links">
              <a href={explanation.link} target="_blank" rel="noreferrer">{explanation.linkLabel} <ArrowUpRight size={14} /></a>
              {explanation.secondaryLink && <a href={explanation.secondaryLink} target="_blank" rel="noreferrer">{explanation.secondaryLinkLabel} <ArrowUpRight size={14} /></a>}
            </p>
          </section>
        );
      })}
      {source.banned && <p>Removing a ban lets this address retry. New malicious requests can trigger another block.</p>}
      <div className="detail-actions sticky">
        {!allowed && <Button className="secondary" onClick={onAllow}>Allow address</Button>}
        {source.banned && <Button className="primary" loading={busy} onClick={onRelease}>Remove ban</Button>}
      </div>
    </DetailDrawer>
  );
}

function Sources({ decisions, names, filters, setFilters, query, setQuery, onOpen }) {
  const rows = decisions.map((d) => ({ ...d, name: threatName(d.reason, d.engine) }));
  const fields = decisionFields.filter(([field]) => (field !== 'threat' || filters.threat) && (field !== 'service' || rows.some((d) => d.service)))
    .map(([field, label, icon]) => {
      const counts = new Map();
      for (const d of rows) {
        const value = decisionFilterValue(d, field);
        if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      return { field, label, icon, text: ['source', 'name', 'host', 'threat'].includes(field),
        format: field === 'service' ? (id) => names.get(id) ?? 'Previous route' : undefined,
        values: field === 'threat' ? [] : [...counts].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count })) };
    });
  const quick = [['Banned', 'action', 'IP ban active'], ['Blocked', 'action', 'Request blocked'], ['Detection only', 'action', 'Detection only']];
  const same = (field, value) => filters[field]?.op === 'in' && filters[field].value.join() === value;
  const toggle = (field, value) => setFilters((old) => {
    const next = { ...old };
    if (same(field, value)) delete next[field]; else next[field] = { op: 'in', value: [value] };
    return next;
  });
  const text = query.toLowerCase();
  const visible = filterDecisions(rows, filters).filter((d) => !text ||
    `${d.ip} ${d.reason} ${d.name} ${d.host} ${d.path}`.toLowerCase().includes(text));
  const sources = groupSources(visible);
  const list = (field, values, shown = 2) => values.slice(0, shown).map((value, i) => (
    <React.Fragment key={value}>{i > 0 && ', '}<Value field={field} value={value} /></React.Fragment>
  ));
  return (
    <ValueMenu fields={fields} filters={filters} onChange={setFilters}>
    <Paper withBorder className="panel">
      <div className="panel-head"><h2>Who was stopped</h2>
        <span className="muted">{number(sources.length)} {sources.length === 1 ? 'address' : 'addresses'} · {number(visible.length)} of {number(decisions.length)} latest decisions</span></div>
      <div className="filter-bar inline">
        <div className="filter-row">
          <SearchBox placeholder="Search IP, threat or service" onSearch={setQuery} />
          <FilterMenu fields={fields} filters={filters} onChange={setFilters} />
        </div>
        <div className="filter-chips">
          <div className="quick-filters" role="group" aria-label="Quick filters">
            {quick.map(([label, field, value]) => <button key={label} type="button" aria-pressed={same(field, value)}
              onClick={() => toggle(field, value)}>{label}</button>)}
          </div>
          {query && <Chip label="Search" onRemove={() => setQuery('')}>Matches {query}</Chip>}
          <FilterChips fields={fields} filters={filters} onChange={setFilters} skip={quick.filter(([, f, v]) => same(f, v)).map(([, f]) => f)} />
          {(query || Object.keys(filters).length > 0) && <button type="button" className="clear-filters" onClick={() => { setFilters({}); setQuery(''); }}>Clear all</button>}
        </div>
      </div>
      <div className="sources">
        <div className="sources-head" aria-hidden="true"><span>Source</span><span>What</span><span>Where</span><span>Blocked</span><span>State</span><span /></div>
        {sources.map((source) => {
          const threats = [...source.threats], hosts = [...source.hosts];
          const state = source.banned ? 'IP ban active' : decisionAction(source.actions.has('Blocked') ? { action: 'Blocked' } : source.decisions[0]);
          return (
            <div className={`source-row${source.banned ? ' banned' : ''}`} key={source.ip} onClick={() => onOpen(source.ip)}>
              <span className="source-ip"><code><Value field="source" value={source.ip} /></code><small>{ago(source.time)}</small></span>
              <span className="source-what"><b>{list('name', threats)}{threats.length > 2 && ` +${threats.length - 2}`}</b>
                <small>{[...source.engines].map((engine, i) => <React.Fragment key={engine}>{i > 0 && ' · '}<Value field="engine" value={engine} /></React.Fragment>)}</small></span>
              <span className="source-where">{list('host', hosts)}{hosts.length > 2 && <small> +{hosts.length - 2} more</small>}</span>
              <span className="source-count"><b>{number(source.requests)}</b></span>
              <span className="source-state">
                <Value field="action" value={state} title={state} className={`pill tone-${source.banned ? 'bad' : state === 'Request blocked' ? 'warn' : 'none'}`}>
                  {source.banned ? 'Banned' : state === 'Request blocked' ? 'Blocked' : state === 'Detection only' ? 'Detected' : state}
                </Value>
                {source.banned && source.expires && <small>{duration(source.expires)} left</small>}
              </span>
              <button type="button" className="source-open" aria-label={`Details of ${source.ip}`} onClick={(e) => { e.stopPropagation(); onOpen(source.ip); }}>
                <ChevronRight size={16} />
              </button>
            </div>
          );
        })}
        {!sources.length && <p className="event-empty">No decisions match these filters.</p>}
      </div>
    </Paper>
    </ValueMenu>
  );
}

export default function Security({ state }) {
  const [busy, setBusy] = useState(false);
  const report = useToast();
  const [tab, setTab] = useRemembered('security:tab', 'overview'), [period, setPeriod] = useRemembered('security:period', 'today'),
    [decisionFilters, setDecisionFilters] = useRemembered('security:filters', {}), [query, setQuery] = useRemembered('security:search', ''),
    [draft, setDraft] = useRemembered('security:draft', null),
    [dialog, setDialog] = useState(null);
  const long = ['week', 'month'].includes(period);
  const resource = useResource(`security:${period}`, (signal) => api(`/security?${new URLSearchParams(logPeriod(period))}`, { signal }),
    { events: ['security', 'alerts'], every: long ? 30000 : 4000, poll: long ? 60000 : 15000 });
  const { data, error, previous: stale } = resource;
  // Counts and the chart change less often than the decision rows.
  const figures = useHeld(data, resource.dataKey, long ? 30000 : 10000);
  const loading = !data, skeleton = useDelayed(loading && !error);
  const saved = data?.policy;
  const policy = draft ?? saved;
  const exceptions = saved?.exceptions ?? [];
  const decisions = data?.decisions ?? [];
  const load = resource.reload;
  async function persist(value) {
    await api('/security/policy', { method: 'PUT', body: value });
    mutate(`security:${period}`, (old) => ({ ...old, policy: value }));
    setDraft(null);
    await load();
  }
  async function perform(fn) {
    setBusy(true);
    try { await fn(); } catch (e) { report(e.message, true); } finally { setBusy(false); }
  }
  const dirty = JSON.stringify(saved) !== JSON.stringify(policy);
  const change = (key, value) => setDraft((p) => ({ ...(p ?? saved), [key]: value }));
  const periodLabel = logPeriods.find(([value]) => value === period)[1];
  const counts = figures?.counts, buckets = figures?.buckets ?? [];
  const bounds = logPeriod(period);
  const names = new Map([['catch-all', 'Wildcard / unmatched'], ['management', 'Management'], ...state.routes.map((r) => [r.id, r.name])]);
  const targets = (figures?.services ?? []).filter((s) => s.blocked + s.detected > 0).sort((a, b) => b.blocked - a.blocked || b.detected - a.detected);
  const source = dialog?.kind === 'source' ? groupSources(decisions).find((s) => s.ip === dialog.ip) : null;
  const stoppedTotal = engines.reduce((sum, [key]) => sum + (counts?.sources[key] ?? 0), 0);
  const healthy = data?.available;
  return <section className="monitoring logs-dashboard security-page" aria-label="Security" aria-busy={loading}>
    <ProgressBar active={(stale || loading) && !error} label={`Loading ${periodLabel.toLowerCase()}…`} />
    <LoadError error={error} onRetry={load} busy={resource.fetching} />
    {data?.error && <Alert color="yellow">{data.error}</Alert>}
    {loading && !error && <Paper withBorder className={`security-health placeholder${skeleton ? ' visible' : ''}`} aria-hidden="true" />}
    {!loading && <Paper withBorder className={`security-health ${!healthy ? 'bad' : saved.mode === 'block' ? 'ok' : 'warn'}`}>
      <span className="security-health-icon">{healthy && saved.mode === 'block' ? <ShieldCheck size={20} /> : <ShieldOff size={20} />}</span>
      <div className="security-health-copy">
        <h2>{!healthy ? 'Protection unavailable' : saved.mode === 'block' ? 'Protection is active' : saved.mode === 'monitor' ? 'Monitoring only' : 'Protection is off'}</h2>
        <p>{!healthy ? `Requests follow your configured ${saved.failure === 'allow' ? 'allow' : 'deny'} fallback while CrowdSec recovers.` : saved.mode === 'block' ? 'Malicious HTTP requests are blocked before reaching your services.' : saved.mode === 'monitor' ? 'Threats are recorded. Requests are allowed through.' : 'HTTP inspection and automatic blocking are paused.'}</p>
      </div>
      <div className="security-rules">
        <span>{data.error ? 'Rules need attention' : data.updated ? `Rules updated ${ago(data.updated)}` : 'Rules installed'}</span>
        <small title={data.updated ? formatDateTime(data.updated) : undefined}>{saved.updates ? 'Automatic updates daily' : 'Automatic updates paused'}</small>
      </div>
      <div className="security-health-actions">
        <Button className="secondary small" disabled={busy || data.updating} onClick={() => perform(async () => { await api('/security/update', { method: 'POST' }); await load(); report('Rule update requested'); })}><RefreshCw size={14} />Check for updates</Button>
        <a href="https://docs.crowdsec.net/docs/appsec/intro/" target="_blank" rel="noreferrer">CrowdSec guide <ArrowUpRight size={14} /></a>
      </div>
    </Paper>}
    <div className="security-toolbar">
      <div className="filter-tabs" aria-label="Security views">{[['overview', 'Overview'], ['alerts', 'Alerts'], ['protection', 'Protection'], ['exceptions', 'Allowed addresses'], ['audit', 'Audit logs']].map(([value, label]) => <Button key={value} aria-pressed={tab === value} onClick={() => setTab(value)}>{label}</Button>)}</div>
      {tab === 'overview' && <PeriodPicker label="Security period" periods={logPeriods} value={period} onChange={setPeriod} />}
    </div>
    {tab === 'overview' && loading && !error && <ListSkeleton rows={5} label="Loading security overview" />}
    {tab === 'overview' && !loading && <div className={`security-overview${stale ? ' is-stale' : ''}`}>
      <Paper withBorder className="panel overview">
        <div className="stats">
          <div><span>Blocked requests</span><strong>{number(counts.blocked)}</strong><small>{percent(counts.blocked, counts.inspected)} of inspected HTTP requests</small></div>
          <div><span>Detected threats</span><strong>{number(counts.detected)}</strong><small>Includes blocked and monitor-only matches</small></div>
          <div><span>Active banned IPs</span><strong>{number(data.activeBans)}</strong><small>{number(figures.observedBans)} seen this period</small></div>
          <div><span>Inspected requests</span><strong>{number(counts.inspected)}</strong><small>HTTP traffic across protected services</small></div>
        </div>
        <div className="security-split">
          <div>
            <div className="chart-title"><h2>Over time</h2><Help label="About blocked requests">Each column is one slot of the period. Blocked and inspected requests have separate scales, so a small share of blocked traffic stays visible.</Help></div>
            <BlockedChart buckets={buckets} from={Date.parse(bounds.from)} to={Date.parse(bounds.to)} />
          </div>
          <div>
            <div className="chart-title"><h2>What we stopped</h2><Help label="Detection sources">WAF inspects requests. Behavior identifies repeated abuse. Reputation uses known malicious IP decisions. Select one to list its sources.</Help></div>
            <div className="engine-list">
              {engines.filter(([key]) => key !== 'Availability' || counts.sources[key]).map(([key, label]) => {
                const value = counts.sources[key] ?? 0, active = decisionFilters.engine?.value?.[0] === key;
                return (
                  <button type="button" key={key} aria-pressed={active} onClick={() => setDecisionFilters((old) => {
                    const { engine: _engine, ...rest } = old;
                    return active ? rest : { ...rest, engine: { op: 'in', value: [key] } };
                  })}>
                    <span>{label}<b>{number(value)}</b></span>
                    <i className="volume"><i style={{ width: `${stoppedTotal ? value / stoppedTotal * 100 : 0}%` }} /></i>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </Paper>
      {targets.length > 0 && <ValueMenu fields={[{ field: 'service', label: 'Service' }]} filters={decisionFilters} onChange={setDecisionFilters}>
      <Paper withBorder className="panel">
        <div className="panel-head"><h2>Where they aimed</h2><span className="muted">{periodLabel}</span></div>
        <div className="targets">
          <div className="targets-head" aria-hidden="true"><span>Service</span><span>Blocked</span><span /><span>Detected only</span><span>Inspected</span></div>
          {targets.map((t) => (
            <div key={t.service}>
              {/* An older edge does not say which service a decision was about. */}
              <span>{decisions.some((d) => d.service)
                ? <Value field="service" value={t.service} label={names.get(t.service) ?? 'Previous route'} />
                : names.get(t.service) ?? 'Previous route'}</span>
              <span><b>{number(t.blocked)}</b> <small>{percent(t.blocked, t.inspected)}</small></span>
              <i className="volume"><i style={{ width: `${t.blocked / Math.max(1, targets[0].blocked) * 100}%` }} /></i>
              <span>{number(t.detected)}</span>
              <span className="muted">{number(t.inspected)}</span>
            </div>
          ))}
        </div>
      </Paper>
      </ValueMenu>}
      <Sources names={names} decisions={decisions} filters={decisionFilters} setFilters={setDecisionFilters} query={query} setQuery={setQuery} onOpen={(ip) => setDialog({ kind: 'source', ip })} />
    </div>}
    {tab === 'alerts' && <Monitoring key="alerts" state={state} view="alert" serviceFilter />}
    {tab === 'audit' && <Monitoring key="audit" state={state} audit serviceFilter />}
    {tab === 'protection' && !loading && <form onSubmit={(e) => { e.preventDefault(); perform(async () => { await persist(policy); report('Protection settings saved'); }); }}>
      <div className="security-settings-grid"><Paper withBorder className="panel"><Stack gap="xl"><div><h2>Protection policy</h2><p>Choose how suspicious HTTP traffic is handled.</p></div>
        <Select label="Default protection" description="Applies to HTTP services unless overridden below." value={policy.mode} onChange={(value) => change('mode', value)} allowDeselect={false} data={modes} />
        {policy.mode !== 'block' && <Alert color="yellow">{policy.mode === 'monitor' ? 'Monitor only records IP reputation and behavioral threats. AppSec inspection is skipped because CrowdSec AppSec can issue IP bans.' : 'Off stops inspection and blocking for services using the default policy.'}</Alert>}
        <Select label="IP ban duration" description="Default for locally detected behavioral abuse. Reputation decisions keep their upstream expiry." value={policy.duration} onChange={(value) => change('duration', value)} allowDeselect={false} data={[{ value: '1h', label: '1 hour' }, { value: '4h', label: '4 hours' }, { value: '24h', label: '24 hours' }]} />
        <Select label="If the security engine is unavailable" description="Choose between service availability and strict enforcement." value={policy.failure} onChange={(value) => change('failure', value)} allowDeselect={false} data={[{ value: 'allow', label: 'Allow requests and raise an alert' }, { value: 'deny', label: 'Deny requests until the engine recovers' }]} />
      </Stack></Paper><Paper withBorder className="panel"><Stack gap="xl"><div><h2>Detection & updates</h2><p>Use maintained CrowdSec rules and reputation data.</p></div>
        {[['waf', 'Web application firewall', 'Inspect paths, query strings, headers, and supported request bodies for exploits.'], ['behavior', 'Behavioral detection', 'Detect scanning, repeated failures, and abusive request patterns.'], ['reputation', 'Community IP reputation', 'Apply CrowdSec decisions for known malicious IP addresses.'], ['updates', 'Automatic rule updates', 'Check daily, apply new rules, and alert if an update fails.']].map(([key, label, description]) => <Switch key={key} label={label} description={description} checked={policy[key]} onChange={(e) => change(key, e.currentTarget.checked)} />)}
        <div><h3>WAF compatibility exceptions</h3><p>Allow these application methods for their specific endpoints. Other WAF checks still apply.</p>
          {[['socketIo', 'Socket.IO plain text requests', 'Skip CRS rule 920420 for plain text POSTs to /socket.io/.'], ['cs2AdminConfigPut', 'CS2 panel config update', 'Skip only CRS method rule 911100 for PUT to cs2.krychlic.com/api/skins/admin/config. Other WAF rules still inspect the request.'], ['immichMethods', 'Immich API methods', 'Skip only CRS method rule 911100 for PUT, PATCH, and DELETE on immich.krychlic.com. Other WAF rules still inspect the request.']].map(([key, label, description]) => <Switch key={key} mt="md" label={label} description={description} checked={policy.appsecExceptions?.[key] ?? true} onChange={(e) => change('appsecExceptions', { ...policy.appsecExceptions, [key]: e.currentTarget.checked })} />)}
        </div>
      </Stack></Paper></div>
      <Paper withBorder className="panel security-route-policy"><div className="panel-head"><h2>Service overrides</h2><Help label="About service overrides">Use monitor only while tuning IP reputation and behavioral rules. AppSec inspection is skipped in monitor and off modes because CrowdSec AppSec can create IP bans. Off also skips all other inspection for that service.</Help></div><p>Temporarily relax a service without changing protection everywhere else.</p>
        {[...state.routes.filter((r) => ['http', 'static', 'redirect'].includes(r.kind)), { id: 'catch-all', name: 'Unmatched hosts', hostname: 'Default and wildcard catch-all' }].map((r) => <div className="security-policy-row" key={r.id}><div><h3>{r.name}</h3><span className="muted">{r.hostname}</span></div><Select aria-label={`${r.name} protection`} value={policy.routes[r.id] ?? 'inherit'} onChange={(value) => change('routes', { ...policy.routes, [r.id]: value })} allowDeselect={false} data={[{ value: 'inherit', label: 'Use default' }, ...modes]} /></div>)}
      </Paper><Group className="security-save" justify="flex-end"><span className="muted" role="status">{dirty ? 'Unsaved changes' : 'All changes saved'}</span><Button className="secondary" disabled={!dirty || busy} onClick={() => setDraft(null)}>Discard</Button><Button className="primary" type="submit" disabled={!dirty || busy}>Save protection</Button></Group>
    </form>}
    {tab === 'exceptions' && !loading && <Paper withBorder className="panel"><div className="panel-head"><h2>Allowed addresses</h2><Button className="primary" onClick={() => setDialog({ kind: 'allow' })}><Plus size={16} />Allow address</Button></div><p>Trusted addresses bypass WAF and IP blocking across HTTP services. Allow only addresses you control.</p>
      {exceptions.map((item) => <div className="security-policy-row" key={item.ip}><div><h3><code>{item.ip}</code></h3><p>{item.note || 'No note'} · All HTTP services</p></div><Button className="icon-button" aria-label={`Remove ${item.ip}`} onClick={() => setDialog({ kind: 'remove', ip: item.ip })}><Trash2 size={16} /></Button></div>)}{!exceptions.length && <p>No allowed addresses. All clients follow the protection policy.</p>}
    </Paper>}
    {source && <SourceDrawer source={source} allowed={exceptions.some((e) => e.ip === source.ip)} busy={busy} onClose={() => setDialog(null)}
      onAllow={() => setDialog({ kind: 'allow', ip: source.ip })}
      onRelease={() => perform(async () => { await releaseBan(source.ip); await load(); setDialog(null); report('IP ban removed'); })} />}
    {dialog?.kind === 'allow' && <AllowDialog address={dialog.ip} onClose={() => setDialog(null)} onAllow={async (ip, note) => {
      if (exceptions.some((item) => item.ip === ip)) return 'This address is already allowed.';
      await allowAddress(saved, ip, note);
      setDraft(null); await load(); report('Address allowed');
    }} />}
    {dialog?.kind === 'remove' && <Modal title="Remove allowed address" onClose={() => setDialog(null)}><p><code>{dialog.ip}</code> will be inspected and may be blocked by the protection policy.</p><Group justify="flex-end"><Button className="secondary" onClick={() => setDialog(null)}>Cancel</Button><Button className="primary" disabled={busy} onClick={() => perform(async () => { await persist({ ...saved, exceptions: exceptions.filter((e) => e.ip !== dialog.ip) }); setDialog(null); report('Allowed address removed'); })}>Remove address</Button></Group></Modal>}
  </section>;
}
