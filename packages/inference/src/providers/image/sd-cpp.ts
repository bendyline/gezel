/**
 * StableDiffusionCppProvider — talks to a local `sd-server` binary over
 * HTTP. The server speaks an OpenAI-compatible `/v1/images/generations`
 * shape with a few extensions (seed, sample_steps, negative_prompt,
 * cfg_scale) supported by upstream sd.cpp.
 *
 * Lifecycle of the server itself is not the provider's concern — an
 * Electron-side supervisor (Phase 3) spawns / idle-stops the binary and
 * the provider simply hits whichever URL is configured. If the server
 * isn't reachable, {@link generate} surfaces a clear error so the UI
 * can prompt the user to enable image generation in Settings.
 *
 * Model management is filesystem-only: weights live under
 * `<modelsRoot>/<id>/weights.*` alongside a resolved copy of the
 * catalog manifest (so local state is self-describing even if the
 * catalog entry later disappears).
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ImageLoraPrompt,
  ImageLoraPromptSchema,
  type ImageLoraPurpose,
  ImageLoraPurposeSchema,
  type ImageLoraRender,
  ImageLoraRenderSchema,
  chooseImageModel,
  createAwakeTimeout,
  createLogger,
  imageModelDefaultSide,
} from '@bendyline/gezel';
import { isSafeModelId, resolveModelDirectory } from '../../models/model-id.js';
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
  removeModelDir,
  verifyReadOnlyModelPayload,
} from '../../models/storage-roots.js';
import { downloadWithRetry } from '../../utils/download-with-retry.js';
import { readImageMeta, withoutPngTextChunks } from '../../utils/image-meta.js';
import { sha256File } from '../../utils/sha256-file.js';
import type { GpuArbiter } from '../gpu-arbiter.js';
import type { NativeEngineSupervisor } from '../native/supervisor.js';
import { resolveImageEditCapability } from './img2img-support.js';
import {
  ImageCapacityError,
  type ImageEngineHealth,
  ImageEngineNotInstalledError,
  ImageGenerationCancelledError,
  type ImageGenerationInput,
  type ImageGenerationOutput,
  type ImageGenerationProgress,
  type ImageLoraPullSpec,
  type ImageModelAuxiliaryPullSpec,
  type ImageModelPullEvent,
  type ImageModelPullSpec,
  type ImageProvider,
  ImageSourceRequiredError,
  type InstalledImageLoraInfo,
  type InstalledImageLoraSummary,
  type InstalledImageModelInfo,
} from './types.js';

const log = createLogger('image');

/** PNG text the engine embeds that names this computer's folders (see `withoutPngTextChunks`). */
const ENGINE_PRIVATE_PNG_TEXT = ['dgl'] as const;

export interface StableDiffusionCppProviderOptions {
  /** Base URL of the running sd-server (no trailing slash). */
  baseUrl: string;
  /** Absolute path to `~/.gezel/engines/sd-cpp/models`. */
  modelsRoot: string;
  /** Optional read-only machine-store overlay. */
  storageRoots?: ModelStorageRoots;
  /**
   * Where LoRAs install (`modelStorageRoots({ engine: 'sd-cpp-loras' })`).
   * Only the writable root reaches the engine, which takes one
   * `--lora-model-dir`. Absent when the engine is someone else's server
   * (`GEZEL_SD_SERVER_URL`): renders then go without LoRAs, with a note.
   */
  loraRoots?: ModelStorageRoots;
  /** Awake-time budget for one render request, in ms. Defaults to 30 minutes. */
  timeoutMs?: number;
  /** Injected for tests. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /**
   * The fetch for requests to the engine itself, when they carry a credential
   * that must never reach anyone else (model downloads go through `fetchImpl`).
   * Defaults to `fetchImpl`.
   */
  engineFetchImpl?: typeof fetch;
  /**
   * Optional lifecycle manager. When supplied, the provider calls
   * `ensureRunning()` before each generate and uses the returned
   * baseUrl (overriding `baseUrl`) — so lazy-start / idle-stop /
   * health-watch all work transparently. Omit for "user runs
   * sd-server themselves" deployments.
   */
  supervisor?: NativeEngineSupervisor;
  /**
   * Whether the factory had a real engine wiring (an explicit URL or a
   * spawnable binary) at construction. The default-loopback fallback
   * sets this to false so `health()` can return `not-configured`
   * instead of `unreachable` — distinct UI state, distinct guidance.
   */
  configured?: boolean;
  /**
   * Cross-engine GPU coordinator. When supplied alongside a
   * supervisor, the provider acquires the `'image'` slot before each
   * generate (which evicts the local LLM in `swap` mode) and
   * registers its supervisor's `stop()` as the `'image'` evictor so
   * the LLM can evict us back symmetrically.
   */
  arbiter?: GpuArbiter;
  /**
   * Shared, mutable holder the supervised path uses to tell the
   * factory's `resolveLaunch` which installed model to spawn sd-server
   * with. sd-server serves one model per process, so when a request
   * targets a different installed model than the one loaded, the
   * provider updates `modelId` here and stops the running server — the
   * next `ensureRunning()` relaunches with the requested model instead
   * of always serving whichever model sorts first.
   */
  launchState?: { modelId: string | undefined };
  /**
   * The user's configured default model (`config.defaultImageModel['sd-cpp']`,
   * Settings -> Image generation). Read on every generate that names no model
   * of its own. A configured id that is no longer installed falls through to
   * the first installed model, which is what every install did before this
   * setting existed.
   */
  defaultModelId?: string;
}

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_SAMPLE_STEPS = 20;
/**
 * Model-specific step counts, from fast distilled models to the 50 of MOSS
 * and Iris. Shared with `buildSdServerArgs`, which sets
 * the same server launch default for endpoints that ignore request steps.
 */
export const MODEL_SAMPLE_STEP_DEFAULTS = new Map<string, number>([
  // FLUX.1 is still in the pinned catalog and on people's disks: keep its
  // settings until no supported catalog offers it.
  ['flux-1-schnell-q4', 4],
  ['flux-2-klein-4b-q4', 4],
  ['sd-turbo', 4],
  ['sdxl-lightning-4step', 4],
  ['sdxl-turbo', 4],
  // Krea 2 Turbo is an 8-step distilled model. Setting the launch
  // `--steps` default matters more than for the others: the pinned
  // sd-server doesn't honor the per-request `sample_steps`/`steps`
  // override for these models, so without this the server falls back to
  // its built-in 20-step default — 5× the render time for no quality
  // gain, and on CPU that overruns the generate timeout entirely.
  ['krea-2-turbo-q4', 8],
  ['krea-2-turbo-q6', 8],
  ['krea-2-turbo-q8', 8],
  ['ming-image-0.1-design-bf16', 12],
  ['ming-image-0.2-design-q8', 12],
  ['moss-image-sft-q4', 50],
  // The publisher recommends 100; 50 renders the same at half the time
  // (300 s to 148 s per 1024px image on a DGX Spark, image bench 2026-10-19).
  ['iris-3b-f32', 50],
  // The publisher recommends 40; at 20 a recolor matched it apart from a
  // hubcap's trim, and a restyle and a two-picture composite held up, in half
  // the time (654 s to 334 s per 1024x768 edit on an RTX Spark N1X, 2026-10-27).
  ['qwen-image-edit-2511-q4', 20],
]);

