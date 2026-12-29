export const defaultLogFilters = {
  hideUptimeKuma: true,
  hideCS2Renderer: true,
  hideManagement: true,
};

// An edge from before hidden values (`!field`) and the host and path columns rejects them.
// What it can express is translated; the rest is returned for the control server to apply.
export function olderFilters(columns) {
  const supported = {}, rest = {};
  for (const [key, filter] of Object.entries(columns)) {
    const field = key.replace(/^!/, '');
    if (['host', 'path'].includes(field)) rest[key] = filter;
    else if (!key.startsWith('!')) supported[key] = filter;
    else if (filter.value.length === 1 && !filter.contains?.length && !columns[field]) supported[field] = { op: 'excludes', value: filter.value[0] };
    else rest[key] = filter;
  }
  return { supported, rest };
}

export function matchesFilters(event, columns) {
  return Object.entries(columns).every(([key, { op, value, contains = [] }]) => {
    const field = key.replace(/^!/, '');
    let actual;
    if (field === 'host' || field === 'path') {
      const url = String(event.url ?? ''), match = /^[a-z][a-z0-9+.-]*:\/\/([^/]*)(.*)$/i.exec(url);
      actual = field === 'host' ? match?.[1] ?? '' : (match ? match[2] || '/' : url).split('?')[0];
    } else if (field === 'suspicious') actual = event.suspicious || event.event === 'Exploit-path probe' ? 'Suspicious' : 'Normal';
    else actual = String((field === 'service' ? event.service : event[field]) ?? '');
    const lower = actual.toLowerCase(), same = (v) => String(v).toLowerCase() === lower;
    if (op === 'not') return !value.some(same) && !contains.some((part) => lower.includes(part.toLowerCase()));
    if (op === 'in') return value.includes(actual);
    if (op === 'empty' || op === 'present') return (actual === '') === (op === 'empty');
    if (op === 'contains') return lower.includes(value.toLowerCase());
    return same(value) === (op === 'equals');
  });
}
