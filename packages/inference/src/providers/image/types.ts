import type {
  ImageAspectRatio,
  ImageLoraPrompt,
  ImageLoraPurpose,
  ImageLoraRender,
  ImageModelAuxiliaryRole,
  ImageQuality,
} from '@bendyline/gezel';

/**
 * ImageProvider — the service-side abstraction for local image generation.
 *
 * Mirrors the role `LLMProvider` plays for text. Deliberately simpler:
 * image gen is one-shot rather than session-based, so there is no
 * `createSession`/`sendAndWait` stream — just a single `generate` call
 * that returns a PNG buffer plus metadata.
 *
 * Implementations today:
 *   - `MockImageProvider` — deterministic 1x1 PNG for tests and
 *     GEZEL_MOCK_PROVIDER=1 flows.
 *   - `StableDiffusionCppProvider` — talks to a `sd-server` binary over HTTP.
 */

/**
 * One source image for editing / reference-driven generation, after
 * the route has resolved any artifact paths to bytes. Provider sees
 * a uniform `{ data: Buffer; mimeType }` shape.
 */
export interface ImageInputBytes {
  data: Buffer;
  mimeType: string;
}

/**
 * Where a local generation is. sd-server loads weights lazily inside the
 * first request after a launch, so `loading_model` happens mid-request, and
 * its tiled VAE decode prints a progress bar of its own after sampling.
 */
export type ImageGenerationPhase = 'queued' | 'loading_model' | 'sampling' | 'decoding';

/**
 * Progress info reported mid-generate by providers that can observe
 * per-step advancement. Today only the local sd-cpp provider emits
 * these (parsed from sd-server's `|==> | 3/20 - 18.20s/it` stdout).
 * Cloud providers stay silent — their HTTP APIs are one-shot, with
 * no streaming step counter to surface.
 *
 * `step`/`totalSteps` count within the phase: tensors loaded while
 * `loading_model`, sampling steps while `sampling`, tiles while `decoding`.
 * Both are 0 while `queued`. A consumer that only draws a sampling bar
 * reads events whose `phase` is `sampling` or absent.
 */
export interface ImageGenerationProgress {
  /** Unit the engine just completed in this phase (1-indexed). */
  step: number;
  /** Units in this phase. */
  totalSteps: number;
  /** Wall-clock seconds for the most recent step, when reported. */
  secondsPerStep?: number;
  /** Absent from providers that only report sampling. */
  phase?: ImageGenerationPhase;
}

export interface ImageGenerationInput {
  prompt: string;
  negativePrompt?: string;
  /** Manifest id of the model to use. Provider falls back to its default. */
  model?: string;
  width?: number;
  height?: number;
  /**
   * The shape and size tier the caller asked for. Local engines render the
   * pixels the route already resolved from these; cloud providers map them
   * to their own aspect ratios and size tiers, which explicit pixels
   * override.
   */
  aspectRatio?: ImageAspectRatio;
  quality?: ImageQuality;
  steps?: number;
  seed?: number;
  /**
   * Source images for image editing / reference-driven generation.
   * Cloud providers accept multiple; a local model that reads references
   * takes up to its limit, and sd-cpp's img2img path uses the first only
   * (the others are dropped with a warning).
   */
  inputImages?: ImageInputBytes[];
  /** Img2img strength (0 = keep source, 1 = ignore source). sd-cpp img2img only. */
  strength?: number;
  /**
   * LoRAs to apply, by catalog id: a style, a fast mode. The engine reads each
   * one's file, strength, prompt words and render settings from its own
   * install, so an engine that predates LoRAs renders correctly without them.
   */
  loras?: Array<{ id: string }>;
  /**
   * Optional callback fired as the engine advances through sampling
   * steps. Today only the local sd-cpp provider emits these; cloud
   * providers ignore the field. Errors thrown from the callback are
   * swallowed so a buggy listener can't take down a generation.
   */
  onProgress?: (progress: ImageGenerationProgress) => void;
  /**
   * Cancels the generation. A queued request leaves without touching the
   * engine. sd-server cannot interrupt a render it has started, and keeps
   * rendering after its client disconnects, so the local provider stops the
   * engine process instead; the next generation pays a fresh weight load.
   */
  signal?: AbortSignal;
}

/** The caller's signal aborted the generation. */
export class ImageGenerationCancelledError extends Error {
  readonly code = 'image_generation_cancelled';
  constructor() {
    super('Image generation was cancelled');
    this.name = 'ImageGenerationCancelledError';
  }
}

