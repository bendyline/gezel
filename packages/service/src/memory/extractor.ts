/**
 * Async memory extraction. After each assistant turn completes, we send the
 * last few turns to the LLM to extract facts worth remembering. This is
 * fire-and-forget — it never blocks the chat.
 */

import { type ChatMessage, type ChatSession, createLogger } from '@bendyline/gezel';
import { EmbeddingsDisabledError } from '@bendyline/gezel-inference/internal/memory/embeddings';
import {
  type MemoryKind,
  type MemoryScope,
  USER_MEMORY_ID,
  isMemoryKind,
} from './daily-markdown.js';
import type { MemoryManager } from './manager.js';

const log = createLogger('memory');

/**
 * The prompt's opening sentence, kept separate so the same string can be used
 * to recognise a reply that is simply the prompt handed back.
 */
const EXTRACT_PROMPT_OPENER =
  'You are a memory extraction system. Look at the conversation below and extract anything worth remembering for future conversations.';

/**
 * Few-shot examples, held as data rather than buried in the prompt prose so
 * the identical list can reject them on the way back in.
 *
 * They are correctly-tagged memory lines, which is the point — and the trap.
 * A model that echoes its instructions instead of answering (a weak local
 * model, or any mock provider) hands these four back, they parse perfectly,
 * and gezel's own documentation examples land in the user's memory as things
 * their crew remembered. They then ride into later prompts as recalled
 * context, so a project that never mentioned sqlite-vec is told it chose it.
 * Wild-caught in unified search, where "Sessions are stored as JSON files
 * under the data directory." came back four times over for an unrelated query.
 */
const EXTRACT_EXAMPLES = [
  'PROJECT/FACT: Sessions are stored as JSON files under the data directory.',
  'PROJECT/DECISION: Chose sqlite-vec over Vectra for the memory index.',
  'USER/PREF: The user prefers terse replies without emojis.',
  'GEZEL/CORRECTION: The user wrote "recieve"; it is "receive".',
  'PROJECT/STATUS: The OpenAI API key is currently missing from config.',
] as const;

const EXTRACT_PROMPT = `${EXTRACT_PROMPT_OPENER}

Every line of your reply must start with a tag in the form SCOPE/KIND: followed by one concise sentence.

SCOPE is one of:
- PROJECT — specific to this project: its facts, decisions, current state.
- USER — about the person, true in any project: their name, circumstances, goals, preferences.
- GEZEL — how you do your own work well in any project: lessons, techniques.

KIND is one of:
- FACT — a durable fact (paths, names, architecture, who/what/where).
- DECISION — a choice that was made, and why.
- PREF — a preference or working style.
- STATUS — a temporary condition that is true right now.
- CORRECTION — something that was wrong, and what is right: the wrong form first, in quotes.
- EXAMPLE — an approach or answer the user confirmed worked.

Examples:
${EXTRACT_EXAMPLES.join('\n')}

Rules:
- Extract ONLY genuinely useful information; skip greetings, small talk, and trivial exchanges.
- Do NOT record task or project completion or progress (e.g. "the feature is done", "the project is complete") — the task system already tracks that. Use STATUS only for other temporary conditions.
- Only extract from the new messages; any earlier context shown is for reference.
- One memory per line, no bullets or numbering.
- If there's nothing worth remembering, respond with exactly: NONE

Conversation:
`;

export interface TaggedMemory {
  scope: MemoryScope;
  kind: MemoryKind;
  text: string;
}

const FULL_TAG_RE =
  /^(PROJECT|GEZEL|USER)\s*\/\s*(FACT|DECISION|PREF|STATUS|CORRECTION|EXAMPLE)\s*:\s*(.+)$/i;
const KIND_TAG_RE = /^(FACT|DECISION|PREF|STATUS|CORRECTION|EXAMPLE)\s*:\s*(.+)$/i;

/**
 * Where a line tagged with a kind alone belongs, by the rule the prompt
 * teaches: a preference is the person's, a correction or a worked example is
 * about doing the work, everything else is this project's.
 */