/**
 * Classifier-free guidance (CFG) scale per model, applied to the
 * `/sdapi/v1/txt2img` request. Distilled / Flux-flow models are trained
 * to run at CFG 1 — their guidance is baked in (turbo/lightning) or
 * carried by the separate Flux distilled-guidance value. Applying
 * sd-server's higher default CFG to them blows out color and contrast
 * (the oversaturated, "burned" look Krea 2 Turbo had before this).
 * Models absent from the map (traditional SD 1.x / SDXL checkpoints)
 * omit `cfg_scale` and inherit the server default, preserving their
 * established behavior.
 */
export const MODEL_CFG_DEFAULTS = new Map<string, number>([
  ['krea-2-turbo-q4', 1],
  ['krea-2-turbo-q6', 1],
  ['krea-2-turbo-q8', 1],
  ['flux-1-schnell-q4', 1],
  ['flux-1-dev-q4', 1],
  ['flux-2-klein-4b-q4', 1],
  ['sd-turbo', 1],
  ['sdxl-turbo', 1],
  ['sdxl-lightning-4step', 1],
  ['ming-image-0.1-design-bf16', 1],
  ['ming-image-0.2-design-q8', 1],
  ['moss-image-sft-q4', 3],
  ['iris-3b-f32', 3],
  // The model card's recommendation; the server's 7 over-saturates it.
  ['animagine-xl-4', 5],
  // The model card's true CFG.
  ['qwen-image-edit-2511-q4', 4],
]);

/**
 * Whether the engine runs this model with guidance that reads a negative
 * prompt. At CFG 1 the unconditional pass that carries it is skipped.
 * Models absent from the map run at the server's default of 7.
 */
export function sdCppHonorsNegativePrompt(modelId: string): boolean {
  const cfg = MODEL_CFG_DEFAULTS.get(modelId);
  return cfg === undefined || cfg > 1;
}

/** Pin samplers validated with the native engine for these models. */
export const MODEL_SAMPLER_DEFAULTS = new Map<string, string>([
  ['ming-image-0.1-design-bf16', 'Euler'],
  ['ming-image-0.2-design-q8', 'Euler'],
  ['moss-image-sft-q4', 'Euler'],
  ['iris-3b-f32', 'Euler'],
  ['qwen-image-edit-2511-q4', 'Euler'],
]);

/**
 * Models whose VAE shows visible tile-boundary seams under
 * stable-diffusion.cpp's `--vae-tiling` (Krea 2's Qwen-Image VAE is the
 * known case — rainbow column streaks at ≤512px). `--vae-tiling` is a
 * launch-time, size-agnostic flag: sd-server serves every request size
 * from one process, so we can't gate it per-request on image size as
 * we'd ideally like — we gate it per-model instead and skip it here.
 * The trade-off is that very large renders of these models could hit a
 * VAE allocation cap on memory-constrained GPUs; acceptable given these
 * are high-VRAM models and seam-free output matters more.
 */
export const VAE_TILING_INCOMPATIBLE_MODELS = new Set<string>([
  'krea-2-turbo-q4',
  'krea-2-turbo-q6',
  'krea-2-turbo-q8',
  // The same Qwen-Image VAE file as Krea 2.
  'qwen-image-edit-2511-q4',
]);

/**
 * `--model-args` a model needs. Qwen-Image-Edit 2511 was trained with its
 * reference latents at timestep zero; upstream warns that edits degrade
 * badly without the flag, and the engine only infers it from a marker
 * tensor not every quantization carries.
 */
const MODEL_ARGS = new Map<string, string>([
  ['qwen-image-edit-2511-q4', 'qwen_image_zero_cond_t=true'],
]);

/**
 * The launch choices that change what sd-server holds in memory for one
 * model. Read by the launch argv and by memory pricing, so the price is for
 * the process that actually starts.
 */
export interface SdServerLoadProfile {
  vaeDecode: 'tiled' | 'untiled' | 'none';
  /** The default render size, which working memory follows more than the weights do. */
  defaultSidePx: number;
  /** A `--tensor-type-rules` pattern whose tensors load as bfloat16. */
  bf16TensorPattern?: string;
  diffusionFlashAttention: boolean;
  /**
   * Reuse a diffusion transformer's output across steps whose input barely
   * changed (`--cache-mode easycache`). Only for a model whose renders it was
   * measured not to change.
   */
  stepCache?: 'easycache';
  /** `--model-args` key=value list. See MODEL_ARGS. */
  modelArgs?: string;
}

/**
 * Models that render the same with EasyCache step reuse. MOSS took 205 s per
 * 1024px image at 50 steps on a DGX Spark and 93 s with it, with renders a
 * person could not tell apart (image bench, 2026-10-19). cache-dit and spectrum
 * were as fast but changed text and detail.
 */
const EASYCACHE_MODELS = new Set<string>(['moss-image-sft-q4']);

export function sdServerLoadProfile(modelId: string): SdServerLoadProfile {
  const modelArgs = MODEL_ARGS.get(modelId);
  const extras = {
    ...(EASYCACHE_MODELS.has(modelId) ? { stepCache: 'easycache' as const } : {}),
    ...(modelArgs ? { modelArgs } : {}),
  };
  if (modelId === 'iris-3b-f32') {
    // Iris generates pixels directly: no VAE to tile. Upstream's Iris recipe
    // enables diffusion flash attention for the 1024px sequence. The
    // publisher stores F32 but runs with BF16 autocast, so only the diffusion
    // weights convert at load, preserving the quantized encoder.
    return {
      vaeDecode: 'none',
      defaultSidePx: imageModelDefaultSide(modelId),
      bf16TensorPattern: '^model\\.diffusion_model\\.',
      diffusionFlashAttention: true,
      ...extras,
    };
  }
  // Tiling avoids VAE-decode OOM on large images, but produces visible
  // tile-boundary seams with some VAEs — see VAE_TILING_INCOMPATIBLE_MODELS.
  return {
    vaeDecode: VAE_TILING_INCOMPATIBLE_MODELS.has(modelId) ? 'untiled' : 'tiled',
    defaultSidePx: imageModelDefaultSide(modelId),
    diffusionFlashAttention: false,
    ...extras,
  };
}

export class StableDiffusionCppProvider implements ImageProvider {
  readonly name = 'sd-cpp';
  private readonly baseUrl: string;
  private readonly modelsRoot: string;
  private readonly storageRoots: ModelStorageRoots;
  private readonly loraRoots?: ModelStorageRoots;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly engineFetch: typeof fetch;
  private readonly supervisor?: NativeEngineSupervisor;
  private readonly configured: boolean;
  private readonly arbiter?: GpuArbiter;
  private readonly launchState?: { modelId: string | undefined };
  private readonly defaultModelId?: string;
  private renderTail: Promise<void> = Promise.resolve();
  private pendingRenders = 0;

  constructor(opts: StableDiffusionCppProviderOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.modelsRoot = opts.modelsRoot;
    this.storageRoots = opts.storageRoots ?? {
      writableRoot: opts.modelsRoot,
      readOnlyRoots: [],
    };
    if (opts.loraRoots) this.loraRoots = opts.loraRoots;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.engineFetch = opts.engineFetchImpl ?? this.fetchImpl;
    this.supervisor = opts.supervisor;
    // Default true — historically the provider had no concept of
    // "unconfigured", and most call sites pass an explicit URL or
    // supervisor. The factory's loopback fallback flips this off.
    this.configured = opts.configured ?? true;
    this.launchState = opts.launchState;
    this.defaultModelId = opts.defaultModelId;
    // Only register an evictor when we own a supervisor. External-URL
    // mode targets an sd-server the user runs themselves; we don't
    // get to stop their process.
    if (opts.arbiter && opts.supervisor) {
      this.arbiter = opts.arbiter;
      this.arbiter.registerEvictor('image', () => opts.supervisor!.stop());
    }
  }

  async generate(input: ImageGenerationInput): Promise<ImageGenerationOutput> {
    if (input.signal?.aborted) throw new ImageGenerationCancelledError();
    // One render at a time: sd-server holds one model and renders serially,
    // and cancelling a running render stops the engine, which must never
    // take a second caller's render down with it. Each caller waits for
    // every earlier caller, including one that left the queue early.
    const previous = this.renderTail;
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.renderTail = previous.then(() => mine);
    const waiting = this.pendingRenders++ > 0;
    try {
      if (waiting) {
        emitProgress(input, { phase: 'queued', step: 0, totalSteps: 0 });
        await untilTurn(previous, input.signal);
      }
      return this.supervisor
        ? await this.supervisor.withRequest(() => this.generateInner(input), input.signal)
        : await this.generateInner(input);
    } catch (err) {
      if (input.signal?.aborted && !(err instanceof ImageGenerationCancelledError)) {
        throw new ImageGenerationCancelledError();
      }
      throw err;
    } finally {
      this.pendingRenders--;
      release();
    }
  }

