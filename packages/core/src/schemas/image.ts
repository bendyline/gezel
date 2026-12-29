import { z } from 'zod';

/**
 * Wire schemas for the image-generation feature. The shape is intentionally
 * provider-agnostic — the service routes each request through whichever
 * `ImageProvider` is active (mock for tests, stable-diffusion.cpp in prod).
 */

/**
 * One source image fed alongside the prompt for image editing /
 * reference-driven generation. Either `data` (base64) or
 * `artifactPath` (project-relative path resolved server-side). Image
 * generation APIs are stateless one-shot calls — every input image is
 * carried in the same request as the prompt.
 *
 * Supported by all providers except the local sd-cpp engine in the
 * default configuration; cloud providers (Google Nano Banana 2,
 * OpenAI GPT Image 2) accept multiple input images for compositing
 * use cases.
 */
export const ImageInputSourceSchema = z.union([
  z.object({
    data: z.string().min(1),
    mimeType: z.string().default('image/png'),
  }),
  z.object({
    artifactPath: z.string().min(1),
  }),
]);
export type ImageInputSource = z.infer<typeof ImageInputSourceSchema>;

/**
 * The shapes a person or a model can ask for instead of pixels. Each is also
 * one of Google's native ratios, so a cloud request passes it through as is.
 */
export const IMAGE_ASPECT_RATIOS = [
  '1:1',
  '4:5',
  '5:4',
  '3:4',
  '4:3',
  '2:3',
  '3:2',
  '9:16',
  '16:9',
  '21:9',
] as const;
export const ImageAspectRatioSchema = z.enum(IMAGE_ASPECT_RATIOS);
export type ImageAspectRatio = z.infer<typeof ImageAspectRatioSchema>;

/**
 * How large to render relative to the model's trained size: a quarter of the
 * area for a fast draft, the trained area, or 2.25 times it, held to the
 * model's range.
 */
export const IMAGE_QUALITIES = ['draft', 'standard', 'high'] as const;
export const ImageQualitySchema = z.enum(IMAGE_QUALITIES);
export type ImageQuality = z.infer<typeof ImageQualitySchema>;

/** The settings a person picks for a direct image gezel's next render. */
export const ImageSettingsSchema = z.object({
  aspectRatio: ImageAspectRatioSchema.optional(),
  quality: ImageQualitySchema.optional(),
  model: z.string().min(1).optional(),
  /** An installed style's id; empty for "No style". */
  style: z.string().optional(),
});

/** An installed LoRA, as a model listing and a render name it. */
export const ImageLoraRefSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type ImageLoraRef = z.infer<typeof ImageLoraRefSchema>;

/** An installed style or fast mode, as a model listing names it. */
export const InstalledImageLoraSummarySchema = ImageLoraRefSchema.extend({
  purpose: z.enum(['style', 'speed']),
  /** The steps a fast mode renders in. */
  steps: z.number().int().positive().optional(),
});
export type InstalledImageLoraSummary = z.infer<typeof InstalledImageLoraSummarySchema>;

/** An installed style or fast mode, as Settings lists it. */
export const InstalledImageLoraSchema = InstalledImageLoraSummarySchema.extend({
  baseModels: z.array(z.string()),
  approxSizeBytes: z.number().int().nonnegative(),
  installedAt: z.string(),
});
export type InstalledImageLora = z.infer<typeof InstalledImageLoraSchema>;

export const ListInstalledImageLorasResponseSchema = z.object({
  loras: z.array(InstalledImageLoraSchema),
});
export type ListInstalledImageLorasResponse = z.infer<typeof ListInstalledImageLorasResponseSchema>;
export type ImageSettings = z.infer<typeof ImageSettingsSchema>;

