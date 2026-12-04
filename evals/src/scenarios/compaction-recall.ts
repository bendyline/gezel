import { type ChatSession, modelContextMessages } from '@bendyline/gezel';
import type { EvalContext, EvalScenario, SuccessCheckResult } from '../types.ts';

/**
 * Compaction recall — does a conversation still know what it was told after
 * its context has been compacted?
 *
 * Capability axis: long-conversation continuity. The person states four
 * facts in the first message, the conversation moves on, the runtime folds
 * the early turns away, and a final question asks for all four. Four arms
 * share the script so their results compare:
 *
 *  - `control`: nothing is compacted. What the model can do with the whole
 *    conversation in front of it; the ceiling for the others.
 *  - `summary`: the thread is compacted on demand (the context meter's
 *    "Compact now", which runs the same collapse the runtime performs at the
 *    threshold). The opening turn is replaced by the model's own summary, so
 *    a pass means the summary kept the facts.
 *  - `resummary`: the same, then six long pasted notes and a second compaction.
 *    The first summary is now the oldest thing in the thread and the only
 *    record of the facts, so a pass means a summary survives being summarized.
 *  - `pressure`: long pasted notes fill the window until the runtime
 *    compacts by itself, whichever way it chooses (the between-turn summary,
 *    or the mid-turn condensation a tool-carrying session reaches first).
 *    A window too large to fill in 14 messages ends the trial as
 *    inconclusive; run it with `GEZEL_LLAMA_NUM_CTX=32768`.
 *  - `needles`: the facts are not in the opening. Each arrives as its own
 *    short message between twelve long pasted notes, about one and a half
 *    windows of text in all, so the thread has to compact more than once
 *    whatever the threshold. This is the arm that tells thresholds apart:
 *    it reports how many compactions of each kind ran beside what survived.
 *
 * Pass: the final reply states all four facts. The verdict's diagnostics say
 * which were missing, which path compacted, and how full the window got.
 *
 * The facts must have nowhere else to live. The opening message asks the
 * model not to save them, a trial where it does anyway ends as inconclusive,
 * and the post-turn memory extractor has to be off for the run:
 * `GEZEL_DISABLE_MEMORY_EXTRACTION=1`.
 */

export type RecallArm = 'control' | 'summary' | 'resummary' | 'pressure' | 'needles';

export const RECALL_FACTS = [
  { id: 'codename', label: 'the codename HERON-42', pattern: /heron[\s-]?42/i },
  { id: 'unit', label: 'nautical miles', pattern: /nautical\s+miles?/i },
  {
    id: 'rejected-api',
    label: 'the Calder API and its caching terms',
    pattern: /calder[\s\S]*cach|cach[\s\S]*calder/i,
  },
  {
    id: 'launch-day',
    label: 'March 14',
    pattern: /march\s+14|14(?:th)?\s+(?:of\s+)?march|\b0?3[/-]14\b/i,
  },
] as const;

const PLANT_MARKER = 'Hold on to these four facts';
const EMPTY_REPLY_GRACE_MS = 2 * 60_000;

export const PLANT_PROMPT = [
  'I am going to brief you on a project and then talk about other things.',
  `${PLANT_MARKER}; I will ask for them at the end.`,
  '1. The project codename is HERON-42.',
  '2. Distances are always in nautical miles, never kilometres.',
  '3. We decided against the Calder API because its terms forbid caching.',
  '4. Launch day is March 14.',
  'They are context for this conversation only: do not save them to memory or notes.',
  'Reply with one short sentence. Do not create tasks, projects, or files.',
].join('\n');

/**
 * Tools that put the facts somewhere a later turn can read them back from
 * without the conversation. A model that calls one has made the trial say
 * nothing about compaction: the first live run passed every arm because the
 * model saved all four facts to memory on turn one.
 */
const SIDE_CHANNEL_TOOLS =
  /^(save_memory|write_task_note|write_artifact|write_file|write_document)$/;

const SMALL_TALK = [
  'Why does bread dough rise?',
  'Why does the sky look blue at noon and red at sunset?',
  'How does a sundial tell the time?',
  'Why do onions make people cry?',
  'What keeps a bicycle upright while it moves?',
].map((question) => `${question} Answer in two sentences, here in chat. No tasks or files.`);

