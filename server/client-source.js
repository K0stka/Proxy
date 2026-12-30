import { isIP } from 'node:net';

const loopback = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// Tailscale Serve, NGINX and a draining controller all connect on the client's behalf and
// overwrite X-Forwarded-For. Only their private addresses are believed. Another process on
// the VPS could forge it, so use this for logging and throttling, never for authorization.
export function clientSource(req) {
  const peer = req.socket?.remoteAddress;
  const handoff = Boolean(process.env.PROXY_CONTROL_GENERATION) && req.headers?.['x-proxy-handoff-hop'] === '1' &&
    /^(::ffff:)?10\.254\.240\.\d+$/.test(peer ?? '');
  const forwarded = req.headers?.['x-forwarded-for'];
  return (loopback.has(peer) || handoff) && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : peer;
}
