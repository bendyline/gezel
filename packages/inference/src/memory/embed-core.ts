/**
 * Core embedding inference, shared by the worker-thread host and the
 * in-process fallback (see embeddings.ts). Loads the transformers.js
 * feature-extraction pipeline (all-MiniLM-L6-v2, 384-dim) lazily and runs it
 * in BOUNDED sub-batches.
 *
 * The sub-batching is the fix for the crash that took down the Electron main
 * process: `enrichFile` embeds every chunk of a file in one call, and a large
 * doc produces hundreds of chunks. transformers.js pads the whole batch to its
 * longest sequence and hands ONNX a single tensor whose size scales with the
 * batch, so a many-chunk file triggered a multi-gigabyte allocation in
 * `onnxruntime::BFCArena::Extend` → `posix_memalign` → SIGTRAP. Capping the
 * batch bounds peak allocation regardless of how many texts a caller passes.
 */

import { createHash } from 'node:crypto';
import {
  EmbedderUnavailableError,
  KNOWLEDGE_EMBEDDING_PROFILES,
  type KnowledgeEmbeddingProfile,
  type ModelDownloadProgress,
  type ProfileEmbedder,
  createProfileEmbedder,
  embeddingProfileArtifacts,
  resolveTransformersModelOptions,
  verifyProfileArtifacts,
} from '@bendyline/gezel-knowledge';
import { createLogger } from '@bendyline/gezel/base';
import { disableOnnxRuntimeTelemetry } from '@bendyline/gezel/native';
import {
  HF_CACHE_DIR_ENV,
  ModelFileDownloadError,
  type PinnedModelFile,
  TRANSFORMERS_MODULE,
  ensureVerifiedModelFile,
  isCorruptTransformersCacheFailure,
  isMissingModule,
  loadTransformersModelWithCacheRecovery,
  pinTransformersCacheDir,
} from '../transformers-cache.js';

export const log = createLogger('memory');

/**
 * Max texts handed to a single ONNX `Run`. The sub-batch is padded to its
 * longest sequence (≤ the model's 512-token window), so peak transient memory
 * is ~MAX_BATCH × 512² × heads × 4B. 8 keeps that comfortably under ~150 MB no
 * matter how many chunks a file produces. Sub-batching does not change the
 * per-text output — mean-pooling + normalize are per-text and attention masks
 * ignore padding — so vectors are bit-identical to a single big batch.
 */
const MAX_BATCH = 8;

/**
 * Hard char cap per text before tokenization. The tokenizer already truncates
 * to the model's 512-token window, but a pathologically large chunk (e.g. a
 * minified blob that slipped past the indexer's 4 KB-per-chunk cap) would still
 * cost O(n) just to tokenize. 8 KB ≈ 2 K tokens, well above the 512 the model
 * keeps, so this only ever trims genuine outliers.
 */
const MAX_CHARS = 8_000;

/**
 * Feature-extraction model. Default bge-small-en-v1.5 (384-dim) — the
 * index-bench embedding A/B measured it at semantic recall@5 75% vs MiniLM-L6's
 * 50% on the squisq corpus (evals/runs/INDEX-BENCH-2026-07-06.md). Overridable
 * via `GEZEL_EMBED_MODEL`; any transformers.js feature-extraction model works.
 * A same-dim swap (MiniLM, gte-small, bge-small are all 384) is a pure drop-in;
 * a different dim needs `GEZEL_EMBED_DIM` set. Existing indexes stamp the
 * embedder and re-embed on a model change (content: IndexStore.open's
 * `reconcileEmbedModel`; memory: MemoryHealthMonitor via the mem_meta stamp) —
 * they're regenerable caches, so the cutover costs a one-time re-embed (no
 * re-summarize; enrichFile reuses stored summaries).
 */
const DEFAULT_EMBED_MODEL = 'Xenova/bge-small-en-v1.5';

export function embedModelId(): string {
  return process.env.GEZEL_EMBED_MODEL || DEFAULT_EMBED_MODEL;
}

/**
 * The registered knowledge profile the daemon's own model IS, when the
 * configured model is one of them (the default bge install; `null` for a
 * custom `GEZEL_EMBED_MODEL`). The pin fixes how the pipeline is loaded —
 * the exact graph and precision, never a runtime default — and, once its
 * cached files hash to the pin's digests, lets knowledge catalogs in that
 * profile reuse the daemon's query vectors instead of loading a second copy.
 */
