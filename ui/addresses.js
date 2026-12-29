// Address actions shared by the security page and the log detail drawer.
import { api } from './api.js';
import { logPeriod } from './log-period.js';

export const securityStatus = (signal) => api(`/security?${new URLSearchParams(logPeriod('today'))}`, { signal });
export const releaseBan = (ip) => api('/security/release', { method: 'POST', body: { ip } });
export async function allowAddress(policy, ip, note) {
  const value = { ...policy, exceptions: [...policy.exceptions, { ip, note: note.trim() }] };
  await api('/security/policy', { method: 'PUT', body: value });
  await releaseBan(ip);
  return value;
}
