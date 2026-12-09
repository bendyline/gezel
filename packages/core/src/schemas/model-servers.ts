import { z } from 'zod';

/**
 * Model servers: OpenAI-compatible servers the person adds by address (LM
 * Studio, vLLM, llama.cpp's server, a gateway in front of one), run through
 * the `openai-compatible` provider with Gezel's own tool loop. Written only by
 * `/api/model-servers`; `PUT /api/config` refuses the field. The API key is in
 * the secret store, never here. Contract: docs/model-servers.md.
 */

/** A server id: made from the name when the server is added, and never changed. */
export const MODEL_SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * What kind of server it is, which decides the request fields it is sent and
 * how its models and context sizes are read. `generic` assumes only the
 * public OpenAI API. Unknown values (a newer build's flavor) read as generic.
 */
export const MODEL_SERVER_FLAVORS = ['generic', 'llama-cpp', 'lm-studio', 'vllm'] as const;
export const ModelServerFlavorSchema = z.enum(MODEL_SERVER_FLAVORS);
export type ModelServerFlavor = z.infer<typeof ModelServerFlavorSchema>;

/** Where a model's context window came from, most trusted first. */
export const ModelServerContextSourceSchema = z.enum(['person', 'server', 'test', 'overflow']);
export type ModelServerContextSource = z.infer<typeof ModelServerContextSourceSchema>;

export const ModelServerModelSettingsSchema = z.object({
  /** Tokens. Set by the person, read from the server, or learned from an overflow error. */
  contextWindow: z.number().int().positive().optional().catch(undefined),
  contextWindowSource: ModelServerContextSourceSchema.optional().catch(undefined),
  /** Model size as the person gave it ("27B"), for the size tier when the id carries none. */
  parameterSize: z.string().max(16).optional().catch(undefined),
  /**
   * Whether Gezel sends this model images, as the person set it. Unset follows
   * the server's model list (`architecture.input_modalities`, which llama.cpp
   * reports), and is off when the list says nothing: a text model sent an
   * image fails the whole request. Read through the connection's `imagesFor`.
   */
  images: z.boolean().optional().catch(undefined),
});
export type ModelServerModelSettings = z.infer<typeof ModelServerModelSettingsSchema>;

/**
 * A change to one model's settings: a field set to `null` is cleared and the
 * rest are kept, so clearing the context size leaves an images choice alone.
 */
export const ModelServerModelSettingsPatchSchema = z.object({
  contextWindow: z.number().int().positive().nullable().optional(),
  contextWindowSource: ModelServerContextSourceSchema.nullable().optional(),
  parameterSize: z.string().max(16).nullable().optional(),
  images: z.boolean().nullable().optional(),
});
export type ModelServerModelSettingsPatch = z.infer<typeof ModelServerModelSettingsPatchSchema>;

/**
 * A self-signed certificate the person confirmed. Requests to the server then
 * trust only this certificate (no hostname check), so a different one fails.
 */
export const ModelServerCertificateSchema = z.object({
  pem: z.string().min(1),
  /** SHA-256 of the DER bytes, colon-separated hex, as Node prints it. */
  fingerprint256: z.string().min(1),
  confirmedAt: z.string(),
});
export type ModelServerCertificate = z.infer<typeof ModelServerCertificateSchema>;

export const ModelServerProbeStageIdSchema = z.enum([
  'reach',
  'certificate',
  'api-root',
  'key',
  'models',
  'server-type',
  'turn',
  'context-size',
]);
export type ModelServerProbeStageId = z.infer<typeof ModelServerProbeStageIdSchema>;

export const ModelServerProbeStageSchema = z.object({
  id: ModelServerProbeStageIdSchema,
  ok: z.boolean(),
  /** One plain sentence for Settings. Never carries the key. */
  detail: z.string().max(500),
});
export type ModelServerProbeStage = z.infer<typeof ModelServerProbeStageSchema>;

/** What Test last found out about the server. */
export const ModelServerProbeSchema = z.object({
  at: z.string(),
  stages: z.array(ModelServerProbeStageSchema),
  suggestedFlavor: ModelServerFlavorSchema.optional().catch(undefined),
  /** The server answered without a key. */
  keyOptional: z.boolean().optional().catch(undefined),
  modelIds: z.array(z.string()).optional().catch(undefined),
  /** Models the server's list said take images. */
  imageModelIds: z.array(z.string()).optional().catch(undefined),
  /** Seconds to the first token of the short turn, when it ran. */
  firstTokenSeconds: z.number().nonnegative().optional().catch(undefined),
});
export type ModelServerProbe = z.infer<typeof ModelServerProbeSchema>;

export const ModelServerSchema = z.object({
  id: z.string().regex(MODEL_SERVER_ID_PATTERN),
  name: z.string().trim().min(1).max(60),
  /**
   * The API root, as the OpenAI SDK takes it: `http://host:1234/v1`, or
   * whatever path the server puts its API under. `/models` and
   * `/chat/completions` are appended.
   */
  baseUrl: z.string().url(),
  flavor: ModelServerFlavorSchema.catch('generic'),
  /**
   * "Restrict personal or cloud data from being sent to this server." Unset
   * follows the address: off for this computer, on for anywhere else. Cleared
   * whenever the address's origin changes. Read through
   * `modelServerRestrictsPersonalData`, never directly.
   */
  restrictPersonalData: z.boolean().optional().catch(undefined),
  tlsCertificate: ModelServerCertificateSchema.optional().catch(undefined),
  probe: ModelServerProbeSchema.optional().catch(undefined),
  /** Requests sent at once. Default 2. */
  concurrency: z.number().int().min(1).max(16).optional().catch(undefined),
  /** Per-model settings, keyed by the server's own model id. */
  models: z.record(z.string(), ModelServerModelSettingsSchema).optional().catch(undefined),
});
export type ModelServer = z.infer<typeof ModelServerSchema>;

/**
 * The list as config.json holds it. A server whose id, name or address is
 * broken drops the whole list on read rather than half of it, and the routes
 * refuse to write over a list they could not read (see the model-servers
 * route), so a hand edit is never silently discarded.
 */
export const ModelServersSchema = z.array(ModelServerSchema);