export function daemonEmbedderPin(): KnowledgeEmbeddingProfile | null {
  const modelId = embedModelId();
  return KNOWLEDGE_EMBEDDING_PROFILES.find((p) => p.model.repo === modelId) ?? null;
}

/**
 * Load options for the daemon's own pipeline. A pinned model names its graph
 * and precision explicitly (`onnx/model.onnx`, fp32 — what transformers.js
 * happens to default to on Node, now stated rather than assumed). The
 * revision stays `main` on purpose: pinning it would change the cache key
 * and re-download the model on every existing install, while the digest
 * check in `daemonEmbedderVerified` already proves the bytes are the pin's.
 */
function daemonLoadOptions(): Record<string, unknown> {
  const pin = daemonEmbedderPin();
  if (!pin) return {};
  const { dtype, subfolder, model_file_name } = resolveTransformersModelOptions(pin);
  return { dtype, subfolder, model_file_name };
}

/**
 * Asymmetric-retrieval query prefix. The bge-* family was trained with a
 * query-side instruction ("Represent this sentence for searching relevant
 * passages:") prepended to the *query* only — passages (the indexed chunks)
 * get none. Applying it lifts retrieval on the model's own benchmark; our
 * initial bge promotion measured recall WITHOUT it, so this is pure upside on
 * top. Returns '' for models that weren't trained this way (MiniLM, gte-small
 * are symmetric) so `embed`/`embedQuery` collapse to identical behavior there.
 * `GEZEL_EMBED_NO_QUERY_INSTRUCTION=1` disables it for A/B isolation.
 */
export function queryInstruction(): string {
  if (process.env.GEZEL_EMBED_NO_QUERY_INSTRUCTION === '1') return '';
  const model = embedModelId();
  if (/bge-/i.test(model)) return 'Represent this sentence for searching relevant passages: ';
  // The e5 family (incl. multilingual-e5-*) is trained with BOTH sides
  // prefixed — "query: " / "passage: " — and measurably underperforms
  // without them (its model card calls unprefixed use an error).
  if (/(^|\/|-)e5-/i.test(model) || /multilingual-e5/i.test(model)) return 'query: ';
  return '';
}

/**
 * Passage-side counterpart to {@link queryInstruction}. Empty for every
 * model family except e5, whose training prefixes BOTH sides; bge prefixes
 * only queries, and symmetric models (MiniLM, gte) prefix nothing — so the
 * default install's behavior is unchanged by this hook existing.
 */
export function passageInstruction(): string {
  if (process.env.GEZEL_EMBED_NO_QUERY_INSTRUCTION === '1') return '';
  const model = embedModelId();
  if (/(^|\/|-)e5-/i.test(model) || /multilingual-e5/i.test(model)) return 'passage: ';
  return '';
}

/**
 * The full embedding-profile identity — everything that determines whether
 * two stored vectors live in the same space: model id, dimension, pooling,
 * normalization, and BOTH instruction prefixes (hashed — an instruction
 * change silently changes vectors, which the bare model-id stamp never
 * caught; audit finding C5). This string is what the reconcile-on-mismatch
 * stamps compare (content index `meta.embed_model`, memory `mem_meta`), so
 * a dim/pooling/prefix change now correctly invalidates vectors the same
 * way a model swap always has. Old bare-model-id stamps mismatch once and
 * trigger the already-supported drop-and-re-embed.
 *
 * Pooling and normalization are compile-time constants of this pipeline
 * (`runEmbed` always uses mean+normalize) — encoded literally so a future
 * change to that call site is forced to bump the profile.
 */
export function embedProfileId(): string {
  const sha8 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 8);
  const dim = Number(process.env.GEZEL_EMBED_DIM) || 384;
  return `${embedModelId()}|d${dim}|mean|norm|q:${sha8(queryInstruction())}|p:${sha8(passageInstruction())}`;
}

type Pipeline = (
  texts: string[],
  opts?: { pooling: string; normalize: boolean },
) => Promise<{ tolist: () => number[][] }>;

/**
 * Thrown when the model itself can't be loaded. Distinguished from a transient
 * inference error so the host can permanently disable embeddings rather than
 * retry the full failure on every chunk.
 */
