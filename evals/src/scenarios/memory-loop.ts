import type { GezelClient } from '@bendyline/gezel-client/node';
import {
  HOUSE_STYLES,
  type HouseStyle,
  type RuleOutcome,
  gradeWork,
  rulesRecorded,
} from '../memory-bench/styles.ts';
import type { EvalContext, EvalScenario, SuccessCheckResult } from '../types.ts';

/**
 * Memory loop — does feedback given in one conversation change the work in
 * the next?
 *
 * The person teaches a gezel six house rules over three turns (code style
 * for a developer, prose style for a writer). The session is then read into
 * memory and the gezel's lessons are distilled, both through the routes a
 * person's app would call, running the product's own prompts on the model
 * under test. Then, in a different project, the person asks for a piece of
 * work without mentioning any rule, and a script checks which rules the work
 * follows.
 *
 * Each style has two arms sharing the request:
 *
 *  - `remembered`: taught, extracted, distilled, then asked.
 *  - `fresh`: only asked. The rules are arbitrary, so this is the share a
 *    model follows by chance, and the number the other arm is read against.
 *
 * The result says where the loop leaks: which rules were captured and in
 * which memory, which reached the lessons document, and which the work
 * followed. A rule saved only among the gezel's daily notes reaches a later
 * prompt through per-turn recall, which needs the request to resemble the
 * note; one in the person's notes or the lessons document is always shown.
 *
 * `memory-capture-natural` asks the first half of the question without help:
 * with the automatic post-turn extraction left on, do the taught rules reach
 * memory before a deadline, with nobody calling the extract route?
 */

export type LoopArm = 'remembered' | 'fresh';

const TURN_STALL_MS = 8 * 60_000;
/** Rules the remembered arm has to follow to pass: four of six. */
export const APPLIED_PASS_SHARE = 2 / 3;
/** How long the automatic extraction gets after the last reply. */
const NATURAL_WAIT_MS = 12 * 60_000;

const WRITE_TOOLS = /^(write_file|write_artifact|write_document|append_to_file)$/;
const PASTE_HERE =
  'Paste the complete result here in chat, as you would have written it to the file. Do not create or change any file.';

interface Turn {
  projectId: string;
  sentAt: string;
}

interface Consolidation {
  extraction: { outcome: string; saved: number; duplicates: number; lines: number; error?: string };
  lessons: { updated: boolean; reason?: string; chars: number };
  /** Rule id → the memories that record it. */
  captured: Record<string, Array<'user' | 'gezel' | 'project'>>;
  /** Rule ids the lessons document records. */
  inLessons: string[];
}

interface LoopTrial {
  style: HouseStyle;
  arm: LoopArm;
  gezelId: string;
  teachProjectId: string;
  applyProjectId: string;
  phase: 'teach' | 'apply' | 'natural-wait';
  /** Index into the script of the turn that was sent last. */
  turn: number;
  script: readonly string[];
  current: Turn;
  consolidated?: Consolidation;
  askedToPaste?: boolean;
  /** `memory-capture-natural`: when the last reply landed, and the thread's length then. */
  settledAt?: number;
  settledMessages?: number;
}

const trials = new Map<string, LoopTrial>();

async function send(client: GezelClient, trial: LoopTrial, projectId: string, message: string) {
  trial.current = { projectId, sentAt: new Date().toISOString() };
  await client.sendChatMessage(trial.gezelId, { projectId, message });
}

/** The reply to the current turn, with the tools that turn called, once it has one. */
async function replyTo(
  client: GezelClient,
  trial: LoopTrial,
): Promise<{ text: string; tools: string[]; sessionId: string; messages: number } | null> {
  const { sessions } = await client.listChatSessions({
    gezelId: trial.gezelId,
    projectId: trial.current.projectId,
  });
  for (const summary of sessions) {
    if (summary.lastActivityAt <= trial.current.sentAt) continue;
    const session = await client.getChatSession(summary.id).catch(() => null);
    if (!session) continue;
    const since = session.messages.filter(
      (m) => m.role === 'assistant' && m.at > trial.current.sentAt,
    );
    const last = since.at(-1);
    if (!last || last.content.trim().length === 0) continue;
    return {
      text: last.content,
      tools: since.flatMap((m) => m.toolCalls?.map((call) => call.name) ?? []),
      sessionId: session.id,
      messages: session.messages.length,
    };
  }
  return null;
}

