import { parentPort } from 'node:worker_threads';
import { servePoolJobs } from '@bendyline/gezel-inference/internal/utils/worker-pool';
import { type BlockingJob, type BlockingResult, runBlockingJob } from './blocking-jobs.js';

/**
 * The blocking pool's worker (`blocking/pool.ts`): image decoding and
 * encoding that would stall the daemon's event loop, and on an embedded
 * service Electron's main thread with it.
 */
if (parentPort) {
  servePoolJobs<BlockingJob, BlockingResult>(parentPort, runBlockingJob, (result) =>
    'jpeg' in result
      ? [result.jpeg.buffer as ArrayBuffer]
      : 'png' in result
        ? [result.png.buffer as ArrayBuffer]
        : [],
  );
}
