// Events as readable rows: grouped by day, repeats collapsed, values clickable, the rest one click away.
import React, { useState } from 'react';
import { Skeleton } from '@mantine/core';
import { ChevronDown, ShieldAlert } from 'lucide-react';
import { clock, collapseEvents, formatDateTime, isSuspicious, number, splitUrl, statusTone, threatName } from './format.js';

// CrowdSec scenario ids read as words; the drawer keeps the raw name.
const alertName = (event) => (/^[a-z0-9_-]+\/[a-z0-9_-]+$/i.test(event ?? '') ? threatName(event) : event);
const actionTone = (action) => (action === 'IP ban issued' ? 'bad' : action === 'Request blocked' ? 'warn' : 'none');

function Value({ field, value, onFilter, className = '', children }) {
  if (value === undefined || value === null || value === '') return <span className={className}>—</span>;
  if (!onFilter) return <span className={className}>{children ?? value}</span>;
  return (
    <button type="button" className={`value ${className}`} title={`Show only ${value}`}
      onClick={(e) => { e.stopPropagation(); onFilter(field, String(value)); }}>{children ?? value}</button>
  );
}

const headings = {
  traffic: ['Time', 'Status', 'Request', 'Service', 'Client IP'],
  alert: ['Time', 'Action', 'Alert', 'Service', 'Client IP'],
  audit: ['Time', 'Status', 'Event', 'Details', 'Client IP'],
};

function Row({ event, count, kind, names, onOpen, onFilter, onService, expand, expanded, child }) {
  const { host, path } = splitUrl(event.url);
  const service = names.get(event.service) ?? 'Previous route';
  const suspicious = kind === 'traffic' && isSuspicious(event);
  const tone = kind === 'alert' ? (event.action === 'IP ban issued' || event.status >= 500 ? 'bad' : 'warn')
    : event.status >= 500 ? 'bad' : suspicious || event.severity === 'warning' ? 'warn' : 'none';
  const request = event.url ? <><b>{event.method}</b> <span className="muted">{host}</span>{path}</> : null;
  return (
    <div className={`event-row tone-${tone}${child ? ' is-child' : ''}`} onClick={() => onOpen(event)}>
      <button type="button" className="event-time" title={formatDateTime(event.time)} aria-label={`Details of event at ${formatDateTime(event.time)}`}
        onClick={(e) => { e.stopPropagation(); onOpen(event); }}>{clock(event.time)}</button>
      <div className="event-state">
        {kind === 'alert' && event.action
          ? <Value field="action" value={event.action} onFilter={onFilter} className={`pill tone-${actionTone(event.action)}`}>
              {event.action === 'IP ban issued' ? 'IP ban' : event.action === 'Request blocked' ? 'Blocked' : event.action}
            </Value>
          : kind !== 'alert' && event.status ? <Value field="status" value={event.status} onFilter={onFilter} className={`pill tone-${statusTone(event.status)}`} />
            : <span className="muted">—</span>}
      </div>
      <div className="event-main">
        {kind === 'traffic' ? (
          <span className="event-url" title={event.url}>
            {suspicious && <span className="event-flag" title="Suspicious"><ShieldAlert size={13} aria-label="Suspicious" /></span>}
            {request ?? event.event}
          </span>
        ) : (
          <>
            <Value field="event" value={event.event} onFilter={onFilter} className="event-name">{kind === 'alert' ? alertName(event.event) : null}</Value>
            {kind === 'alert' && request && <span className="event-url sub" title={event.url}>{request}{event.status ? ` · ${event.status}` : ''}</span>}
            {kind === 'audit' && request && <span className="event-url sub" title={event.url}>{request}</span>}
          </>
        )}
      </div>
      <div className="event-service">
        {kind === 'audit' ? (
          <span className="muted">
            {[event.generation && `Generation ${event.generation}`, event.role && `role ${event.role}`,
              typeof event.details === 'object' ? JSON.stringify(event.details) : event.details,
              event.severity && event.severity !== 'info' && event.severity].filter(Boolean).join(' · ') || '—'}
          </span>
        ) : onService
          ? <button type="button" className="value" title={`Show only ${service}`} onClick={(e) => { e.stopPropagation(); onService(event.service); }}>{service}</button>
          : service}
      </div>
      <div className="event-source"><Value field="source" value={event.source} onFilter={onFilter} /></div>
      <div className="event-count">
        {count > 1 && (
          <button type="button" aria-expanded={expanded} aria-label={`${count} identical events`}
            onClick={(e) => { e.stopPropagation(); expand(); }}>×{number(count)}<ChevronDown size={12} /></button>
        )}
      </div>
    </div>
  );
}

export default function EventList({ events, kind, names, onOpen, onFilter, onService, skeleton, empty }) {
  const [open, setOpen] = useState(() => new Set());
  const toggle = (key) => setOpen((old) => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next; });
  const groups = collapseEvents(events);
  let day = null;
  return (
    <div className={`event-list kind-${kind}`}>
      <div className="event-head" aria-hidden="true">{headings[kind].map((h) => <span key={h}>{h}</span>)}</div>
      {groups.map((group) => {
        const [event] = group.events, expanded = open.has(group.key), heading = group.day !== day;
        day = group.day;
        const props = { kind, names, onOpen, onFilter, onService };
        return (
          <React.Fragment key={group.key}>
            {heading && <h3 className="event-day">{group.day}</h3>}
            <Row {...props} event={event} count={group.events.length} expanded={expanded} expand={() => toggle(group.key)} />
            {expanded && group.events.slice(1).map((e) => <Row {...props} key={e.id} event={e} child />)}
          </React.Fragment>
        );
      })}
      {skeleton && Array.from({ length: 8 }, (_, i) => (
        <div key={i} className="event-row is-skeleton" aria-hidden="true"><Skeleton animate={false} height={12} width={`${40 + (i * 23) % 50}%`} /></div>
      ))}
      {empty && <p className="event-empty">{empty}</p>}
    </div>
  );
}
