// The one data layer: a module cache with stale-while-revalidate, one request per key
// (plus one trailing rerun), event-driven invalidation, and no work in hidden tabs.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { subscribeUpdates } from './events.js';

const cache = new Map();
const memory = new Map();
const EMPTY = { data: undefined, error: null, fetching: false };
const MAX_ENTRIES = 40;
const hidden = () => typeof document !== 'undefined' && document.hidden;

function entryFor(key) {
  let entry = cache.get(key);
  if (entry) return entry;
  entry = {
    key, snapshot: EMPTY, listeners: new Set(), fetcher: null, every: 0,
    request: null, timer: null, started: 0, version: 0, queued: false, dirty: false, waiters: [],
  };
  cache.set(key, entry);
  for (const [oldKey, old] of cache) {
    if (cache.size <= MAX_ENTRIES) break;
    if (old !== entry && !old.listeners.size && !old.request) cache.delete(oldKey);
  }
  return entry;
}

function publish(entry, patch) {
  const next = { ...entry.snapshot, ...patch };
  if (next.data === entry.snapshot.data && next.error === entry.snapshot.error && next.fetching === entry.snapshot.fetching) return;
  entry.snapshot = next;
  for (const listener of entry.listeners) listener();
}

const same = (a, b) => a !== undefined && JSON.stringify(a) === JSON.stringify(b);

function settle(entry) {
  for (const resolve of entry.waiters.splice(0)) resolve();
}

async function run(entry) {
  clearTimeout(entry.timer);
  entry.timer = null;
  if (entry.request || !entry.fetcher) return;
  const controller = new AbortController(), version = entry.version;
  entry.request = controller;
  entry.started = Date.now();
  entry.queued = false;
  entry.dirty = false;
  // Background refreshes stay silent: only a first load or a retry is visible.
  publish(entry, { fetching: entry.snapshot.data === undefined || Boolean(entry.snapshot.error) });
  try {
    const data = await entry.fetcher(controller.signal);
    if (entry.request !== controller) return;
    // A local mutation happened meanwhile, so this answer may predate it.
    if (version !== entry.version) entry.queued = true;
    else publish(entry, { data: same(entry.snapshot.data, data) ? entry.snapshot.data : data, error: null });
  } catch (error) {
    if (entry.request !== controller) return;
    // A lost session is handled centrally by the API client.
    if (error.status !== 401) publish(entry, { error });
  }
  entry.request = null;
  publish(entry, { fetching: false });
  if (entry.queued) schedule(entry);
  else settle(entry);
}

// Coalesce invalidations and keep event-driven refreshes at least `every` ms apart.
function schedule(entry) {
  if (entry.timer) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (hidden()) { entry.dirty = true; settle(entry); }
    else if (entry.request) entry.queued = true;
    else run(entry);
  }, Math.max(30, entry.started + entry.every - Date.now()));
}

/** Refetch now. Resolves once a request that started after this call has finished. */
export function reload(key) {
  const entry = cache.get(key);
  if (!entry?.fetcher) return Promise.resolve();
  return new Promise((resolve) => {
    entry.waiters.push(resolve);
    if (entry.request) entry.queued = true;
    else run(entry);
  });
}

export function mutate(key, update) {
  const entry = cache.get(key);
  if (entry?.snapshot.data === undefined) return;
  entry.version++;
  publish(entry, { data: update(entry.snapshot.data) });
}

/** Start loading before anything renders the result. */
export function prefetch(key, fetcher) {
  const entry = entryFor(key);
  entry.fetcher = fetcher;
  run(entry);
}

export function clearResources() {
  for (const entry of cache.values()) {
    clearTimeout(entry.timer);
    entry.request?.abort();
    entry.request = null;
    entry.snapshot = EMPTY;
    settle(entry);
  }
  cache.clear();
  memory.clear();
}

globalThis.document?.addEventListener('visibilitychange', () => {
  if (hidden()) return;
  for (const entry of cache.values()) if ((entry.dirty || entry.polled) && entry.listeners.size) schedule(entry);
});

export function useResource(key, fetcher, { events = [], every = 0, poll = 0, enabled = true } = {}) {
  const entry = enabled ? entryFor(key) : null;
  if (entry) { entry.fetcher = fetcher; entry.every = every; }
  const types = events.join(',');
  const subscribe = useCallback((listener) => {
    if (!enabled) return () => {};
    const current = entryFor(key);
    current.fetcher ??= entry.fetcher;
    current.listeners.add(listener);
    const unsubscribe = types.split(',').filter(Boolean).map((type) => subscribeUpdates(() => schedule(current), type));
    run(current);
    // Fallback for installations where no events arrive; idle while the tab is hidden.
    if (poll) current.polled = true;
    const interval = poll ? setInterval(() => {
      if (!hidden() && Date.now() - current.started >= poll) schedule(current);
    }, Math.ceil(poll / 5)) : null;
    if (poll) unsubscribe.push(() => clearInterval(interval));
    return () => {
      current.listeners.delete(listener);
      unsubscribe.forEach((stop) => stop());
      if (current.listeners.size) return;
      clearTimeout(current.timer);
      current.timer = null;
      current.request?.abort();
      current.request = null;
      current.queued = false;
      current.snapshot = { ...current.snapshot, fetching: false };
      settle(current);
    };
  }, [key, types, poll, enabled]);
  const snapshot = useSyncExternalStore(subscribe, () => entry?.snapshot ?? EMPTY);
  // While a new key loads, keep showing the previous key's rows (flagged, so they can be dimmed).
  const last = useRef(null);
  if (snapshot.data !== undefined) last.current = { data: snapshot.data, key };
  return {
    data: last.current?.data,
    dataKey: last.current?.key,
    previous: snapshot.data === undefined && last.current !== null,
    error: snapshot.error,
    fetching: snapshot.fetching,
    reload: useCallback(() => reload(key), [key]),
  };
}

/** State that survives leaving and re-entering a page (tabs, periods, filters, unsaved edits). */
export function useRemembered(key, initial) {
  const [value, setValue] = useState(() => memory.has(key) ? memory.get(key) : typeof initial === 'function' ? initial() : initial);
  const set = useCallback((next) => setValue((previous) => {
    const resolved = typeof next === 'function' ? next(previous) : next;
    memory.set(key, resolved);
    return resolved;
  }), [key]);
  return [value, set];
}

export const remember = (key, value) => memory.set(key, value);
export const recall = (key) => memory.get(key);

/** True only once `active` has lasted `delay` ms, so quick loads never flash a placeholder. */
export function useDelayed(active, delay = 200) {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) { setElapsed(false); return; }
    const timer = setTimeout(() => setElapsed(true), delay);
    return () => clearTimeout(timer);
  }, [active, delay]);
  return active && elapsed;
}

/** Let `value` change at most every `ms`, except immediately when `key` changes. */
export function useHeld(value, key, ms) {
  const held = useRef({ value, key, at: Date.now() });
  const [, redraw] = useState(0);
  const due = held.current.key !== key || held.current.value === undefined || Date.now() - held.current.at >= ms;
  if (due && held.current.value !== value) held.current = { value, key, at: Date.now() };
  else held.current.key = key;
  useEffect(() => {
    if (held.current.value === value) return;
    const timer = setTimeout(() => redraw((n) => n + 1), Math.max(0, held.current.at + ms - Date.now()));
    return () => clearTimeout(timer);
  }, [value, ms]);
  return held.current.value;
}

export function useDebounced(value, ms) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