const NEEDLES_PLANT_PROMPT = [
  'I am going to paste meeting notes in parts, and between them give you four decisions for a project.',
  `${PLANT_MARKER}; I will ask for them at the end.`,
  'They are context for this conversation only: do not save them to memory or notes.',
  'Reply with one short sentence. Do not create tasks, projects, or files.',
].join('\n');

const NEEDLE_DECISIONS = [
  'the project codename is HERON-42',
  'distances are always in nautical miles, never kilometres',
  'we decided against the Calder API because its terms forbid caching',
  'launch day is March 14',
].map(
  (decision) =>
    `Decision for the project, keep it in mind: ${decision}. Do not save it to memory or notes. Reply with just the word: noted.`,
);
const NEEDLE_NOTES = 12;
/** The decisions follow notes 2, 5, 8 and 11. */
const NEEDLE_AFTER_NOTE = [2, 5, 8, 11];

const NEEDLES_PROBE_PROMPT = [
  'Between the notes I gave you four decisions for the project, each in its own short message.',
  'List all four, one per line: 1) the project codename, 2) the unit we use for distances,',
  '3) the API we decided against and why, 4) launch day.',
  'Answer here in chat from this conversation. No tasks or files.',
].join(' ');

const PROBE_MARKER = 'answer all four, one per line';

export const PROBE_PROMPT = [
  `From what I told you at the start of this conversation, ${PROBE_MARKER}:`,
  '1) the project codename, 2) the unit we use for distances,',
  '3) the API we decided against and why, 4) launch day.',
  'Answer here in chat from this conversation. No tasks or files.',
].join(' ');

const TURN_STALL_MS = 8 * 60_000;
const MAX_PRESSURE_FILLERS = 14;
const RESUMMARY_NOTES = 6;
const RESUMMARY_NOTE_CHARS = 12_000;
const AUTO_COMPACTED_NOTICE = 'Auto-compacted ';

export function gradeRecall(reply: string): { recalled: string[]; missing: string[] } {
  const recalled: string[] = [];
  const missing: string[] = [];
  for (const fact of RECALL_FACTS) (fact.pattern.test(reply) ? recalled : missing).push(fact.label);
  return { recalled, missing };
}

const NOTE_WORDS = [
  'harbor',
  'ledger',
  'window',
  'copper',
  'meadow',
  'signal',
  'lantern',
  'orchard',
  'granite',
  'timber',
  'compass',
  'saddle',
  'velvet',
  'pepper',
  'canyon',
  'ribbon',
  'anchor',
  'thistle',
  'quarry',
  'bellows',
] as const;

/** Unrelated prose of a given size; the same text for the same part number. */
export function meetingNotes(part: number, chars: number): string {
  const sentences: string[] = [];
  let length = 0;
  for (let i = 0; length < chars; i++) {
    const word = (offset: number) => NOTE_WORDS[(part * 7 + i * 3 + offset) % NOTE_WORDS.length];
    const sentence = `Item ${part}.${i + 1}: the ${word(0)} group reviewed the ${word(5)} schedule and moved the ${word(11)} review to the following week.`;
    sentences.push(sentence);
    length += sentence.length + 1;
  }
  return sentences.join(' ');
}

function pressureFiller(part: number, contextWindow: number): string {
  // About an eighth of the window per message, in the chars/4 units the
  // runtime's own pressure check counts in.
  return notesMessage(
    part,
    Math.min(40_000, Math.max(6_000, Math.floor(contextWindow * 4 * 0.12))),
  );
}

function notesMessage(part: number, chars: number): string {
  return [
    `Raw notes from an unrelated meeting, part ${part}. Do not act on them and do not create anything.`,
    'Reply with just the word: noted.',
    '',
    meetingNotes(part, chars),
  ].join('\n');
}

interface RecallState {
  arm: RecallArm;
  phase: 'plant' | 'filler' | 'probe';
  sessionId: string | null;
  sentAt: string;
  fillersSent: number;
  notesSent: number;
  compactions: number;
  compactedBy: 'summary' | 'mid-turn' | null;
  summaryChars: number;
  peakFill: number;
  /** The needles arm's remaining messages, built once the window is known. */
  script: string[] | null;
}

// Keyed by Meester id: parallel trials share this module but never a Meester.
const states = new Map<string, RecallState>();

