// The shared parts of every list page: header, toolbar, status, row menu and empty state.
import React from 'react';
import { ActionIcon, Menu, Select, TextInput } from '@mantine/core';
import { Ellipsis, Search } from 'lucide-react';

export function PageHeader({ title, summary, children }) {
  return (
    <header className="page-heading">
      <h1>{title}</h1>
      {summary && <span className="heading-summary">{summary}</span>}
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

export function Status({ tone, children, title }) {
  return <span className={`status ${tone}`} title={title}>{children}</span>;
}

export function ListSearch({ label, value, onChange }) {
  return (
    <TextInput className="search-box" type="search" aria-label={label} placeholder={label}
      leftSection={<Search size={15} />} value={value} onChange={(e) => onChange(e.currentTarget.value)} />
  );
}

/** One choice out of a few: segmented where there is room, a select on phones. */
export function Segments({ label, options, value, onChange }) {
  return (
    <div className="segments">
      <div className="segmented" role="group" aria-label={label}>
        {options.map(([id, name, count]) => (
          <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}>
            {name}{count !== undefined && <small>{count}</small>}
          </button>
        ))}
      </div>
      <Select className="segments-select" aria-label={label} value={value} allowDeselect={false} onChange={onChange}
        data={options.map(([id, name, count]) => ({ value: id, label: count === undefined ? name : `${name} (${count})` }))} />
    </div>
  );
}

/** Secondary and destructive row actions, so rows stay calm. */
export function RowMenu({ label, items }) {
  return (
    <Menu position="bottom-end" withinPortal shadow="md" width={200}>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" size="lg" aria-label={label}><Ellipsis size={18} /></ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {items.map(({ label: name, icon: Icon, danger, ...item }) => (
          <Menu.Item key={name} {...item} color={danger ? 'red' : undefined} leftSection={<Icon size={15} />}>{name}</Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

export function EmptyState({ icon: Icon, title, children, action }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon size={22} /></span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
