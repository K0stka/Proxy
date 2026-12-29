// Any value in a table can be clicked: one small menu to show only it, hide it or copy it.
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Menu, Portal } from '@mantine/core';
import { Ban, Check, Copy, Filter, ListPlus, Undo2 } from 'lucide-react';
import { useToast } from './toasts.jsx';
import { alsoShow, excluded, hide, included, showOnly, unhide, unshow } from './filter-model.js';

const Context = createContext(null);

/** `fields` supply names and icons; `filters` and `onChange` are what the menu edits. */
export function ValueMenu({ fields, filters, onChange, children }) {
  const [menu, setMenu] = useState(null);
  const anchor = useRef(null);
  const report = useToast();
  const open = useCallback((element, target) => {
    anchor.current = element;
    const { left, top, width, height } = element.getBoundingClientRect();
    setMenu({ ...target, rect: { left, top, width: Math.min(width, 240), height } });
  }, []);
  const close = (restore) => {
    setMenu(null);
    if (restore) anchor.current?.focus({ preventScroll: true });
  };
  // The menu is pinned to where the value was, so it goes away rather than drift.
  useEffect(() => {
    if (!menu) return;
    const scrolled = () => {
      const element = anchor.current;
      if (element?.isConnected && Math.abs(element.getBoundingClientRect().top - menu.rect.top) > 8) setMenu(null);
    };
    window.addEventListener('scroll', scrolled, true);
    return () => window.removeEventListener('scroll', scrolled, true);
  }, [menu]);
  let items = [], title = null;
  if (menu) {
    const { field, value, label, copy, actions = [] } = menu;
    const item = fields.find((f) => f.field === field);
    const text = label ?? item?.format?.(value) ?? (value || 'Empty');
    title = <><span>{item?.label ?? menu.heading}</span><strong>{text}</strong></>;
    if (item) {
      const shown = included(filters, field), isShown = shown.includes(value), isHidden = excluded(filters, field).includes(value);
      items = [
        !(isShown && shown.length === 1) && { label: 'Show only', icon: Filter, onClick: () => onChange(showOnly(filters, field, value)) },
        !isShown && shown.length > 0 && { label: 'Also show', icon: ListPlus, onClick: () => onChange(alsoShow(filters, field, value)) },
        isShown && { label: 'Stop showing only this', icon: Undo2, onClick: () => onChange(unshow(filters, field, value)) },
        isHidden ? { label: 'Stop hiding', icon: Check, onClick: () => onChange(unhide(filters, field, value)) }
          : { label: 'Hide', icon: Ban, onClick: () => onChange(hide(filters, field, value)) },
      ].filter(Boolean);
    }
    items.push(...actions.filter(Boolean));
    const copied = copy ?? (value === '' ? null : text);
    if (copied) items.push({ label: 'Copy', icon: Copy, divider: items.length > 0, onClick: () => Promise.resolve()
      .then(() => navigator.clipboard.writeText(String(copied))).then(() => report('Copied'), () => report('Copying is not available here', true)) });
  }
  return (
    <Context.Provider value={open}>
      {children}
      {menu && (
        <Menu opened onChange={(opened) => !opened && close(true)} position="bottom-start" shadow="md" width={240} trapFocus returnFocus={false}>
          <Portal>
            <Menu.Target><span className="value-anchor" style={menu.rect} /></Menu.Target>
          </Portal>
          <Menu.Dropdown className="value-menu" onClick={(e) => e.stopPropagation()}>
            <div className="value-title">{title}</div>
            {items.map(({ label, icon: Icon, onClick, divider }) => (
              <React.Fragment key={label}>
                {divider && <Menu.Divider />}
                <Menu.Item leftSection={<Icon size={15} />} onClick={() => { close(false); onClick(); }}>{label}</Menu.Item>
              </React.Fragment>
            ))}
          </Menu.Dropdown>
        </Menu>
      )}
    </Context.Provider>
  );
}

/**
 * A clickable value. An inline span rather than a button, so URLs still truncate as text.
 * `field` names a filterable column; `actions` adds related choices.
 */
export function Value({ field, value, heading, label, copy, actions, className = '', title, children }) {
  const open = useContext(Context);
  const content = children ?? label ?? value;
  if (value === undefined || value === null || (value === '' && !actions)) return <span className={className}>—</span>;
  if (!open) return <span className={className}>{content}</span>;
  const activate = (e) => {
    e.stopPropagation();
    e.preventDefault();
    open(e.currentTarget, { field, value: String(value), heading, label, copy, actions });
  };
  return (
    <span role="button" tabIndex={0} aria-haspopup="menu" className={`value ${className}`} title={title} onClick={activate}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') activate(e); }}>{content}</span>
  );
}
