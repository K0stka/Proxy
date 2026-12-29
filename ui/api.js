let csrf = '';
export const setCSRF = (value) => {
  csrf = value ?? '';
};
let unauthorized = () => {};
export const onUnauthorized = (handler) => {
  unauthorized = handler;
};
export async function api(path, { method = 'GET', body, signal } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    credentials: 'same-origin',
    headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-csrf-token': csrf },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  // Sign-in calls report their own failures; anywhere else a 401 means the session ended.
  if (response.status === 401 && (!path.startsWith('/auth/') || /^\/auth\/(passkeys|devices\/link)/.test(path))) unauthorized();
  const data = await response.json().catch(() => {
    const error = new Error(
      `Server returned HTTP ${response.status} instead of JSON. The operation result is unknown; check before retrying.`,
    );
    error.status = response.ok ? 502 : response.status;
    throw error;
  });
  if (!response.ok) {
    const error = new Error(data.error ?? 'Request failed');
    error.status = response.status;
    throw error;
  }
  return data;
}