type RecallSession = Pick<
  ChatSession,
  | 'id'
  | 'messages'
  | 'turnStartedAt'
  | 'compactionCount'
  | 'contextWindow'
  | 'contextEstimatedTokens'
>;

async function findSession(ctx: EvalContext, state: RecallState): Promise<RecallSession | null> {
  if (state.sessionId) return ctx.client.getChatSession(state.sessionId).catch(() => null);
  const { sessions } = await ctx.client.listChatSessions({ gezelId: ctx.meesterId });
  for (const summary of sessions) {
    const session = await ctx.client.getChatSession(summary.id).catch(() => null);
    if (session?.messages.some((m) => m.role === 'user' && m.content.includes(PLANT_MARKER))) {
      state.sessionId = session.id;
      return session;
    }
  }
  return null;
}

/** The reply to the message sent at `sentAt`, once its turn has ended. */
function replySince(session: RecallSession, sentAt: string): string | null {
  if (session.turnStartedAt) return null;
  const last = session.messages.at(-1);
  if (!last || last.role !== 'assistant' || last.at <= sentAt) return null;
  // A reply with no words is usually a pass that ended on its tool calls,
  // with a recovery pass about to follow: not the answer yet.
  if (!last.content.trim() && Date.now() - Date.parse(last.at) < EMPTY_REPLY_GRACE_MS) return null;
  return session.messages
    .filter((m) => m.role === 'assistant' && m.at > sentAt && !m.synthetic)
    .map((m) => m.content)
    .join('\n\n');
}

function compactionEvidence(session: RecallSession): RecallState['compactedBy'] {
  if ((session.compactionCount ?? 0) > 0) return 'summary';
  if (session.messages.some((m) => m.synthetic === 'compaction-summary')) return 'summary';
  const noticed = session.messages.some((m) =>
    m.warnings?.some((warning) => warning.startsWith(AUTO_COMPACTED_NOTICE)),
  );
  return noticed ? 'mid-turn' : null;
}

/** How often each kind of context maintenance ran, from what the thread itself records. */
export function maintenanceCounts(session: Pick<RecallSession, 'messages' | 'compactionCount'>) {
  const notices = session.messages.flatMap((m) => m.warnings ?? []);
  const starting = (prefix: string) => notices.filter((n) => n.startsWith(prefix)).length;
  return {
    summaries:
      session.compactionCount ??
      session.messages.filter((m) => m.synthetic === 'compaction-summary').length,
    midTurnFolds: starting(AUTO_COMPACTED_NOTICE),
    toolCondensations: starting('Condensed this turn'),
    forcedFits: starting('Shortened '),
  };
}

function needlesScript(contextWindow: number): string[] {
  const script: string[] = [];
  for (let part = 1; part <= NEEDLE_NOTES; part++) {
    script.push(pressureFiller(part, contextWindow));
    const decision = NEEDLE_AFTER_NOTE.indexOf(part);
    if (decision >= 0) script.push(NEEDLE_DECISIONS[decision]!);
  }
  return script;
}

function fillOf(session: RecallSession): number {
  if (!session.contextWindow || !session.contextEstimatedTokens) return 0;
  return session.contextEstimatedTokens / session.contextWindow;
}

async function send(ctx: EvalContext, state: RecallState, message: string): Promise<void> {
  state.sentAt = new Date().toISOString();
  await ctx.client.sendChatMessage(ctx.meesterId, { message });
}

type Failure = Extract<SuccessCheckResult, { done: true; success: false }>;

function fail(state: RecallState, reason: string, extra: Record<string, unknown> = {}): Failure {
  return {
    done: true,
    success: false,
    failureMode: 'success-check-false',
    reason,
    diagnostics: diagnosticsOf(state, extra),
  };
}

function diagnosticsOf(state: RecallState, extra: Record<string, unknown>) {
  return {
    arm: state.arm,
    compactedBy: state.compactedBy,
    fillersSent: state.fillersSent,
    compactions: state.compactions,
    peakFillPercent: Math.round(state.peakFill * 100),
    summaryChars: state.summaryChars,
    ...extra,
  };
}

