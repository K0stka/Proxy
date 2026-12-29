import { useSyncExternalStore } from 'react';

const pages = ['Routes', 'Services', 'Folders', 'Domains', 'Logs', 'Security', 'Settings'];
const kinds = ['route', 'folder', 'domains'];

export function createNavigation(browser) {
  const listeners = new Set();
  const drafts = new Map();
  function read() {
    const legacy = browser.location.hash?.startsWith('#/') ? browser.location.hash.slice(1) : '';
    const url = new URL(legacy || `${browser.location.pathname}${browser.location.search}${browser.location.hash ?? ''}`, 'https://proxy.invalid');
    const [, section, action, name] = url.pathname.split('/');
    const kind = section === 'domains' && ['new', 'edit'].includes(action) ? 'domains' : action;
    const domainName = section === 'domains' && action === 'edit' ? name : null;
    const page = section === 'files' ? 'Folders' : pages.find((name) => name.toLowerCase() === section) ?? 'Routes';
    const saved = browser.history.state?.proxyNavigation;
    const settingsSections = ['general', 'logs', 'certificates', 'access', 'notifications', 'audit-log'];
    const settingsSection = settingsSections.includes(url.hash.slice(1)) ? url.hash.slice(1)
      : settingsSections.includes(kind) ? kind
      : saved?.page === 'Settings' ? saved.settingsSection ?? 'general' : 'general';
    const matches = (saved?.page === page || (saved?.page === 'Files' && ['Folders', 'Settings'].includes(page))) && saved.wizard?.kind === kind &&
      (!domainName || (saved.wizard.initial?.name ?? saved.wizard.domainName) === domainName) &&
      !(section === 'domains' && action === 'new' && saved.wizard?.initial);
    const wizard = kinds.includes(kind) ? (matches ? saved.wizard : { kind, domainName }) : null;
    const id = wizard ? (matches ? saved.id : null) ?? browser.crypto.randomUUID() : null;
    const maxStep = wizard?.kind === 'route'
      ? (wizard.publishOnly ? 0 : 3)
      : 1;
    const requestedStep = Math.floor(Number(url.searchParams.get('step'))) || 0;
    return {
      page, wizard, id,
      settingsSection: page === 'Settings' ? settingsSection : 'general',
      step: wizard ? Math.min(maxStep, Math.max(0, requestedStep)) : 0,
      draft: drafts.get(id) ?? (wizard && saved?.id === id ? saved.draft : null) ?? {},
    };
  }
  let current = read(), view = current, pending = null;
  function emit() {
    // The view changes only on navigation, so typing in a wizard re-renders just the wizard.
    if (['page', 'wizard', 'id', 'step', 'settingsSection'].some((key) => view[key] !== current[key])) view = current;
    for (const listener of listeners) listener();
  }
  function cancel() {
    if (pending) browser.clearTimeout(pending);
    pending = null;
  }
  function persist(next, method) {
    cancel();
    const domainName = next.wizard?.initial?.name ?? next.wizard?.domainName;
    const wizardPath = next.wizard?.kind === 'domains'
      ? domainName ? `/edit/${domainName}` : '/new'
      : `/${next.wizard?.kind}`;
    const path = `/${next.page.toLowerCase()}${next.wizard ? `${wizardPath}?step=${next.step}` : ''}`;
    browser.history[method]({ ...browser.history.state, proxyNavigation: next }, '', path);
  }
  function write(next, method = 'replaceState') {
    current = next;
    if (next.id) drafts.set(next.id, next.draft);
    persist(next, method);
    emit();
  }
  const flush = () => { if (pending) persist(current, 'replaceState'); };
  const onPop = () => { cancel(); write(read()); };
  browser.addEventListener('pagehide', flush);
  browser.addEventListener('popstate', onPop);
  browser.addEventListener('hashchange', onPop);
  write(current);
  return {
    getSnapshot: () => current,
    getView: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setPage(page) {
      flush();
      if (current.page === page && !current.wizard) return;
      write({ page, wizard: null, step: 0, draft: {}, id: null, settingsSection: 'general' }, 'pushState');
    },
    setWizard(wizard) {
      flush();
      write({
        ...current, wizard, step: 0, draft: {},
        ...(!wizard && current.wizard?.kind === 'route' ? { page: 'Routes' } : {}),
        id: wizard ? browser.crypto.randomUUID() : null,
      }, wizard ? 'pushState' : 'replaceState');
    },
    setStep(step) {
      flush();
      if (step !== current.step) write({ ...current, step }, 'pushState');
    },
    setSettingsSection(settingsSection) {
      flush();
      write({ ...current, settingsSection }, 'pushState');
    },
    setField(key, value, fallback) {
      const previous = current.draft[key] ?? fallback;
      current = {
        ...current,
        draft: {
          ...current.draft,
          [key]: typeof value === 'function' ? value(previous) : value,
        },
      };
      if (current.id) drafts.set(current.id, current.draft);
      // Saving to history on every keystroke is costly; batch it (flushed on leaving).
      if (!browser.setTimeout) persist(current, 'replaceState');
      else {
        cancel();
        pending = browser.setTimeout(() => persist(current, 'replaceState'), 300);
      }
      emit();
    },
  };
}

let navigation;
function store() {
  return navigation ??= createNavigation(window);
}
export function useNavigation() {
  const source = store();
  return {
    ...useSyncExternalStore(source.subscribe, source.getView),
    setPage: source.setPage, setWizard: source.setWizard, setStep: source.setStep,
    setSettingsSection: source.setSettingsSection,
  };
}
export function useWizardField(key, initial) {
  const source = store();
  const value = useSyncExternalStore(source.subscribe, () => source.getSnapshot().draft[key]);
  return [
    value === undefined ? initial : value,
    (next) => source.setField(key, next, initial),
  ];
}
