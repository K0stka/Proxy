// The order of the per-service table: any column, either way.
import { compareNames } from './order.js';

export const serviceSorts = [
  ['name', 'Service'], ['requests', 'Requests'], ['successRate', 'Success'],
  ['success', 'Successful'], ['clientErrors', 'Client 4xx'], ['serverErrors', 'Server 5xx'],
];

/** The direction a column starts in: names A to Z and the worst success rate first, else biggest first. */
export const firstDirection = (key) => (key === 'name' || key === 'successRate' ? 'asc' : 'desc');

/** Choosing the current column again flips it. */
export const nextSort = (sort, key) => ({ key, dir: sort.key !== key ? firstDirection(key) : sort.dir === 'asc' ? 'desc' : 'asc' });

/** A sorted copy; equal values stay in name order either way. */
export function sortServices(rows, { key, dir }) {
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => (key === 'name' ? sign * compareNames(a.name, b.name)
    : sign * (a[key] - b[key]) || compareNames(a.name, b.name)));
}
