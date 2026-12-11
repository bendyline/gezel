/**
 * Async memory extraction. After a turn completes, the messages past the
 * session's cursor go to a one-shot that lists what is worth remembering.
 * The prompt and the parser are core's (`memory-extraction.ts`), shared with
 * the phone; this module saves what comes back and says how it went.
 */

import {
  type ChatMessage,
  type TaggedMemory,
  buildExtractionPrompt,
  createLogger,
  parseExtractionReply,
  pastedOnlyWords,
  personSpokeIn,
  unreadMessages,
} from '@bendyline/gezel';
import { EmbeddingsDisabledError } from '@bendyline/gezel-inference/internal/memory/embeddings';
import { USER_MEMORY_ID } from './daily-markdown.js';
import type { MemoryManager } from './manager.js';

export {
  buildExtractionPrompt,
  mayWritePersonMemory,
  parseExtractedLine,
  parseExtractionReply,
  type PersonMemorySession,
  type TaggedMemory,
} from '@bendyline/gezel';

const log = createLogger('memory');

/**
 * Run a self-contained one-shot completion on the same provider as the
 * chat session. Must NOT share state with the live chat session — the
 * extraction prompt + reply would otherwise pollute the conversation
 * history (Ollama's `messages` array is the worst case: every turn
 * accumulates an `EXTRACT_PROMPT` user message + a `NONE` assistant
 * reply, which silently context-poisons the model and eventually
 * makes it mimic the "NONE" pattern as its own chat replies).
 *
 * `ChatManager.oneShotCompletion` satisfies this contract — it
 * creates a throwaway session with a minimal system prompt and
 * disconnects after.
 */
export type OneShotRunner = (prompt: string, timeoutMs: number) => Promise<string>;

export interface ExtractMemoriesArgs {
  /** Full transcript snapshot. */
  messages: ChatMessage[];
  /**
   * Extraction cursor — messages before this index were already
   * extracted in an earlier pass and are only eligible as read-only
   * context. Pass 0 when unset.
   */
  extractedUpTo: number;
  oneShot: OneShotRunner;
  memory: MemoryManager;
  gezelId: string;
  projectId: string;
  /**
   * Whether lines about the person may land in their own memory. Every gezel
   * reads that memory in every project, cloud providers included, so only the
   * person's own conversation may write it ({@link mayWritePersonMemory}).
   * Otherwise those lines go to this gezel's memory, as they did before
   * person memory existed. See core's `mayWritePersonMemory`.
   */
  personMemory?: boolean;
  /** The conversation read data kept on models on this computer: its memory tag. */
  kept?: string;
  /**
   * Budget for the one-shot, queue wait included. The default suits a cloud
   * API; an engine that holds housekeeping behind a quiet window needs the
   * window plus the run (see `ChatManager.extractionTimeoutMs`).
   */
  timeoutMs?: number;
  /** Parse and route the model's lines but save none of them. */
  dryRun?: boolean;
  /**
   * Drop status lines: the conversation is being read long after it happened,
   * and a "true right now" note would be dated today.
   */
  dropStatus?: boolean;
  debug?: { isEnabled(): boolean };
}

/** The one-shot budget when the caller names none: a cloud API answers in about a second. */
export const EXTRACT_DEFAULT_TIMEOUT_MS = 30_000;

export interface ExtractionResult {
  /**
   * `extracted`: the model answered and its lines were saved or recognised as
   * already known. `nothing`: no message past the cursor, or nothing in them
   * worth keeping. `failed`: the one-shot or a save threw, so the messages
   * were NOT read — the caller must leave its cursor where it was, or they
   * are never read again.
   */
  outcome: 'extracted' | 'nothing' | 'failed';
  /** Every line the reply yielded, routed to the scope it was (or would be) saved in. */
  memories: TaggedMemory[];
  saved: number;
  duplicates: number;
  /** Why a `failed` extraction failed. */
  error?: string;
}

const NOTHING_EXTRACTED: ExtractionResult = {
  outcome: 'nothing',
  memories: [],
  saved: 0,
  duplicates: 0,
};

/** The one-shot was cancelled (service shutdown), not failed. */
export function isCancelledExtraction(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/**
 * Extract and save memories from the messages past the cursor, and say how it
 * went. A failure is logged and reported as `failed`, never thrown, so the
 * caller can keep its cursor and read the same messages again later. A
 * cancellation rethrows, for the same reason.
 */
export async function extractMemories(args: ExtractMemoriesArgs): Promise<ExtractionResult> {
  const { messages, oneShot, memory, gezelId, projectId, debug } = args;

  const prompt = buildExtractionPrompt(messages, args.extractedUpTo);
  if (!prompt) return NOTHING_EXTRACTED;

  try {
    const reply = await oneShot(prompt, args.timeoutMs ?? EXTRACT_DEFAULT_TIMEOUT_MS);
    const { memories, echoed } = parseExtractionReply(reply, {
      ...(args.personMemory ? { personMemory: true } : {}),
      ...(args.dropStatus ? { dropStatus: true } : {}),
      personSpoke: personSpokeIn(messages, args.extractedUpTo),
      pastedOnly: pastedOnlyWords(unreadMessages(messages, args.extractedUpTo)),
    });
    if (echoed) {
      // Read, and unusable: the same model would echo the same messages again.
      log.warn('[memory] extraction reply echoed the prompt; storing nothing for this turn');
      return NOTHING_EXTRACTED;
    }
    if (memories.length === 0) return NOTHING_EXTRACTED;

    let saved = 0;
    let duplicates = 0;
    if (!args.dryRun) {
      for (const m of memories) {
        // Route by classification: the person's lines to their own memory,
        // craft lessons to the gezel's, project lines to the shared project's.
        const targetId =
          m.scope === 'gezel' ? gezelId : m.scope === 'user' ? USER_MEMORY_ID : projectId;
        const outcome = await memory.save(m.scope, targetId, m.text, m.kind, {
          project: projectId,
          gezel: gezelId,
          ...(args.kept ? { kept: args.kept } : {}),
        });
        if (outcome?.status === 'duplicate') duplicates++;
        else saved++;
      }
      log.info(`[memory] extracted ${saved} memories (${duplicates} duplicate(s) skipped)`);
    }
    if (debug?.isEnabled()) {
      for (const m of memories) {
        const preview = m.text.length > 160 ? `${m.text.slice(0, 160)}…` : m.text;
        log.info(`[memory] · [${m.scope}/${m.kind}] ${preview}`);
      }
    }
    return { outcome: 'extracted', memories, saved, duplicates };
  } catch (err) {
    // Every one-shot `gezel run` stops its in-process service right after the
    // reply, mid-extraction; that printed this warning on each run.
    if (isCancelledExtraction(err)) throw err;
    // Once the embedding pipeline is known-broken on this platform, stay
    // silent — `getPipeline()` already printed the fix command on first
    // failure, and we don't want one stack-trace per chat turn. Reading the
    // same messages again would meet the same embedder.
    if (err instanceof EmbeddingsDisabledError) return NOTHING_EXTRACTED;
    const error = err instanceof Error ? err.message : String(err);
    log.warn('[memory] extraction failed:', error);
    return { outcome: 'failed', memories: [], saved: 0, duplicates: 0, error };
  }
}