  private async generateInner(input: ImageGenerationInput): Promise<ImageGenerationOutput> {
    const { signal } = input;
    if (signal?.aborted) throw new ImageGenerationCancelledError();
    const hasSources = (input.inputImages?.length ?? 0) > 0;
    const modelId = input.model ?? (await this.chooseModel(hasSources));
    const installed = await this.readInstalledManifestFields(modelId);
    const capability = resolveImageEditCapability({
      modelId,
      explicit: installed?.supportsImg2Img,
      weightsKind: installed?.weightsKind,
      referenceImages: installed?.referenceImages,
      editOnly: installed?.editOnly,
    });
    // An edit-only model handed nothing to edit, named or the only kind
    // installed, fails here rather than after a launch that loads its weights.
    if (!hasSources) {
      const blocker = capability.editOnly
        ? { id: modelId, name: installed?.name }
        : modelId === undefined
          ? (await this.listInstalledModels()).find((m) => m.editOnly)
          : undefined;
      if (blocker) throw new ImageSourceRequiredError(blocker.name ?? blocker.id ?? 'This model');
    }
    const defaultDimension = imageModelDefaultSide(modelId);
    const width = input.width ?? defaultDimension;
    const height = input.height ?? defaultDimension;
    const resolvedLoras = await this.resolveLoras(modelId, input.loras ?? []);
    let loras = resolvedLoras.loras;
    const seed = input.seed ?? Math.floor(Math.random() * 2_147_483_647);
    const started = Date.now();

    // Model selection: sd-server serves one model per process. When a
    // request targets a different installed model than the one currently
    // loaded, point resolveLaunch at it (via the shared launchState) and
    // stop the running server so the next ensureRunning relaunches with
    // the requested model — instead of always serving whichever model
    // sorts first. A no-op on the first generate (nothing running yet).
    if (this.supervisor && this.launchState && modelId && this.launchState.modelId !== modelId) {
      this.launchState.modelId = modelId;
      await this.supervisor.stop();
    }

    // A render the caller abandons keeps running inside sd-server, whose
    // `/sdapi` endpoints cannot interrupt one they have started, so
    // cancelling stops the engine.
    const request = new AbortController();
    const stopRender = () => {
      request.abort();
      if (this.supervisor) void this.supervisor.stop().catch(() => {});
    };
    signal?.addEventListener('abort', stopRender, { once: true });

    let baseUrl = this.baseUrl;
    // Engine log lines drive progress (sd-server's `|==> | 3/20 - 18.20s/it`
    // bars) and explain a failed render. Only meaningful when we own the
    // supervisor (external-URL mode has no log stream).
    const recentLines: string[] = [];
    let unsubscribeLogs: (() => void) | undefined;
    if (this.supervisor) {
      const track = input.onProgress ? progressTracker((p) => emitProgress(input, p)) : undefined;
      unsubscribeLogs = this.supervisor.subscribeLogLines((line) => {
        recentLines.push(line);
        if (recentLines.length > RECENT_ENGINE_LINES) recentLines.shift();
        track?.(line);
      });
    }
    let releaseGpu: (() => void) | undefined;
    let timeout: ReturnType<typeof createAwakeTimeout> | undefined;
    try {
      if (this.supervisor) {
        // Acquire the GPU slot BEFORE asking the supervisor to start.
        // In `swap` policy this evicts a running llama-server so its
        // VRAM is freed by the time sd-server tries to load weights.
        // In `coexist` policy the call returns immediately. The arbiter
        // is only set on the supervised path (see constructor).
        if (this.arbiter) releaseGpu = await this.arbiter.acquireLease('image');
        if (!this.supervisor.currentBaseUrl()) {
          emitProgress(input, { phase: 'loading_model', step: 0, totalSteps: 0 });
        }
        const launch = await this.supervisor.ensureRunning();
        baseUrl = launch.baseUrl.replace(/\/+$/, '');
      }
      if (signal?.aborted) throw new ImageGenerationCancelledError();

      const settingsNotes: string[] = [...resolvedLoras.notes];
      if (loras.length > 0) {
        loras = await this.lorasTheEngineHas(baseUrl, loras, request.signal, settingsNotes);
      }
      // Read only after the engine's list: a fast mode's 4 steps and CFG 1
      // on the bare model it was dropped from render mush.
      const render = loraRenderOverrides(loras);
      const steps = input.steps ?? render?.steps ?? (await this.defaultSampleSteps(modelId));
      log.info(
        `[sd-cpp] generate model=${modelId ?? 'default'} steps=${steps} explicitSteps=${input.steps !== undefined} size=${width}x${height}${loras.length > 0 ? ` loras=${loras.map((l) => l.id).join(',')}` : ''}`,
      );

      // Drive sd-server's A1111-compatible endpoints (`/sdapi/v1/txt2img`
      // and `/sdapi/v1/img2img`). Unlike the OpenAI `/v1/images/*` shape
      // — which reads only prompt/n/size and takes steps/seed/cfg from the
      // server's launch defaults — these honor per-request `steps`,
      // `seed`, `cfg_scale`, and `negative_prompt`, so caller overrides
      // actually take effect. `cfg_scale` is set per model (distilled /
      // Flux-flow models need CFG 1; others inherit the server default).
      const cfg = render?.cfg ?? (modelId ? MODEL_CFG_DEFAULTS.get(modelId) : undefined);
      let inputImages = input.inputImages ?? [];
      // Capability gate: models whose architecture doesn't honor init
      // latents on the pinned sd-server fall back to txt2img instead of
      // silently producing an "edit" that never saw the source. The skip
      // is reported on meta so every caller (route, MCP tool, chat
      // bubble) can say so honestly.
      let img2imgSkippedReason: string | undefined;
      if (inputImages.length > 0) {
        const max = capability.maxSourceImages ?? 1;
        if (!capability.editMode) {
          img2imgSkippedReason =
            capability.reason ?? 'model does not support image editing (img2img)';
          log.info(
            `[sd-cpp] dropping ${inputImages.length} input image(s): ${img2imgSkippedReason}`,
          );
          inputImages = [];
        } else if (inputImages.length > max) {
          log.info(`[sd-cpp] received ${inputImages.length} input images; ${modelId} takes ${max}`);
          settingsNotes.push(
            `Used the first ${max} of ${inputImages.length} source pictures; ${installed?.name ?? modelId} takes ${max}.`,
          );
          inputImages = inputImages.slice(0, max);
        }
      }
      // A LoRA's trigger words or trained instruction go around the prompt
      // here, so neither the person nor a gezel ever writes them.
      const prompt = [
        ...loras.map((l) => l.prompt?.prefix),
        withoutEngineDirectives(input.prompt),
        ...loras.map((l) => l.prompt?.suffix),
      ]
        .filter((part): part is string => Boolean(part?.trim()))
        .join(' ');
      const body: Record<string, unknown> = {
        prompt,
        negative_prompt: withoutEngineDirectives(input.negativePrompt ?? ''),
        width,
        height,
        steps,
        seed,
        batch_size: 1,
        // Always present: the server's `lora` field replaces any LoRA list a
        // prompt directive slipped past the strip above.
        lora: loras.map((l) => ({ path: `${l.id}/${l.filename}`, multiplier: l.strength })),
      };
      if (cfg !== undefined) body.cfg_scale = cfg;
      const sampler =
        render?.sampler ?? (modelId ? MODEL_SAMPLER_DEFAULTS.get(modelId) : undefined);
      if (sampler) body.sampler_name = sampler;
      if (render?.scheduler) body.scheduler = render.scheduler;
      let endpoint = `${baseUrl}/sdapi/v1/txt2img`;
      if (inputImages.length > 0 && capability.editMode === 'reference') {
        // A reference editor reads the sources beside the instruction
        // (`extra_images` becomes the engine's ref_images) and renders
        // from noise; `strength` has no meaning there.
        body.extra_images = inputImages.map((image) => Buffer.from(image.data).toString('base64'));
      } else if (inputImages.length > 0) {
        // Img2img: one source drives `/sdapi/v1/img2img` via `init_images`.
        const first = inputImages[0]!;
        body.init_images = [Buffer.from(first.data).toString('base64')];
        if (typeof input.strength === 'number') body.denoising_strength = input.strength;
        endpoint = `${baseUrl}/sdapi/v1/img2img`;
      }

      // The budget counts awake time only: a render that spans a laptop nap
      // has not used the time the nap took.
      timeout = createAwakeTimeout(this.timeoutMs);
      const deadline = timeout.signal;
      deadline.addEventListener('abort', stopRender, { once: true });
      let res: Response;
      try {
        res = await this.engineFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: request.signal,
        });
      } catch (err) {
        if (signal?.aborted) throw new ImageGenerationCancelledError();
        if (deadline.aborted) {
          throw new Error(`sd-server did not respond within ${this.timeoutMs / 1000}s`);
        }
        // The factory's loopback fallback: no binary and no URL, so nothing
        // is meant to be listening. A server someone runs on the default port
        // themselves still answers above.
        if (!this.configured) throw new ImageEngineNotInstalledError();
        throw new Error(
          `sd-server unreachable at ${baseUrl}. Is the image engine enabled in Settings? (${err instanceof Error ? err.message : String(err)})`,
        );
      }

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const shortfall = recentLines.find((line) => ENGINE_MEMORY_SHORTFALL.test(line));
        if (shortfall) {
          // The engine keeps the weights it loaded; stop it so the next
          // launch is admitted against what is actually free.
          if (this.supervisor) await this.supervisor.stop().catch(() => {});
          throw new ImageCapacityError(
            shortfall
              .replace(/^\[[^\]]+\]\s*/, '')
              .trim()
              .slice(0, 200),
          );
        }
        throw new Error(
          `sd-server returned ${res.status} ${res.statusText}: ${text.slice(0, 300)}`,
        );
      }

      // A1111 txt2img/img2img return `{ images: [<base64 PNG>], … }`.
      const payload = (await res.json()) as { images?: string[] };
      const b64 = payload.images?.[0];
      if (!b64) throw new Error('sd-server response missing images[0]');
      const png = withoutPngTextChunks(Buffer.from(b64, 'base64'), ENGINE_PRIVATE_PNG_TEXT);
      // The engine rounds a size its network cannot take (SDXL to 64), so the
      // picture's own header is the size the person got.
      const rendered = readImageMeta(png);

      return {
        png,
        meta: {
          model: modelId ?? 'unknown',
          seed,
          steps,
          widthPx: rendered?.width || width,
          heightPx: rendered?.height || height,
          durationMs: Date.now() - started,
          ...(img2imgSkippedReason ? { img2imgSkippedReason } : {}),
          ...(settingsNotes.length > 0 ? { settingsNotes } : {}),
          ...(loras.length > 0 ? { loras: loras.map((l) => ({ id: l.id, name: l.name })) } : {}),
        },
      };
    } catch (err) {
      if (signal?.aborted && !(err instanceof ImageGenerationCancelledError)) {
        throw new ImageGenerationCancelledError();
      }
      throw err;
    } finally {
      timeout?.dispose();
      signal?.removeEventListener('abort', stopRender);
      this.supervisor?.markUsed();
      unsubscribeLogs?.();
      releaseGpu?.();
    }
  }

  async listInstalledModels(): Promise<InstalledImageModelInfo[]> {
    const entries = await listOverlayModelIds(this.storageRoots);
    const out: InstalledImageModelInfo[] = [];
    const installedLoras = await this.listLoras();
    for (const id of entries) {
      const root = await findModelRoot(this.storageRoots, id);
      if (!root) continue;
      const metaPath = join(root, id, 'manifest.json');
      try {
        const raw = await readFile(metaPath, 'utf8');
        const parsed = JSON.parse(raw) as {
          id?: string;
          name?: string;
          approxSizeBytes?: number;
          installedAt?: string;
          weightsKind?: 'checkpoint' | 'diffusion-model';
          supportsImg2Img?: boolean;
          referenceImages?: unknown;
          editOnly?: unknown;
          fileSha256?: Record<string, string>;
        };
        if (!parsed.id || !parsed.name || !parsed.approxSizeBytes || !parsed.installedAt) continue;
        if (!(await verifyReadOnlyModelPayload(this.storageRoots, root, id, parsed.fileSha256))) {
          continue;
        }
        const capability = resolveImageEditCapability({
          modelId: parsed.id,
          explicit: parsed.supportsImg2Img,
          weightsKind: parsed.weightsKind,
          referenceImages: parseReferenceImages(parsed.referenceImages),
          editOnly: typeof parsed.editOnly === 'boolean' ? parsed.editOnly : undefined,
        });
        out.push({
          id: parsed.id,
          name: parsed.name,
          approxSizeBytes: parsed.approxSizeBytes,
          installedAt: parsed.installedAt,
          ...(parsed.weightsKind ? { weightsKind: parsed.weightsKind } : {}),
          ...(typeof parsed.supportsImg2Img === 'boolean'
            ? { supportsImg2Img: parsed.supportsImg2Img }
            : {}),
          ...(capability.editMode
            ? { editMode: capability.editMode, maxSourceImages: capability.maxSourceImages }
            : {}),
          ...(capability.editOnly ? { editOnly: true } : {}),
          ...lorasFitting(installedLoras, parsed.id),
        });
      } catch {
        /* skip malformed entries */
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  /** Installed LoRAs, from the root the engine reads; none when this engine takes none. */
  async listLoras(): Promise<InstalledImageLoraInfo[]> {
    if (!this.loraRoots) return [];
    const out: InstalledImageLoraInfo[] = [];
    for (const lora of await readInstalledLoras(this.loraRoots.writableRoot)) {
      out.push({
        id: lora.id,
        name: lora.name,
        purpose: lora.purpose,
        ...(lora.render?.steps !== undefined ? { steps: lora.render.steps } : {}),
        baseModels: lora.baseModels,
        approxSizeBytes: lora.approxSizeBytes,
        installedAt: lora.installedAt,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Install one LoRA: a single safetensors file, sha256-checked like a model,
   * beside a `manifest.json` that keeps the catalog's recipe so the engine can
   * apply it without the catalog.
   */
  async *pullLora(
    id: string,
    spec: ImageLoraPullSpec,
    signal?: AbortSignal,
  ): AsyncIterable<ImageModelPullEvent> {
    const fail = (error: string): ImageModelPullEvent[] => [
      { type: 'error', error },
      { type: 'done', id },
    ];
    // A fixed short name, not the upstream one: sd-server lists a file it
    // cannot open past Windows' 260-character path limit, then draws without
    // it, so a long name in a deep home made a style silently do nothing.
    const filename = 'lora.safetensors';
    if (!this.loraRoots) {
      yield* fail('This image engine does not take styles or fast mode.');
      return;
    }
    if (!isSafeModelId(id) || !/\.safetensors$/i.test(extractFilename(spec.downloadUrl))) {
      yield* fail('Styles and fast mode install only as safetensors files.');
      return;
    }
    const root = this.loraRoots.writableRoot;
    const itemDir = join(root, id);
    await mkdir(root, { recursive: true });
    await assertModelStorePathSafe(root, itemDir);
    await mkdir(itemDir, { recursive: true });
    await assertModelStorePathSafe(root, itemDir);

    const result = yield* this.downloadFile({
      url: spec.downloadUrl,
      destPath: join(itemDir, filename),
      expectedSha256: spec.sha256,
      approxSizeBytes: spec.approxSizeBytes,
      writtenSoFar: 0,
      totalAllBytes: spec.approxSizeBytes,
      // The size is pinned beside the sha256: nothing larger is this file.
      maxBytes: spec.approxSizeBytes + 1024 * 1024,
      ...(signal ? { signal } : {}),
    });
    if (result.kind === 'error') {
      yield* fail(result.error);
      return;
    }
    await writeFile(
      join(itemDir, 'manifest.json'),
      JSON.stringify(
        {
          id,
          name: spec.name,
          filename,
          approxSizeBytes: result.actualSize,
          sha256: spec.sha256.toLowerCase(),
          baseModels: spec.baseModels,
          purpose: spec.purpose,
          strength: spec.strength,
          ...(spec.prompt ? { prompt: spec.prompt } : {}),
          ...(spec.render ? { render: spec.render } : {}),
          fileSha256: await hashModelPayloadFiles(itemDir),
          installedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );
    await makeSharedModelReadable(itemDir);
    yield { type: 'progress', bytesWritten: result.writtenAll, totalBytes: spec.approxSizeBytes };
    yield { type: 'done', id };
  }

  async deleteLora(id: string): Promise<void> {
    if (!this.loraRoots) return;
    const root = this.loraRoots.writableRoot;
    await removeModelDir(resolveModelDirectory(root, id), root);
  }

  /**
   * The LoRAs a render asked for that this engine can apply to `modelId`:
   * installed in the root the engine reads and checked on that model. The
   * rest are dropped with a note, never an error.
   */
  private async resolveLoras(
    modelId: string | undefined,
    requested: ReadonlyArray<{ id: string }>,
  ): Promise<{ loras: InstalledLora[]; notes: string[] }> {
    if (requested.length === 0) return { loras: [], notes: [] };
    if (!this.loraRoots) {
      return { loras: [], notes: ['This image engine takes no styles or fast mode.'] };
    }
    const loras: InstalledLora[] = [];
    const notes: string[] = [];
    for (const { id } of requested) {
      if (loras.some((l) => l.id === id)) continue;
      const lora = await this.readInstalledLora(id);
      if (!lora) {
        notes.push(`${id} is not installed here, so the picture was drawn without it.`);
      } else if (!modelId || !lora.baseModels.includes(modelId)) {
        notes.push(`${lora.name} does not fit ${modelId ?? 'this model'}, so it was left out.`);
      } else {
        loras.push(lora);
      }
    }
    return { loras, notes };
  }

  /**
   * Keep the LoRAs the running engine can see. sd-server fills its LoRA list
   * only when it is asked for it, and answers `invalid lora path` for any LoRA
   * named before then, so the list is read before every LoRA render.
   */
  private async lorasTheEngineHas(
    baseUrl: string,
    loras: InstalledLora[],
    signal: AbortSignal,
    notes: string[],
  ): Promise<InstalledLora[]> {
    let listed: Set<string>;
    try {
      const res = await this.engineFetch(`${baseUrl}/sdapi/v1/loras`, { signal });
      const body = res.ok ? ((await res.json()) as Array<{ path?: unknown }>) : [];
      listed = new Set(
        (Array.isArray(body) ? body : []).flatMap((e) =>
          typeof e.path === 'string' ? [e.path] : [],
        ),
      );
    } catch (err) {
      if (signal.aborted) throw err;
      listed = new Set();
    }
    return loras.filter((l) => {
      if (listed.has(`${l.id}/${l.filename}`)) return true;
      notes.push(`The image engine could not load ${l.name}, so it was left out.`);
      return false;
    });
  }

  private async readInstalledLora(id: string): Promise<InstalledLora | undefined> {
    return this.loraRoots ? readInstalledLora(this.loraRoots.writableRoot, id) : undefined;
  }

  async *pullModel(
    id: string,
    spec: ImageModelPullSpec,
    signal?: AbortSignal,
  ): AsyncIterable<ImageModelPullEvent> {
    const itemDir = join(this.modelsRoot, id);
    await mkdir(this.modelsRoot, { recursive: true });
    await assertModelStorePathSafe(this.modelsRoot, itemDir);
    await mkdir(itemDir, { recursive: true });
    await assertModelStorePathSafe(this.modelsRoot, itemDir);

    // Total bytes across the unet + every auxiliary file. Driving the UI
    // progress bar from this aggregate keeps multi-file pulls visually
    // identical to single-file ones.
    const totalAllBytes =
      spec.approxSizeBytes + spec.auxiliaryFiles.reduce((n, f) => n + f.approxSizeBytes, 0);
    let writtenAll = 0;

    const weightsFilename = extractFilename(spec.downloadUrl);
    const weightsPath = join(itemDir, weightsFilename);

    const downloadResult = yield* this.downloadFile({
      url: spec.downloadUrl,
      destPath: weightsPath,
      expectedSha256: spec.sha256,
      approxSizeBytes: spec.approxSizeBytes,
      writtenSoFar: writtenAll,
      totalAllBytes,
      ...(signal ? { signal } : {}),
    });
    if (downloadResult.kind === 'error') {
      yield { type: 'error', error: downloadResult.error };
      yield { type: 'done', id };
      return;
    }
    writtenAll = downloadResult.writtenAll;
    const weightsActualSize = downloadResult.actualSize;

    // Auxiliary files (VAE / clip_l / clip_g / t5xxl). Streamed sequentially
    // so we don't fight the host's bandwidth across N parallel HF connections.
    const auxiliaryRecords: Array<{ role: string; filename: string }> = [];
    for (const aux of spec.auxiliaryFiles) {
      const auxFilename = auxFilenameFor(aux);
      const auxPath = join(itemDir, auxFilename);
      const auxResult = yield* this.downloadFile({
        url: aux.downloadUrl,
        destPath: auxPath,
        expectedSha256: aux.sha256,
        approxSizeBytes: aux.approxSizeBytes,
        writtenSoFar: writtenAll,
        totalAllBytes,
        ...(signal ? { signal } : {}),
      });
      if (auxResult.kind === 'error') {
        yield { type: 'error', error: `${aux.role}: ${auxResult.error}` };
        yield { type: 'done', id };
        return;
      }
      writtenAll = auxResult.writtenAll;
      auxiliaryRecords.push({ role: aux.role, filename: auxFilename });
    }

    const fileSha256 = await hashModelPayloadFiles(itemDir);
    await writeFile(
      join(itemDir, 'manifest.json'),
      JSON.stringify(
        {
          id,
          name: spec.name,
          approxSizeBytes: totalAllBytes,
          weightsFilename,
          weightsKind: spec.weightsKind,
          ...(spec.supportsImg2Img !== undefined ? { supportsImg2Img: spec.supportsImg2Img } : {}),
          ...(spec.referenceImages ? { referenceImages: spec.referenceImages } : {}),
          ...(spec.editOnly !== undefined ? { editOnly: spec.editOnly } : {}),
          weightsSizeBytes: weightsActualSize,
          sha256: spec.sha256.toLowerCase(),
          auxiliaryFiles: auxiliaryRecords,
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

  /**
   * Stream a single URL to disk with sha256 verification, reporting cumulative
   * progress against `totalAllBytes` so multi-file pulls share one bar.
   *
   * Delegates the network plumbing to `downloadWithRetry` — that handles
   * Range-based resume, exponential backoff, chunk-stall timeouts, and
   * friendly error messages. This wrapper only owns the
   * provider-specific concerns: sha256 verification, the
   * `writtenSoFar`-aware progress translation, and the atomic rename
   * after verify.
   */
  private async *downloadFile(opts: {
    url: string;
    destPath: string;
    expectedSha256: string;
    approxSizeBytes: number;
    writtenSoFar: number;
    totalAllBytes: number;
    /** Hard ceiling for a file whose size is pinned. */
    maxBytes?: number;
    signal?: AbortSignal;
  }): AsyncGenerator<
    ImageModelPullEvent,
    { kind: 'ok'; writtenAll: number; actualSize: number } | { kind: 'error'; error: string }
  > {
    const { url, destPath, expectedSha256, approxSizeBytes, totalAllBytes, signal } = opts;
    const baseWritten = opts.writtenSoFar;

    const gen = downloadWithRetry({
      url,
      destPath,
      approxSizeBytes,
      fetchImpl: this.fetchImpl,
      ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
      ...(signal ? { signal } : {}),
    });
    let writtenThisFile = 0;
    while (true) {
      const next = await gen.next();
      if (next.done) {
        if (next.value.kind === 'ok') {
          writtenThisFile = next.value.bytesWritten;
          break;
        }
        if (next.value.kind === 'aborted') {
          // Leave .partial in place so a follow-up pull resumes.
          return { kind: 'error', error: 'download aborted' };
        }
        return { kind: 'error', error: next.value.error };
      }
      const ev = next.value;
      if (ev.type === 'progress') {
        // Reproject per-file progress onto the multi-file aggregate.
        writtenThisFile = ev.bytesWritten;
        yield {
          type: 'progress',
          bytesWritten: baseWritten + ev.bytesWritten,
          totalBytes: totalAllBytes,
        };
      } else if (ev.type === 'retrying') {
        yield {
          type: 'retrying',
          attempt: ev.attempt,
          maxAttempts: ev.maxAttempts,
          delayMs: ev.delayMs,
          reason: ev.reason,
        };
      }
    }

    // sha256 check — stream the .partial through the hasher rather than
    // hashing while we write. Slightly more disk I/O on success, but it
    // means the hasher stays correct across resume (Range requests
    // would otherwise corrupt a per-chunk hasher with mid-file resumed
    // bytes).
    const partialPath = `${destPath}.partial`;
    const actual = await sha256File(partialPath);
    if (actual !== expectedSha256.toLowerCase()) {
      await rm(partialPath, { force: true });
      return {
        kind: 'error',
        error: `sha256 mismatch: expected ${expectedSha256}, got ${actual}`,
      };
    }

    await rm(destPath, { force: true });
    await rename(partialPath, destPath);
    return { kind: 'ok', writtenAll: baseWritten + writtenThisFile, actualSize: writtenThisFile };
  }

  async deleteModel(id: string): Promise<void> {
    const itemDir = resolveModelDirectory(this.modelsRoot, id);
    if (await modelExistsOnlyReadOnly(this.storageRoots, id)) {
      throw readOnlyModelError(id);
    }
    await rm(itemDir, { recursive: true, force: true });
  }

  async health(): Promise<ImageEngineHealth> {
    // The factory's default-loopback branch flips `configured: false` so
    // we can return a distinct state instead of confusing the user with
    // a generic "unreachable" — the engine isn't unreachable, it was
    // never wired up. Without a binary or external URL, the provider
    // points at 127.0.0.1:9081 by default; nothing's going to answer.
    if (!this.configured) {
      return {
        status: 'not-configured',
        baseUrl: this.baseUrl,
        error:
          'The image engine is not installed yet. Install it with `gezel native install` ' +
          '(or from the desktop app), or set GEZEL_SD_SERVER_URL to a running sd-server.',
      };
    }

    // When a supervisor is wired the engine is "configured but lazy" —
    // the binary will spawn on the first generate. We could call
    // ensureRunning() here, but probing eagerly defeats the lazy-start
    // pattern and would cost a cold-start every time the user opens
    // Settings. Surface ok and rely on the supervisor's internal
    // health-watch.
    if (this.supervisor) {
      return { status: 'ok', baseUrl: this.baseUrl };
    }

    // Probe the configured URL with a short HEAD-style fetch. Most
    // sd-server builds answer the root with a quick 404; what we care
    // about is whether anything's listening at all. A network-level
    // throw (ECONNREFUSED) is the unreachable signal.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    try {
      const res = await this.engineFetch(`${this.baseUrl}/`, {
        method: 'GET',
        signal: ctrl.signal,
      });
      // Any HTTP response — 200, 404, 405 — proves something is listening.
      void res.body?.cancel?.().catch(() => {});
      return { status: 'ok', baseUrl: this.baseUrl };
    } catch (err) {
      const message = ctrl.signal.aborted
        ? `sd-server did not respond within 2s at ${this.baseUrl}`
        : err instanceof Error
          ? err.message
          : String(err);
      return {
        status: 'unreachable',
        baseUrl: this.baseUrl,
        error: message,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async shutdown(): Promise<void> {
    await this.supervisor?.stop();
  }

  /**
   * The model a fresh picture renders with: the configured default when it
   * is installed and draws, else the first installed model that draws. Stable
   * ordering matches {@link listInstalledModels} so the default is
   * deterministic.
   */
  async resolveDefaultModelId(): Promise<string | undefined> {
    return this.chooseModel(false);
  }

  private async chooseModel(hasSources: boolean): Promise<string | undefined> {
    return chooseImageModel(await this.listInstalledModels(), {
      defaultModelId: this.defaultModelId,
      hasSources,
    });
  }

  private async defaultSampleSteps(modelId: string | undefined): Promise<number> {
    if (!modelId) return DEFAULT_SAMPLE_STEPS;
    const fields = await this.readInstalledManifestFields(modelId);
    if (
      typeof fields?.recommendedSteps === 'number' &&
      Number.isInteger(fields.recommendedSteps) &&
      fields.recommendedSteps > 0
    ) {
      return fields.recommendedSteps;
    }
    return MODEL_SAMPLE_STEP_DEFAULTS.get(modelId) ?? DEFAULT_SAMPLE_STEPS;
  }

  /**
   * Read the installed `manifest.json` fields that steer per-model
   * behavior. Returns null for unknown ids and unreadable/legacy
   * metadata — callers fall back to their per-field defaults. (Older
   * installed metadata did not persist catalog generation defaults or
   * the img2img capability.)
   */
  private async readInstalledManifestFields(modelId: string | undefined): Promise<{
    name?: string;
    recommendedSteps?: number;
    weightsKind?: 'checkpoint' | 'diffusion-model';
    supportsImg2Img?: boolean;
    referenceImages?: { max: number };
    editOnly?: boolean;
  } | null> {
    if (!modelId) return null;
    try {
      const root = await findModelRoot(this.storageRoots, modelId);
      if (!root) return null;
      const raw = await readFile(join(root, modelId, 'manifest.json'), 'utf8');
      const parsed = JSON.parse(raw) as {
        name?: unknown;
        recommendedSteps?: unknown;
        weightsKind?: unknown;
        supportsImg2Img?: unknown;
        referenceImages?: unknown;
        editOnly?: unknown;
      };
      const referenceImages = parseReferenceImages(parsed.referenceImages);
      return {
        ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
        ...(typeof parsed.recommendedSteps === 'number'
          ? { recommendedSteps: parsed.recommendedSteps }
          : {}),
        ...(parsed.weightsKind === 'checkpoint' || parsed.weightsKind === 'diffusion-model'
          ? { weightsKind: parsed.weightsKind }
          : {}),
        ...(typeof parsed.supportsImg2Img === 'boolean'
          ? { supportsImg2Img: parsed.supportsImg2Img }
          : {}),
        ...(referenceImages ? { referenceImages } : {}),
        ...(typeof parsed.editOnly === 'boolean' ? { editOnly: parsed.editOnly } : {}),
      };
    } catch {
      return null;
    }
  }
}

/**
 * Parse a single line of sd-server's sampling progress output. The
 * upstream stable-diffusion.cpp server prints lines shaped like:
 *
 *     |==>                                               | 1/20 - 18.20s/it
 *     |====>                                             | 2/25 - 7.18it/s
 *
 * sometimes with a leading log prefix from our supervisor ("[sd-server] ").
 * The rate flips to `it/s` once a step takes under a second, which on a
 * fast GPU is every step of a turbo or SD 1.5 render. Returns the extracted
 * step / total / per-step seconds when the line matches; otherwise null.
 * Anchored on the fraction-with-suffix shape (`N/M - X.Ys/it`) so unrelated
 * log noise, including the `MB/s` weight-load bar, can never trip a false
 * match.
 */
/** Engine lines kept while a render runs, to explain a failure. */
const RECENT_ENGINE_LINES = 40;

/**
 * sd-server's report that the render did not fit in graphics memory. It
 * answers the request with a bare `generate_image returned no results`.
 */
export const ENGINE_MEMORY_SHORTFALL =
  /cannot make enough memory available|out of (?:device )?memory|ErrorOutOfDeviceMemory|failed to allocate/i;

/**
 * sd-server reads `<sd_cpp_extra_args>{json}</sd_cpp_extra_args>` out of a
 * prompt and applies the JSON as generation parameters, including LoRA and
 * ADetailer model paths it never checks. Prompts come from gezels reading
 * untrusted content and from other apps, so the tag never reaches the engine.
 * Repeated until stable: removing one tag can join the pieces around it into
 * another.
 */
export function withoutEngineDirectives(text: string): string {
  const tag = /<\s*\/?\s*sd_cpp_extra_args\s*>/gi;
  let out = text;
  let previous: string;
  do {
    previous = out;
    out = out.replace(tag, '');
  } while (out !== previous);
  return out;
}

/** An installed LoRA with the recipe its catalog entry gave it. */
export interface InstalledLora {
  id: string;
  name: string;
  filename: string;
  purpose: ImageLoraPurpose;
  strength: number;
  baseModels: string[];
  prompt?: ImageLoraPrompt;
  render?: ImageLoraRender;
  approxSizeBytes: number;
  installedAt: string;
}

/**
 * The render settings the applied LoRAs set. A speed LoRA's recipe is what
 * makes its few steps valid, so it wins over a style's.
 */
function loraRenderOverrides(applied: readonly InstalledLora[]): ImageLoraRender | undefined {
  return (
    applied.find((l) => l.purpose === 'speed')?.render ?? applied.find((l) => l.render)?.render
  );
}

/**
 * Read an installed LoRA's manifest, or nothing when it is malformed. The
 * filename must be a bare `.safetensors` name: the engine resolves it inside
 * its LoRA folder, and it also loads pickle files.
 */
function parseInstalledLora(id: string, raw: unknown): InstalledLora | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  const purpose = ImageLoraPurposeSchema.safeParse(m.purpose);
  if (
    typeof m.name !== 'string' ||
    typeof m.filename !== 'string' ||
    !/^[^/\\]+\.safetensors$/i.test(m.filename) ||
    !purpose.success ||
    !Array.isArray(m.baseModels)
  ) {
    return undefined;
  }
  const prompt = ImageLoraPromptSchema.safeParse(m.prompt);
  const render = ImageLoraRenderSchema.safeParse(m.render);
  return {
    id,
    name: m.name,
    filename: m.filename,
    purpose: purpose.data,
    strength: typeof m.strength === 'number' && m.strength > 0 ? m.strength : 1,
    baseModels: m.baseModels.filter((b): b is string => typeof b === 'string'),
    ...(m.prompt !== undefined && prompt.success ? { prompt: prompt.data } : {}),
    ...(m.render !== undefined && render.success ? { render: render.data } : {}),
    approxSizeBytes: typeof m.approxSizeBytes === 'number' ? m.approxSizeBytes : 0,
    installedAt: typeof m.installedAt === 'string' ? m.installedAt : '',
  };
}

async function readInstalledLora(loraRoot: string, id: string): Promise<InstalledLora | undefined> {
  if (!isSafeModelId(id)) return undefined;
  try {
    const raw = await readFile(join(loraRoot, id, 'manifest.json'), 'utf8');
    return parseInstalledLora(id, JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** Every LoRA installed under `loraRoot`, skipping malformed ones. */
export async function readInstalledLoras(loraRoot: string): Promise<InstalledLora[]> {
  const ids = await listOverlayModelIds({ writableRoot: loraRoot, readOnlyRoots: [] }).catch(
    () => [] as string[],
  );
  const out: InstalledLora[] = [];
  for (const id of ids) {
    const lora = await readInstalledLora(loraRoot, id);
    if (lora) out.push(lora);
  }
  return out;
}

function lorasFitting(
  installed: readonly InstalledImageLoraInfo[],
  modelId: string,
): { loras?: InstalledImageLoraSummary[] } {
  const loras = installed
    .filter((l) => l.baseModels.includes(modelId))
    .map(({ id, name, purpose, steps }) => ({
      id,
      name,
      purpose,
      ...(steps !== undefined ? { steps } : {}),
    }));
  return loras.length > 0 ? { loras } : {};
}

function parseReferenceImages(value: unknown): { max: number } | undefined {
  const max = (value as { max?: unknown } | null)?.max;
  return typeof max === 'number' && Number.isInteger(max) && max > 0 ? { max } : undefined;
}

function emitProgress(input: ImageGenerationInput, progress: ImageGenerationProgress): void {
  try {
    input.onProgress?.(progress);
  } catch {
    /* listener errors are not load-bearing — drop silently */
  }
}

/** Resolve when `previous` settles, or reject when `signal` aborts first. */
function untilTurn(previous: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (!signal) return previous;
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new ImageGenerationCancelledError());
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    void previous.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}

/**
 * Parse one line of sd-server's weight-load bar, which it prints inside the
 * first request after a launch because it loads weights lazily:
 *
 *     |#########                                         | 49/298 - 435.57MB/s
 */
export function parseWeightLoadProgress(line: string): ImageGenerationProgress | null {
  const m = line.match(/(\d+)\s*\/\s*(\d+)\s*-\s*[\d.]+\s*(?:[KMG]?B)\/s/);
  if (!m) return null;
  const step = Number.parseInt(m[1]!, 10);
  const totalSteps = Number.parseInt(m[2]!, 10);
  if (!Number.isFinite(step) || !Number.isFinite(totalSteps) || totalSteps <= 0) return null;
  return { phase: 'loading_model', step, totalSteps };
}

/**
 * Classify sd-server's progress bars into phases. Weight loads print a
 * bytes-per-second bar. The first iteration bar is sampling; once it
 * completes, the next is the tiled VAE decode, which reports tiles rather
 * than steps. The step count the engine prints is used rather than the one
 * requested, because some launch defaults override a request's steps.
 */
export function progressTracker(
  emit: (progress: ImageGenerationProgress) => void,
): (line: string) => void {
  let sampling = false;
  let sampled = false;
  return (line) => {
    const load = parseWeightLoadProgress(line);
    // The VAE's weights load lazily just before decoding; reporting that
    // as loading the model would send the progress back a phase.
    if (load) return sampling ? undefined : emit(load);
    const bar = parseSamplingProgress(line);
    if (!bar) return;
    sampling = true;
    emit({ ...bar, phase: sampled ? 'decoding' : 'sampling' });
    if (!sampled && bar.step >= bar.totalSteps) sampled = true;
  };
}

export function parseSamplingProgress(line: string): ImageGenerationProgress | null {
  const m = line.match(/(\d+)\s*\/\s*(\d+)\s*-\s*([\d.]+)(s\/it|it\/s)/);
  if (!m) return null;
  const step = Number.parseInt(m[1]!, 10);
  const totalSteps = Number.parseInt(m[2]!, 10);
  const rate = Number.parseFloat(m[3]!);
  if (!Number.isFinite(step) || !Number.isFinite(totalSteps) || totalSteps <= 0) return null;
  const out: ImageGenerationProgress = { step, totalSteps };
  const secondsPerStep = m[4] === 'it/s' ? 1 / rate : rate;
  if (Number.isFinite(secondsPerStep) && secondsPerStep > 0) out.secondsPerStep = secondsPerStep;
  return out;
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

/**
 * Filename used on disk for an auxiliary file. We want a deterministic
 * `<role>.<ext>` shape (e.g. `vae.safetensors`) so the supervisor can build
 * launch args without re-hitting the HF URL — but we still respect the
 * upstream file extension so the engine sniffs the right format.
 */
function auxFilenameFor(aux: ImageModelAuxiliaryPullSpec): string {
  const upstream = extractFilename(aux.downloadUrl);
  const dot = upstream.lastIndexOf('.');
  const ext = dot > 0 ? upstream.slice(dot) : '';
  return `${aux.role}${ext}`;
}

// Local type to describe what Node's fetch returns — avoids importing dom types.
interface ReadableStream<T> {
  getReader(): {
    read(): Promise<{ value: T | undefined; done: boolean }>;
  };
}
