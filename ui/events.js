const eventTypes = ['state', 'logs', 'alerts', 'security', 'notifications'];
const listeners = new Map(eventTypes.map((type) => [type, new Set()]));
const refreshTimers = new Map();
let source, retryTimer, lost = false;

function notify(type) {
  if (refreshTimers.has(type)) return;
  refreshTimers.set(type, setTimeout(() => {
    refreshTimers.delete(type);
    listeners.get(type).forEach((callback) => callback());
  }, 300));
}

function connect() {
  retryTimer = null;
  source = new EventSource('/api/events');
  for (const type of eventTypes) source.addEventListener(type, () => notify(type));
  // Events sent while disconnected are gone, so everything on screen is rechecked.
  source.addEventListener('open', () => {
    if (lost) eventTypes.forEach(notify);
    lost = false;
  });
  source.addEventListener('error', () => {
    lost = true;
    // The browser gives up after an HTTP error (restart, expired session).
    if (source?.readyState !== 2 || retryTimer) return;
    source.close();
    eventTypes.forEach(notify);
    retryTimer = setTimeout(connect, 5000);
  });
}

export function subscribeUpdates(listener, type = 'state') {
  const callbacks = listeners.get(type);
  if (!callbacks) throw new Error(`Unknown update event: ${type}`);
  callbacks.add(listener);
  if (!source) connect();
  return () => {
    callbacks.delete(listener);
    if (![...listeners.values()].some((current) => current.size)) {
      source?.close(); source = null; lost = false;
      clearTimeout(retryTimer); retryTimer = null;
      for (const timer of refreshTimers.values()) clearTimeout(timer);
      refreshTimers.clear();
    }
  };
}
