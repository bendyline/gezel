import { z } from 'zod';
import { AppChatProgressSchema } from './app-chat.js';
import { APP_TOOL_MAX_RESULT_CHARS, AppToolDefinitionSchema } from './app-tools.js';

/**
 * **App turns**: one chat turn the engine runs to completion while the app
 * that asked for it runs the tools.
 *
 * `POST /v1/turns` takes instructions, the conversation so far, the new
 * message and a tool roster. The engine runs every model round itself (the
 * model's profile, tool-call repair, history fitting and watchdogs are its
 * job) and streams events back. When the model calls a tool the engine emits
 * `tool.started` and waits for the app to post the result. Nothing about the
 * conversation is stored: `done` returns the entries to append to the
 * transcript, and the app sends them back as `messages` on its next turn.
 *
 * This is the same contract in the desktop daemon, in the inference host an
 * app embeds, and inside a phone app, so an app writes one integration.
 */

/** Bumped only for a change an existing client could misread. */
export const APP_TURN_PROTOCOL = 1;
/** Listed in `/api/health` `features` by a host that serves `/v1/turns`. */
export const APP_TURN_FEATURE = 'turns.v1';

export const APP_TURN_MAX_TOOLS = 32;
export const APP_TURN_MAX_MESSAGES = 512;
export const APP_TURN_MAX_INSTRUCTIONS_CHARS = 65_536;
export const APP_TURN_MAX_INPUT_CHARS = 262_144;
export const APP_TURN_MAX_CONTEXT_CHARS = 32_768;
/** Tool calls one turn may make before it is closed with `tool_limit`. */
export const APP_TURN_DEFAULT_TOOL_CALLS = 24;
export const APP_TURN_MAX_TOOL_CALLS = 96;
export const APP_TURN_MAX_CALLS_PER_MESSAGE = 32;
export const APP_TURN_MAX_ARGUMENT_CHARS = 1_048_576;
export const APP_TURN_MAX_END_TEXT_CHARS = 2_000;
export const APP_TURN_MAX_ERROR_CHARS = 4_096;

const callId = z.string().min(1).max(128);
const turnId = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

/**
 * Ties consecutive turns of one conversation to the same prompt cache. An
 * opaque token the app invents; the engine stores nothing under it.
 */
export const AppTurnConversationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

export const AppTurnToolCallSchema = z
  .object({
    id: callId,
    name: z.string().min(1).max(64),
    /** The arguments as the model wrote them: JSON text, kept verbatim. */
    arguments: z.string().max(APP_TURN_MAX_ARGUMENT_CHARS),
  })
  .strict();
export type AppTurnToolCall = z.infer<typeof AppTurnToolCallSchema>;

/**
 * One transcript entry. An app never builds the assistant and tool entries
 * itself: it keeps what `done.transcript.append` returned and sends it back
 * unchanged, which is what lets the engine reuse its prompt cache.
 */
export const AppTurnMessageSchema = z.discriminatedUnion('role', [
  z.object({ role: z.literal('user'), content: z.string() }).strict(),
  z
    .object({
      role: z.literal('assistant'),
      content: z.string(),
      toolCalls: z
        .array(AppTurnToolCallSchema)
        .min(1)
        .max(APP_TURN_MAX_CALLS_PER_MESSAGE)
        .optional(),
    })
    .strict(),
  z.object({ role: z.literal('tool'), toolCallId: callId, content: z.string() }).strict(),
]);
export type AppTurnMessage = z.infer<typeof AppTurnMessageSchema>;

/**
 * A tool offered for a turn: the app-tool definition an app already writes
 * for project chats, so one definition serves both.
 */
export const AppTurnToolSchema = AppToolDefinitionSchema.extend({
  /**
   * Kept when the roster has to shrink to fit a small context window. Mark
   * the few tools a turn cannot do without.
   */
  core: z.boolean().optional(),
}).strict();
export type AppTurnTool = z.infer<typeof AppTurnToolSchema>;