export const ImageGenerationRequestSchema = z.object({
  prompt: z.string().min(1),
  negativePrompt: z.string().optional(),
  /** Catalog/manifest id of the model to use. When absent, the provider
   *  falls back to the currently-selected default. */
  model: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  /**
   * Shape and size without pixels. The service resolves them against the
   * model's trained size and range; explicit `width` and `height` win.
   */
  aspectRatio: ImageAspectRatioSchema.optional(),
  quality: ImageQualitySchema.optional(),
  steps: z.number().int().positive().optional(),
  seed: z.number().int().optional(),
  /**
   * Source images for editing / reference-driven generation. Each
   * entry is either base64 bytes + mime, OR an artifact path that the
   * service resolves to bytes (project-relative; e.g. a previous
   * `generate_image` output). Cloud providers accept multiple
   * references; sd-cpp uses the first (img2img is a single-image op).
   */
  inputImages: z.array(ImageInputSourceSchema).optional(),
  /**
   * Strength of edit when an input image is supplied — 0 keeps the
   * source intact, 1 effectively ignores it. Provider-specific:
   * sd-cpp passes through to img2img; cloud providers and models that
   * read sources as references ignore it.
   */
  strength: z.number().min(0).max(1).optional(),
  /**
   * The caller asked for a change to `inputImages`, never a fresh picture:
   * refuse when there are none, or when no model here can edit, rather than
   * draw from the prompt alone. The image editor gezel sets this.
   */
  requireEdit: z.boolean().optional(),
  /**
   * An installed style to draw in, by id or name, among the styles that fit
   * the model. An unknown style never fails the render: it draws without one,
   * and the response lists the styles the model has.
   */
  style: z.string().optional(),
  /**
   * Whether to use the model's fast mode when one is installed. Absent: the
   * person's setting (`config.imageFastMode`, on unless turned off).
   */
  fast: z.boolean().optional(),
  /** Project the output artifact belongs to. Defaults to 'default'. */
  projectId: z.string().optional(),
  /**
   * The gezel + session originating this generation. Required for the
   * cloud-image cost-confirmation gate (synthesized question is pinned
   * to this scope). MCP `generate_image` populates these from
   * GEZEL_AGENT_ID / GEZEL_SESSION_ID; direct UI/CLI callers can omit
   * to skip the gate (the user is presumably on the page that issued
   * the call).
   */
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
  /**
   * Set to true to receive the generated PNG inline (base64) on the
   * response, in addition to the artifact write. Used by the MCP
   * `generate_image` tool so the bridge can attach the bytes as a
   * tool-call image content block — the chat thumbnail pipeline
   * handles persistence + rendering from there.
   */
  inline: z.boolean().optional(),
  /**
   * Optional workspace-relative path to write the workspace copy at,
   * e.g. `logo.png` or `assets/hero.png`. When set, the workspace copy
   * lands at exactly that path (instead of the default seed-keyed
   * `assets/generated/image-<seed>.png`) and the response's
   * `workspacePath` reflects it. The artifact copy still uses the
   * default timestamped name as the canonical audit trail.
   *
   * Why this exists: when one gezel generates an image and a second
   * writes HTML referencing it, the writer never sees the seed-keyed
   * filename and ends up guessing (`logo.png`, `hero.jpg`, …). The
   * qwen3.6 petshop trial wrote `<img src="logo.png">`
   * against an actual `image-547926527.png` — both pieces existed but
   * didn't link. `saveAs` lets the orchestrator pin the name up front
   * so both halves agree.
   *
   * Safety: must be a relative path with no `..` segments and an
   * image extension (`.png` / `.jpg` / `.jpeg` / `.webp`); rejected
   * otherwise. Existing files at the same path are overwritten — the
   * caller is asking for a specific name.
   */
  saveAs: z.string().optional(),
  /**
   * Hold `steps` at or below the model's recommended count. The agent tool
   * sets this: steps above the recommendation buy a 4-step turbo model
   * nothing but a longer wait, while a fixed cap below it ruins a model that
   * needs 30 to 100 steps.
   */
  capStepsAtRecommended: z.boolean().optional(),
  /**
   * Hold an on-device render to about a megapixel. The agent tool sets this
   * and the daemon applies it only when a local engine serves the request,
   * because only the daemon knows which provider that is: a session token
   * cannot read the config, and a cloud provider maps sizes itself.
   */
  capSizeForAgent: z.boolean().optional(),
});
export type ImageGenerationRequest = z.infer<typeof ImageGenerationRequestSchema>;