export class PipelineLoadError extends Error {
  readonly code = 'PIPELINE_LOAD_FAILED';
  /**
   * The optional peer is simply not installed — a documented, supported npm
   * configuration. Callers use this to degrade quietly instead of reporting a
   * damaged runtime.
   */
  readonly optionalPeerMissing: boolean;
  /**
   * Network/model-registry failures can clear without a process restart. The
   * host uses this bit to apply a short retry cooldown instead of permanently
   * disabling embeddings after one failed first-use download.
   */
  readonly retryable: boolean;
  constructor(message: string, optionalPeerMissing = false, retryable = false) {
    super(message);
    this.name = 'PipelineLoadError';
    this.optionalPeerMissing = optionalPeerMissing;
    this.retryable = retryable;
  }
}

/**
 * Keep the retry classification deliberately narrow. Bad model ids, missing
 * native libraries, and incompatible runtimes need operator action; transport
 * failures and registry throttling commonly recover on their own.
 *
 * The undici mid-stream abort family (`terminated`, `other side closed`,
 * `premature close`, `aborted`) is here because its absence was a wild-caught
 * product bug: a model download killed at ~103s surfaced as a bare
 * `TypeError: terminated`, classified FATAL, and stickily disabled semantic
 * search for the daemon's lifetime — silently, since search degrades to
 * keyword instead of erroring (evals/runs/EMBED-CALIBRATION-2026-08-19.md).
 */
export function isRetryablePipelineLoadFailure(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code ?? '';
  return /(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_|ERR_STREAM_PREMATURE_CLOSE|fetch failed|network(?: request)? failed|socket hang up|timed?\s*out|terminated|other side closed|premature close|aborted|HTTP\s+(?:408|425|429|5\d\d)|TLS|SSL|certificate)/i.test(
    `${code} ${message}`,
  );
}

/**
 * Whether a load died on a download it made itself — bytes that were cut
 * short, or a graph that failed to parse right after being fetched. Those
 * clear on a fresh attempt. A graph already proven against its pin that still
 * will not parse is a runtime problem instead, and retrying cannot fix it.
 */
export function isFreshDownloadFailure(error: unknown, graphVerified: boolean): boolean {
  if (error instanceof ModelFileDownloadError) return true;
  return !graphVerified && isCorruptTransformersCacheFailure(error);
}

/** Fresh starts after a failed download, per process, before vector memory is switched off. */
const MAX_FRESH_DOWNLOAD_RETRIES = 3;
let freshDownloadFailures = 0;

/** Work abandoned because the host asked, at service shutdown. Not a model fault. */
export class ModelWorkCancelledError extends Error {
  constructor() {
    super('model work was cancelled for shutdown');
    this.name = 'ModelWorkCancelledError';
  }
}

let cancelController = new AbortController();

/**
 * Abandon the model download in flight and stop embedding runs at their next
 * sub-batch, so the worker reaches idle and can be terminated safely.
 *
 * Shutdown cannot simply terminate a busy worker (that aborts the process
 * inside onnxruntime), and a first-run model download outlasted every drain:
 * quitting during it held the app for 30 s, until the quit timeout. A download
 * is plain network I/O, outside onnxruntime, so stopping it is safe; session
 * creation and a single sub-batch still finish. Work that starts afterwards
 * gets a fresh signal.
 */
export function cancelInFlightModelWork(): void {
  cancelController.abort();
  cancelController = new AbortController();
}

/** The daemon pin's ONNX graph, when it names one with a digest. */
function pinnedGraph(): PinnedModelFile | null {
  const pin = daemonEmbedderPin();
  if (!pin) return null;
  const { onnxFile, onnxDigest } = embeddingProfileArtifacts(pin);
  return onnxDigest ? { file: onnxFile, digest: onnxDigest, revision: pin.model.revision } : null;
}

let pipelinePromise: Promise<Pipeline> | null = null;