export const AppTurnLimitsSchema = z
  .object({
    maxToolCalls: z.number().int().min(0).max(APP_TURN_MAX_TOOL_CALLS).optional(),
    maxOutputTokens: z.number().int().positive().max(1_000_000).optional(),
  })
  .strict();
export type AppTurnLimits = z.infer<typeof AppTurnLimitsSchema>;

export const AppTurnRequestSchema = z
  .object({
    /** A model id from `/v1/models` whose `tool_loop.supported` is true. */
    model: z.string().min(1).max(512),
    /** The system prompt. Keep it identical across a conversation's turns. */
    instructions: z.string().max(APP_TURN_MAX_INSTRUCTIONS_CHARS),
    messages: z.array(AppTurnMessageSchema).max(APP_TURN_MAX_MESSAGES).default([]),
    input: z.string().min(1).max(APP_TURN_MAX_INPUT_CHARS),
    /**
     * Facts that change every turn (the date, what the person has open). It
     * travels with the message, not in the system prompt, so it never
     * invalidates the cached prefix.
     */
    context: z.string().max(APP_TURN_MAX_CONTEXT_CHARS).optional(),
    tools: z.array(AppTurnToolSchema).max(APP_TURN_MAX_TOOLS).default([]),
    limits: AppTurnLimitsSchema.optional(),
    temperature: z.number().min(0).max(2).optional(),
    /**
     * Makes sampling repeatable on an engine that honours it, as `seed` does
     * on `/v1/chat/completions`. For evaluations, which compare runs; an
     * engine without one ignores it.
     */
    seed: z.number().int().optional(),
    reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high']).optional(),
    conversationId: AppTurnConversationIdSchema.optional(),
    /**
     * `auto` adds one short line on when to call tools, worded for the
     * model's size. `none` leaves the instructions exactly as sent.
     */
    toolGuidance: z.enum(['auto', 'none']).optional(),
  })
  .strict();
export type AppTurnRequest = z.infer<typeof AppTurnRequestSchema>;
/** The request as an app writes it, before defaults are applied. */
export type AppTurnRequestInput = z.input<typeof AppTurnRequestSchema>;

/** How much of each tool's description the model was shown. */
export const AppTurnToolListingSchema = z.enum(['full', 'compact', 'core']);
export type AppTurnToolListing = z.infer<typeof AppTurnToolListingSchema>;

export const AppTurnFinishReasonSchema = z.enum([
  'stop',
  'length',
  'cancelled',
  /** The turn reached `limits.maxToolCalls`. */
  'tool_limit',
  /** A tool result asked for the turn to end. */
  'end_turn',
]);
export type AppTurnFinishReason = z.infer<typeof AppTurnFinishReasonSchema>;

export const AppTurnUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative().optional(),
  })
  .strict();
export type AppTurnUsage = z.infer<typeof AppTurnUsageSchema>;

/**
 * What to append to the conversation. It starts with the user entry exactly
 * as the engine sent it (the turn's `context` included), then every assistant
 * and tool entry the turn produced. `complete` is false when the turn stopped
 * part way: the entries are still true, and a tool may already have run.
 */
export const AppTurnTranscriptSchema = z
  .object({
    append: z.array(AppTurnMessageSchema).max(APP_TURN_MAX_MESSAGES),
    complete: z.boolean(),
  })
  .strict();
export type AppTurnTranscript = z.infer<typeof AppTurnTranscriptSchema>;

export const APP_TURN_ERROR_CODES = [
  /** This model's engine cannot run a tool loop for an app. */
  'tool_loop_not_supported',
  /** A tool is named like one of Gezel's own, which the loop treats specially. */
  'tool_name_reserved',
  /** The tool roster would not leave room for the conversation. */
  'tool_surface_too_large',
  'turn_not_found',
  /** Another turn is running for this conversation, or on this phone. */
  'turn_busy',
  'context_length_exceeded',
  'model_not_found',
  'invalid_request',
  'engine_failure',
] as const;
export type AppTurnErrorCode = (typeof APP_TURN_ERROR_CODES)[number];