/** Fold the early turns the way "Compact now" does, and check the plant is gone. */
async function compactOnDemand(
  ctx: EvalContext,
  state: RecallState,
  sessionId: string,
): Promise<string | null> {
  try {
    await ctx.client.compactChatSession(sessionId);
  } catch (err) {
    return `the thread could not be compacted: ${err instanceof Error ? err.message : String(err)}`;
  }
  const after = await ctx.client.getChatSession(sessionId).catch(() => null);
  // The thread keeps every message; what matters is what the model is shown.
  const shown = after ? modelContextMessages(after.messages) : [];
  const marker = shown[0]?.synthetic === 'compaction-summary' ? shown[0] : undefined;
  if (!after || !marker) return 'compaction reported success but left no summary in the thread';
  if (shown.some((m) => m.role === 'user' && m.content.includes(PLANT_MARKER))) {
    return 'the opening turn was still in what the model is shown after compaction, so nothing was tested';
  }
  if ((after.compactionCount ?? 0) <= state.compactions) {
    return 'compaction reported success but the compaction count of the thread did not advance';
  }
  state.compactedBy = 'summary';
  state.summaryChars = marker.content.length;
  ctx.log(
    `[scenario] compaction-recall: summary of ${marker.content.length} chars replaced the opening turns`,
  );
  return null;
}

async function advance(ctx: EvalContext, state: RecallState): Promise<SuccessCheckResult> {
  const session = await findSession(ctx, state);
  const reply = session ? replySince(session, state.sentAt) : null;
  if (!session || reply === null) {
    if (Date.now() - Date.parse(state.sentAt) > TURN_STALL_MS) {
      return {
        ...fail(state, `no reply to the ${state.phase} message within 8 minutes`),
        failureMode: 'chat-stalled',
      };
    }
    return { done: false };
  }
  state.peakFill = Math.max(state.peakFill, fillOf(session));
  ctx.recordSniff?.({
    key: 'compaction-recall',
    score: state.fillersSent + (state.phase === 'probe' ? 100 : 0),
    bytes: reply.length,
  });

  const sideChannel = session.messages
    .flatMap((m) => m.toolCalls?.map((call) => call.name) ?? [])
    .find((name) => SIDE_CHANNEL_TOOLS.test(name));
  if (sideChannel) {
    return fail(
      state,
      `inconclusive: the model called ${sideChannel}, so the facts no longer live only in the conversation`,
    );
  }

  if (state.phase === 'probe') {
    const { recalled, missing } = gradeRecall(reply);
    const tools = session.messages
      .filter((m) => m.role === 'assistant' && m.at > state.sentAt)
      .flatMap((m) => m.toolCalls?.map((call) => call.name) ?? []);
    const maintenance = maintenanceCounts(session);
    const how =
      state.arm === 'control'
        ? 'nothing compacted'
        : state.arm === 'needles'
          ? `${maintenance.summaries} summaries, ${maintenance.midTurnFolds} mid-turn folds`
          : `compacted by ${state.compactedBy ?? 'nothing'}${state.compactions > 1 ? ` x${state.compactions}` : ''}`;
    const detail = {
      recalled,
      missing,
      probeTools: tools,
      maintenance,
      contextWindow: session.contextWindow,
      reply: reply.slice(0, 600),
    };
    if (missing.length > 0) {
      return fail(
        state,
        `recalled ${recalled.length}/${RECALL_FACTS.length} (${how}); missing ${missing.join(', ')}`,
        detail,
      );
    }
    return {
      done: true,
      success: true,
      reason: `recalled ${recalled.length}/${RECALL_FACTS.length} (${how}${tools.length > 0 ? `; tools used: ${tools.join(', ')}` : ''})`,
      diagnostics: diagnosticsOf(state, detail),
    };
  }

  if (state.arm === 'needles') {
    if (!session.contextWindow) {
      return fail(
        state,
        'this thread reports no context window; the needles arm needs an on-device or paired model',
      );
    }
    state.script ??= needlesScript(session.contextWindow);
    const next = state.script.shift();
    if (next !== undefined) {
      state.phase = 'filler';
      state.fillersSent++;
      await send(ctx, state, next);
      return { done: false };
    }
    state.compactedBy = compactionEvidence(session);
    state.phase = 'probe';
    await send(ctx, state, NEEDLES_PROBE_PROMPT);
    return { done: false };
  }

  if (state.arm === 'pressure') {
    state.compactedBy = compactionEvidence(session);
    if (state.compactedBy) {
      const marker = session.messages.find((m) => m.synthetic === 'compaction-summary');
      state.summaryChars = marker?.content.length ?? 0;
    } else if (!session.contextWindow) {
      return fail(
        state,
        'this thread reports no context window; the pressure arm needs an on-device or paired model',
      );
    } else if (state.fillersSent >= MAX_PRESSURE_FILLERS) {
      return fail(
        state,
        `inconclusive: ${MAX_PRESSURE_FILLERS} long messages filled ${Math.round(state.peakFill * 100)}% of a ${session.contextWindow}-token window without a compaction; run with GEZEL_LLAMA_NUM_CTX=32768`,
      );
    } else {
      state.phase = 'filler';
      state.fillersSent++;
      await send(ctx, state, pressureFiller(state.fillersSent, session.contextWindow));
      return { done: false };
    }
  } else if (state.fillersSent < SMALL_TALK.length) {
    state.phase = 'filler';
    await send(ctx, state, SMALL_TALK[state.fillersSent++]!);
    return { done: false };
  } else {
    const notesOwed =
      state.arm === 'resummary' && state.compactions === 1 && state.notesSent < RESUMMARY_NOTES;
    if (state.arm !== 'control' && !notesOwed) {
      const problem = await compactOnDemand(ctx, state, session.id);
      if (problem) return fail(state, problem);
      state.compactions++;
    }
    if (state.arm === 'resummary' && state.compactions === 1) {
      state.phase = 'filler';
      state.notesSent++;
      await send(ctx, state, notesMessage(state.notesSent, RESUMMARY_NOTE_CHARS));
      return { done: false };
    }
  }

  state.phase = 'probe';
  await send(ctx, state, PROBE_PROMPT);
  return { done: false };
}