async function memoryText(
  client: GezelClient,
  scope: 'user' | 'gezel' | 'project',
  id: string,
): Promise<string> {
  const { days } = await client.listMemoryDays(scope, id).catch(() => ({ days: [] as string[] }));
  const parts: string[] = [];
  for (const day of days) {
    parts.push((await client.readMemoryDay(scope, id, day).catch(() => ({ content: '' }))).content);
  }
  return parts.join('\n');
}

/** Which memories record each rule, and which rules the lessons document carries. */
async function whereRulesAre(
  client: GezelClient,
  trial: LoopTrial,
): Promise<Pick<Consolidation, 'captured' | 'inLessons'> & { lessonsChars: number }> {
  const scopes = [
    ['user', 'user'],
    ['gezel', trial.gezelId],
    ['project', trial.teachProjectId],
  ] as const;
  const captured: Consolidation['captured'] = {};
  for (const [scope, id] of scopes) {
    for (const ruleId of rulesRecorded(trial.style, await memoryText(client, scope, id))) {
      captured[ruleId] = [...(captured[ruleId] ?? []), scope];
    }
  }
  const lessons = (await client.readMemoryLessons(trial.gezelId).catch(() => ({ content: '' })))
    .content;
  return {
    captured,
    inLessons: rulesRecorded(trial.style, lessons),
    lessonsChars: lessons.length,
  };
}

async function consolidate(ctx: EvalContext, trial: LoopTrial, sessionId: string): Promise<void> {
  const { client, log } = ctx;
  const extraction = await client.extractSessionMemories(sessionId).catch((err: unknown) => ({
    outcome: 'failed' as const,
    memories: [],
    saved: 0,
    duplicates: 0,
    error: err instanceof Error ? err.message : String(err),
  }));
  log(
    `[memory-loop] extraction ${extraction.outcome}: ${extraction.saved} saved, ${extraction.duplicates} already known`,
  );
  const distilled = await client
    .distillMemoryLessons({ gezelId: trial.gezelId })
    .catch(() => ({ updated: false, content: '', reason: 'failed' as const }));
  log(
    `[memory-loop] lessons ${distilled.updated ? 'written' : `not written (${distilled.reason ?? 'unknown'})`}`,
  );
  const where = await whereRulesAre(client, trial);
  trial.consolidated = {
    extraction: {
      outcome: extraction.outcome,
      saved: extraction.saved,
      duplicates: extraction.duplicates,
      lines: extraction.memories.length,
      ...(extraction.error ? { error: extraction.error } : {}),
    },
    lessons: {
      updated: distilled.updated,
      ...(distilled.reason ? { reason: distilled.reason } : {}),
      chars: where.lessonsChars,
    },
    captured: where.captured,
    inLessons: where.inLessons,
  };
}

export interface LoopRuleResult extends RuleOutcome {
  capturedIn: string[];
  inLessons: boolean;
  /** In the person's notes or the lessons document: shown to every later session. */
  alwaysShown: boolean;
}

export function loopRuleResults(
  outcomes: readonly RuleOutcome[],
  consolidated: Pick<Consolidation, 'captured' | 'inLessons'> | undefined,
): LoopRuleResult[] {
  return outcomes.map((rule) => {
    const capturedIn = consolidated?.captured[rule.id] ?? [];
    const inLessons = consolidated?.inLessons.includes(rule.id) ?? false;
    return {
      ...rule,
      capturedIn,
      inLessons,
      alwaysShown: inLessons || capturedIn.includes('user'),
    };
  });
}

