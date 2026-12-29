import { z } from 'zod';

/** Where speech recognition or a gezel's voice runs. Absent means `local`. */
export const CloudAudioEngineSchema = z.enum(['local', 'openrouter']);
export type CloudAudioEngine = z.infer<typeof CloudAudioEngineSchema>;

/**
 * How the person starts with OpenRouter: free models inside OpenRouter's daily
 * limit, or models paid for from their credit. Asked once after signing in.
 */
export const OpenRouterStartSchema = z.enum(['free', 'credits']);
export type OpenRouterStart = z.infer<typeof OpenRouterStartSchema>;

export const OpenRouterConfigSchema = z.object({
  start: OpenRouterStartSchema.optional(),
  /**
   * Free models may be served by companies that train on what they receive.
   * Every other request asks OpenRouter to skip those companies.
   */
  allowTrainingOnFreeModels: z.boolean().optional(),
  /** Use only companies that keep nothing they are sent. */
  zeroDataRetention: z.boolean().optional(),
  /**
   * Let night work run on a key with no spending limit. Without it, night work
   * on OpenRouter waits until the key has one.
   */
  nightWorkWithoutLimit: z.boolean().optional(),
  transcriptionModel: z.string().optional(),
  speechModel: z.string().optional(),
  speechVoice: z.string().optional(),
});
export type OpenRouterConfig = z.infer<typeof OpenRouterConfigSchema>;

/** Why a request to OpenRouter failed, in the terms the app explains it. */
export const OpenRouterErrorKindSchema = z.enum([
  'key_refused',
  'out_of_credit',
  'key_limit',
  'free_limit',
  'blocked',
  'busy',
  'unavailable',
  'not_supported',
  'unreachable',
  'other',
]);
export type OpenRouterErrorKind = z.infer<typeof OpenRouterErrorKindSchema>;

/** What OpenRouter reports about the saved key. Amounts are US dollars. */
export const OpenRouterKeyStatusSchema = z.object({
  spentToday: z.number(),
  spentThisMonth: z.number(),
  /** Spending limit on the key; null when it has none. */
  limit: z.number().nullable(),
  limitRemaining: z.number().nullable(),
  /** How often the limit starts over (`daily`, `weekly`, `monthly`); null when it never does. */
  limitReset: z.string().nullable(),
  expiresAt: z.string().nullable(),
  /** True until the account has bought credit. */
  freeTier: z.boolean(),
  /** Requests to free models today. */
  freeRequests: z.object({ used: z.number(), limit: z.number(), remaining: z.number() }).nullable(),
});
export type OpenRouterKeyStatus = z.infer<typeof OpenRouterKeyStatusSchema>;

export const OpenRouterStatusSchema = z.object({
  connected: z.boolean(),
  /** The person has signed in but not yet chosen free models or credits. */
  needsStart: z.boolean(),
  start: OpenRouterStartSchema.optional(),
  /** The model a gezel with no choice of its own runs on. */
  model: z.string().optional(),
  key: OpenRouterKeyStatusSchema.optional(),
  error: z.object({ kind: OpenRouterErrorKindSchema, message: z.string() }).optional(),
  checkedAt: z.string().optional(),
  links: z.object({ keys: z.string(), activity: z.string(), credits: z.string() }),
});
export type OpenRouterStatus = z.infer<typeof OpenRouterStatusSchema>;

export const OpenRouterSignInStartRequestSchema = z.object({
  /**
   * Address of the app's own sign-in listener on this computer. Absent where
   * there is none (a browser, a container): OpenRouter then shows a code for
   * the person to paste.
   */
  redirectUri: z.string().max(200).optional(),
  /** Spending limit in US dollars to suggest on OpenRouter's page. */
  limitUsd: z.number().positive().max(10_000).optional(),
});
export type OpenRouterSignInStartRequest = z.infer<typeof OpenRouterSignInStartRequestSchema>;

export const OpenRouterSignInStartResponseSchema = z.object({
  signInId: z.string(),
  authorizeUrl: z.string(),
  /** `return`: OpenRouter sends the browser back. `code`: it shows a code to paste. */
  mode: z.enum(['return', 'code']),
});
export type OpenRouterSignInStartResponse = z.infer<typeof OpenRouterSignInStartResponseSchema>;

export const OpenRouterSignInCompleteRequestSchema = z.object({
  signInId: z.string().max(200),
  code: z.string().min(1).max(4096),
  /** The `state` the browser came back with; required in `return` mode. */
  state: z.string().max(4096).optional(),
});
export type OpenRouterSignInCompleteRequest = z.infer<typeof OpenRouterSignInCompleteRequestSchema>;

/** A key made on OpenRouter's own page and pasted, instead of signing in. */
export const OpenRouterKeyRequestSchema = z.object({
  apiKey: z.string().trim().min(1).max(4096),
});
export type OpenRouterKeyRequest = z.infer<typeof OpenRouterKeyRequestSchema>;

export const OpenRouterStartRequestSchema = z.object({ start: OpenRouterStartSchema });
export type OpenRouterStartRequest = z.infer<typeof OpenRouterStartRequestSchema>;

/** A hosted speech or transcription model, for the choice in Settings → Audio. */
export const OpenRouterAudioModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  /** Voices a speech model offers; empty when it lists none. */
  voices: z.array(z.string()),
  recommended: z.boolean().optional(),
});
export type OpenRouterAudioModel = z.infer<typeof OpenRouterAudioModelSchema>;

export const OpenRouterAudioModelsResponseSchema = z.object({
  transcription: z.array(OpenRouterAudioModelSchema),
  speech: z.array(OpenRouterAudioModelSchema),
});
export type OpenRouterAudioModelsResponse = z.infer<typeof OpenRouterAudioModelsResponseSchema>;
