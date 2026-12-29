import React from 'react';
import { UnstyledButton } from '@mantine/core';
import { Globe, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from './controls.jsx';
import { EmptyState, RowMenu, Status } from './list.jsx';
import { formatDateTime as when } from './date-time.js';
import { daysLeft, domainStatus, routesOnDomain } from './routes.js';

export default function DomainsPage({ domains, routes, working, onAdd, onEdit, onCheck, onDelete, onEditRoute }) {
  if (!domains.length)
    return (
      <EmptyState icon={Globe} title="No domains"
        action={<Button className="primary" onClick={onAdd}><Plus size={16} />Add domain</Button>}>
        Add a domain to get its certificate and publish websites on it.
      </EmptyState>
    );
  return (
    <div className="data-list domain-list">
      <div className="data-head" aria-hidden="true">
        <span>Certificate</span><span>Domain</span><span>Expires</span><span>Last check</span><span>Routes</span><span />
      </div>
      {domains.map((d) => {
        const status = domainStatus(d), days = daysLeft(d.expires), used = routesOnDomain(routes, d, domains);
        return (
          <section className="data-row domain-row" key={d.name}>
            <div className="cell-status"><Status tone={status.tone}>{status.label}</Status></div>
            <div className="cell-name">
              <h2><UnstyledButton className="row-open" onClick={() => onEdit(d)}>{d.name}</UnstyledButton></h2>
              <small><code>{d.subdomains ? `${d.name}, *.${d.name}` : d.name}</code></small>
            </div>
            <div className="cell-fact" data-label="Expires">
              {when(d.expires)}
              {days !== null && days >= 0 && <small>in {days} days</small>}
            </div>
            <div className="cell-fact" data-label="Last check">{when(d.lastCheck)}</div>
            <div className="cell-routes" data-label="Routes">
              {used.map((route) => (
                <UnstyledButton key={route.id} className="route-link" onClick={() => onEditRoute(route)}>{route.name}</UnstyledButton>
              ))}
              {!used.length && <span className="muted">None</span>}
            </div>
            <div className="cell-actions">
              <Button className="secondary small" loading={working[`check:${d.name}`]}
                aria-label={`Check certificate for ${d.name}`} onClick={() => onCheck(d)}>
                <RefreshCw size={14} />Check
              </Button>
              <RowMenu label={`Actions for ${d.name}`} items={[
                { label: 'Edit', icon: Pencil, onClick: () => onEdit(d) },
                { label: 'Delete', icon: Trash2, danger: true, onClick: () => onDelete(d) },
              ]} />
            </div>
            {d.staging && <p className="cell-note hint">Test certificate. Disable staging in Settings to enable routes.</p>}
            {d.error && <p className="cell-note error-text" role="alert">{d.error}</p>}
          </section>
        );
      })}
    </div>
  );
}