function scopeForKind(kind: string): MemoryScope {
  if (kind === 'pref') return 'user';
  if (kind === 'correction' || kind === 'example') return 'gezel';
  return 'project';
}

/**
 * Parse one extracted line into its routed scope + kind. Tolerant by
 * design — small local models routinely ignore the tag format, so:
 * leading bullets/numbering are stripped (despite the prompt forbidding
 * them), a kind-only tag routes by the same rule the prompt teaches
 * (PREF is the person's; a correction or example is the gezel's; everything
 * else → project), and a fully untagged sentence falls back to project/fact
 * rather than being dropped.
 */
export function parseExtractedLine(raw: string): TaggedMemory | null {
  const line = raw.replace(/^[-*\d.\s]+/, '').trim();
  if (!line || line === 'NONE') return null;

  const full = line.match(FULL_TAG_RE);
  if (full) {
    const kind = full[2]!.toLowerCase();
    return {
      scope: full[1]!.toLowerCase() as MemoryScope,
      kind: isMemoryKind(kind) ? kind : 'fact',
      text: full[3]!.trim(),
    };
  }

  const kindOnly = line.match(KIND_TAG_RE);
  if (kindOnly) {
    const kind = kindOnly[1]!.toLowerCase();
    return {
      scope: scopeForKind(kind),
      kind: isMemoryKind(kind) ? kind : 'fact',
      text: kindOnly[2]!.trim(),
    };
  }

  if (isFragment(line)) return null;
  return { scope: 'project', kind: 'fact', text: line };
}

/**
 * An untagged line is kept as a project fact only when it reads as a
 * statement. A model that answers in prose leaves labels and scraps between
 * its sentences, and each one was stored as something the crew remembered:
 * "Agent:", "Scope/kind", "Coin words" and "goodbye." all sat in one project's
 * memory. A line the model tagged is kept whatever its length.
 */
function isFragment(line: string): boolean {
  return line.split(/\s+/).filter(Boolean).length < 4 || /[:：]$/.test(line);
}

/** Normalized text of every few-shot example, for rejecting echoes of them. */
const EXAMPLE_TEXTS: ReadonlySet<string> = new Set(
  EXTRACT_EXAMPLES.map((line) => parseExtractedLine(line)?.text.trim().toLowerCase()).filter(
    (t): t is string => typeof t === 'string' && t.length > 0,
  ),
);

/**
 * True when the reply is the prompt coming back rather than an answer.
 *
 * The untagged-line fallback treats any prose as a project fact, so an echoed
 * prompt does not merely contribute its four examples — every heading and
 * rule ("Examples:", "Rules:", "SCOPE is one of:") is stored as something the
 * crew remembered. Recognising the echo wholesale is the only cheap way to
 * reject all of it, and no genuine memory quotes the extractor's own opener.
 */
function looksLikePromptEcho(reply: string): boolean {
  return reply.includes(EXTRACT_PROMPT_OPENER);
}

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

/** Messages before the cursor included as read-only context. */
const EXTRACT_CONTEXT_MESSAGES = 2;
/**
 * Char budget for the rendered transcript. Heavy providers accrue 10+
 * messages between extractions (more after a defer-cap burst); walk
 * newest-first so the tail survives truncation, like the summarizer's
 * renderTranscript. Context messages are the first to be dropped.
 */
const EXTRACT_CHAR_BUDGET = 16_000;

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
   * person memory existed.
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

/** The session fields that decide whether an extraction may write person memory. */
export type PersonMemorySession = Pick<
  ChatSession,
  'messages' | 'extractedUpTo' | 'taskRef' | 'visitorAccess' | 'source' | 'consultationMode'
>;

/**
 * Whether extracting this session's unextracted messages may write notes
 * about the person: only their own conversation with a gezel does. A task
 * step, a visitor, a consultation, or a conversation mirrored from another
 * app does not, and neither does a window holding any turn the person did
 * not start — another gezel's message, the runtime's own seed or replay.
 * Those transcripts carry what a gezel read at work (a web page, an email),
 * which must not become something every gezel is told about the person.
 */
