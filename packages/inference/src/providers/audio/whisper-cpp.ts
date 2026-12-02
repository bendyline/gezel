/**
 * WhisperCppProvider — talks to a local `whisper-server` binary over
 * HTTP. The server speaks `POST /inference` with a multipart form
 * upload (`file=@audio.wav`) plus optional `language`, `prompt`,
 * `temperature`, `response_format`. Plain dictation requests `json`.
 * Timed transcription requests `verbose_json` for the segment offsets.
 *
 * Lifecycle of the binary itself is the supervisor's concern — this
 * provider just calls `ensureRunning()` before each transcription and
 * marks activity afterwards, identical to how
 * `StableDiffusionCppProvider` delegates to `NativeEngineSupervisor`.
 *
 * Model management mirrors sd-cpp: weights live under
 * `<modelsRoot>/<id>/<filename>` alongside a `manifest.json`. The
 * narration MVP hard-codes a small catalog of Whisper GGML
 * conversions hosted on Hugging Face under `ggerganov/whisper.cpp`
 * (see `WHISPER_MODEL_CATALOG`); a future revision can route through
 * the proper catalog system instead.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  SPEECH_MODEL_CATALOG,
  type SpeechAssetOptions,
  SpeechAssetStore,
  catalogEntry,
} from '@bendyline/gezel/speech-models';
import { FormData } from 'undici';
import { resolveModelDirectory } from '../../models/model-id.js';
import {
  MODEL_HASH_READ_BUFFER_BYTES,
  type ModelStorageRoots,
  assertModelStorePathSafe,
  findModelRoot,
  hashModelPayloadFiles,
  listOverlayModelIds,
  makeSharedModelReadable,
  modelExistsOnlyReadOnly,
  readOnlyModelError,
  verifyReadOnlyModelPayload,
} from '../../models/storage-roots.js';
import { downloadWithRetry } from '../../utils/download-with-retry.js';
import type { NativeEngineSupervisor } from '../native/supervisor.js';
import {
  ensureSpeechModel,
  sharedSpeechModelInfo,
  speechPullEvents,
} from './managed-speech-model.js';
import type {
  AudioEngineHealth,
  AudioModelPullEvent,
  AudioModelPullSpec,
  InstalledAudioModelInfo,
  SpeechToTextProvider,
  TranscribeInput,
  TranscribeOutput,
} from './types.js';

export interface WhisperCppProviderOptions {
  baseUrl: string;
  modelsRoot: string;
  storageRoots?: ModelStorageRoots;
  assets?: SpeechAssetOptions;
  /** Per-request timeout in ms. Defaults to 5 minutes — long enough for
   *  small models on a 30-minute audio file on weak hardware. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  supervisor?: NativeEngineSupervisor;
  configured?: boolean;
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Whisper GGML conversions on Hugging Face. Sizes are approximate —
 * the actual bytes are verified by sha256 at pull time. SHA values
 * below are the published Hugging Face values; bumping a model means
 * editing both the URL/sha together.
 *
 * Why hard-code instead of going through `@bendyline/gezel-catalog`:
 * the audio MVP's three models don't justify the catalog manifest
 * round-trip (registering a new `audio-stt-model` kind, plumbing it
 * through `CatalogService`, etc.). When TTS / STT grow more variants,
 * promote this list into the catalog same way image-models are.
 */
export const WHISPER_MODEL_CATALOG: ReadonlyArray<{
  id: string;
  name: string;
  description: string;
  approxSizeBytes: number;
  downloadUrl: string;
  sha256: string;
  filename: string;
}> = SPEECH_MODEL_CATALOG.filter((entry) => entry.kind === 'stt').map((entry) => ({
  id: entry.id,
  name: entry.label,
  description: entry.description,
  approxSizeBytes: entry.files[0]!.size,
  downloadUrl: entry.files[0]!.url,
  sha256: entry.files[0]!.sha256,
  filename: entry.files[0]!.name,
}));

export class WhisperCppProvider implements SpeechToTextProvider {
  readonly name = 'whisper-cpp';
  private readonly baseUrl: string;
  private readonly modelsRoot: string;
  private readonly assets?: SpeechAssetStore;
  private readonly storageRoots: ModelStorageRoots;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly supervisor?: NativeEngineSupervisor;
  private readonly configured: boolean;

