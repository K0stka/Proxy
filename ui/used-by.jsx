// "Used by" lists stay one compact row: a few names, the rest one click away.
import React, { useState } from 'react';
import { Popover, TextInput, UnstyledButton } from '@mantine/core';
import { Search } from 'lucide-react';

const Link = ({ item, onPick }) => (
  <UnstyledButton className="route-link" aria-label={item.ariaLabel} title={item.label} onClick={() => { onPick?.(); item.onClick(); }}>
    <span>{item.label}</span>{item.note && <small>{item.note}</small>}
  </UnstyledButton>
);

export default function UsedBy({ items, limit = 5, noun = 'routes', empty = null }) {
  const [opened, setOpened] = useState(false), [query, setQuery] = useState('');
  if (!items.length) return empty;
  // Hiding a single name behind a button would save nothing.
  const few = items.length <= limit + 1 ? items : items.slice(0, limit);
  const needle = query.trim().toLowerCase();
  const found = items.filter((item) => item.label.toLowerCase().includes(needle));
  return (
    <>
      {few.map((item) => <Link key={item.key} item={item} />)}
      {few.length < items.length && (
        <Popover opened={opened} onChange={(next) => { setOpened(next); setQuery(''); }} position="bottom-end" shadow="md" width={520} trapFocus returnFocus>
          <Popover.Target>
            <UnstyledButton className="route-link more" aria-expanded={opened} onClick={() => setOpened(!opened)}>
              +{items.length - few.length} more
            </UnstyledButton>
          </Popover.Target>
          <Popover.Dropdown>
            <div className="used-head">
              <strong>{items.length} {noun}</strong>
              <TextInput size="xs" aria-label={`Search ${noun}`} placeholder="Search" leftSection={<Search size={13} />} data-autofocus
                value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
            </div>
            <div className="used-all">
              {found.map((item) => <Link key={item.key} item={item} onPick={() => setOpened(false)} />)}
              {!found.length && <span className="muted">No matches.</span>}
            </div>
          </Popover.Dropdown>
        </Popover>
      )}
    </>
  );
}