export function mayWritePersonMemory(session: PersonMemorySession): boolean {
  if (session.taskRef || session.visitorAccess || session.source || session.consultationMode) {
    return false;
  }
  const { messages } = session;
  let start = Math.min(Math.max(0, session.extractedUpTo ?? 0), messages.length);
  // A reply just past the cursor answers the user message before it.
  while (start > 0 && messages[start]?.role !== 'user') start--;
  const turns = messages.slice(start).filter((m) => m.role === 'user');
  return turns.length > 0 && turns.every(isPersonMessage);
}

/**
 * `nudge` is deliberately not a machine marker: it is a message the person
 * typed while the previous turn was still running. The runtime's own
 * continuation nudges are re-prompts inside a turn and never persist.
 */
function isPersonMessage(message: ChatMessage): boolean {
  return !message.from && !message.hidden && message.origin !== 'system';
}

function renderMessages(messages: ChatMessage[], budget: number): string {
  const lines: string[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    const line = `${m.role === 'user' ? 'User' : 'Agent'}: ${m.content}`;
    if (chars + line.length > budget) {
      lines.unshift(`(… ${i + 1} earlier message(s) truncated for length …)`);
      break;
    }
    lines.unshift(line);
    chars += line.length + 2;
  }
  return lines.join('\n\n');
}

/** The one-shot was cancelled (service shutdown), not failed. */
export function isCancelledExtraction(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

/**
 * The prompt for the messages past the cursor, or null when there is nothing
 * new to read. The two messages before the cursor ride along as context.
 */
export function buildExtractionPrompt(
  messages: readonly ChatMessage[],
  extractedUpTo: number,
): string | null {
  const cursor = Math.min(Math.max(0, extractedUpTo), messages.length);
  // A compaction summary sits in the thread after the turns it stands for,
  // and those turns were already read here: reading the summary as a new
  // message would draw the same memories from them a second time. One that
  // opens the thread is from a build that replaced its turns, and is all
  // that is left of them.
  const ownWords = (message: ChatMessage, index: number) =>
    !(message.synthetic === 'compaction-summary' && index > 0);
  const fresh = messages.slice(cursor).filter((m, offset) => ownWords(m, cursor + offset));
  if (messages.length < 2 || fresh.length === 0) return null;
  const contextStart = Math.max(0, cursor - EXTRACT_CONTEXT_MESSAGES);
  const context = messages
    .slice(contextStart, cursor)
    .filter((m, offset) => ownWords(m, contextStart + offset));

  const freshText = renderMessages(fresh, EXTRACT_CHAR_BUDGET);
  const contextText =
    context.length > 0
      ? renderMessages(context, Math.max(0, EXTRACT_CHAR_BUDGET - freshText.length))
      : '';

  const conversationText = contextText
    ? `Earlier context (for reference only — do NOT extract memories from these messages):\n\n${contextText}\n\nNew messages:\n\n${freshText}`
    : `New messages:\n\n${freshText}`;
  return `${EXTRACT_PROMPT}${conversationText}`;
}

/**
 * The memories a model's reply holds, each routed to the scope it is saved
 * in. `echoed` is a reply that handed the prompt back instead of answering.
 */
export function parseExtractionReply(
  reply: string,
  opts: { personMemory?: boolean } = {},
): { memories: TaggedMemory[]; echoed: boolean } {
  const content = reply.trim();
  if (!content || content === 'NONE') return { memories: [], echoed: false };
  if (looksLikePromptEcho(content)) return { memories: [], echoed: true };
  const memories = content
    .split('\n')
    .map(parseExtractedLine)
    .filter((m): m is TaggedMemory => m !== null)
    // A partial echo still hands back the examples verbatim. They parse
    // cleanly, so nothing downstream would catch them.
    .filter((m) => !EXAMPLE_TEXTS.has(m.text.trim().toLowerCase()))
    .map((m) => (m.scope === 'user' && !opts.personMemory ? { ...m, scope: 'gezel' as const } : m));
  return { memories, echoed: false };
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
