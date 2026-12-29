// One filter language for every table: search, a filter builder, quick filters and removable chips.
import React, { useState } from 'react';
import { Checkbox, Group, Popover, Select, Stack, TextInput, UnstyledButton } from '@mantine/core';
import { Search, ListFilter, ChevronDown, ChevronLeft, X } from 'lucide-react';
import { Button } from './controls.jsx';

const operators = [
  { value: 'contains', label: 'Contains' }, { value: 'equals', label: 'Equals' },
  { value: 'excludes', label: 'Does not equal' }, { value: 'empty', label: 'Is empty' }, { value: 'present', label: 'Is not empty' },
];
const phrases = { contains: 'contains', equals: 'is', excludes: 'is not', empty: 'is empty', present: 'is not empty' };

export function filterText(label, filter) {
  if (filter.op === 'in') return `${label}: ${!filter.value.length ? 'nothing selected'
    : filter.value.length > 3 ? `${filter.value.length} selected` : filter.value.map((v) => v || 'Empty').join(', ')}`;
  return `${label} ${phrases[filter.op]}${['empty', 'present'].includes(filter.op) ? '' : ` ${filter.value}`}`;
}

/** Choice fields offer checkboxes; everything else an operator and a value. */
export function FilterEditor({ label, filter, choices, onChange, onDone }) {
  const [op, setOp] = useState(filter && filter.op !== 'in' ? filter.op : 'contains'),
    [value, setValue] = useState(filter && filter.op !== 'in' ? filter.value : '');
  if (choices) {
    const values = [...new Set([...choices, ...(filter?.op === 'in' ? filter.value : [])])].sort();
    const selected = !filter ? values : filter.op === 'in' ? filter.value
      : values.filter((v) => (filter.op === 'equals') === (v === filter.value));
    return (
      <>
        <Group justify="space-between" mb="sm">
          <Button className="text-button small" onClick={() => onChange(null)}>Select all</Button>
          <Button className="text-button small" onClick={() => onChange({ op: 'in', value: [] })}>Deselect all</Button>
        </Group>
        <div className="filter-choices">
          {values.map((option) => (
            <Checkbox key={option} label={option || 'Empty'} checked={selected.includes(option)} onChange={(e) => {
              const next = e.currentTarget.checked ? [...new Set([...selected, option])] : selected.filter((v) => v !== option);
              onChange(next.length === values.length ? null : { op: 'in', value: next });
            }} />
          ))}
          {!values.length && <span className="muted">No values in this period.</span>}
        </div>
      </>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); onChange({ op, value }); onDone(); }}>
      <Stack gap="sm">
        <Select label={`${label} filter`} value={op} allowDeselect={false} onChange={setOp} comboboxProps={{ withinPortal: false }} data={operators} />
        {!['empty', 'present'].includes(op) && <TextInput label="Value" value={value} onChange={(e) => setValue(e.currentTarget.value)} data-autofocus autoFocus />}
        <Group justify="space-between">
          <Button className="text-button" onClick={() => { onChange(null); onDone(); }}>Clear</Button>
          <Button className="primary" type="submit">Apply</Button>
        </Group>
      </Stack>
    </form>
  );
}