/** Lazily create the feature-extraction pipeline; cached for the process. */
export async function loadPipeline(): Promise<Pipeline> {
  if (!pipelinePromise) {
    const signal = cancelController.signal;
    pipelinePromise = (async () => {
      let graphVerified = false;
      try {
        // Pin transformers.js to gezel's writable managed cache dir before
        // the first load. Without it, a bundled runtime's default (module-
        // relative, read-only) cache makes the model download fail to cache
        // and throws "Unable to get model file path or buffer". The dir is
        // passed via env so this works in the embed worker thread too, which
        // inherits `process.env` but has no other view of the gezel home.
        disableOnnxRuntimeTelemetry();
        const cacheDir = process.env[HF_CACHE_DIR_ENV];
        if (cacheDir) await pinTransformersCacheDir(cacheDir);
        const { pipeline, env } = await import('@huggingface/transformers');
        const modelId = embedModelId();
        if (modelId !== DEFAULT_EMBED_MODEL) log.info(`[embed] using model ${modelId}`);
        const createPipeline = () =>
          pipeline('feature-extraction', modelId, daemonLoadOptions()) as Promise<Pipeline>;
        if (!cacheDir) return await createPipeline();
        const graph = pinnedGraph();
        return await loadTransformersModelWithCacheRecovery(
          cacheDir,
          modelId,
          async () => {
            // The graph is the one file onnxruntime opens by path, so it
            // must never be read while transformers is still writing it.
            if (graph) {
              const outcome = await ensureVerifiedModelFile(cacheDir, modelId, graph, {
                remoteHost: env.remoteHost,
                remotePathTemplate: env.remotePathTemplate,
                signal,
              });
              graphVerified = true;
              if (outcome === 'downloaded') log.info(`[embed] downloaded ${modelId}/${graph.file}`);
            }
            return await createPipeline();
          },
          () => {
            log.warn(`[embed] discarded corrupt cached model files for ${modelId}; retrying once`);
          },
        );
      } catch (err) {
        // Before the retry bookkeeping: a cancelled download is not a failed one.
        if (signal.aborted) throw new ModelWorkCancelledError();
        const missing = isMissingModule(err, TRANSFORMERS_MODULE);
        const message = missing
          ? 'Local memory embeddings are an optional npm feature. Install @huggingface/transformers@^4.3.1 alongside @bendyline/gezel-service (see the service README).'
          : err instanceof Error
            ? err.message
            : String(err);
        let retryable = !missing && isRetryablePipelineLoadFailure(err);
        if (!missing && !retryable && isFreshDownloadFailure(err, graphVerified)) {
          freshDownloadFailures += 1;
          retryable = freshDownloadFailures <= MAX_FRESH_DOWNLOAD_RETRIES;
        }
        throw new PipelineLoadError(message, missing, retryable);
      }
    })();
    // A transient load failure (e.g. network blip during the first download)
    // shouldn't wedge the process forever — drop the rejected promise so a
    // later call can retry. Permanent failures are made sticky by the host.
    pipelinePromise.catch(() => {
      pipelinePromise = null;
    });
  }
  return pipelinePromise;
}

/**
 * Embed `texts` into 384-dim unit vectors — one per input, order-preserving.
 * Runs in sub-batches of at most MAX_BATCH so peak ONNX allocation stays
 * bounded no matter how many texts are passed in one call.
 */
export async function runEmbed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const signal = cancelController.signal;
  const pipe = await loadPipeline();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += MAX_BATCH) {
    if (signal.aborted) throw new ModelWorkCancelledError();
    const slice = texts.slice(i, i + MAX_BATCH).map(capText);
    const result = await pipe(slice, { pooling: 'mean', normalize: true });
    for (const v of result.tolist()) out.push(v);
  }
  return out;
}

let daemonVerification: Promise<boolean> | null = null;

/**
 * Whether the files behind the daemon's own pipeline hash to its pin's
 * digests. Call it after the pipeline has embedded once, so the cache is
 * populated wherever the pipeline lives (the worker's cache dir is this
 * process's). Checked once per process: the cached files do not change
 * underneath a running daemon, and hashing the graph is not free.
 */
export function daemonEmbedderVerified(): Promise<boolean> {
  if (!daemonVerification) daemonVerification = verifyDaemonPipeline();
  return daemonVerification;
}

/** Test seam: forget the memoized verdict. */
export function resetDaemonEmbedderVerification(): void {
  daemonVerification = null;
}

