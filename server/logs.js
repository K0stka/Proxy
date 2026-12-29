import { logQuery } from '../shared/log-store.js';
import { Problem } from '../shared/model.js';
import { defaultLogFilters, matchesFilters, olderFilters } from '../shared/log-filters.js';

export function filteredLogQuery(params, filters = defaultLogFilters) {
  return { ...logQuery(params), hideUptimeKuma: filters.hideUptimeKuma,
    hideCS2Renderer: filters.hideCS2Renderer ?? defaultLogFilters.hideCS2Renderer,
    hideManagement: filters.hideManagement };
}

export function logCursor(value) {
  if (!value) return {};
  try {
    if (value.length > 200 || !/^[A-Za-z0-9_-]+$/.test(value)) throw Error();
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        Object.entries(parsed).some(([k, v]) => !['edge', 'control'].includes(k) || !v ||
          !Number.isSafeInteger(v.id) || v.id < 0 || !Number.isFinite(Date.parse(v.time)))) throw Error();
    return parsed;
  } catch { throw new Problem(400, 'Invalid log cursor'); }
}
export function logParameters(query, before = query.before) {
  const paging = before && typeof before === 'object' ? { before: before.id, beforeTime: before.time } : { before };
  return new URLSearchParams(Object.entries({ ...query, columns: JSON.stringify(query.columns ?? {}), ...paging }).filter(([, value]) => value !== null && value !== undefined));
}
// During a deployment the edge may still be the previous version, which rejects newer filters.
async function edgeQuery(edge, path, query, cursor) {
  const request = (value) => edge(`${path}?${logParameters(value, cursor)}`, { timeout: 15000 });
  try { return { data: await request(query), rest: {} }; }
  catch (error) {
    const columns = query.columns ?? {};
    if (error.status !== 400 || !Object.keys(columns).some((key) => /^!|^(host|path)$/.test(key))) throw error;
    const { supported, rest } = olderFilters(columns);
    return { data: await request({ ...query, columns: supported }), rest };
  }
}
export async function logPage(archive, edge, query, cursor = {}, { strict = false } = {}) {
  const control = archive.history({ ...query, before: cursor.control?.id ?? null, beforeTime: cursor.control?.time ?? null });
  let traffic, edgeAvailable = true, fetched = [];
  try {
    const { data, rest } = await edgeQuery(edge, '/logs', query, cursor.edge);
    if (!Array.isArray(data.events)) throw new Problem(502, 'Edge logs unavailable');
    fetched = data.events;
    traffic = { ...data, events: fetched.filter((event) => matchesFilters(event, rest)) };
  }
  catch (e) { if (strict) throw e; edgeAvailable = false; traffic = { events: [], next: null }; }
  const ordered = [...control.events.map((e) => ({ ...e, component: 'control' })),
    ...traffic.events.map((e) => ({ ...e, component: 'edge' }))]
    .sort((a, b) => b.time.localeCompare(a.time) || b.id - a.id || a.component.localeCompare(b.component));
  const events = ordered.slice(0, 100), next = { ...cursor };
  for (const event of events) next[event.component] = { id: event.id, time: event.time };
  // Move past edge rows that were filtered out here, so the next page does not repeat them.
  const last = fetched.at(-1);
  if (last && fetched.length > traffic.events.length && ordered.length <= 100) next.edge = { id: last.id, time: last.time };
  return { events, edgeAvailable,
    next: ordered.length > 100 || control.next != null || traffic.next != null ? Buffer.from(JSON.stringify(next)).toString('base64url') : null };
}
export async function logView(archive, edge, params, filters) {
  const query = filteredLogQuery(params, filters), cursor = logCursor(params.get('cursor'));
  const page = await logPage(archive, edge, query, cursor);
  let traffic = null, partial = false;
  try {
    const { data, rest } = await edgeQuery(edge, '/log-summary', query);
    traffic = data;
    partial = Object.keys(rest).length > 0;
  } catch {}
  const control = archive.summary(query), summary = traffic ?? { ...control,
    buckets: control.buckets.map((b) => ({ ...b, count: 0, alerts: 0, requests: 0, success: 0, clientErrors: 0, serverErrors: 0 })),
    totals: { count: 0, alerts: 0, requests: 0, success: 0, clientErrors: 0, serverErrors: 0 } };
  const totals = { ...summary.totals };
  for (const key of Object.keys(totals)) totals[key] += control.totals[key] ?? 0;
  const services = new Map();
  for (const item of [...(traffic?.serviceBreakdown ?? []), ...(control.serviceBreakdown ?? [])]) {
    const total = services.get(item.service) ?? { service: item.service, success: 0, clientErrors: 0, serverErrors: 0 };
    for (const key of ['success', 'clientErrors', 'serverErrors']) total[key] += item[key] ?? 0;
    if (item.series) total.series = item.series.map((point, i) => [point[0] + (total.series?.[i]?.[0] ?? 0), point[1] + (total.series?.[i]?.[1] ?? 0)]);
    services.set(item.service, total);
  }
  const options = Object.fromEntries(['event', 'suspicious', 'method', 'status', 'severity', 'role'].map((field) =>
    [field, [...new Set([...(control.options?.[field] ?? []), ...(traffic?.options?.[field] ?? [])])].sort()]));
  const fields = [...new Set([...(control.fields ?? []), ...(traffic?.fields ?? [])])];
  return { ...page, partial, edgeAvailable: page.edgeAvailable && traffic !== null, summary: { ...summary, totals, serviceBreakdown: [...services.values()], options, fields },
    period: { from: control.from, to: control.to } };
}
