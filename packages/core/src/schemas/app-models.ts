export * from './app-activity.js';
export * from './app-knowledge.js';
export * from './app-chat.js';
export * from './app-command-lines.js';
export * from './app-images.js';
export * from './app-turn.js';

import { z } from 'zod';
import { AppToolLoopSupportSchema } from './app-turn.js';

const id = z.string().min(1).max(512);

/**
 * A model's docbench result as clients see it: how well this build does
 * DocBlocks-style document work (review, writing, diagrams, slides, study
 * aids), measured on one engine. Shared by `/v1/models` entries and the
 * phone catalog snapshot, so both hosts describe a score the same way.
 */
export const AppModelDocbenchSchema = z.object({
  /** 0–100. */
  score: z.number().min(0).max(100),
  /** Rank band in its round; one band's models are indistinguishable. */
  band: z.number().int().positive(),
  /** The docbench version that measured it. */
  version: z.string().max(64),
  /** Family scores, 0–100, by family id. */
  families: z.record(z.string().max(64), z.number().min(0).max(100)).optional(),
});
export type AppModelDocbench = z.infer<typeof AppModelDocbenchSchema>;
const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const AppModelCapabilitiesSchema = z.object({
  text: z.boolean(),
  tools: z.boolean(),
  structuredOutput: z.boolean(),
  images: z.boolean(),
  foregroundOnly: z.boolean(),
});
/**
 * Where a model comes from. `catalog`: Gezel's own catalog. `file`: weights
 * the person brought, from a file or a Hugging Face repository. `server`: an
 * OpenAI-compatible server they added by address. `cli`: a command line they
 * are signed in to. `account`: a hosted provider Gezel holds a sign-in or key
 * for. `system`: part of the operating system. `paired`: another computer's
 * Gezel.
 */
export const AppModelSourceSchema = z.enum([
  'catalog',
  'file',
  'server',
  'cli',
  'account',
  'system',
  'paired',
]);
export type AppModelSource = z.infer<typeof AppModelSourceSchema>;
/** Where a prompt goes when this model answers it. */
export const AppModelRunsOnSchema = z.enum(['this-computer', 'local-network', 'cloud']);
export type AppModelRunsOn = z.infer<typeof AppModelRunsOnSchema>;
const AppModelFitSchema = z.object({
  tier: z.enum(['fits', 'fits-offload', 'tight', 'too-big']),
  label: z.string().max(256),
  detail: z.string().max(4096),
});
/**
 * One way to run a catalog model: its weights for one engine. Pass `id` to
 * `/v1/models/ensure` to download this build rather than the suggested one.
 */
export const AppModelBuildSchema = z.object({
  id,
  engine: z.string().min(1).max(64),
  quantization: z.string().max(64).optional(),
  download_bytes: bytes.optional(),
  fit: AppModelFitSchema.optional(),
  /** False when this computer, or this app's build, cannot run it. */
  usable: z.boolean(),
  /** Why not, in a sentence. */
  unusable_reason: z.string().max(4096).optional(),
});
export type AppModelBuild = z.infer<typeof AppModelBuildSchema>;
/** A download that runs, or that stopped and can continue. */
export const AppModelDownloadSchema = z.object({
  state: z.enum(['downloading', 'verifying', 'paused']),
  bytes_written: bytes,
  total_bytes: bytes.optional(),
  /** Names the job to `/v1/models/ensure/:jobId`. Absent when another surface started it. */
  job_id: id.optional(),
});
export type AppModelDownload = z.infer<typeof AppModelDownloadSchema>;
/** v1 permits additive server fields, but validates every field used for decisions. */
export const AppModelSchema = z
  .object({
    id,
    object: z.literal('model'),
    created: z.number().finite(),
    owned_by: id,
    name: z.string().max(512).optional(),
    role: z.string().max(4096).optional(),
    gezel_id: id.optional(),
    is_fallback: z.boolean().optional(),
    supports_reasoning: z.boolean().optional(),
    context_window: z.number().int().positive().optional(),
    max_output_tokens: z.number().int().positive().optional(),
    default_output_tokens: z.number().int().positive().optional(),
    aliases: z.array(id).max(32).optional(),
    availability: z
      .enum(['available', 'unavailable', 'download-required', 'downloading'])
      .optional(),
    unavailable_reason: z.string().max(4096).optional(),
    reason_code: z.string().max(128).optional(),
    recovery_actions: z
      .array(z.enum(['prepare', 'open-system-settings', 'retry', 'choose-model']))
      .max(8)
      .optional(),
    locality: z.enum(['on-device', 'network', 'unknown']).optional(),
    preparation: z
      .enum(['none', 'app-download', 'system-download', 'system-settings', 'unknown'])
      .optional(),
    download_bytes: bytes.optional(),
    /** How a downloadable on-device model fits this machine's memory. */
    fit: AppModelFitSchema.optional(),
    /**
     * How well a downloadable on-device model suits this machine, 0–100.
     * `recommended` marks the single model first run would install.
     */
    recommendation: z
      .object({
        score: z.number().int().min(0).max(100),
        recommended: z.boolean(),
      })
      .optional(),
    /**
     * How well this build does DocBlocks-style document work (review,
     * writing, diagrams, slides, study aids), measured by docbench on the
     * engine this entry runs on. Absent when unmeasured or stale. Top-level
     * so clients that predate it still receive it: the schema passes unknown
     * top-level fields through, but not unknown fields of `recommendation`.
     */
    docbench: AppModelDocbenchSchema.optional(),
    /**
     * Like `recommendation`, ranked for document work by docbench instead of
     * Gezel's curated score: 0–100 for this machine, `recommended` on the one
     * measured model to install for it. Present on downloadable entries when
     * the catalog carries any docbench score.
     */
    docbench_recommendation: z
      .object({
        score: z.number().int().min(0).max(100),
        recommended: z.boolean(),
      })
      .optional(),
    capabilities: AppModelCapabilitiesSchema.optional(),
    native_capabilities: AppModelCapabilitiesSchema.extend({
      structuredChat: z.boolean().optional(),
    }).optional(),
    supported_options: z.array(z.string().max(64)).max(32).optional(),
    /**
     * Whether `/v1/turns` can run on this model. Top-level, not inside
     * `capabilities`: a client built before a capability existed drops the
     * keys it does not know there.
     */
    tool_loop: AppToolLoopSupportSchema.optional(),
    /**
     * The window the model runs with on this machine, in tokens, which can be
     * far below `context_window` (what the model was trained with). Size
     * prompts and tool rosters to this. Absent when the host cannot say
     * before the model is loaded; `turn.started` always carries it.
     */
    launch_context_window: z.number().int().positive().optional(),
    /*
     * What an app needs to show, choose and manage a model without reading its
     * id. A value this build does not know reads as absent, so a newer Gezel
     * may add one without its whole list failing in an older app.
     */
    source: AppModelSourceSchema.optional().catch(undefined),
    runs_on: AppModelRunsOnSchema.optional().catch(undefined),
    /** Who gets what this model is asked, such as "OpenAI". Absent for one on this computer. */
    company: z.string().min(1).max(128).optional().catch(undefined),
    /** What runs it: an engine such as `llama-cpp`, or a command line such as `codex-cli`. */
    engine: z.string().min(1).max(64).optional().catch(undefined),
    /** The same for every entry of one model at another quantization. */
    group: id.optional().catch(undefined),
    /**
     * Every build of this catalog model, the one this entry stands for
     * included. A build that is installed has an entry of its own.
     */
    builds: z.array(AppModelBuildSchema).max(16).optional().catch(undefined),
    /** On disk, for a model that is here. */
    size_bytes: bytes.optional().catch(undefined),
    quantization: z.string().max(64).optional().catch(undefined),
    license: z.string().max(256).optional().catch(undefined),
    /** Where the license can be read on Hugging Face: the license itself, or a page that names it. */
    license_url: z
      .string()
      .max(2048)
      .startsWith('https://huggingface.co/')
      .optional()
      .catch(undefined),
    /** Who made a catalog model, such as "Alibaba". Not who gets what it is asked: see `company`. */
    maker: z.string().min(1).max(128).optional().catch(undefined),
    /** `DELETE /v1/models/:id` would free its space. */
    removable: z.boolean().optional().catch(undefined),
    /** Its files belong to another Gezel on this computer, which this host only reads. */
    shared: z.boolean().optional().catch(undefined),
    download: AppModelDownloadSchema.optional().catch(undefined),
  })
  .passthrough();
