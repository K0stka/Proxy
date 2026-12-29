// Runs log queries off the main thread, which also answers inline traffic inspection.
import { parentPort, workerData } from 'node:worker_threads';
import { LogStore } from './log-store.js';

const store = new LogStore(workerData.file, { readOnly: true });
parentPort.on('message', ({ id, method, args }) => {
  try { parentPort.postMessage({ id, value: store[method](...args) }); }
  catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