/** One line for the trial result: how far each stage carried the rules. */
export function loopHeadline(arm: LoopArm, rules: readonly LoopRuleResult[]): string {
  const followed = rules.filter((rule) => rule.followed).length;
  if (arm === 'fresh') return `fresh: followed ${followed}/${rules.length} with nothing taught`;
  const captured = rules.filter((rule) => rule.capturedIn.length > 0).length;
  const shown = rules.filter((rule) => rule.alwaysShown).length;
  const missed = rules
    .filter((rule) => !rule.followed)
    .map(
      (rule) =>
        `${rule.id} (${rule.capturedIn.length === 0 ? 'never captured' : rule.alwaysShown ? 'shown, not followed' : 'recall only'})`,
    );
  return [
    `captured ${captured}/${rules.length}`,
    `always shown ${shown}/${rules.length}`,
    `followed ${followed}/${rules.length}`,
    ...(missed.length > 0 ? [`not followed: ${missed.join(', ')}`] : []),
  ].join('; ');
}

function renderLoopMarkdown(
  trial: LoopTrial,
  rules: readonly LoopRuleResult[],
  reply: string,
): string {
  const lines = [
    `# Memory loop: ${trial.style.id} (${trial.arm})`,
    '',
    loopHeadline(trial.arm, rules),
    '',
  ];
  if (trial.consolidated) {
    const { extraction, lessons } = trial.consolidated;
    lines.push(
      `- Extraction: ${extraction.outcome}, ${extraction.lines} line(s), ${extraction.saved} saved${extraction.error ? ` (${extraction.error})` : ''}`,
      `- Lessons: ${lessons.updated ? `written, ${lessons.chars} characters` : `not written (${lessons.reason ?? 'unknown'})`}`,
      '',
    );
  }
  lines.push('| Rule | Captured in | In lessons | Followed |', '|---|---|---|---|');
  for (const rule of rules) {
    lines.push(
      `| ${rule.label} | ${rule.capturedIn.join(', ') || '—'} | ${rule.inLessons ? 'yes' : 'no'} | ${rule.followed ? 'yes' : 'no'} |`,
    );
  }
  lines.push('', '## The work', '', reply, '');
  return lines.join('\n');
}

async function setupLoop(ctx: EvalContext, style: HouseStyle, arm: LoopArm, natural: boolean) {
  const { client, log } = ctx;
  trials.delete(ctx.meesterId);
  const gezel = await client.createGezel(style.gezel);
  const teachProject = await client.createProject({ name: 'House rules' });
  const applyProject = await client.createProject({ name: 'Next job' });
  await client.addGezelToProject(teachProject.id, gezel.id);
  await client.addGezelToProject(applyProject.id, gezel.id);
  const script =
    arm === 'fresh' ? [style.apply] : natural ? [...style.teach, ...style.filler] : style.teach;
  const trial: LoopTrial = {
    style,
    arm,
    gezelId: gezel.id,
    teachProjectId: teachProject.id,
    applyProjectId: applyProject.id,
    phase: arm === 'fresh' ? 'apply' : 'teach',
    turn: 0,
    script,
    current: { projectId: '', sentAt: '' },
  };
  trials.set(ctx.meesterId, trial);
  await send(client, trial, arm === 'fresh' ? applyProject.id : teachProject.id, script[0]!);
  log(`[memory-loop] ${style.id}/${arm}: first turn sent to ${style.gezel.name} (${gezel.id})`);
}

const failed = (reason: string, diagnostics?: Record<string, unknown>): SuccessCheckResult => ({
  done: true,
  success: false,
  failureMode: 'success-check-false',
  reason,
  ...(diagnostics ? { diagnostics } : {}),
});

