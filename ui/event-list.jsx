// Events as readable rows: grouped by day, repeats collapsed, values clickable, the rest one click away.
import React, { useState } from 'react';
import { Skeleton } from '@mantine/core';
import { ChevronDown, ShieldAlert } from 'lucide-react';
import { Value } from './values.jsx';
import { clock, collapseEvents, formatDateTime, isSuspicious, number, splitUrl, statusTone, threatName } from './format.js';

// CrowdSec scenario ids read as words; the drawer keeps the raw name.
const alertName = (event) => (/^[a-z0-9_-]+\/[a-z0-9_-]+$/i.test(event ?? '') ? threatName(event) : event);
const actionTone = (action) => (action === 'IP ban issued' ? 'bad' : action === 'Request blocked' ? 'warn' : 'none');
const actionLabel = { 'IP ban issued': 'IP ban', 'Request blocked': 'Blocked', 'Detection only': 'Detected' };

/** Method, host and path are separate values of one truncating line. */
function RequestLine({ event }) {
  const { host, path } = splitUrl(event.url);
  return (
    <>
      {event.method && <><Value field="method" value={event.method}><b>{event.method}</b></Value>{' '}</>}
      {host && <Value field="host" value={host} className="muted" />}
      <Value field="path" value={path.split('?')[0]} copy={event.url} title={event.url}>{path}</Value>
    </>
  );
}

const headings = {
  traffic: ['Time', 'Status', 'Request', 'Service', 'Client IP'],
  alert: ['Time', 'Action', 'Alert', 'Service', 'Client IP'],
  audit: ['Time', 'Status', 'Event', 'Details', 'Client IP'],
};

function Row({ event, count, kind, names, onOpen, expand, expanded, child }) {
  const service = names.get(event.service) ?? 'Previous route';
  const suspicious = kind === 'traffic' && isSuspicious(event);
  const tone = kind === 'alert' ? (event.action === 'IP ban issued' || event.status >= 500 ? 'bad' : 'warn')
    : event.status >= 500 ? 'bad' : suspicious || event.severity === 'warning' ? 'warn' : 'none';
  const details = typeof event.details === 'object' && event.details ? JSON.stringify(event.details) : event.details;
  return (
    <div className={`event-row tone-${tone}${child ? ' is-child' : ''}`} onClick={() => onOpen(event)}>
      <button type="button" className="event-time" title={formatDateTime(event.time)} aria-label={`Details of event at ${formatDateTime(event.time)}`}
        onClick={(e) => { e.stopPropagation(); onOpen(event); }}>{clock(event.time)}</button>
      <div className="event-state">
        {kind === 'alert' && event.action
          ? <Value field="action" value={event.action} title={event.action} className={`pill tone-${actionTone(event.action)}`}>
              {actionLabel[event.action] ?? event.action}
            </Value>
          : kind !== 'alert' && event.status ? <Value field="status" value={event.status} className={`pill tone-${statusTone(event.status)}`} />
            : <span className="muted">—</span>}
      </div>
      <div className="event-main">
        {kind === 'traffic' ? (
          <span className="event-url">
            {suspicious && <Value field="suspicious" value="Suspicious" className="event-flag" title="Suspicious">
              <ShieldAlert size={13} aria-label="Suspicious" />
            </Value>}
            {event.url ? <RequestLine event={event} /> : <Value field="event" value={event.event} />}
          </span>
        ) : (
          <>
            <Value field="event" value={event.event} className="event-name">{kind === 'alert' ? alertName(event.event) : null}</Value>
            {event.url && <span className="event-url sub"><RequestLine event={event} />
              {kind === 'alert' && event.status ? <> · <Value field="status" value={event.status} /></> : ''}</span>}
          </>
        )}
      </div>
      <div className="event-service">
        {kind === 'audit' ? (
          <span className="muted">
            {[event.generation && <>Generation <Value field="generation" value={event.generation} /></>,
              event.role && <>role <Value field="role" value={event.role} /></>,
              details && <Value field="details" value={details} />,
              event.severity && event.severity !== 'info' && <Value field="severity" value={event.severity} />]
              .filter(Boolean).map((part, i) => <React.Fragment key={i}>{i > 0 && ' · '}{part}</React.Fragment>)}
            {!event.generation && !event.role && !details && (!event.severity || event.severity === 'info') && '—'}
          </span>
        ) : <Value field="service" value={event.service} label={service} />}
      </div>
      <div className="event-source"><Value field="source" value={event.source} /></div>
      <div className="event-count">
        {count > 1 && (
          <button type="button" aria-expanded={expanded} aria-label={`${count} identical events`}
            onClick={(e) => { e.stopPropagation(); expand(); }}>×{number(count)}<ChevronDown size={12} /></button>
        )}
      </div>
    </div>
  );
}

export default function EventList({ events, kind, names, onOpen, skeleton, empty }) {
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
        const props = { kind, names, onOpen };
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
