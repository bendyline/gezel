/**
 * LlamaVisionProvider — runs a small vision model on a dedicated
 * `llama-server` instance launched with `--model … --mmproj …`.
 *
 * Recognition retains a separate stateless provider and cache. Its native
 * supervisor shares device memory admission with chat and media engines, so
 * keeping it outside the chat ProviderPool does not bypass capacity checks.
 */

import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ImageRecognition,
  awakeNow,
  createAwakeTimeout,
  createLogger,
  nowIso,
} from '@bendyline/gezel';
import type { RecognitionHealth } from '@bendyline/gezel';
import { resolveModelDirectory } from '@bendyline/gezel-inference/internal/models/model-id';
import {
  type ModelStorageRoots,
  assertModelStorePathSafe,
  findModelRoot,
  hashModelPayloadFiles,
  listOverlayModelIds,
  makeSharedModelReadable,
  modelExistsOnlyReadOnly,
  readOnlyModelError,
  verifyReadOnlyModelPayload,
} from '@bendyline/gezel-inference/internal/models/storage-roots';
import { downloadWithSha256 } from '@bendyline/gezel-inference/internal/providers/audio/whisper-cpp';
import type { NativeEngineSupervisor } from '@bendyline/gezel-inference/internal/providers/native/supervisor';
import { readSseEvents } from '@bendyline/gezel-inference/internal/providers/openai-compatible/sse';
import { readImageStaticMeta } from '../../index-store/image-meta.js';
import { MODE_PROMPTS } from './prompts.js';
import type {
  InstalledRecognitionModelInfo,
  RecognitionProvider,
  RecognitionPullEvent,
  RecognitionPullSpec,
  RecognizeInput,
} from './types.js';

const log = createLogger('recognition');

/**
 * Longest the reader may go without producing a token before we call the
 * engine wedged.
 *
 * This — not the wall-clock ceiling — is the real liveness check. A vision
 * model that is streaming, however slowly, is working; one that has emitted
 * nothing for this long is not going to recover. Deliberately shorter than
 * the old flat 45s cap, so a genuinely broken server is caught FASTER than
 * before while a slow-but-healthy one is left alone.
 */
const RECOGNITION_STREAM_IDLE_MS = 30_000;

const DEFAULT_TIMEOUT_MS = 90_000;

export interface LlamaVisionProviderOptions {
  baseUrl: string;
  modelsRoot: string;
  storageRoots?: ModelStorageRoots;
  modelId?: string;
  timeoutMs?: number;
  /** Downloads the model's files. Injected for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /**
   * The fetch for requests to the engine itself. Downloads never use it: it may
   * carry the engine's key, and `patientFetch` holds them to one connection.
   * Defaults to `fetchImpl`.
   */
  engineFetchImpl?: typeof fetch;
  supervisor?: NativeEngineSupervisor;
  configured?: boolean;
}

export class LlamaVisionProvider implements RecognitionProvider {
  readonly name = 'llama-cpp';
  private readonly baseUrl: string;
  private readonly modelsRoot: string;
  private readonly storageRoots: ModelStorageRoots;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly engineFetch: typeof fetch;
  private readonly supervisor?: NativeEngineSupervisor;
  private readonly configured: boolean;
  private readonly modelId: string;

  constructor(opts: LlamaVisionProviderOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.modelsRoot = opts.modelsRoot;
    this.storageRoots = opts.storageRoots ?? {
      writableRoot: opts.modelsRoot,
      readOnlyRoots: [],
    };
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.engineFetch = opts.engineFetchImpl ?? this.fetchImpl;
    this.supervisor = opts.supervisor;
    this.configured = opts.configured ?? true;
    this.modelId = opts.modelId ?? 'unknown';
  }

  async recognize(input: RecognizeInput): Promise<ImageRecognition> {
    return this.supervisor
      ? this.supervisor.withRequest(() => this.recognizeInner(input))
      : this.recognizeInner(input);
  }

