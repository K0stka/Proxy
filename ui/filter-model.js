// Filters are kept per column: `field` chooses what to show, `!field` hides values. Both can apply.
const unique = (values) => [...new Set(values)];
const drop = (filters, key) => { const next = { ...filters }; delete next[key]; return next; };

/** Exact values the field is limited to. */
export function included(filters, field) {
  const filter = filters[field];
  if (filter?.op === 'in') return filter.value;
  if (filter?.op === 'equals') return [filter.value];
  return filter?.op === 'empty' ? [''] : [];
}
/** Exact values hidden from the field, including filters saved by earlier versions. */
export function excluded(filters, field) {
  const legacy = filters[field]?.op === 'excludes' ? [filters[field].value] : filters[field]?.op === 'present' ? [''] : [];
  return unique([...legacy, ...(filters[`!${field}`]?.value ?? [])]);
}
export const hiddenText = (filters, field) => filters[`!${field}`]?.contains ?? [];

function withHidden(filters, field, value, contains) {
  let next = ['excludes', 'present'].includes(filters[field]?.op) ? drop(filters, field) : filters;
  next = drop(next, `!${field}`);
  return value.length || contains.length
    ? { ...next, [`!${field}`]: { op: 'not', value, ...(contains.length ? { contains } : {}) } } : next;
}
function withShown(filters, field, values) {
  return values.length ? { ...filters, [field]: { op: 'in', value: values } } : drop(filters, field);
}
export const unhide = (filters, field, value) =>
  withHidden(filters, field, excluded(filters, field).filter((v) => v !== value), hiddenText(filters, field));
export const unshow = (filters, field, value) => withShown(filters, field, included(filters, field).filter((v) => v !== value));

export function showOnly(filters, field, value) {
  return withShown(withHidden(filters, field, [], []), field, [value]);
}
export function alsoShow(filters, field, value) {
  return withShown(unhide(filters, field, value), field, unique([...included(filters, field), value]));
}
export function hide(filters, field, value) {
  const next = included(filters, field).includes(value) ? unshow(filters, field, value) : filters;
  return withHidden(next, field, unique([...excluded(next, field), value]), hiddenText(next, field));
}
export const showContaining = (filters, field, text) => ({ ...filters, [field]: { op: 'contains', value: text } });
export const hideContaining = (filters, field, text) =>
  withHidden(filters, field, excluded(filters, field), unique([...hiddenText(filters, field), text]));
export const unhideContaining = (filters, field, text) =>
  withHidden(filters, field, excluded(filters, field), hiddenText(filters, field).filter((v) => v !== text));
export const clearField = (filters, field) => drop(drop(filters, field), `!${field}`);

/** A quick filter is a ready-made list of values for one field. */
export const isQuick = (filters, field, values) =>
  filters[field]?.op === 'in' && values.length > 0 && filters[field].value.join() === values.join();
export const toggleQuick = (filters, field, values) =>
  (isQuick(filters, field, values) ? drop(filters, field) : { ...filters, [field]: { op: 'in', value: values } });

/** One entry per thing that can be removed or flipped. Long value lists collapse into one. */
export function filterEntries(filters, limit = 4) {
  return unique(Object.keys(filters).map((key) => key.replace(/^!/, ''))).flatMap((field) => {
    const entries = [], filter = filters[field];
    if (filter?.op === 'contains') entries.push({ field, mode: 'show', text: filter.value });
    else if (filter && !['excludes', 'present'].includes(filter.op)) {
      const values = included(filters, field);
      if (values.length > limit || !values.length) entries.push({ field, mode: 'show', values });
      else for (const value of values) entries.push({ field, mode: 'show', value });
    }
    const hidden = excluded(filters, field);
    if (hidden.length > limit) entries.push({ field, mode: 'hide', values: hidden });
    else for (const value of hidden) entries.push({ field, mode: 'hide', value });
    for (const text of hiddenText(filters, field)) entries.push({ field, mode: 'hide', text });
    return entries;
  });
}
export function removeEntry(filters, { field, mode, value, values, text }) {
  if (mode === 'show') return value === undefined ? drop(filters, field) : unshow(filters, field, value);
  if (text !== undefined) return unhideContaining(filters, field, text);
  return values ? withHidden(filters, field, [], hiddenText(filters, field)) : unhide(filters, field, value);
}
/** Turns "show" into "hide" and back; text matches flip too. */
export function flipEntry(filters, entry) {
  const { field, mode, value, values, text } = entry, next = removeEntry(filters, entry);
  if (text !== undefined) return mode === 'show' ? hideContaining(next, field, text) : showContaining(next, field, text);
  return (values ?? [value]).reduce((all, item) => (mode === 'show' ? hide(all, field, item) : alsoShow(all, field, item)), next);
}
