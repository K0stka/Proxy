import net from 'node:net';
import { portRanges, samePorts } from '../shared/ports.js';

// TCP reachability of published backends. UDP cannot be probed without knowing the protocol.
export async function probeBackends(routes, connect = tcpConnect) {
  const published = routes.filter((r) => r.published && (r.kind === 'http' || r.kind === 'tcp') && r.targetHost);
  return Object.fromEntries(await Promise.all(published.map(async (r) =>
    [r.id, await connect(r.targetHost, r.kind === 'tcp' && samePorts(r) ? portRanges(r)[0].start : r.targetPort)])));
}
function tcpConnect(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: 5000 });
    const finish = (value) => { socket.destroy(); resolve(value); };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}