export const ImageGenerationMetaSchema = z.object({
  model: z.string(),
  seed: z.number().int(),
  steps: z.number().int(),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
  durationMs: z.number().int().nonnegative(),
  /** What the picture cost in US dollars, from engines that report it. */
  costUsd: z.number().nonnegative().optional(),
  /**
   * Set when the request supplied `inputImages` but the resolved model
   * does not support img2img — the provider dropped the source images
   * and generated from the prompt alone. Carries a human-readable
   * reason ("model X does not support image editing (img2img)").
   * Callers surfacing the result should mention the skip so nobody
   * believes an edit happened when a fresh generation did.
   */
  img2imgSkippedReason: z.string().optional(),
  /** Provider limits or adjustments to the requested image settings. */
  settingsNotes: z.array(z.string()).optional(),
  /** The styles and fast mode the engine applied. */
  loras: z.array(ImageLoraRefSchema).optional(),
});
export type ImageGenerationMeta = z.infer<typeof ImageGenerationMetaSchema>;

export const ImageGenerationResponseSchema = z.object({
  /** Relative path under the project's `artifacts/` tree. */
  artifactPath: z.string(),
  /**
   * Relative path under the project's `workspace/` tree of a duplicate
   * copy written for HTML/CSS to reference (e.g. `assets/generated/X.png`).
   * `null` when the workspace copy was skipped — typically because the
   * project has an external `workingDir` the user hasn't approved for
   * writes. Callers writing HTML should embed this path, not the
   * artifact path: `<img src="${workspacePath}">`. The artifact copy
   * remains as the canonical audit trail.
   */
  workspacePath: z.string().nullable(),
  meta: ImageGenerationMetaSchema,
  /**
   * The generated PNG, base64-encoded. Set when the caller asks for
   * inline bytes via `inline: true` (the MCP `generate_image` tool
   * does this so the bridge can attach the image as a tool-call
   * thumbnail in chat). Direct UI callers leave it undefined to keep
   * the JSON envelope small — they render from the artifact path
   * via the authenticated artifact-blob endpoint instead.
   */
  b64Png: z.string().optional(),
  /**
   * One sentence on how the model that rendered reads a prompt (sentences or
   * tags, whether it letters text, whether it reads a negative prompt), for
   * the gezel that writes the next one. See core `imagePromptGuide`.
   */
  promptGuide: z.string().optional(),
  /** The styles the rendering model has, for a caller that cannot read the model list. */
  styles: z.array(ImageLoraRefSchema).optional(),
  /**
   * The gezel the calling session's running turn answers, when that turn's
   * reply is relayed to another gezel rather than read where it is written
   * (a delegation or a consultation). The person is in that gezel's chat, so
   * the tool asks for the picture's path in the reply instead of saying the
   * person already sees it.
   */
  replyTo: z.object({ gezelName: z.string() }).optional(),
});
export type ImageGenerationResponse = z.infer<typeof ImageGenerationResponseSchema>;

export const InstalledImageModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  /**
   * Bytes on disk for local models. Cloud-provider entries report `0`
   * — model weights are remote and not user-managed, so there's nothing
   * to size.
   */
  approxSizeBytes: z.number().int().nonnegative(),
  installedAt: z.string(),
  /** `'local'` for sd-cpp/mock, `'cloud'` for Google/OpenAI. Optional for
   *  back-compat with older responses. */
  kind: z.enum(['local', 'cloud']).optional(),
  /**
   * Whether this model can edit a source image, by either `editMode`.
   * Resolved by the service from the catalog declaration, the per-model
   * assessment map, and the weights-kind default; cloud models are always
   * capable. Optional for back-compat with older responses.
   */
  supportsImg2Img: z.boolean().optional(),
  /**
   * How the model uses a source picture: `reference` reads it beside an
   * instruction and keeps what the instruction does not name (Qwen-Image-
   * Edit, FLUX.2, cloud models); `img2img` re-noises it by `strength` (SD
   * checkpoints). Absent when the model cannot edit.
   */
  editMode: z.enum(['reference', 'img2img']).optional(),
  /** How many source pictures one edit takes. */
  maxSourceImages: z.number().int().positive().optional(),
  /** Made to change a picture: never drawn with for a fresh image. */
  editOnly: z.boolean().optional(),
  /**
   * The installed styles and fast mode that fit this model. Whether fast mode
   * is on is the person's setting (`config.imageFastMode`), not the engine's.
   */
  loras: z.array(InstalledImageLoraSummarySchema).optional(),
  /**
   * Size facts for a local model, so a client can show the pixels a shape
   * and tier will render at (core `resolveImageSize`). Absent for cloud
   * models, which pick their own sizes.
   */
  defaultSidePx: z.number().int().positive().optional(),
  widthRange: z.object({ min: z.number().int(), max: z.number().int() }).optional(),
  heightRange: z.object({ min: z.number().int(), max: z.number().int() }).optional(),
  /** How the model reads a prompt; see the catalog's `promptStyle`. */
  promptStyle: z.enum(['sentences', 'tags']).optional(),
  rendersText: z.boolean().optional(),
});
export type InstalledImageModel = z.infer<typeof InstalledImageModelSchema>;

