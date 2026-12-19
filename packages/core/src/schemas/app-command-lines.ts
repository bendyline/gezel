import { z } from 'zod';

/**
 * A command line of an AI company, such as Claude Code or Codex, that an app's
 * own Gezel host can ask for text (ADR 0047). The person installed it and is
 * signed in to it; Gezel keeps neither.
 */
export const AppCommandLineSchema = z.object({
  /** The first part of its models' ids, such as `codex-cli`. */
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  /** Who gets the questions that its models answer. */
  company: z.string().min(1).max(128),
  /**
   * `unsuitable`: it is here, but Gezel could not make it answer without its
   * own tools, or could not start it. `reason` says what to do.
   */
  state: z.enum(['ready', 'missing', 'signed-out', 'unsuitable']).catch('unsuitable'),
  reason: z.string().max(4096).optional(),
  version: z.string().max(128).optional(),
  models: z
    .array(
      z.object({
        /** Names the model to this command line, such as `sonnet`. */
        id: z.string().min(1).max(256),
        name: z.string().min(1).max(512),
        context_window: z.number().int().positive().optional(),
        /** It is in `/v1/models` already. */
        added: z.boolean(),
      }),
    )
    .max(200),
});
export type AppCommandLine = z.infer<typeof AppCommandLineSchema>;

export const AppCommandLineListSchema = z.object({
  command_lines: z.array(AppCommandLineSchema).max(32),
});

export const AppCommandLineAddRequestSchema = z
  .object({
    command_line: AppCommandLineSchema.shape.id,
    model: z.string().min(1).max(256),
  })
  .strict();

export const AppCommandLineAddedSchema = z.object({ model_id: z.string().min(1).max(512) });