/**
 * A turn's event stream. New `type` values and new fields may appear in any
 * release, so a client ignores what it does not know.
 */
export const AppTurnEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('turn.started'),
    turnId,
    protocol: z.number().int().positive(),
    model: z.string(),
    /** The window the model runs with on this machine, in tokens. */
    contextWindow: z.number().int().positive(),
    maxOutputTokens: z.number().int().positive().nullable(),
    toolListing: AppTurnToolListingSchema,
    /** How the sent `messages` were fitted to the window. */
    history: z.object({
      kept: z.number().int().nonnegative(),
      trimmed: z.number().int().nonnegative(),
      condensed: z.number().int().nonnegative(),
    }),
  }),
  z.object({ type: z.literal('progress'), progress: AppChatProgressSchema }),
  /** More of the reply. Tool calls a model writes into its text are left out. */
  z.object({ type: z.literal('delta'), content: z.string() }),
  /**
   * More of what a model thinks before it answers, for models that think. It
   * is neither reply nor transcript: an app may show it, and should not store
   * it as the answer.
   */
  z.object({ type: z.literal('reasoning'), content: z.string() }),
  z.object({ type: z.literal('notice'), code: z.string(), message: z.string() }),
  z.object({
    type: z.literal('tool.started'),
    callId,
    name: z.string(),
    arguments: z.record(z.string(), z.unknown()),
    /** 1 for the turn's first call. */
    ordinal: z.number().int().positive(),
    /** Room this result has in the context window; a larger one is cut. */
    budgetChars: z.number().int().positive(),
    timeoutMs: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('tool.finished'),
    callId,
    name: z.string(),
    isError: z.boolean(),
    durationMs: z.number().nonnegative(),
    resultChars: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  z.object({
    type: z.literal('context'),
    usedTokens: z.number().int().nonnegative(),
    window: z.number().int().positive(),
    /** Earlier tool results were shortened to make room during this turn. */
    condensed: z.boolean(),
  }),
  z.object({
    type: z.literal('done'),
    finishReason: AppTurnFinishReasonSchema,
    text: z.string(),
    usage: AppTurnUsageSchema.nullable(),
    transcript: AppTurnTranscriptSchema,
  }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
    transcript: AppTurnTranscriptSchema.optional(),
  }),
]);
export type AppTurnEvent = z.infer<typeof AppTurnEventSchema>;

/** `POST /v1/turns/:turnId/tool-results`: the app's answer to one `tool.started`. */
export const AppTurnToolResultSchema = z.discriminatedUnion('ok', [
  z
    .object({
      callId,
      ok: z.literal(true),
      content: z.string().max(APP_TOOL_MAX_RESULT_CHARS),
      /** The tool ran and failed; `content` says why, for the model to read. */
      isError: z.boolean().optional(),
      /** End the turn after this result, optionally with the reply to give. */
      endTurn: z
        .union([
          z.boolean(),
          z.object({ text: z.string().max(APP_TURN_MAX_END_TEXT_CHARS) }).strict(),
        ])
        .optional(),
    })
    .strict(),
  z
    .object({
      callId,
      ok: z.literal(false),
      error: z.string().min(1).max(APP_TURN_MAX_ERROR_CHARS),
    })
    .strict(),
]);
export type AppTurnToolResult = z.infer<typeof AppTurnToolResultSchema>;

/**
 * Whether, and how, a model can run app turns. A top-level field of a
 * `/v1/models` entry: older clients drop unknown keys inside `capabilities`.
 */
export const AppToolLoopSupportSchema = z.object({
  supported: z.boolean(),
  /**
   * `wire`: the transcript replays tool calls and results exactly. `text`:
   * the engine keeps only what was said, so a later turn cannot see earlier
   * tool results (Apple's on-device model).
   */
  transcript: z.enum(['wire', 'text']),
  max_tools: z.number().int().nonnegative(),
  /** Whether a tool round trip was measured on this machine for this model. */
  reliability: z.enum(['verified', 'failed', 'unverified']),
});
export type AppToolLoopSupport = z.infer<typeof AppToolLoopSupportSchema>;
