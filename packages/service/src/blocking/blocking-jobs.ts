import { createRequire } from 'node:module';
import {
  type SourceValidationResult,
  validateSourceContent,
} from '@bendyline/gezel-mcp/source-validation';
import {
  type RgbImage,
  coverResize,
  decodeImage,
  encodePngRgb,
  resizeBicubic,
  resizeBilinear,
  rgbaToRgb,
} from '../memory/image-pixels.js';

const jpeg = createRequire(import.meta.url)('jpeg-js') as typeof import('jpeg-js');

/**
 * Work the blocking pool runs off the daemon's event loop
 * (`blocking-worker.ts`), or inline under Vitest. Each job is plain data in
 * and out, with its buffers moved rather than copied.
 */
export type BlockingJob =
  | {
      op: 'jpeg-from-image';
      /** An encoded JPEG or PNG. */
      source: Uint8Array;
      /** Longest side of the result; a smaller image keeps its size. */
      maxEdge: number;
      quality: number;
      filter: 'bilinear' | 'bicubic';
    }
  | {
      /** An encoded JPEG or PNG, cropped to fill `width`×`height` and returned as PNG. */
      op: 'cover-png';
      source: Uint8Array;
      width: number;
      height: number;
    }
  | {
      /** The tool server's syntax check of written source (a TypeScript parse). */
      op: 'validate-source';
      path: string;
      content: string;
    };

export type BlockingResult =
  | { jpeg: Uint8Array }
  | { png: Uint8Array }
  | { validation: SourceValidationResult | null };

export function runBlockingJob(job: BlockingJob): BlockingResult {
  switch (job.op) {
    case 'jpeg-from-image':
      return { jpeg: jpegFromImage(job) };
    case 'cover-png':
      return { png: coverPng(job) };
    case 'validate-source':
      return { validation: validateSourceContent(job.path, job.content) };
  }
}

/** Decode, shrink to fit `maxEdge`, and re-encode with no metadata (so no rotation flag or location). */
function jpegFromImage(job: Extract<BlockingJob, { op: 'jpeg-from-image' }>): Uint8Array {
  const source = Buffer.from(job.source.buffer, job.source.byteOffset, job.source.byteLength);
  const image = rgbaToRgb(decodeImage(source));
  const scale = Math.min(1, job.maxEdge / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const resize = job.filter === 'bicubic' ? resizeBicubic : resizeBilinear;
  return encodeJpeg(scale < 1 ? resize(image, w, h) : image, job.quality);
}

/** Decode (EXIF orientation applied), crop to fill, and encode as PNG with no metadata. */
function coverPng(job: Extract<BlockingJob, { op: 'cover-png' }>): Uint8Array {
  const source = Buffer.from(job.source.buffer, job.source.byteOffset, job.source.byteLength);
  const png = encodePngRgb(coverResize(rgbaToRgb(decodeImage(source)), job.width, job.height));
  // A copy that owns its bytes: the result is moved off the worker, and a small
  // Buffer can sit in Node's shared pool.
  return new Uint8Array(png);
}

function encodeJpeg(image: RgbImage, quality: number): Uint8Array {
  const { width: w, height: h } = image;
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0, j = 0; i < w * h; i++, j += 3) {
    rgba[i * 4] = image.data[j]!;
    rgba[i * 4 + 1] = image.data[j + 1]!;
    rgba[i * 4 + 2] = image.data[j + 2]!;
    rgba[i * 4 + 3] = 255;
  }
  return new Uint8Array(jpeg.encode({ data: rgba, width: w, height: h }, quality).data);
}