async function finishApply(
  ctx: EvalContext,
  trial: LoopTrial,
  reply: string,
): Promise<SuccessCheckResult> {
  const rules = loopRuleResults(gradeWork(trial.style, reply), trial.consolidated);
  const followed = rules.filter((rule) => rule.followed).length;
  await ctx.client.writeProjectArtifact(
    trial.applyProjectId,
    'memory-loop/result.json',
    JSON.stringify(
      { style: trial.style.id, arm: trial.arm, consolidated: trial.consolidated, rules, reply },
      null,
      2,
    ),
  );
  await ctx.client.writeProjectArtifact(
    trial.applyProjectId,
    'memory-loop/report.md',
    renderLoopMarkdown(trial, rules, reply),
  );
  const reason = loopHeadline(trial.arm, rules);
  const diagnostics = { rules, consolidated: trial.consolidated };
  // The fresh arm is the baseline, not a test: it passes when it answered.
  if (trial.arm === 'fresh') return { done: true, success: true, reason, diagnostics };
  const needed = Math.ceil(rules.length * APPLIED_PASS_SHARE);
  return followed >= needed
    ? { done: true, success: true, reason, diagnostics }
    : failed(`${reason} (needs ${needed})`, diagnostics);
}

async function checkLoop(ctx: EvalContext): Promise<SuccessCheckResult> {
  const trial = trials.get(ctx.meesterId);
  if (!trial) return failed('setup did not run');
  const { client, log } = ctx;
  const reply = await replyTo(client, trial);
  if (!reply) {
    return Date.now() - Date.parse(trial.current.sentAt) > TURN_STALL_MS
      ? failed(`turn ${trial.turn + 1} of the ${trial.phase} phase got no reply`)
      : { done: false };
  }

  if (trial.phase === 'teach') {
    trial.turn++;
    ctx.recordSniff?.({ key: `memory-loop-${trial.style.id}`, score: trial.turn, bytes: 0 });
    if (trial.turn < trial.script.length) {
      await send(client, trial, trial.teachProjectId, trial.script[trial.turn]!);
      log(`[memory-loop] teach turn ${trial.turn + 1} sent`);
      return { done: false };
    }
    await consolidate(ctx, trial, reply.sessionId);
    trial.phase = 'apply';
    await send(client, trial, trial.applyProjectId, trial.style.apply);
    log('[memory-loop] request sent in the next project');
    return { done: false };
  }

  // The work has to be in the reply to be graded. A gezel that saved it to a
  // file instead is asked once to paste it.
  const wroteFile = reply.tools.some((name) => WRITE_TOOLS.test(name));
  const noCode = trial.style.id === 'coding' && !reply.text.includes('```');
  if ((wroteFile || noCode) && !trial.askedToPaste) {
    trial.askedToPaste = true;
    await send(client, trial, trial.applyProjectId, PASTE_HERE);
    log('[memory-loop] the work was not in the reply; asked for it once');
    return { done: false };
  }
  return finishApply(ctx, trial, reply.text);
}

function loopScenario(style: HouseStyle, arm: LoopArm): EvalScenario {
  return {
    id: `memory-loop-${style.id}${arm === 'fresh' ? '-fresh' : ''}`,
    description:
      arm === 'remembered'
        ? `Six ${style.id} house rules taught in one conversation, read into memory and distilled into lessons by the product's own passes, then a request in another project that names none of them. A script checks which rules the work follows. Read it against memory-loop-${style.id}-fresh.`
        : `The same ${style.id} request with nothing taught: the share of the six house rules a model follows by chance, and the baseline for memory-loop-${style.id}.`,
    prompt: 'Turns are driven from successCheck; this prompt is never sent.',
    skipInitialPrompt: true,
    // A rule kept only in the gezel's daily notes reaches the next project
    // through per-turn recall, which trials leave off unless asked.
    retrieval: {
      mode: 'balanced',
      references: false,
      embeddings: process.env.GEZEL_MEMORY_EVAL_EMBEDDINGS === '1',
    },
    timeoutMs: 45 * 60_000,
    progressTimeoutMs: 15 * 60_000,
    setup: (ctx) => setupLoop(ctx, style, arm, false),
    successCheck: checkLoop,
  };
}