  constructor(opts: WhisperCppProviderOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.modelsRoot = opts.modelsRoot;
    if (opts.assets)
      this.assets = new SpeechAssetStore({ ...opts.assets, fetchImpl: opts.fetchImpl });
    this.storageRoots = opts.storageRoots ?? {
      writableRoot: opts.modelsRoot,
      readOnlyRoots: [],
    };
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.supervisor = opts.supervisor;
    this.configured = opts.configured ?? true;
  }

  async transcribe(input: TranscribeInput): Promise<TranscribeOutput> {
    return this.supervisor
      ? this.supervisor.withRequest(() => this.transcribeInner(input))
      : this.transcribeInner(input);
  }

  private async transcribeInner(input: TranscribeInput): Promise<TranscribeOutput> {
    const started = Date.now();

    let baseUrl = this.baseUrl;
    if (this.supervisor) {
      const launch = await this.supervisor.ensureRunning();
      baseUrl = launch.baseUrl.replace(/\/+$/, '');
    }

    let bytes: Buffer;
    let mime: string;
    let filename: string;
    if ('path' in input.audio) {
      bytes = await readFile(input.audio.path);
      filename = basename(input.audio.path);
      mime = guessMime(filename);
    } else {
      bytes = input.audio.data;
      mime = input.audio.mimeType || 'audio/wav';
      filename = inlineAudioFilename(mime);
    }

    // `patientFetch()` is the npm `undici` fetch, not Node's bundled global
    // fetch. Its BodyInit brand-check does not recognize Node's global
    // FormData and serializes it as the literal string "[object FormData]".
    // Build the form with the matching undici implementation so whisper.cpp
    // receives a real multipart `file` field.
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(bytes)], { type: mime }), filename);
    form.set('response_format', input.timestamps ? 'verbose_json' : 'json');
    if (input.language) form.set('language', input.language);
    if (input.model) form.set('model', input.model);
    if (input.prompt) form.set('prompt', input.prompt);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${baseUrl}/inference`, {
        method: 'POST',
        body: form,
        signal: ctrl.signal,
      });
    } catch (err) {
      if (ctrl.signal.aborted) {
        throw new Error(`whisper-server did not respond within ${this.timeoutMs / 1000}s`);
      }
      throw new Error(
        `whisper-server unreachable at ${baseUrl}. Is the audio engine enabled in Settings? (${err instanceof Error ? err.message : String(err)})`,
      );
    } finally {
      clearTimeout(timer);
      this.supervisor?.markUsed();
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `whisper-server returned ${res.status} ${res.statusText}: ${text.slice(0, 300)}`,
      );
    }

    const payload = (await res.json()) as {
      text?: string;
      language?: string;
      segments?: Array<{ start?: number; end?: number; text?: string }>;
    };

    const text = normalizeWhisperTranscript(payload.text ?? '');
    const out: TranscribeOutput = {
      text,
      durationMs: Date.now() - started,
    };
    // Echo the model that actually ran: the explicit request, else the
    // documented fallback (first installed model), resolved HERE so the
    // fallback rule lives in one place and consumers can stamp provenance.
    const model = input.model ?? (await this.listInstalledModels().catch(() => []))[0]?.id;
    if (model) out.model = model;
    if (payload.language) out.language = payload.language;
    if (Array.isArray(payload.segments) && payload.segments.length > 0) {
      out.segments = payload.segments
        .filter(
          (s): s is { start: number; end: number; text: string } =>
            typeof s.start === 'number' && typeof s.end === 'number' && typeof s.text === 'string',
        )
        .map((s) => ({ start: s.start, end: s.end, text: s.text.trim() }));
    }
    return out;
  }

  async listInstalledModels(): Promise<InstalledAudioModelInfo[]> {
    const entries = await listOverlayModelIds(this.storageRoots);
    const out: InstalledAudioModelInfo[] = [];
    for (const id of entries) {
      try {
        const root = await findModelRoot(this.storageRoots, id);
        if (!root) continue;
        const raw = await readFile(join(root, id, 'manifest.json'), 'utf8');
        const parsed = JSON.parse(raw) as Partial<InstalledAudioModelInfo> & {
          fileSha256?: Record<string, string>;
        };
        if (!parsed.id || !parsed.name || !parsed.installedAt) continue;
        if (!(await verifyReadOnlyModelPayload(this.storageRoots, root, id, parsed.fileSha256))) {
          continue;
        }
        out.push({
          id: parsed.id,
          name: parsed.name,
          approxSizeBytes: parsed.approxSizeBytes ?? 0,
          installedAt: parsed.installedAt,
        });
      } catch {
        /* skip malformed entries */
      }
    }
    if (this.assets)
      for (const entry of SPEECH_MODEL_CATALOG.filter((entry) => entry.kind === 'stt')) {
        if (out.some((model) => model.id === entry.id)) continue;
        const info = await sharedSpeechModelInfo(this.assets, entry, this.modelsRoot);
        if (info) out.push(info);
      }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  async *pullModel(id: string, spec: AudioModelPullSpec): AsyncIterable<AudioModelPullEvent> {
    const pinned = catalogEntry(id);
    if (
      this.assets &&
      pinned?.kind === 'stt' &&
      spec.files.length === 1 &&
      spec.files[0]?.sha256.toLowerCase() === pinned.files[0]?.sha256
    ) {
      yield* speechPullEvents(id, async (progress) => {
        await ensureSpeechModel(this.assets!, pinned, this.modelsRoot, true, progress);
        await makeSharedModelReadable(join(this.modelsRoot, id));
      });
      return;
    }
    const itemDir = join(this.modelsRoot, id);
    await mkdir(this.modelsRoot, { recursive: true });
    await assertModelStorePathSafe(this.modelsRoot, itemDir);
    await mkdir(itemDir, { recursive: true });
    await assertModelStorePathSafe(this.modelsRoot, itemDir);

    const totalAllBytes = spec.files.reduce((n, f) => n + f.approxSizeBytes, 0);
    let writtenAll = 0;

    for (const file of spec.files) {
      const filename = filenameForRole(file.role, file.downloadUrl);
      const destPath = join(itemDir, filename);
      const result = yield* downloadWithSha256(this.fetchImpl, {
        url: file.downloadUrl,
        destPath,
        expectedSha256: file.sha256,
        approxSizeBytes: file.approxSizeBytes,
        writtenSoFar: writtenAll,
        totalAllBytes,
      });
      if (result.kind === 'error') {
        yield { type: 'error', error: `${file.role}: ${result.error}` };
        yield { type: 'done', id };
        return;
      }
      writtenAll = result.writtenAll;
    }

    const fileSha256 = await hashModelPayloadFiles(itemDir);
    await writeFile(
      join(itemDir, 'manifest.json'),
      JSON.stringify(
        {
          id,
          name: spec.name,
          approxSizeBytes: totalAllBytes,
          files: spec.files.map((f) => ({
            role: f.role,
            filename: filenameForRole(f.role, f.downloadUrl),
            sha256: f.sha256.toLowerCase(),
          })),
          fileSha256,
          installedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );
    await makeSharedModelReadable(itemDir);

    yield { type: 'progress', bytesWritten: writtenAll, totalBytes: totalAllBytes };
    yield { type: 'done', id };
  }

  async deleteModel(id: string): Promise<void> {
    const itemDir = resolveModelDirectory(this.modelsRoot, id);
    if (await modelExistsOnlyReadOnly(this.storageRoots, id)) {
      throw readOnlyModelError(id);
    }
    await rm(itemDir, { recursive: true, force: true });
    const pinned = catalogEntry(id);
    if (this.assets && pinned) for (const file of pinned.files) await this.assets.collect(file);
  }

  async health(): Promise<AudioEngineHealth> {
    if (!this.configured) {
      return {
        status: 'not-configured',
        baseUrl: this.baseUrl,
        error:
          'whisper.cpp engine is not wired up. Build the binary or pull a model from Settings → Audio.',
      };
    }
    const installed = await this.listInstalledModels();
    if (installed.length === 0) {
      return {
        status: 'no-model',
        baseUrl: this.baseUrl,
        error: 'No STT model is available locally. Download one from Settings → Audio.',
      };
    }
    if (this.supervisor) {
      // Engine is configured + has a model; the supervisor will lazy-start
      // on the next transcribe. Don't probe eagerly — same reasoning as
      // sd-cpp's health(): a Settings open shouldn't pay a cold-start.
      return { status: 'ok', baseUrl: this.baseUrl };
    }
    return await probeReachable(this.fetchImpl, this.baseUrl);
  }

  async shutdown(): Promise<void> {
    await this.supervisor?.stop();
  }
}

/** whisper.cpp emits this sentinel for valid audio containing no speech. */
export function normalizeWhisperTranscript(value: string): string {
  const text = value.trim();
  return /^\[\s*BLANK_AUDIO\s*\]$/i.test(text) ? '' : text;
}

/** MediaRecorder MIME values often carry codec parameters; filenames cannot. */
export function inlineAudioFilename(mimeType: string): string {
  const subtype = mimeType.split(';', 1)[0]?.split('/', 2)[1]?.trim().toLowerCase();
  const extension = subtype?.replace(/[^a-z0-9.+_-]/g, '') || 'wav';
  return `audio.${extension}`;
}

/**
 * Resolve the on-disk filename for a downloaded file. Whisper today
 * is a single-file pull (`weights`), so `filenameForRole` mostly just
 * returns the URL's basename. Defined as a helper so Kokoro / future
 * multi-file pulls (e.g. `voice:af_heart`) can reuse the convention.
 */
function filenameForRole(role: string, url: string): string {
  const base = extractFilename(url);
  if (role === 'weights') return base;
  // Voice files etc. — keep the role in the filename so the manifest
  // and disk layout are self-describing.
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot) : '';
  const safeRole = role.replace(/[^a-zA-Z0-9._-]+/g, '_');
  return `${safeRole}${ext}`;
}

function extractFilename(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop();
    return last && last.length > 0 ? last : 'weights.bin';
  } catch {
    return 'weights.bin';
  }
}

function guessMime(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.webm')) return 'audio/webm';
  return 'application/octet-stream';
}

async function probeReachable(
  fetchImpl: typeof fetch,
  baseUrl: string,
): Promise<AudioEngineHealth> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2000);
  try {
    const res = await fetchImpl(`${baseUrl}/`, { method: 'GET', signal: ctrl.signal });
    void res.body?.cancel?.().catch(() => {});
    return { status: 'ok', baseUrl };
  } catch (err) {
    return {
      status: 'unreachable',
      baseUrl,
      error: ctrl.signal.aborted
        ? `whisper-server did not respond within 2s at ${baseUrl}`
        : err instanceof Error
          ? err.message
          : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Stream a URL to disk with sha256 verification, yielding cumulative
 * progress events. Shared with KokoroProvider via a sibling import —
 * exported so we don't duplicate the logic.
 */
export async function* downloadWithSha256(
  fetchImpl: typeof fetch,
  opts: {
    url: string;
    destPath: string;
    expectedSha256: string;
    approxSizeBytes: number;
    writtenSoFar: number;
    totalAllBytes: number;
  },
): AsyncGenerator<
  AudioModelPullEvent,
  { kind: 'ok'; writtenAll: number; actualSize: number } | { kind: 'error'; error: string }
> {
  const { url, destPath, expectedSha256, totalAllBytes } = opts;
  let writtenAll = opts.writtenSoFar;
  const tmpPath = `${destPath}.partial`;
  const download = downloadWithRetry({
    url,
    destPath,
    approxSizeBytes: opts.approxSizeBytes,
    fetchImpl,
  });
  let writtenThisFile = 0;
  while (true) {
    const next = await download.next();
    if (next.done) {
      if (next.value.kind === 'aborted') return { kind: 'error', error: 'download aborted' };
      if (next.value.kind === 'error') return { kind: 'error', error: next.value.error };
      writtenThisFile = next.value.bytesWritten;
      writtenAll = opts.writtenSoFar + writtenThisFile;
      break;
    }
    if (next.value.type === 'progress') {
      writtenThisFile = next.value.bytesWritten;
      writtenAll = opts.writtenSoFar + writtenThisFile;
      yield { type: 'progress', bytesWritten: writtenAll, totalBytes: totalAllBytes };
    }
  }

  const hasher = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    // Big read buffer so the hash doesn't starve in the busy daemon event
    // loop. See MODEL_HASH_READ_BUFFER_BYTES.
    const stream = createReadStream(tmpPath, { highWaterMark: MODEL_HASH_READ_BUFFER_BYTES });
    stream.on('data', (chunk) => hasher.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  const actual = hasher.digest('hex');
  if (actual !== expectedSha256.toLowerCase()) {
    await rm(tmpPath, { force: true });
    return {
      kind: 'error',
      error: `sha256 mismatch: expected ${expectedSha256}, got ${actual}`,
    };
  }

  await rm(destPath, { force: true });
  await rename(tmpPath, destPath);
  return { kind: 'ok', writtenAll, actualSize: writtenThisFile };
}

// Local type to describe what Node's fetch returns — avoids importing dom types.
interface ReadableStream<T> {
  getReader(): {
    read(): Promise<{ value: T | undefined; done: boolean }>;
  };
}