export const ListInstalledImageModelsResponseSchema = z.object({
  models: z.array(InstalledImageModelSchema),
  defaultModel: z.string().optional(),
  /** The model an edit that names none renders with (core `chooseImageModel`). */
  defaultEditModel: z.string().optional(),
});
export type ListInstalledImageModelsResponse = z.infer<
  typeof ListInstalledImageModelsResponseSchema
>;

/**
 * Engine health envelope returned by `GET /api/image-gen/engine-status`.
 * Combines the live engine probe (reachable / unreachable / not-configured)
 * with the on-disk model count so the Settings UI can render an honest
 * readiness pill in one round-trip.
 */
export const ImageEngineStatusResponseSchema = z.object({
  engine: z.object({
    status: z.enum(['ok', 'unreachable', 'not-configured']),
    baseUrl: z.string(),
    error: z.string().optional(),
    /**
     * Provider taxonomy injected at the route layer so the UI can
     * branch (cloud → hide pull/delete, show static model list).
     * `'local'` covers sd-cpp + mock; `'cloud'` covers google-ai and
     * openai. Older clients ignore the field.
     */
    kind: z.enum(['local', 'cloud']).optional(),
    /** Provider name, e.g. 'sd-cpp', 'google-ai', 'openai', 'mock'. */
    provider: z.string().optional(),
  }),
  modelCount: z.number().int().nonnegative(),
});
export type ImageEngineStatusResponse = z.infer<typeof ImageEngineStatusResponseSchema>;

/**
 * Progress envelope streamed to the UI during `POST /api/image-gen/models/:id/pull`.
 * Terminal events are `error` (followed by `done`) or `done` alone.
 */
/**
 * Snapshot of one in-flight (or recently-finished) image-model pull.
 * Exposed by `GET /api/image-gen/pulls` so a UI that mounted after the
 * pull started can render a live progress bar without having to be the
 * client that kicked off the pull.
 */
export const ActiveImagePullSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  bytesWritten: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  retrying: z
    .object({
      attempt: z.number().int().positive(),
      maxAttempts: z.number().int().positive(),
      delayMs: z.number().int().nonnegative(),
      reason: z.string(),
    })
    .optional(),
  finished: z.boolean(),
  error: z.string().optional(),
});
export type ActiveImagePull = z.infer<typeof ActiveImagePullSchema>;

export const ListActiveImagePullsResponseSchema = z.object({
  pulls: z.array(ActiveImagePullSchema),
});
export type ListActiveImagePullsResponse = z.infer<typeof ListActiveImagePullsResponseSchema>;

export const ImageModelPullEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('progress'),
    bytesWritten: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative().optional(),
  }),
  /**
   * Surfaced when the shared `downloadWithRetry` helper hit a
   * transient network error and is about to try again. The UI
   * renders "Connection dropped — retrying in 4s (attempt 3/5)…"
   * instead of a fatal error banner. `reason` is already a
   * user-friendly sentence; don't wrap it.
   */
  z.object({
    type: z.literal('retrying'),
    attempt: z.number().int().positive(),
    maxAttempts: z.number().int().positive(),
    delayMs: z.number().int().nonnegative(),
    reason: z.string(),
  }),
  z.object({
    type: z.literal('error'),
    error: z.string(),
  }),
  z.object({
    type: z.literal('done'),
    id: z.string(),
  }),
]);
export type ImageModelPullEvent = z.infer<typeof ImageModelPullEventSchema>;
