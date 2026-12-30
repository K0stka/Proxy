import test from 'node:test';
import assert from 'node:assert/strict';
import { firstDirection, nextSort, serviceSorts, sortServices } from '../ui/service-sort.js';
import { isQuick, toggleQuick } from '../ui/filter-model.js';

const rows = [{ name: 'b', requests: 5 }, { name: 'a10', requests: 9 }, { name: 'a2', requests: 5 }];
const order = (sort) => sortServices(rows, sort).map((row) => row.name);

test('services sort both ways, with ties left in name order', () => {
  assert.deepEqual(order({ key: 'requests', dir: 'desc' }), ['a10', 'a2', 'b']);
  assert.deepEqual(order({ key: 'requests', dir: 'asc' }), ['a2', 'b', 'a10']);
  assert.deepEqual(order({ key: 'name', dir: 'asc' }), ['a2', 'a10', 'b']);
  assert.deepEqual(order({ key: 'name', dir: 'desc' }), ['b', 'a10', 'a2']);
  assert.equal(rows[0].name, 'b');
});

test('choosing a column again flips it, a new column starts in its own direction', () => {
  assert.deepEqual(nextSort({ key: 'requests', dir: 'desc' }, 'requests'), { key: 'requests', dir: 'asc' });
  assert.deepEqual(nextSort({ key: 'requests', dir: 'asc' }, 'name'), { key: 'name', dir: 'asc' });
  for (const [key] of serviceSorts) assert.equal(firstDirection(key), ['name', 'successRate'].includes(key) ? 'asc' : 'desc');
});

test('a quick filter toggles its field and leaves the others', () => {
  const on = toggleQuick({ method: { op: 'in', value: ['GET'] } }, 'status', ['404', '502']);
  assert.equal(isQuick(on, 'status', ['404', '502']), true);
  assert.equal(isQuick(on, 'status', ['404']), false);
  assert.equal(isQuick(on, 'status', []), false);
  assert.deepEqual(toggleQuick(on, 'status', ['404', '502']), { method: { op: 'in', value: ['GET'] } });
});
