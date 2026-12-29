import test from 'node:test';
import assert from 'node:assert/strict';
import { LogStore, logQuery, columnFilters } from '../shared/log-store.js';
import { logView, logPage, logCursor, filteredLogQuery } from '../server/logs.js';
import { matchesFilters } from '../shared/log-filters.js';
import { alsoShow, filterEntries, flipEntry, hide, removeEntry, showOnly } from '../ui/filter-model.js';
import { filterDecisions } from '../shared/security-filters.js';

const time = () => new Date(Date.now() - 1000).toISOString();
function seed(t) {
  const archive = new LogStore(':memory:');
  t.after(() => archive.close());
  const add = (url, status, source = '203.0.113.1') => archive.append({ time: time(), type: 'traffic', service: 'catch-all', event: 'Request', url, status, source });
  add('https://a.example.net/one?x=1', 200);
  add('https://a.example.net/two', 404, '203.0.113.2');
  add('https://B.example.net/one', 200, '203.0.113.3');
  add('https://c.example.net', 502);
  archive.append({ time: time(), type: 'traffic', service: 'catch-all', event: 'Session' });
  return archive;
}

test('hidden values accumulate, ignore case and combine with what is shown', (t) => {
  const archive = seed(t);
  const urls = (columns) => archive.history({ columns }).events.map((e) => e.url ?? '').sort();
  const not = (value, contains) => ({ op: 'not', value, ...(contains ? { contains } : {}) });
  assert.deepEqual(urls({ '!source': not(['203.0.113.1', '203.0.113.2']) }), ['', 'https://B.example.net/one']);
  assert.deepEqual(urls({ '!host': not(['b.example.net', 'c.example.net', '']) }), ['https://a.example.net/one?x=1', 'https://a.example.net/two']);
  // Paths are compared without their query.
  assert.deepEqual(urls({ path: { op: 'in', value: ['/one'] }, '!host': not(['B.EXAMPLE.NET']) }), ['https://a.example.net/one?x=1']);
  assert.deepEqual(urls({ path: { op: 'in', value: ['/'] } }), ['https://c.example.net']);
  assert.deepEqual(urls({ url: { op: 'contains', value: 'example' }, '!url': not([], ['/ONE']) }), ['https://a.example.net/two', 'https://c.example.net']);
  assert.deepEqual(urls({ '!status': not(['200', '404', '']) }), ['https://c.example.net']);
  assert.throws(() => columnFilters(JSON.stringify({ source: not(['x']) })), /Invalid column filter/);
  assert.throws(() => columnFilters(JSON.stringify({ '!source': { op: 'in', value: [] } })), /Invalid column filter/);
  assert.throws(() => columnFilters(JSON.stringify({ '!nope': not([]) })), /Invalid column filter/);
  // Filters saved before hidden values existed still work.
  assert.equal(urls({ source: { op: 'excludes', value: '203.0.113.1' } }).length, 3);
  // The control server's own matching agrees with the database.
  const all = archive.history({}).events;
  for (const columns of [{ '!host': not(['b.example.net']) }, { path: { op: 'in', value: ['/one'] } }, { '!url': not([], ['TWO']) }, { '!status': not(['200']) }])
    assert.deepEqual(all.filter((e) => matchesFilters(e, columns)).map((e) => e.url), archive.history({ columns }).events.map((e) => e.url));
});

test('an older edge that rejects newer filters still returns correctly filtered rows', async (t) => {
  const control = new LogStore(':memory:'), traffic = seed(t);
  t.after(() => control.close());
  const edge = async (path) => {
    const url = new URL(path, 'http://edge');
    const columns = JSON.parse(url.searchParams.get('columns'));
    if (Object.keys(columns).some((key) => /^!|^(host|path)$/.test(key)))
      throw Object.assign(new Error('Invalid column filter'), { status: 400 });
    const query = logQuery(url.searchParams);
    return url.pathname === '/logs' ? traffic.history(query) : traffic.summary(query);
  };
  const view = (columns) => logView(control, edge, new URLSearchParams({ columns: JSON.stringify(columns) }));
  // One hidden value has an older equivalent, so totals are right too.
  const single = await view({ '!source': { op: 'not', value: ['203.0.113.1'] } });
  assert.equal(single.edgeAvailable, true);
  assert.equal(single.partial, false);
  assert.equal(single.summary.totals.count, 3);
  const many = await view({ '!host': { op: 'not', value: ['a.example.net', 'b.example.net'] } });
  assert.equal(many.edgeAvailable, true);
  assert.equal(many.partial, true);
  assert.equal(many.events.length, 2);
  // Paging moves past rows that were dropped here, so it always ends.
  for (let i = 0; i < 250; i++) traffic.append({ time: time(), type: 'traffic', service: 'catch-all', url: 'https://hidden.example.net/' });
  const params = new URLSearchParams({ columns: JSON.stringify({ '!host': { op: 'not', value: ['hidden.example.net'] } }) });
  let cursor = null, pages = 0, found = 0;
  do {
    const page = await logPage(control, edge, filteredLogQuery(params), logCursor(cursor), { strict: true });
    found += page.events.length; cursor = page.next;
  } while (cursor && ++pages < 10);
  assert.equal(found, 5);
  assert.equal(cursor, null);
});

test('filter edits accumulate hidden values, flip between show and hide and clear one at a time', () => {
  let filters = hide(hide({}, 'source', 'a'), 'source', 'b');
  assert.deepEqual(filters, { '!source': { op: 'not', value: ['a', 'b'] } });
  filters = hide({ source: { op: 'excludes', value: 'old' } }, 'source', 'new');
  assert.deepEqual(filters, { '!source': { op: 'not', value: ['old', 'new'] } });
  filters = alsoShow(showOnly(filters, 'status', '404'), 'status', '500');
  assert.deepEqual(filters.status, { op: 'in', value: ['404', '500'] });
  filters = hide(filters, 'status', '500');
  assert.deepEqual(filters.status, { op: 'in', value: ['404'] });
  const [first] = filterEntries(filters);
  assert.deepEqual(first, { field: 'source', mode: 'hide', value: 'old' });
  assert.deepEqual(flipEntry(filters, first).source, { op: 'in', value: ['old'] });
  assert.deepEqual(flipEntry(filters, first)['!source'].value, ['new']);
  assert.deepEqual(removeEntry(removeEntry(filters, first), { field: 'source', mode: 'hide', value: 'new' })['!source'], undefined);
  assert.equal(filterEntries(filters).length, 4);
  const text = { url: { op: 'contains', value: '.js' } };
  assert.deepEqual(flipEntry(text, filterEntries(text)[0]), { '!url': { op: 'not', value: [], contains: ['.js'] } });
});

test('security decisions honor hidden values', () => {
  const decisions = [{ ip: '1', host: 'a', engine: 'WAF' }, { ip: '2', host: 'b', engine: 'WAF' }, { ip: '3', host: 'c', engine: 'Behavior' }];
  const filtered = filterDecisions(decisions, { engine: { op: 'in', value: ['WAF'] }, '!host': { op: 'not', value: ['A'] } });
  assert.deepEqual(filtered.map((d) => d.ip), ['2']);
});
