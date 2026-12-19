import { z } from 'zod';

/**
 * What the AI inside one app is doing now: the models it has in memory, how
 * many requests each works on, and the memory they take.
 *
 * `GET /v1/activity` on the inference host an app embeds. It covers that host
 * alone. Gezel's own daemon does not serve it, because one app has no business
 * knowing what another one runs.
 */

const count = z.number().int().nonnegative();
const bytes = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const AppAiActivityModelSchema = z.object({
  /** As in `/v1/models`, such as `llama-cpp:gemma4-e4b-q4`. */
  id: z.string().min(1).max(512),
  /** The catalog's name. Absent for a model the catalog does not have. */
  name: z.string().max(512).optional(),
  state: z.enum(['loading', 'working', 'idle']),
  /** Requests it answers now. */
  running: count,
  /** Requests that wait for their turn. */
  waiting: count,
  /** Requests it can answer at once. 0 while that is not known yet. */
  slots: count,
  /** What Gezel set aside for it: weights, context and working space. 0 while that is not known yet. */
  reservedBytes: bytes,
  /** When it leaves memory if nothing asks for it, in milliseconds since 1970. */
  unloadsAt: z.number().nonnegative().nullable(),
});
export type AppAiActivityModel = z.infer<typeof AppAiActivityModelSchema>;

export const AppAiActivityMemorySchema = z.object({
  /** `vram` is a graphics card's own memory. `unified` is shared by processor and graphics. */
  kind: z.enum(['vram', 'ram', 'unified']),
  /** Held by this app's models. */
  aiBytes: bytes,
  /** `aiBytes` is worked out from what was set aside, or from counters that overlap. */
  approximate: z.boolean(),
  /** Everything else in use, other Gezels included. Null where the system does not say. */
  otherBytes: bytes.nullable(),
  totalBytes: bytes,
});
export type AppAiActivityMemory = z.infer<typeof AppAiActivityMemorySchema>;

export const AppAiActivitySchema = z.object({
  /** Only models in memory, or on their way there. The busiest first. */
  models: z.array(AppAiActivityModelSchema).max(64),
  /**
   * Null where the system does not say. Without a model in memory, what others
   * use is measured once a minute.
   */
  memory: AppAiActivityMemorySchema.nullable(),
});
export type AppAiActivity = z.infer<typeof AppAiActivitySchema>;
