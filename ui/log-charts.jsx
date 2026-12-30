// Traffic over time and the per-service breakdown.
import React, { useId, useRef, useState } from 'react';
import { Select } from '@mantine/core';
import { ArrowDown, ArrowUp, Filter } from 'lucide-react';
import { logSelection, logSelectionIndices } from './log-period.js';
import { formatDateTime, number, percent } from './format.js';
import { Value } from './values.jsx';
import { Button } from './controls.jsx';
import { useRemembered } from './resource.js';
import { nextSort, serviceSorts, sortServices } from './service-sort.js';

const WIDTH = 1000, LEFT = 44, RIGHT = 992, TOP = 10, MID = 122, ERRORS_TOP = 146, BOTTOM = 196, HEIGHT = 218;
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
function nice(value) {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 3, 4, 5, 6, 8, 10].map((n) => n * power).find((n) => n >= value);
}

/** Two aligned panels with their own scales: volume above, errors below, so failures stay visible. */
export function TrafficChart({ summary, periodLabel, selection = null, onSelectionChange }) {
  const id = useId(), [hover, setHover] = useState(null), [draft, setDraft] = useState(null), drag = useRef(null);
  const buckets = summary?.buckets ?? [], n = Math.max(1, buckets.length), slot = (RIGHT - LEFT) / n;
  const peak = nice(Math.max(4, ...buckets.map((b) => b.requests)));
  const errorPeak = nice(Math.max(4, ...buckets.map((b) => b.clientErrors + b.serverErrors)));
  const x = (i) => LEFT + (i + .5) * slot, y = (v) => MID - v / peak * (MID - TOP), h = (v) => v / errorPeak * (BOTTOM - ERRORS_TOP);
  const line = buckets.map((b, i) => `${i ? 'L' : 'M'} ${x(i)} ${y(b.requests)}`).join(' ');
  const interval = draft ?? selection, indices = logSelectionIndices(summary, interval);
  const edge = (i) => LEFT + i * slot;
  const shown = hover !== null && buckets[hover] ? hover : null;
  const reading = shown === null ? summary?.totals : buckets[shown];
  const step = summary?.step ?? 60000;
  const per = step < 3600000 ? `${Math.round(step / 60000)} min` : `${Math.round(step / 3600000)} h`;
  const at = (i) => formatDateTime(buckets[i].minute * 60000);
  function pointerIndex(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(buckets.length - 1, Math.floor(((e.clientX - rect.left) * WIDTH / rect.width - LEFT) / slot)));
  }
  function pointerMove(e) {
    const index = pointerIndex(e);
    setHover(index);
    if (!drag.current) return;
    const { mode, anchor, initial } = drag.current;
    let first = anchor, last = index;
    if (mode === 'start') { first = index; last = initial[1]; }
    if (mode === 'end') { first = initial[0]; last = index; }
    if (mode === 'move') {
      const delta = Math.max(-initial[0], Math.min(buckets.length - 1 - initial[1], index - anchor));
      first = initial[0] + delta; last = initial[1] + delta;
    }
    setDraft(logSelection(summary, first, last));
    drag.current.interval = logSelection(summary, first, last);
    drag.current.moved ||= index !== anchor;
  }
  return (
    <div className="traffic">
      <div className="traffic-reading" aria-live="off">
        <span className="when">{shown === null ? (interval ? `Selected ${formatDateTime(interval.from)} – ${formatDateTime(interval.to)}` : `${periodLabel} · per ${per}`) : `${at(shown)} · ${per}`}</span>
        <span><i className="key requests" />Requests <b>{reading ? number(reading.requests) : '—'}</b></span>
        <span><i className="key warn" />4xx <b>{reading ? number(reading.clientErrors) : '—'}</b></span>
        <span><i className="key bad" />5xx <b>{reading ? number(reading.serverErrors) : '—'}</b></span>
      </div>
      <div className="traffic-plot">
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role={onSelectionChange ? 'group' : 'img'}
          aria-label={`Traffic for ${periodLabel}: ${summary?.totals.requests ?? 0} completed requests or sessions, ${summary?.totals.clientErrors ?? 0} client errors, ${summary?.totals.serverErrors ?? 0} server errors. Drag to select an interval.`}
          onPointerDown={(e) => {
            if (!onSelectionChange || !buckets.length || e.button !== 0) return;
            e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { mode: e.target.dataset.handle ?? 'new', anchor: pointerIndex(e), initial: indices, moved: false };
          }} onPointerMove={pointerMove} onPointerLeave={() => setHover(null)}
          onPointerUp={(e) => {
            const current = drag.current;
            if (!current) return;
            pointerMove(e);
            if (current.moved) onSelectionChange(current.interval);
            drag.current = null; setDraft(null); e.currentTarget.releasePointerCapture(e.pointerId);
          }} onPointerCancel={() => { drag.current = null; setDraft(null); }}>
          <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="var(--ok)" stopOpacity=".22" /><stop offset="100%" stopColor="var(--ok)" stopOpacity=".02" /></linearGradient></defs>
          {[TOP, (TOP + MID) / 2, MID, ERRORS_TOP, BOTTOM].map((v) => <line key={v} x1={LEFT} x2={RIGHT} y1={v} y2={v} className="grid-line" />)}
          {buckets.length > 0 && <>
            <path d={`${line} L ${x(buckets.length - 1)} ${MID} L ${x(0)} ${MID} Z`} fill={`url(#${id})`} />
            <path d={line} className="requests-line" />
            {buckets.map((b, i) => {
              const client = h(b.clientErrors), server = h(b.serverErrors), width = Math.max(1, slot - 2), left = edge(i) + 1;
              return <g key={b.minute}>
                {client > 0 && <rect x={left} width={width} y={BOTTOM - Math.max(1, client)} height={Math.max(1, client)} fill="var(--warn)" />}
                {server > 0 && <rect x={left} width={width} y={BOTTOM - client - Math.max(2, server)} height={Math.max(2, server)} fill="var(--bad)" />}
              </g>;
            })}
            {shown !== null && <line x1={x(shown)} x2={x(shown)} y1={TOP} y2={BOTTOM} className="hover-line" />}
            <rect x={LEFT} y={TOP} width={RIGHT - LEFT} height={BOTTOM - TOP} fill="transparent" />
            {indices && <>
              <rect x={LEFT} y={TOP} width={edge(indices[0]) - LEFT} height={BOTTOM - TOP} className="selection-mask" />
              <rect x={edge(indices[1] + 1)} y={TOP} width={Math.max(0, RIGHT - edge(indices[1] + 1))} height={BOTTOM - TOP} className="selection-mask" />
              <rect x={edge(indices[0])} y={TOP} width={edge(indices[1] + 1) - edge(indices[0])} height={BOTTOM - TOP} className="selection-area" data-handle="move" />
              {indices.map((index, i) => <rect key={i} x={edge(index + i) - 4} y={TOP} width="8" height={BOTTOM - TOP} className="selection-handle" data-handle={i ? 'end' : 'start'}
                role="slider" tabIndex={0} aria-label={i ? 'Interval end' : 'Interval start'} aria-valuemin={0} aria-valuemax={buckets.length - 1} aria-valuenow={index}
                aria-valuetext={formatDateTime(i ? interval.to : interval.from)} onKeyDown={(e) => {
                  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
                  e.preventDefault();
                  const next = [...indices]; next[i] = Math.max(i ? next[0] : 0, Math.min(i ? buckets.length - 1 : next[1], index + (e.key === 'ArrowLeft' ? -1 : 1)));
                  onSelectionChange(logSelection(summary, ...next));
                }} />)}
            </>}
          </>}
        </svg>
        {/* Labels are HTML so they keep their size while the plot stretches. */}
        {[[TOP, peak], [(TOP + MID) / 2, peak / 2], [MID, 0], [ERRORS_TOP, errorPeak], [BOTTOM, 0]].map(([v, value], i) =>
          <span key={i} className="axis-y" style={{ top: `${v / HEIGHT * 100}%` }}>{compact.format(value)}</span>)}
        <span className="axis-title" style={{ top: `${(ERRORS_TOP - 11) / HEIGHT * 100}%` }}>Errors</span>
        {buckets.length > 0 && <div className="axis-x"><span>{at(0)}</span><span>{at(Math.floor(buckets.length / 2))}</span><span>{at(buckets.length - 1)}</span></div>}
      </div>
    </div>
  );
}