  private async recognizeInner(input: RecognizeInput): Promise<ImageRecognition> {
    const started = Date.now();
    const meta = readImageStaticMeta(input.bytes);
    // Static metadata is the floor: whatever happens next, the caller gets
    // format, dimensions, and any embedded generation prompt.
    const base: ImageRecognition = {
      schemaVersion: 1,
      sha256: meta.sha256,
      meta,
      modes: [input.mode],
      engine: 'llama-cpp',
      modelId: this.modelId,
      status: 'static-only',
      durationMs: 0,
      at: nowIso(),
    };

    try {
      const launch = await this.supervisor?.ensureRunning();
      const { text, truncated, truncationReason } = await this.complete(
        input,
        launch?.baseUrl ?? this.baseUrl,
      );
      const done: ImageRecognition = {
        ...base,
        // A cut-off transcription is still worth most of what a complete
        // one is worth — and infinitely more than the nothing the caller
        // used to get. `partial` is the schema's word for exactly this.
        status: truncated ? 'partial' : 'ok',
        ...(truncated ? { failureReason: `transcription incomplete — ${truncationReason}` } : {}),
        durationMs: Date.now() - started,
      };
      if (truncated) {
        log.warn(
          `recognition truncated (${input.mode}): ${truncationReason}, kept ${text.length} chars`,
        );
      }
      if (input.mode === 'ocr') done.ocrText = text;
      else if (input.mode === 'extract') {
        try {
          done.structured = { data: JSON.parse(text) };
        } catch {
          // Grammar-constrained decode should make this unreachable; if the
          // server ignored `response_format`, keep the text rather than
          // failing the turn.
          done.status = 'partial';
          done.description = text;
          done.failureReason = 'model did not return valid JSON';
        }
      } else done.description = text;
      return done;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.warn(`recognition failed (${input.mode}): ${message}`);
      return {
        ...base,
        status: 'failed',
        failureReason: message,
        durationMs: Date.now() - started,
      };
    } finally {
      this.supervisor?.markUsed();
    }
  }

