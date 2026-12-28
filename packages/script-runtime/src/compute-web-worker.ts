/** Web Worker entry for `web-compute.ts`: import it from the app's own worker file. */
import { computeWorker } from './compute-job.js';
import type { ComputeHostMessage, ComputeWorkerMessage } from './compute-protocol.js';
import type { SqlEngine } from './sql.js';

const port = globalThis as unknown as {
  onmessage: ((event: MessageEvent<ComputeHostMessage>) => void) | null;
  postMessage(message: ComputeWorkerMessage): void;
  close(): void;
  sqlite3ApiConfig?: object;
};

const handle = computeWorker({
  send: (message) => port.postMessage(message),
  close: () => port.close(),
  async loadSql() {
    // Read once as SQLite starts. The database is thrown away, so none of the
    // browser's storage is set up, and no worker is started to reach it.
    port.sqlite3ApiConfig = {
      disable: {
        vfs: {
          kvvfs: true,
          opfs: true,
          'opfs-vfs': true,
          'opfs-sahpool': true,
          'opfs-wl': true,
        },
      },
    };
    const { default: loadSqlite } = await import('@sqlite.org/sqlite-wasm');
    return (await loadSqlite()) as unknown as SqlEngine;
  },
});
port.onmessage = (event) => handle(event.data);
