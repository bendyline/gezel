/** Node worker entry for `compute.ts`: one calculation or query, then it ends. */
import { stripTypeScriptTypes } from 'node:module';
import { parentPort } from 'node:worker_threads';
import { computeWorker } from './compute-job.js';
import type { SqlEngine } from './sql.js';

if (!parentPort) throw new Error('compute-worker must run in a worker thread');
const port = parentPort;

port.on(
  'message',
  computeWorker({
    send: (message) => port.postMessage(message),
    close: () => port.close(),
    compileModule: (_path, source) => stripTypeScriptTypes(source),
    async loadSql() {
      const { default: loadSqlite } = await import('@sqlite.org/sqlite-wasm');
      return (await loadSqlite()) as unknown as SqlEngine;
    },
  }),
);