export const AppModelListSchema = z.object({
  object: z.literal('list'),
  data: z.array(AppModelSchema).max(10000),
});
export type AppModel = z.infer<typeof AppModelSchema>;
export type AppModelList = z.infer<typeof AppModelListSchema>;
export const AppEnsureResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), model_id: id, job_id: id.optional() }),
  z.object({ status: z.literal('downloading'), model_id: id, job_id: id }),
]);
const job = { jobId: id, modelId: id };
export const AppEnsureEventSchema = z.discriminatedUnion('type', [
  z.object({
    ...job,
    type: z.literal('progress'),
    bytesWritten: bytes,
    totalBytes: bytes,
    // MLX fetches a model's files concurrently; `bytesWritten`/`totalBytes`
    // are then one file's counters and these are the whole install's.
    bytesWrittenAll: bytes.optional(),
    totalBytesAll: bytes.optional(),
  }),
  z.object({ ...job, type: z.literal('verifying'), file: z.string().max(4096).optional() }),
  z.object({ ...job, type: z.literal('extracting-metadata') }),
  z.object({
    ...job,
    type: z.literal('retrying'),
    attempt: bytes,
    maxAttempts: bytes,
    delayMs: bytes,
    reason: z.string().max(4096),
  }),
  z.object({ ...job, type: z.literal('done'), warning: z.string().max(4096).optional() }),
  z.object({ ...job, type: z.literal('error'), error: z.string().max(4096) }),
]);
export type AppEnsureResult = z.infer<typeof AppEnsureResultSchema>;
export type AppEnsureEvent = z.infer<typeof AppEnsureEventSchema>;

const packageNative = z
  .object({
    version: z.string().max(128),
    abi: z.literal(1),
    settings: z.record(z.string(), z.unknown()),
    toolchains: z.record(z.string(), z.string().max(1024)),
    deviceInference: z.string().max(128),
    licenses: z.array(z.string().max(1024)).min(1).max(1000),
    privacyManifests: z.array(z.string().max(1024)).max(100),
  })
  .strict();
export const EmbeddingPackageManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    package: z.literal('@bendyline/gezel-capacitor'),
    version: z.string().min(1).max(128),
    capacitor: z.string().min(1).max(128),
    native: z.object({ ios: packageNative, android: packageNative }).strict(),
    files: z
      .record(
        z
          .string()
          .min(1)
          .max(1024)
          .refine(
            (path) =>
              !path.includes('\\') &&
              !path.includes(':') &&
              ![...path].some((c) => c.charCodeAt(0) < 32) &&
              path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
          ),
        z.string().regex(/^[a-f0-9]{64}$/),
      )
      .refine((files) => Object.keys(files).length > 0 && Object.keys(files).length <= 10000),
  })
  .strict();
export type EmbeddingPackageManifest = z.infer<typeof EmbeddingPackageManifestSchema>;