function Sparkline({ series = [], label }) {
  const peak = Math.max(1, ...series.map(([requests]) => requests)), errors = Math.max(1, ...series.map(([, e]) => e), peak / 4);
  const x = (i) => i / Math.max(1, series.length - 1) * 100;
  return (
    <svg className="sparkline" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label={label}>
      <path d={series.map(([v], i) => `${i ? 'L' : 'M'} ${x(i)} ${23 - v / peak * 21}`).join(' ')} />
      {series.map(([, e], i) => e > 0 && <line key={i} x1={x(i)} x2={x(i)} y1="24" y2={24 - Math.max(2, e / errors * 14)} />)}
    </svg>
  );
}

// Activity is a picture of the requests column, so it is the one column without an order of its own.
const columns = [...serviceSorts.slice(0, 2), ['activity', 'Activity'], ...serviceSorts.slice(2)];

/** One row per service: volume, trend, health, and its share of each kind of response. */
export function ServiceTable({ breakdown = [], names, onResponses }) {
  const [sort, setSort] = useRemembered('logs:service-sort', { key: 'requests', dir: 'desc' }), [all, setAll] = useState(false);
  const rows = breakdown.map((item) => {
    const requests = item.success + item.clientErrors + item.serverErrors;
    return { ...item, requests, name: names.get(item.service) ?? `Previous route · ${item.service.slice(0, 8)}`, successRate: requests ? item.success / requests : 0 };
  }).filter((row) => row.requests > 0);
  const total = (key) => rows.reduce((sum, row) => sum + row[key], 0);
  const totals = { requests: total('requests'), success: total('success'), clientErrors: total('clientErrors'), serverErrors: total('serverErrors') };
  const top = Math.max(1, ...rows.map((r) => r.requests));
  const sorted = sortServices(rows, sort);
  const shown = all ? sorted : sorted.slice(0, 10);
  const ascending = sort.dir === 'asc', Direction = ascending ? ArrowUp : ArrowDown;
  const share = (row, key, tone) => {
    const what = key === 'success' ? 'successful' : key === 'clientErrors' ? 'client error' : 'server error';
    const body = <><b>{number(row[key])}</b><small>{percent(row[key], totals[key])}</small></>;
    const className = `share${row[key] && tone ? ` tone-${tone}` : ''}`;
    const title = `${percent(row[key], totals[key])} of all ${what} responses`;
    return !row[key] ? <span className={className} title={title}>{body}</span> : (
      <Value className={className} title={title} value="" heading={row.name} label={`${number(row[key])} ${what}`} copy={String(row[key])}
        actions={[{ label: 'Show these requests', icon: Filter, onClick: () => onResponses(row.service, key) }]}>{body}</Value>
    );
  };
  if (!rows.length) return <p className="event-empty">No responses in this period.</p>;
  return (<>
    {/* Phones have no column header, so the same choice is a select and a direction button. */}
    <div className="services-sort">
      <Select aria-label="Sort services by" value={sort.key} allowDeselect={false} onChange={(key) => setSort(nextSort({}, key))}
        data={serviceSorts.map(([value, label]) => ({ value, label }))} />
      <Button className="secondary" aria-label={`${ascending ? 'Ascending' : 'Descending'} order. Reverse it`} onClick={() => setSort(nextSort(sort, sort.key))}>
        <Direction size={16} />{ascending ? 'Ascending' : 'Descending'}
      </Button>
    </div>
    <div className="services" role="table" aria-label="Responses by service">
      <div className="services-head" role="row">
        {columns.map(([key, label]) => (
          <span key={key} role="columnheader" aria-sort={sort.key === key ? (ascending ? 'ascending' : 'descending') : undefined}>
            {key === 'activity' ? label : (
              <button type="button" onClick={() => setSort(nextSort(sort, key))}>
                {label}{sort.key === key ? <Direction size={12} /> : <ArrowDown className="sort-hint" size={12} />}
              </button>
            )}
          </span>
        ))}
      </div>
      {shown.map((row) => (
        <div className="services-row" role="row" key={row.service}>
          <span role="cell" className="services-name"><Value field="service" value={row.service} label={row.name} /></span>
          <span role="cell" className="services-requests"><b>{number(row.requests)}</b><i className="volume"><i style={{ width: `${row.requests / top * 100}%` }} /></i></span>
          <span role="cell" className="services-activity"><Sparkline series={row.series} label={`${row.name} activity over the period`} /></span>
          <span role="cell" className={`services-rate tone-${row.successRate < .9 ? (row.serverErrors / row.requests > .05 ? 'bad' : 'warn') : 'none'}`}>{percent(row.success, row.requests)}<small> ok</small></span>
          <span role="cell" className="services-success">{share(row, 'success')}</span>
          <span role="cell" className="services-client">{share(row, 'clientErrors', 'warn')}</span>
          <span role="cell" className="services-server">{share(row, 'serverErrors', 'bad')}</span>
        </div>
      ))}
      {rows.length > 10 && <button type="button" className="services-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length} services`}</button>}
    </div>
  </>);
}
