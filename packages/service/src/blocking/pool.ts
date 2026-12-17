import { findServiceWorkerEntry } from '@bendyline/gezel-inference/internal/utils/service-worker-entry';
import { WorkerPool } from '@bendyline/gezel-inference/internal/utils/worker-pool';
import type { SourceValidationResult } from '@bendyline/gezel-mcp/source-validation';
import { type BlockingJob, type BlockingResult, runBlockingJob } from './blocking-jobs.js';

const pool = new WorkerPool<BlockingJob, BlockingResult>({
  name: 'blocking-work',
  entry: () => findServiceWorkerEntry(import.meta.url, 'blocking'),
  runInline: async (job) => runBlockingJob(job),
  transfer: (job) =>
    job.op === 'jpeg-from-image' || job.op === 'cover-png'
      ? [job.source.buffer as ArrayBuffer]
      : [],
});

/**
 * An encoded JPEG or PNG as a JPEG at most `maxEdge` on its long side, made
 * on a pool thread. The source buffer is moved to the thread, so the caller
 * must not use it afterwards.
 */
export async function jpegFromImage(
  source: Buffer,
  opts: { maxEdge: number; quality: number; filter: 'bilinear' | 'bicubic' },
): Promise<Buffer> {
  // A Buffer from readFile may share a pooled ArrayBuffer; moving that would
  // detach memory other buffers use, so move a copy that owns its bytes.
  const owned =
    source.byteOffset === 0 && source.byteLength === source.buffer.byteLength
      ? new Uint8Array(source.buffer, 0, source.byteLength)
      : new Uint8Array(source);
  const result = await pool.run({ op: 'jpeg-from-image', source: owned, ...opts });
  if (!('jpeg' in result)) throw new Error('blocking pool returned no image');
  return Buffer.from(result.jpeg.buffer, result.jpeg.byteOffset, result.jpeg.byteLength);
}

/**
 * An encoded JPEG or PNG cropped around its center to fill exactly
 * `width`×`height` and resampled with the antialiased bicubic filter, as a PNG
 * with no metadata, made on a pool thread. The source is copied, so the caller
 * keeps it. Throws `ImageDecodeError` for a format or size the pure-JS decoder
 * does not take.
 */
export async function coverImageAsPng(
  source: Buffer,
  width: number,
  height: number,
): Promise<Buffer> {
  const result = await pool.run({ op: 'cover-png', source: new Uint8Array(source), width, height });
  if (!('png' in result)) throw new Error('blocking pool returned no image');
  return Buffer.from(result.png.buffer, result.png.byteOffset, result.png.byteLength);
}

/**
 * The tool server's syntax check, on a pool thread. A tool server hosted in
 * the daemon would otherwise parse with TypeScript on the event loop, and
 * load all of TypeScript into the daemon on the first write (docs/footprint.md).
 */
export async function validateSourceOffThread(
  path: string,
  content: string,
): Promise<SourceValidationResult | null> {
  const result = await pool.run({ op: 'validate-source', path, content });
  if (!('validation' in result)) throw new Error('blocking pool returned no validation');
  return result.validation;
}

export function shutdownBlockingPool(): Promise<void> {
  return pool.shutdown();
}