/** fields: [{ field, label, choices? }] */
export function FilterMenu({ fields, filters, onChange }) {
  const [opened, setOpened] = useState(false), [field, setField] = useState(null);
  const current = fields.find((f) => f.field === field);
  const count = Object.keys(filters).length;
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" shadow="md" width={300} trapFocus>
      <Popover.Target>
        <Button className="secondary filter-button" aria-label="Add filter" onClick={() => { setField(null); setOpened(!opened); }}>
          <ListFilter size={15} /><span>Filter</span>{count > 0 && <b>{count}</b>}
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        {current ? (
          <>
            <UnstyledButton className="filter-back" onClick={() => setField(null)}><ChevronLeft size={15} />{current.label}</UnstyledButton>
            <FilterEditor key={current.field} label={current.label} filter={filters[current.field]} choices={current.choices}
              onChange={(filter) => onChange(current.field, filter)} onDone={() => setOpened(false)} />
          </>
        ) : (
          <div className="filter-fields">
            {fields.map((f) => (
              <UnstyledButton key={f.field} aria-label={`Filter ${f.label}`} onClick={() => setField(f.field)}>
                {f.label}{filters[f.field] && <small>{filterText('', filters[f.field]).replace(/^:? /, '')}</small>}
              </UnstyledButton>
            ))}
          </div>
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

export function Chip({ children, onRemove, label, editor }) {
  const [opened, setOpened] = useState(false);
  const body = <button type="button" className="chip-body" onClick={() => setOpened(!opened)} disabled={!editor}>{children}</button>;
  return (
    <span className="chip">
      {editor ? (
        <Popover opened={opened} onChange={setOpened} position="bottom-start" shadow="md" width={300} trapFocus>
          <Popover.Target>{body}</Popover.Target>
          <Popover.Dropdown>{opened && editor(() => setOpened(false))}</Popover.Dropdown>
        </Popover>
      ) : body}
      <button type="button" className="chip-remove" aria-label={`Remove filter: ${label}`} onClick={onRemove}><X size={13} /></button>
    </span>
  );
}

export function FilterChips({ fields, filters, onChange }) {
  return Object.entries(filters).map(([field, filter]) => {
    const item = fields.find((f) => f.field === field) ?? { field, label: field };
    const text = filterText(item.label, filter);
    return (
      <Chip key={field} label={text} onRemove={() => onChange(field, null)} editor={(done) => (
        <FilterEditor label={item.label} filter={filter} choices={item.choices} onChange={(next) => onChange(field, next)} onDone={done} />
      )}>{text}</Chip>
    );
  });
}

export function SearchBox({ placeholder, onSearch }) {
  const [value, setValue] = useState('');
  return (
    <form className="search-box" role="search" onSubmit={(e) => {
      e.preventDefault();
      if (value.trim()) onSearch(value.trim());
      setValue('');
    }}>
      <TextInput aria-label={placeholder} placeholder={placeholder} leftSection={<Search size={15} />} enterKeyHint="search"
        value={value} onChange={(e) => setValue(e.currentTarget.value)} />
    </form>
  );
}

export function ServicePicker({ names, services, onChange }) {
  return (
    <Popover position="bottom-start" shadow="md" width={300}>
      <Popover.Target>
        <Button className="secondary service-picker">
          <span>{services === null ? 'All services' : services.length === 1 ? names.get(services[0]) ?? '1 service' : `${services.length} services`}</span>
          <ChevronDown size={14} />
        </Button>
      </Popover.Target>
      <Popover.Dropdown>
        <Group justify="space-between" mb="sm">
          <Button className="text-button small" onClick={() => onChange(null)}>Select all</Button>
          <Button className="text-button small" onClick={() => onChange([])}>Deselect all</Button>
        </Group>
        <div className="filter-choices">
          {[...names].map(([id, name]) => (
            <Checkbox key={id} label={name} checked={services === null || services.includes(id)} onChange={(e) => {
              const checked = e.currentTarget.checked;
              onChange((old) => (checked ? [...new Set([...(old ?? names.keys()), id])] : [...(old ?? names.keys())].filter((v) => v !== id)));
            }} />
          ))}
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}

const shortPeriods = { hour: '1 h', day: '24 h', week: '7 d', month: '30 d', today: 'Today' };
/** A one-tap segmented control on desktop; a select where there is no room. */
export function PeriodPicker({ periods, value, onChange, label = 'Period', custom = false }) {
  return (
    <div className="period-picker">
      <div className="segmented" role="group" aria-label={label}>
        {periods.map(([id, name]) => (
          <button key={id} type="button" aria-pressed={!custom && value === id} title={name} onClick={() => onChange(id)}>{shortPeriods[id]}</button>
        ))}
      </div>
      <Select className="period-select" aria-label={label} value={custom ? 'custom' : value} allowDeselect={false}
        data={[...periods.map(([id, name]) => ({ value: id, label: name })), ...(custom ? [{ value: 'custom', label: 'Custom', disabled: true }] : [])]}
        onChange={(next) => next !== 'custom' && onChange(next)} />
    </div>
  );
}