/** A model made only for editing was asked for a picture with nothing to edit. */
export class ImageSourceRequiredError extends Error {
  readonly code = 'image_source_required';
  constructor(modelName: string) {
    super(
      `${modelName} changes a picture you give it. Attach the picture to change, or pick a model that draws new ones.`,
    );
    this.name = 'ImageSourceRequiredError';
  }
}

/**
 * No image engine is installed or configured: no `sd-server` binary and no
 * server URL. Its own type so a route answers with the fix instead of the
 * connection error the engine's default address produces, which an npm
 * install showed as a bare HTTP 500 (2026-12-05 ship audit).
 */
export class ImageEngineNotInstalledError extends Error {
  readonly code = 'image_engine_not_installed';
  constructor() {
    super(
      "This computer's image engine is not installed yet. Install it, then download an image model.",
    );
    this.name = 'ImageEngineNotInstalledError';
  }
}

/**
 * The engine could not fit the render into graphics memory. sd-server plans
 * placement at launch and can misjudge free memory held by another engine;
 * it then fails at the first sampling step with a bare "no results".
 */
export class ImageCapacityError extends Error {
  readonly code = 'image_capacity';
  constructor(detail?: string) {
    super(
      `Not enough graphics memory to render this image${detail ? ` (${detail})` : ''}. Close other models or try a smaller size.`,
    );
    this.name = 'ImageCapacityError';
  }
}

export interface ImageGenerationMeta {
  model: string;
  seed: number;
  steps: number;
  widthPx: number;
  heightPx: number;
  durationMs: number;
  /** What the picture cost in US dollars, from engines that report it. */
  costUsd?: number;
  /**
   * Set when `inputImages` were supplied but the resolved model does not
   * support img2img — the provider dropped the sources and generated from
   * the prompt alone. Mirrors the core wire schema so the route can
   * forward it untouched.
   */
  img2imgSkippedReason?: string;
  /** Provider limits or adjustments to the requested image settings. */
  settingsNotes?: string[];
  /** The LoRAs the engine applied; absent when none. */
  loras?: Array<{ id: string; name: string }>;
}

export interface ImageGenerationOutput {
  png: Buffer;
  meta: ImageGenerationMeta;
}

export interface InstalledImageModelInfo {
  id: string;
  name: string;
  approxSizeBytes: number;
  installedAt: string;
  /** Loading shape recorded at pull time; absent on pre-capability installs. */
  weightsKind?: 'checkpoint' | 'diffusion-model';
  /** Explicit catalog capability recorded at pull time; absent → resolve via the ladder. */
  supportsImg2Img?: boolean;
  /**
   * Resolved editing capability (see `resolveImageEditCapability`), so a
   * caller across the machine broker or a paired server can choose a model
   * without the engine's assessment map.
   */
  editMode?: 'reference' | 'img2img';
  maxSourceImages?: number;
  editOnly?: boolean;
  /**
   * Installed LoRAs that fit this model. Carried on the model listing because
   * that listing already reaches the product daemon from a machine broker or
   * a paired server; an engine that predates LoRAs lists none.
   */
  loras?: InstalledImageLoraSummary[];
}

/** An installed LoRA as the model listing names it. */
export interface InstalledImageLoraSummary {
  id: string;
  name: string;
  purpose: ImageLoraPurpose;
  /** The steps a speed LoRA renders in. */
  steps?: number;
}

export interface InstalledImageLoraInfo extends InstalledImageLoraSummary {
  baseModels: string[];
  approxSizeBytes: number;
  installedAt: string;
}

/** What a LoRA install needs from its catalog entry; persisted beside the file. */
export interface ImageLoraPullSpec {
  downloadUrl: string;
  sha256: string;
  approxSizeBytes: number;
  name: string;
  baseModels: string[];
  purpose: ImageLoraPurpose;
  strength: number;
  prompt?: ImageLoraPrompt;
  render?: ImageLoraRender;
}

export type ImageModelPullEvent =
  | { type: 'progress'; bytesWritten: number; totalBytes?: number }
  /**
   * Surfaced when the shared `downloadWithRetry` helper hit a transient
   * network error and is about to try again. The UI can render
   * "Connection lost — retrying in 4s (attempt 3/5)…" instead of a
   * fatal error banner. `reason` is already a user-friendly sentence;
   * don't wrap it.
   */
  | {
      type: 'retrying';
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      reason: string;
    }
  | { type: 'error'; error: string }
  | { type: 'done'; id: string };

