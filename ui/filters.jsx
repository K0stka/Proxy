// One filter language for every table: search, a field-by-field value picker, quick filters and chips, all in one row.
import React, { useRef, useState } from 'react';
import { Drawer, Popover, Select, TextInput, UnstyledButton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { Ban, Check, ChevronDown, ChevronLeft, ChevronRight, ListFilter, Search, X } from 'lucide-react';
import { Button } from './controls.jsx';
import {
  alsoShow, clearField, excluded, filterEntries, flipEntry, hiddenText, hide, hideContaining, included,
  isQuick, removeEntry, showContaining, toggleQuick, unhide, unhideContaining, unshow,
} from './filter-model.js';

const usesPhone = () => useMediaQuery('(max-width: 760px)', false, { getInitialValueInEffect: false });
const nameOf = (field, value) => (value === '' ? 'Empty' : field.format?.(value) ?? value);
const fieldState = (filters, field) => ({
  shown: included(filters, field).length + (filters[field]?.op === 'contains' ? 1 : 0),
  hidden: excluded(filters, field).length + hiddenText(filters, field).length,
});

/** Arrow keys move between the rows and the search box. */
function arrows(e) {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  const items = [...e.currentTarget.querySelectorAll('input, [data-row]')];
  const index = items.indexOf(document.activeElement);
  if (index < 0) return;
  e.preventDefault();
  items[Math.max(0, Math.min(items.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
}

/**
 * The values of one field, each to show or hide. `field.values` is [{ value, count? }]; a `text`
 * field also matches whatever is typed, as part of the value.
 */
export function ValueList({ field, filters, onChange, autoFocus = true }) {
  const [query, setQuery] = useState('');
  const key = field.field, shown = included(filters, key), hidden = excluded(filters, key);
  const counts = new Map((field.values ?? []).map((v) => [v.value, v.count]));
  const all = [...new Set([...counts.keys(), ...shown, ...hidden])];
  const needle = query.trim().toLowerCase();
  const found = all.filter((value) => !needle || nameOf(field, value).toLowerCase().includes(needle)).slice(0, 200);
  const toggleShow = (value) => onChange(shown.includes(value) ? unshow(filters, key, value) : alsoShow(filters, key, value));
  const toggleHide = (value) => onChange(hidden.includes(value) ? unhide(filters, key, value) : hide(filters, key, value));
  const contains = filters[key]?.op === 'contains' ? filters[key].value : null;
  const text = query.trim();
  const texts = [...(contains !== null ? [['show', contains]] : []), ...hiddenText(filters, key).map((v) => ['hide', v])];
  const active = fieldState(filters, key);
  return (
    <div className="value-list" onKeyDown={arrows}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!text) return;
        if (field.text) onChange(showContaining(filters, key, text)); else if (found.length) toggleShow(found[0]);
        setQuery('');
      }}>
        <TextInput aria-label={`Search ${field.label} values`} leftSection={<Search size={15} />} data-autofocus={autoFocus || undefined}
          placeholder={field.text ? `Type to match ${field.label.toLowerCase()}` : `Find ${field.label.toLowerCase()}`}
          value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
      </form>
      <div className="value-rows">
        {field.text && text && (
          <>
            <UnstyledButton data-row className="value-typed" onClick={() => { onChange(showContaining(filters, key, text)); setQuery(''); }}>
              <Check size={15} />Show containing <b>{text}</b>
            </UnstyledButton>
            <UnstyledButton data-row className="value-typed hide" onClick={() => { onChange(hideContaining(filters, key, text)); setQuery(''); }}>
              <Ban size={15} />Hide containing <b>{text}</b>
            </UnstyledButton>
          </>
        )}
        {!needle && texts.map(([mode, value]) => (
          <div className={`value-option is-${mode}`} key={`${mode}:${value}`}>
            <span className="value-name">{mode === 'show' ? 'Containing' : 'Hiding all containing'} <b>{value}</b></span>
            <UnstyledButton data-row className="value-hide" aria-label={`Remove ${value}`}
              onClick={() => onChange(mode === 'show' ? removeEntry(filters, { field: key, mode, text: value }) : unhideContaining(filters, key, value))}>
              <X size={15} />
            </UnstyledButton>
          </div>
        ))}
        {found.map((value) => {
          const isShown = shown.includes(value), isHidden = hidden.includes(value), name = nameOf(field, value);
          return (
            <div className={`value-option${isShown ? ' is-show' : isHidden ? ' is-hide' : ''}`} key={value}>
              <UnstyledButton data-row className="value-show" role="checkbox" aria-checked={isShown} aria-label={`Show ${name}`} onClick={() => toggleShow(value)}>
                <i>{isShown && <Check size={12} />}</i>
                <span className="value-name" title={name}>{name}</span>
                {counts.get(value) !== undefined && <small>{counts.get(value)}</small>}
              </UnstyledButton>
              <UnstyledButton data-row className="value-hide" aria-pressed={isHidden} aria-label={`Hide ${name}`} title={isHidden ? 'Stop hiding' : 'Hide'}
                onClick={() => toggleHide(value)}><Ban size={15} /></UnstyledButton>
            </div>
          );
        })}
        {!found.length && !(field.text && text) && <p className="muted">{needle ? 'No matching values.' : 'No values in view. Type to match text.'}</p>}
      </div>
      <div className="value-foot">
        <span className="muted">{active.shown || active.hidden
          ? [active.shown && `${active.shown} shown`, active.hidden && `${active.hidden} hidden`].filter(Boolean).join(' · ')
          : 'Showing everything'}</span>
        <Button className="text-button small" disabled={!active.shown && !active.hidden} onClick={() => onChange(clearField(filters, key))}>Clear</Button>
      </div>
    </div>
  );
}

function FieldList({ fields, filters, current, onPick, phone }) {
  return (
    <div className="filter-fields" onKeyDown={arrows}>
      {fields.map((f) => {
        const Icon = f.icon, { shown, hidden } = fieldState(filters, f.field);
        return (
          <UnstyledButton data-row key={f.field} aria-label={`Filter ${f.label}`} aria-current={current === f.field || undefined} onClick={() => onPick(f.field)}>
            <Icon size={15} />
            <span>{f.label}</span>
            {shown > 0 && <b className="count-show">{shown}</b>}
            {hidden > 0 && <b className="count-hide">{hidden}</b>}
            {phone && <ChevronRight size={15} />}
          </UnstyledButton>
        );
      })}
    </div>
  );
}

/** One-tap filters, at the top of the panel. */
function QuickFilters({ quick, filters, onChange }) {
  if (!quick.length) return null;
  return (
    <div className="quick-filters" role="group" aria-label="Quick filters">
      {quick.map(([label, field, values]) => <button key={label} type="button" aria-pressed={isQuick(filters, field, values)}
        disabled={!values.length} onClick={() => onChange(toggleQuick(filters, field, values))}>{label}</button>)}
    </div>
  );
}

/** fields: [{ field, label, icon, values, text?, format? }]; quick: [[label, field, values]] */
function FilterMenu({ fields, filters, onChange, quick = [], count }) {
  const [opened, setOpened] = useState(false), [field, setField] = useState(null);
  const phone = usesPhone();
  const current = fields.find((f) => f.field === field) ?? (phone ? null : fields[0]);
  const target = (
    <Button className="secondary filter-button" aria-label="Add filter" aria-expanded={opened} onClick={() => { if (phone) setField(null); setOpened(!opened); }}>
      <ListFilter size={15} /><span className="button-text">Filter</span>{count > 0 && <b>{count}</b>}
    </Button>
  );
  const values = current && <ValueList key={current.field} field={current} filters={filters} onChange={onChange} autoFocus={!phone} />;
  if (phone)
    return (
      <>
        {target}
        <Drawer opened={opened} onClose={() => setOpened(false)} position="bottom" size="80%" padding="md"
          title={current ? (
            <UnstyledButton className="filter-back" onClick={() => setField(null)}><ChevronLeft size={17} />{current.label}</UnstyledButton>
          ) : 'Filter'} classNames={{ content: 'filter-sheet' }}>
          {current ? values : <>
            <QuickFilters quick={quick} filters={filters} onChange={onChange} />
            <FieldList fields={fields} filters={filters} onPick={setField} phone />
          </>}
        </Drawer>
      </>
    );
  return (
    <Popover opened={opened} onChange={setOpened} position="bottom-end" shadow="md" width={540} trapFocus returnFocus>
      <Popover.Target>{target}</Popover.Target>
      <Popover.Dropdown className="filter-panel">
        <QuickFilters quick={quick} filters={filters} onChange={onChange} />
        <FieldList fields={fields} filters={filters} current={current?.field} onPick={setField} />
        {values}
      </Popover.Dropdown>
    </Popover>
  );
}

function Chip({ children, onRemove, label, editor, icon: Icon, hidden = false, onFlip }) {
  const [opened, setOpened] = useState(false);
  const body = (
    <button type="button" className="chip-body" title={typeof label === 'string' ? label : undefined} onClick={() => setOpened(!opened)} disabled={!editor}>
      {Icon && <Icon size={13} />}<span>{children}</span>
    </button>
  );
  return (
    <span className={`chip${hidden ? ' is-hide' : ''}${onFlip ? ' flips' : ''}`}>
      {onFlip && (
        <button type="button" className="chip-flip" onClick={onFlip} aria-label={`${hidden ? 'Show only instead' : 'Hide instead'}: ${label}`}
          title={hidden ? 'Hidden. Click to show only this' : 'Shown. Click to hide instead'}>
          {hidden ? <Ban size={13} /> : <Check size={13} />}
        </button>
      )}
      {editor ? (
        <Popover opened={opened} onChange={setOpened} position="bottom-start" shadow="md" width={320} trapFocus>
          <Popover.Target>{body}</Popover.Target>
          <Popover.Dropdown>{opened && editor(() => setOpened(false))}</Popover.Dropdown>
        </Popover>
      ) : body}
      <button type="button" className="chip-remove" aria-label={`Remove filter: ${label}`} onClick={onRemove}><X size={13} /></button>
    </span>
  );
}

/** A pressed quick filter is one chip under its own name; everything else gets a chip per value. */
function filterChips({ fields, filters, onChange, quick }) {
  const fieldOf = (name) => fields.find((f) => f.field === name) ?? { field: name, label: name, icon: ListFilter };
  const pressed = quick.filter(([, field, values]) => isQuick(filters, field, values))
    .filter(([, field], i, all) => all.findIndex((other) => other[1] === field) === i);
  const named = pressed.map(([label, field, values]) => (
    <Chip key={`quick:${field}`} label={label} icon={fieldOf(field).icon}
      onRemove={() => onChange(toggleQuick(filters, field, values))}
      editor={() => <ValueList field={fieldOf(field)} filters={filters} onChange={onChange} />}>
      <b>{label}</b>
    </Chip>
  ));
  const rest = filterEntries(filters).filter((entry) => !(entry.mode === 'show' && pressed.some(([, field]) => field === entry.field)));
  return [...named, ...rest.map((entry) => {
    const field = fieldOf(entry.field);
    const { mode, value, values, text } = entry, hidden = mode === 'hide';
    const what = text !== undefined ? `contains ${text}` : values
      ? (values.length ? `${values.length} values` : 'nothing selected') : nameOf(field, value);
    const label = `${hidden ? 'Hide ' : ''}${field.label}: ${what}`;
    return (
      <Chip key={`${mode}:${entry.field}:${text !== undefined ? `~${text}` : values ? '*' : value}`} label={label} hidden={hidden} icon={field.icon}
        onFlip={values && !values.length ? undefined : () => onChange(flipEntry(filters, entry))}
        onRemove={() => onChange(removeEntry(filters, entry))}
        editor={() => <ValueList field={field} filters={filters} onChange={onChange} />}>
        <em>{field.label}</em>{' '}<b>{what}</b>
      </Chip>
    );
  })];
}

function SearchBox({ placeholder, onSearch }) {
  const [value, setValue] = useState(''), phone = usesPhone();
  return (
    <form className="search-box" role="search" onSubmit={(e) => {
      e.preventDefault();
      if (value.trim()) onSearch(value.trim());
      setValue('');
    }}>
      <TextInput aria-label={placeholder} placeholder={phone ? 'Search' : placeholder} enterKeyHint="search"
        value={value} onChange={(e) => setValue(e.currentTarget.value)} />
    </form>
  );
}

/**
 * The one toolbar above a table. Active filters are chips inside the search field, so filtering does
 * not move the page; narrow screens get one scrolling line of chips under the bar instead.
 * `extra`: chips for what is not a column, as [{ label, text, onRemove }].
 */
export function FilterBar({ className = '', lead, trailing, fields, filters, onChange, quick, extra = [], placeholder, onSearch, onClear }) {
  const chips = [
    ...extra.map(({ label, text, onRemove }) => <Chip key={label} label={label} onRemove={onRemove}>{text}</Chip>),
    ...filterChips({ fields, filters, onChange, quick }),
  ];
  return (
    <div className={`filter-bar ${className}`}>
      {lead}
      <div className="search-field">
        <Search className="search-icon" size={15} aria-hidden="true" />
        {chips.length > 0 && <div className="filter-chips" role="group" aria-label="Active filters">
          {chips}
          <button type="button" className="clear-filters" onClick={onClear}>Clear all</button>
        </div>}
        <SearchBox placeholder={placeholder} onSearch={onSearch} />
      </div>
      <FilterMenu fields={fields} filters={filters} onChange={onChange} quick={quick} count={chips.length} />
      {trailing}
    </div>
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