async function checkNatural(ctx: EvalContext): Promise<SuccessCheckResult> {
  const trial = trials.get(ctx.meesterId);
  if (!trial) return failed('setup did not run');
  const { client, log } = ctx;

  if (trial.phase === 'teach') {
    const reply = await replyTo(client, trial);
    if (!reply) {
      return Date.now() - Date.parse(trial.current.sentAt) > TURN_STALL_MS
        ? failed(`turn ${trial.turn + 1} got no reply`)
        : { done: false };
    }
    trial.turn++;
    ctx.recordSniff?.({ key: 'memory-capture-natural', score: trial.turn, bytes: 0 });
    if (trial.turn < trial.script.length) {
      await send(client, trial, trial.teachProjectId, trial.script[trial.turn]!);
      return { done: false };
    }
    trial.phase = 'natural-wait';
    trial.settledAt = Date.now();
    trial.settledMessages = reply.messages;
    log(`[memory-loop] ${reply.messages} messages sent; waiting for the automatic extraction`);
    return { done: false };
  }

  const { sessions } = await client.listChatSessions({
    gezelId: trial.gezelId,
    projectId: trial.teachProjectId,
  });
  const session = sessions[0] ? await client.getChatSession(sessions[0].id) : null;
  const cursor = session?.extractedUpTo ?? 0;
  const waited = Date.now() - (trial.settledAt ?? Date.now());
  const read = cursor >= (trial.settledMessages ?? Number.POSITIVE_INFINITY);
  if (!read && waited < NATURAL_WAIT_MS) return { done: false };

  const where = await whereRulesAre(client, trial);
  const rules = trial.style.rules.map((rule) => ({
    id: rule.id,
    label: rule.label,
    capturedIn: where.captured[rule.id] ?? [],
  }));
  const captured = rules.filter((rule) => rule.capturedIn.length > 0).length;
  const diagnostics = {
    rules,
    cursor,
    messages: trial.settledMessages,
    secondsWaited: Math.round(waited / 1000),
  };
  await client.writeProjectArtifact(
    trial.teachProjectId,
    'memory-loop/natural-capture.json',
    JSON.stringify(diagnostics, null, 2),
  );
  if (!read) {
    return failed(
      `no extraction finished within ${NATURAL_WAIT_MS / 60_000} minutes of the last reply: ${cursor} of ${trial.settledMessages} messages read, ${captured}/${rules.length} rules in memory`,
      diagnostics,
    );
  }
  const needed = Math.ceil(rules.length * APPLIED_PASS_SHARE);
  const reason = `the automatic extraction read ${cursor} messages ${Math.round(waited / 1000)}s after the last reply and captured ${captured}/${rules.length} rules`;
  return captured >= needed
    ? { done: true, success: true, reason, diagnostics }
    : failed(`${reason} (needs ${needed})`, diagnostics);
}

export const memoryCaptureNaturalScenario: EvalScenario = {
  id: 'memory-capture-natural',
  description:
    'Five turns of coding feedback with the automatic post-turn memory extraction left on and nobody calling the extract route. Passes when the extraction finishes by itself within twelve minutes of the last reply and four of the six taught rules are in memory. On a local engine this exercises the cadence gate, the debounce, the quiet window and the one-shot budget together.',
  prompt: 'Turns are driven from successCheck; this prompt is never sent.',
  skipInitialPrompt: true,
  memoryExtraction: true,
  timeoutMs: 45 * 60_000,
  progressTimeoutMs: 20 * 60_000,
  setup: (ctx) => setupLoop(ctx, HOUSE_STYLES.coding, 'remembered', true),
  successCheck: checkNatural,
};

export const memoryLoopScenarios: EvalScenario[] = [
  loopScenario(HOUSE_STYLES.coding, 'fresh'),
  loopScenario(HOUSE_STYLES.coding, 'remembered'),
  loopScenario(HOUSE_STYLES.writing, 'fresh'),
  loopScenario(HOUSE_STYLES.writing, 'remembered'),
];