export interface ImageModelAuxiliaryPullSpec {
  role: ImageModelAuxiliaryRole;
  downloadUrl: string;
  sha256: string;
  approxSizeBytes: number;
}

export interface ImageModelPullSpec {
  downloadUrl: string;
  sha256: string;
  approxSizeBytes: number;
  /** Human-readable name copied into the local metadata. */
  name: string;
  /**
   * `checkpoint` — single-file (SD 1.x / SDXL / SD3.5 safetensors). The
   * supervisor passes `--model <weights>` at sd-server launch.
   * `diffusion-model` — unet-only (FLUX / SD3 GGUF); supervisor passes
   * `--diffusion-model <weights>` plus one `--<role>` flag per aux file.
   */
  weightsKind: 'checkpoint' | 'diffusion-model';
  /**
   * Explicit img2img capability from the catalog manifest, persisted
   * into the installed metadata so local state stays self-describing
   * even if the catalog entry later disappears. Absent when the catalog
   * didn't declare it — resolution falls back to the assessment map +
   * weights-kind default.
   */
  supportsImg2Img?: boolean;
  /** Catalog `referenceImages`, persisted the same way. */
  referenceImages?: { max: number };
  /** Catalog `editOnly`, persisted the same way. */
  editOnly?: boolean;
  /** Auxiliary files (VAE, text encoders) downloaded alongside the unet. */
  auxiliaryFiles: ImageModelAuxiliaryPullSpec[];
}

export interface ImageEngineHealth {
  /**
   * `ok` — the engine is reachable and ready to accept generation requests.
   * `unreachable` — the configured engine URL is not responding (no
   *   process listening, network error, etc).
   * `not-configured` — no engine binary or URL is wired up; the provider
   *   would fall back to a default loopback URL that nothing is going to
   *   answer. UI surfaces this distinctly so the user gets actionable
   *   guidance rather than a generic "unreachable" state.
   */
  status: 'ok' | 'unreachable' | 'not-configured';
  /** Resolved base URL the provider is pointed at, for diagnostic display. */
  baseUrl: string;
  /** Free-form reason when `status !== 'ok'`. */
  error?: string;
}

export interface ImageProvider {
  readonly name: string;
  generate(input: ImageGenerationInput): Promise<ImageGenerationOutput>;
  listInstalledModels(): Promise<InstalledImageModelInfo[]>;
  /**
   * The model a generate that names none will use. Callers that look up
   * per-model defaults (the route's recommended steps) must ask this rather
   * than guess, or the defaults of one model are applied to another.
   * Providers without a local default omit it.
   */
  resolveDefaultModelId?(): Promise<string | undefined>;
  /**
   * What one picture will cost in US dollars, shown when the person is asked
   * to approve it. Only for engines that charge a known price per picture.
   */
  estimateCostUsd?(
    input: Pick<ImageGenerationInput, 'model' | 'width' | 'height' | 'aspectRatio' | 'quality'>,
  ): Promise<number | undefined>;
  /**
   * Stream the install of one catalog model. When `signal` is supplied
   * and aborts mid-download, providers should leave any `.partial` file
   * in place so a follow-up pull resumes via Range requests — disconnect
   * ≠ delete. Cloud providers ignore the field.
   */
  pullModel(
    id: string,
    spec: ImageModelPullSpec,
    signal?: AbortSignal,
  ): AsyncIterable<ImageModelPullEvent>;
  deleteModel(id: string): Promise<void>;
  /**
   * LoRA management for an engine that applies them (the local sd-cpp
   * engine). Rendering never needs these: the model listing carries the
   * installed LoRAs and `generate` takes their ids.
   */
  pullLora?(
    id: string,
    spec: ImageLoraPullSpec,
    signal?: AbortSignal,
  ): AsyncIterable<ImageModelPullEvent>;
  listLoras?(): Promise<InstalledImageLoraInfo[]>;
  deleteLora?(id: string): Promise<void>;
  /**
   * Probe the underlying engine for reachability without doing real
   * work. Implementations should be fast (sub-second) and never throw
   * — return `unreachable` / `not-configured` instead. Called by the
   * Settings UI to render an honest readiness pill.
   */
  health(): Promise<ImageEngineHealth>;
  /** Best-effort shutdown of any backing engine. Called when the service stops. */
  shutdown?(): Promise<void>;
}