async function verifyDaemonPipeline(): Promise<boolean> {
  const pin = daemonEmbedderPin();
  if (!pin) return false;
  try {
    const cacheDir = process.env[HF_CACHE_DIR_ENV] ?? (await defaultTransformersCacheDir());
    const result = await verifyProfileArtifacts(pin, { cacheDir, revision: 'main' });
    if (result.status !== 'verified') return false;
    log.info(`[embed] ${pin.id}: the daemon's model files match the profile pin`);
    return true;
  } catch (err) {
    log.warn(
      `[embed] ${pin.id}: the daemon's model files do not verify against the profile pin, so knowledge catalogs load their own pinned copy: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

async function defaultTransformersCacheDir(): Promise<string> {
  disableOnnxRuntimeTelemetry();
  const { env } = await import('@huggingface/transformers');
  // 4.x types it nullable: null only where there is no filesystem cache.
  return env.cacheDir ?? '';
}

// ── knowledge-catalog profiles ─────────────────────────────────────────────
//
// A catalog searches in the vector space its publisher embedded it in. When
// that is not the daemon's own model (a multilingual public catalog on a
// default bge install), the query must be embedded by the catalog's profile —
// same repo, same pinned revision, same graph, same instruction prefix — or
// the vectors never meet. Profiles load lazily, are cached per id, verify
// their files against the profile's digests, and are dropped after idling so
// a second ONNX session does not stay resident forever.

const PROFILE_IDLE_MS = 10 * 60 * 1000;

interface ProfileEntry {
  promise: Promise<ProfileEmbedder>;
  /** Everyone waiting on this load who wants its download progress — including callers that joined late. */
  progressListeners: Set<(progress: ModelDownloadProgress) => void>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

const profileEmbedders = new Map<string, ProfileEntry>();

function armIdleDisposal(id: string, entry: ProfileEntry): void {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    profileEmbedders.delete(id);
    void entry.promise.then((embedder) => embedder.dispose()).catch(() => {});
  }, PROFILE_IDLE_MS);
  entry.idleTimer.unref();
}

/** Load (and cache) a catalog profile's embedder; typed load failures like the default pipeline's. */
export async function loadProfileEmbedder(
  profile: KnowledgeEmbeddingProfile,
  onDownloadProgress?: (progress: ModelDownloadProgress) => void,
  localFilesOnly = false,
): Promise<ProfileEmbedder> {
  let entry = profileEmbedders.get(profile.id);
  if (!entry) {
    const cacheDir = process.env[HF_CACHE_DIR_ENV];
    const progressListeners = new Set<(progress: ModelDownloadProgress) => void>();
    const promise = createProfileEmbedder(profile, {
      localFilesOnly,
      ...(cacheDir ? { cacheDir } : {}),
      onDownloadProgress: (progress) => {
        for (const listener of progressListeners) listener(progress);
      },
    }).catch((err) => {
      profileEmbedders.delete(profile.id);
      if (err instanceof PipelineLoadError) throw err;
      const missing =
        err instanceof EmbedderUnavailableError || isMissingModule(err, TRANSFORMERS_MODULE);
      throw new PipelineLoadError(
        err instanceof Error ? err.message : String(err),
        missing,
        !missing && isRetryablePipelineLoadFailure(err),
      );
    });
    entry = { promise, progressListeners };
    profileEmbedders.set(profile.id, entry);
    log.info(`[embed] loading knowledge profile ${profile.id} (${profile.model.repo})`);
  }
  armIdleDisposal(profile.id, entry);
  if (!onDownloadProgress) return entry.promise;
  const { progressListeners } = entry;
  progressListeners.add(onDownloadProgress);
  try {
    return await entry.promise;
  } finally {
    progressListeners.delete(onDownloadProgress);
  }
}

/** Embed SEARCH QUERIES with a catalog's own profile (its query instruction applied). */
export async function runProfileQueryEmbed(
  texts: string[],
  profile: KnowledgeEmbeddingProfile,
  onDownloadProgress?: (progress: ModelDownloadProgress) => void,
  localFilesOnly = false,
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const embedder = await loadProfileEmbedder(profile, onDownloadProgress, localFilesOnly);
  const out: number[][] = [];
  for (const text of texts) out.push(Array.from(await embedder.embedQuery(capText(text))));
  return out;
}

/** Bound a single text's length, and stand in for an empty string. */
function capText(s: string): string {
  // The tokenizer is unhappy with an empty string inside a padded batch; a
  // single space is a near-zero-cost stand-in that still yields a valid vector
  // (callers get a deterministic vector back rather than a thrown batch).
  if (!s) return ' ';
  return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) : s;
}
