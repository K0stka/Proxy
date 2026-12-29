// Pure presentation helpers for logs and security: naming, time, URLs and grouping.
import { formatDateTime } from './date-time.js';

export const number = (value) => (value ?? 0).toLocaleString();
export const percent = (part, total) => {
  if (!total || !part) return '0%';
  const value = part / total * 100;
  return value < 0.1 ? '<0.1%' : `${value > 99.9 && value < 100 ? '99.9' : value.toFixed(1)}%`;
};

export function ago(time, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - Date.parse(time)) / 1000));
  if (!Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}
const clockFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export const clock = (time) => (Number.isFinite(Date.parse(time)) ? clockFormat.format(new Date(time)) : '—');
const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export function dayLabel(time, now = new Date()) {
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) return 'Unknown time';
  const midnight = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86400000);
  return days === 0 ? 'Today' : days === 1 ? 'Yesterday' : dayFormat.format(date);
}
export { formatDateTime };

export function splitUrl(url) {
  if (!url) return { host: '', path: '' };
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)(.*)$/i.exec(url);
  return match ? { host: match[1], path: match[2] || '/' } : { host: '', path: url };
}

export const statusTone = (status) => (status >= 500 ? 'bad' : status >= 400 ? 'warn' : status ? 'ok' : 'none');
export const isSuspicious = (event) => Boolean(event.suspicious) || event.event === 'Exploit-path probe';

// Consecutive identical events become one row, so polling and floods do not bury everything else.
const identity = (e) => JSON.stringify([e.type, e.component, e.service, e.source, e.method, e.url, e.status,
  e.event, e.action, e.severity, e.securityAction, e.generation, e.role, e.details, Boolean(e.suspicious)]);
export function collapseEvents(events = []) {
  const groups = [];
  let previous;
  for (const event of events) {
    const key = `${dayLabel(event.time)}|${identity(event)}`;
    if (key === previous) groups.at(-1).events.push(event);
    else groups.push({ key: `${event.component ?? ''}:${event.id}`, day: dayLabel(event.time), events: [event] });
    previous = key;
  }
  return groups;
}

const attackClasses = { rce: 'Remote code execution', sqli: 'SQL injection', xss: 'Cross-site scripting', lfi: 'Local file inclusion' };
/** A readable name for a rule, scenario or anomaly score; the raw value stays in the details. */
export function threatName(reason, engine = '') {
  const value = String(reason ?? '');
  const score = value.match(/^anomaly score block:\s*(?:(rce|sqli|xss|lfi):\s*(\d+),\s*)?anomaly:\s*(\d+)/i);
  if (score) return score[1] ? `${attackClasses[score[1].toLowerCase()]} · score ${score[2]}` : `Web attack · score ${score[3]}`;
  const scenario = value.match(/^[a-z0-9_-]+\/([a-z0-9_-]+)$/i);
  if (scenario) {
    const words = scenario[1].replace(/-/g, ' ');
    return words.replace(/^./, (c) => c.toUpperCase()).replace(/\bHttp\b|\bhttp\b/g, 'HTTP');
  }
  if (/^(crowdsec(?: application security rule| match)?)$/i.test(value)) return engine === 'WAF' ? 'Firewall rule match' : 'CrowdSec match';
  if (/^community reputation/i.test(value)) return 'Known malicious IP';
  return value || 'CrowdSec match';
}

/** One entry per source address over the latest decisions: who, what, where and whether still banned. */
export function groupSources(decisions) {
  const sources = new Map();
  for (const d of decisions) {
    let entry = sources.get(d.ip);
    if (!entry) sources.set(d.ip, entry = { ip: d.ip, requests: 0, banned: false, expires: null, time: d.time,
      decisions: [], engines: new Set(), threats: new Set(), hosts: new Set(), actions: new Set() });
    entry.decisions.push(d);
    entry.requests += d.requests ?? 0;
    entry.banned ||= Boolean(d.banned);
    entry.expires ??= d.expires ?? null;
    if (d.time > entry.time) entry.time = d.time;
    if (d.engine) entry.engines.add(d.engine);
    entry.threats.add(threatName(d.reason, d.engine));
    entry.hosts.add(d.host);
    entry.actions.add(d.action);
  }
  return [...sources.values()].sort((a, b) => Number(b.banned) - Number(a.banned) || b.requests - a.requests || String(b.time).localeCompare(String(a.time)));
}

/** "2h41m12.5s" from the engine reads better as "2 h 41 min". */
export function duration(value) {
  const match = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?/.exec(value ?? '');
  if (!match || !match[0]) return value || '—';
  const [, h, m, s] = match;
  return h ? `${h} h ${m ?? 0} min` : m ? `${m} min` : `${Math.round(Number(s))} s`;
}
