import { WebWorkerComputeHost } from '@bendyline/gezel-script-runtime/web-compute';
import type { PortableCompute } from '@bendyline/gezel/runtime';
import { compileMobileModule } from './script-compiler.js';

/**
 * A phone shares its memory with the model it is running, and the system ends
 * the whole app when it runs out, so these are well under the desktop's.
 */
const MAX_FILE_CHARS = 4_000_000;
const CALCULATION_MEMORY_BYTES = 32 * 1024 * 1024;
const QUERY_MEMORY_BYTES = 64 * 1024 * 1024;

/** `calculate` and `run_sql` on this device. One runs at a time; the next waits. */
export function createMobileCompute(): PortableCompute {
  const host = new WebWorkerComputeHost(
    () =>
      new Worker(new URL('./compute-worker.ts', import.meta.url), {
        type: 'module',
        name: 'gezel-compute',
      }),
    { compileModule: compileMobileModule },
  );
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const next = last.then(run);
    last = next.catch(() => {});
    return next;
  };
  return {
    maxFileChars: MAX_FILE_CHARS,
    calculate: (code, options) =>
      inTurn(() =>
        host.calculate(code, {
          ...options,
          limits: { memoryBytes: CALCULATION_MEMORY_BYTES, maxFileChars: MAX_FILE_CHARS },
        }),
      ),
    sql: (request, options) =>
      inTurn(() => host.sql(request, { ...options, limits: { memoryBytes: QUERY_MEMORY_BYTES } })),
  };
}