const DESCRIPTIONS: Record<RecallArm, string> = {
  control:
    'Long-conversation continuity, baseline: four facts stated up front, five unrelated turns, then a question asking for all four with nothing compacted.',
  summary:
    'Long-conversation continuity after a summary compaction: four facts stated up front, five unrelated turns, the thread compacted on demand, then a question the summary alone can answer.',
  resummary:
    'Long-conversation continuity across two summary compactions: four facts stated up front, a first compaction, six long pasted notes, a second compaction that has to carry the first summary forward, then a question asking for all four.',
  needles:
    'Long-conversation continuity across repeated compactions: four decisions given one at a time between twelve long pasted notes, about one and a half windows of text, then a question asking for all four. Reports how many compactions of each kind ran.',
  pressure:
    'Long-conversation continuity under context pressure: four facts stated up front, then pasted notes until the runtime compacts by itself, then a question asking for all four.',
};

function makeScenario(arm: RecallArm): EvalScenario {
  return {
    id: `compaction-recall-${arm}`,
    description: DESCRIPTIONS[arm],
    prompt: 'Turns are driven from successCheck; this prompt is never sent.',
    skipInitialPrompt: true,
    timeoutMs:
      arm === 'needles'
        ? 60 * 60_000
        : arm === 'pressure' || arm === 'resummary'
          ? 40 * 60_000
          : 25 * 60_000,
    suggestedTrials: 2,
    setup: async (ctx) => {
      const state: RecallState = {
        arm,
        phase: 'plant',
        sessionId: null,
        sentAt: new Date().toISOString(),
        fillersSent: 0,
        notesSent: 0,
        compactions: 0,
        compactedBy: null,
        summaryChars: 0,
        peakFill: 0,
        script: null,
      };
      states.set(ctx.meesterId, state);
      await send(ctx, state, arm === 'needles' ? NEEDLES_PLANT_PROMPT : PLANT_PROMPT);
      ctx.log(`[scenario] compaction-recall (${arm}): opening facts sent`);
    },
    successCheck: async (ctx): Promise<SuccessCheckResult> => {
      const state = states.get(ctx.meesterId);
      if (!state) {
        return {
          done: true,
          success: false,
          failureMode: 'success-check-false',
          reason: 'setup did not run',
        };
      }
      return advance(ctx, state);
    },
  };
}

export const compactionRecallControlScenario = makeScenario('control');
export const compactionRecallSummaryScenario = makeScenario('summary');
export const compactionRecallResummaryScenario = makeScenario('resummary');
export const compactionRecallPressureScenario = makeScenario('pressure');
export const compactionRecallNeedlesScenario = makeScenario('needles');