  /**
   * One recognition round-trip, streamed.
   *
   * Streaming is what makes the budget survivable. The old shape was a
   * single non-streaming POST under a flat 45s `AbortSignal.timeout`, which
   * had two failure modes that both read to the user as "the reader is
   * broken":
   *
   *   - The wall was shorter than the work. `ocr`/`ui` allow 1600 tokens;
   *     at the ~26 tok/s a 4B vision model does on a mid GPU that needs
   *     ~61s, so any *dense* image was guaranteed to be cut off. It only
   *     ever succeeded on images sparse enough to stop early.
   *   - Everything was discarded on the cut. Wild-caught at 953 tokens of
   *     perfectly good transcription thrown away, and the turn went to the
   *     chat model with no description at all.
   *
   * So the wall-clock cap is no longer the thing that catches a bad engine
   * — {@link RECOGNITION_STREAM_IDLE_MS} of NO tokens is, which fires
   * sooner than the old 45s on a genuinely wedged server while never
   * interrupting one that is merely slow. The ceiling remains only to bound
   * a looping model, and whatever streamed by then is returned as a partial
   * rather than dropped.
   */
  private async complete(
    input: RecognizeInput,
    baseUrl: string,
  ): Promise<{ text: string; truncated: boolean; truncationReason?: string }> {
    const modePrompt = MODE_PROMPTS[input.mode];
    const prompt = {
      system: input.prompt?.system ?? modePrompt.system,
      user: input.prompt?.user ?? modePrompt.user,
      maxTokens: input.prompt?.maxTokens ?? modePrompt.maxTokens,
    };
    const body: Record<string, unknown> = {
      messages: [
        { role: 'system', content: prompt.system },
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt.user },
            {
              type: 'image_url',
              image_url: {
                url: `data:${input.mimeType};base64,${input.bytes.toString('base64')}`,
              },
            },
          ],
        },
      ],
      max_tokens: prompt.maxTokens,
      // Description and transcription are both recall tasks; sampling
      // creativity here shows up as invented UI labels.
      temperature: 0.1,
      stream: true,
    };
    if (input.mode === 'extract' && input.schema) {
      // llama-server compiles this into a decode-time grammar, so output
      // either parses or the request fails. No JSON repair layer needed.
      body.response_format = { type: 'json_schema', json_schema: { schema: input.schema } };
    }

    const ceilingMs = input.timeoutMsOverride ?? this.timeoutMs;
    // Awake-time, not wall clock: a host that sleeps mid-transcription has
    // not spent any of the engine's budget, and charging it produces a
    // "timed out after 180s" on work that ran for twenty seconds.
    const ceiling = createAwakeTimeout(ceilingMs);
    const ctrl = new AbortController();
    let truncationReason: string | undefined;
    // Held so a cut can tear the read down directly.
    //
    // Aborting the fetch signal is not enough once the response has been
    // handed back: the loop is parked on a pending `reader.read()` that
    // nothing wakes, so a model that stops mid-stream without closing its
    // response would hang the turn for as long as the socket stayed open —
    // precisely the failure the ceiling exists to prevent. Cancelling the
    // BODY doesn't work either, because the SSE decoder has already taken a
    // reader and a locked stream refuses `cancel()`. The reader is the only
    // handle that ends the read, so we capture it on the way past.
    let activeReader: { cancel(): Promise<void> } | null = null;
    const cut = (reason: string) => {
      if (truncationReason) return;
      truncationReason = reason;
      ctrl.abort();
      activeReader?.cancel().catch(() => {});
    };
    const onCeiling = () => cut(`stopped at the ${Math.round(ceilingMs / 1000)}s ceiling`);
    ceiling.signal.addEventListener('abort', onCeiling, { once: true });
    // A caller that gave up (a camera that stopped) ends the request outright;
    // unlike the ceiling, what streamed so far is not a partial worth keeping.
    const onCallerAbort = () => {
      ctrl.abort();
      activeReader?.cancel().catch(() => {});
    };
    if (input.signal?.aborted) onCallerAbort();
    input.signal?.addEventListener('abort', onCallerAbort, { once: true });

    // No-progress watchdog. Polled rather than armed, so a wake-up burst
    // after a suspend can't fire it, and disposed below so a finished call
    // leaves no timer ticking.
    let lastProgressAt = awakeNow();
    const idlePoll = setInterval(() => {
      if (awakeNow() - lastProgressAt >= RECOGNITION_STREAM_IDLE_MS) {
        cut(`no output for ${Math.round(RECOGNITION_STREAM_IDLE_MS / 1000)}s`);
      }
    }, 1_000);
    idlePoll.unref?.();

    let text = '';
    try {
      const res = await this.engineFetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        throw new Error(
          `vision engine returned ${res.status}: ${(await res.text()).slice(0, 200)}`,
        );
      }
      if (!res.body) throw new Error('vision engine returned no response body');
      const rawBody = res.body as unknown as {
        getReader(): { read(): Promise<{ value: Uint8Array | undefined; done: boolean }> };
      };
      const observed = {
        getReader() {
          const reader = rawBody.getReader();
          activeReader = reader as unknown as { cancel(): Promise<void> };
          // A cut that landed while the request was still in flight must not
          // be answered by settling in to read a body we already abandoned.
          if (truncationReason) activeReader.cancel().catch(() => {});
          return reader;
        },
      };
      for await (const event of readSseEvents(observed as Parameters<typeof readSseEvents>[0])) {
        const delta = (event as { choices?: Array<{ delta?: { content?: string } }> } | undefined)
          ?.choices?.[0]?.delta?.content;
        if (typeof delta !== 'string' || delta.length === 0) continue;
        text += delta;
        lastProgressAt = awakeNow();
      }
    } catch (err) {
      // A cut we asked for is not a failure — it is the end of a partial.
      // Anything else (transport fault, non-200) still throws.
      if (!truncationReason) throw err;
    } finally {
      clearInterval(idlePoll);
      ceiling.signal.removeEventListener('abort', onCeiling);
      input.signal?.removeEventListener('abort', onCallerAbort);
      ceiling.dispose();
    }
    if (input.signal?.aborted) throw new Error('recognition was canceled');

    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error(
        truncationReason
          ? `vision engine produced nothing before it was ${truncationReason}`
          : 'vision engine returned an empty response',
      );
    }
    return {
      text: trimmed,
      truncated: truncationReason !== undefined,
      ...(truncationReason ? { truncationReason } : {}),
    };
  }

  async listInstalledModels(): Promise<InstalledRecognitionModelInfo[]> {
    const entries = await listOverlayModelIds(this.storageRoots);
    const out: InstalledRecognitionModelInfo[] = [];
    for (const id of entries) {
      try {
        const root = await findModelRoot(this.storageRoots, id);
        if (!root) continue;
        const raw = await readFile(join(root, id, 'manifest.json'), 'utf8');
        const parsed = JSON.parse(raw) as {
          id?: string;
          name?: string;
          approxSizeBytes?: number;
          installedAt?: string;
          files?: Array<{ role: string; filename: string }>;
          fileSha256?: Record<string, string>;
        };
        if (!parsed.id || !parsed.name || !parsed.installedAt) continue;
        if (!(await verifyReadOnlyModelPayload(this.storageRoots, root, id, parsed.fileSha256))) {
          continue;
        }
        const weights = parsed.files?.find((f) => f.role === 'weights');
        const mmproj = parsed.files?.find((f) => f.role === 'mmproj');
        // A vision model without its projector is just a small text model —
        // treat a half-finished install as absent rather than advertising it.
        if (!weights || !mmproj) continue;
        out.push({
          id: parsed.id,
          name: parsed.name,
          approxSizeBytes: parsed.approxSizeBytes ?? 0,
          installedAt: parsed.installedAt,
          weightsPath: join(root, id, weights.filename),
          mmprojPath: join(root, id, mmproj.filename),
        });
      } catch {
        /* skip malformed entries */
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  async *pullModel(id: string, spec: RecognitionPullSpec): AsyncIterable<RecognitionPullEvent> {
    const itemDir = join(this.modelsRoot, id);
    await mkdir(this.modelsRoot, { recursive: true });
    await assertModelStorePathSafe(this.modelsRoot, itemDir);
    await mkdir(itemDir, { recursive: true });
    await assertModelStorePathSafe(this.modelsRoot, itemDir);
    const totalAllBytes = spec.files.reduce((n, f) => n + f.approxSizeBytes, 0);
    let writtenAll = 0;
    const verifiedDigests: Record<string, string> = {};

    for (const file of spec.files) {
      const result = yield* downloadWithSha256(this.fetchImpl, {
        url: file.downloadUrl,
        destPath: join(itemDir, file.filename),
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
      // downloadWithSha256 just proved the published file matches this digest.
      // Reuse it below instead of silently reading multi-gigabyte weights and
      // projector files from disk for a second full hash pass.
      verifiedDigests[file.filename] = file.sha256.toLowerCase();
    }

    // Written last, so an interrupted pull leaves no manifest and the model
    // reads as not-installed rather than installed-and-broken.
    const fileSha256 = await hashModelPayloadFiles(itemDir, verifiedDigests);
    await writeFile(
      join(itemDir, 'manifest.json'),
      `${JSON.stringify(
        {
          id,
          name: spec.name,
          approxSizeBytes: totalAllBytes,
          files: spec.files.map((f) => ({
            role: f.role,
            filename: f.filename,
            sha256: f.sha256.toLowerCase(),
          })),
          fileSha256,
          installedAt: nowIso(),
        },
        null,
        2,
      )}\n`,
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
  }

  async health(): Promise<RecognitionHealth> {
    if (!this.configured) {
      return {
        state: 'not-configured',
        detail: 'The llama.cpp engine binary is not available on this device.',
      };
    }
    const installed = await this.listInstalledModels();
    if (installed.length === 0) {
      return {
        state: 'no-model',
        detail: 'No image-recognition model is installed yet.',
      };
    }
    // Don't probe — opening Settings shouldn't pay a cold start. The
    // supervisor lazy-starts on the first real recognition.
    return { state: 'ok', modelId: this.modelId };
  }

  async shutdown(): Promise<void> {
    await this.supervisor?.stop();
  }
}
