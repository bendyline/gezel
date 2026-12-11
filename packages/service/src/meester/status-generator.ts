import { createHash } from 'node:crypto';
import {
  type GezelConfig,
  MEESTER_STATUS_HEADLINE_MAX,
  type MeesterStatusAction,
  type MeesterStatusCta,
  type MeesterStatusModelOutput,
  MeesterStatusModelOutputSchema,
  type MeesterStatusReport,
  type MeesterStatusState,
  createLogger,
  isEngagementAllowed,
  isProactiveAllowed,
  isSchedulingAllowed,
} from '@bendyline/gezel';
import type { ChatEventBus } from '../chat/events.js';
import type { ActivityTracker } from '../fs/activity-tracker.js';
import type { Store } from '../fs/store.js';
import type { HistoryManager } from '../history/manager.js';
import type { TaskManager } from '../tasks/manager.js';
import {
  PERSON_FACING_IDS_RULE,
  type ProjectContext,
  collectProjectContexts,
  hashProjectContexts,
  renderProjectContextSections,
} from './collect.js';

/**
 * The meester's occasional status report — the dynamic Home greeting.
 * When the install is idle and projects have meaningfully changed, the
 * meester (running on whatever model its frontmatter/config resolves
 * to) surveys every ambient-work project and writes:
 *
 *   - a <120-char headline with a call-to-action, replacing the static
 *     "Good morning." in the greeting band
 *   - a short markdown dashboard report, rendered with squisq
 *   - up to three follow-up actions, materialized as draft tasks for
 *     the project voormans (inert until the user activates them)
 *
 * Same lifecycle discipline as ProjectDigestGenerator: unref'd sweep,
 * gated by config + engagement + idle, idempotent via an input hash —
 * an unchanged workshop never burns a second LLM call. On top of that:
 * a per-local-day run budget (default 4) with a 2h minimum gap, so the
 * runs spread across the day instead of burning in one idle window.
 * Manual runs (`POST /api/meester-status/run`) bypass the idle, budget,
 * and change gates — the user asked.
 */

const log = createLogger('meester-status');

const STARTUP_DELAY_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 30 * 60_000;
export const DEFAULT_MAX_RUNS_PER_DAY = 4;
const DEFAULT_CHANGE_WINDOW_HOURS = 24;
const MIN_RUN_GAP_MS = 2 * 60 * 60_000;
const OS_IDLE_THRESHOLD_S = 300;
const ONE_SHOT_TIMEOUT_MS = 180_000;
/** After a question is answered or a task moves, look again this much later. */
const SETTLE_SWEEP_DELAY_MS = 90_000;
const PROMPT_INPUT_CAP = 12_000;
const MAX_ACTIONS_PER_RUN = 3;
const MAX_ACTION_KEYS = 50;

export type StatusOneShot = (
  prompt: string,
  timeoutMs: number,
  opts: {
    gezelId: string;
    jobLabel: string;
    modelNeed?: 'light';
    tuning?: { reasoning?: { enableThinking?: boolean } };
  },
) => Promise<string>;

export interface MeesterStatusGeneratorOptions {
  store: Store;
  history: HistoryManager;
  tasks: TaskManager;
  activity: ActivityTracker;
  oneShot: StatusOneShot;
  /** Night shift counts both as "scheduled work allowed" and as idle. */
  isNightShiftActive?: () => boolean;
  isChatActive?: () => boolean;
  /** Null = unknown (headless) — treated as idle rather than blocking. */
  osIdleSeconds?: () => number | null;
  events?: Pick<ChatEventBus, 'publishGlobalEvent'> & Partial<Pick<ChatEventBus, 'subscribeAll'>>;
  intervalMs?: number;
  startupDelayMs?: number;
  now?: () => Date;
}

export class MeesterStatusGenerator {
  private readonly store: Store;
  private readonly history: HistoryManager;
  private readonly tasks: TaskManager;
  private readonly activity: ActivityTracker;
  private readonly oneShot: StatusOneShot;
  private readonly isNightShiftActive: () => boolean;
  private readonly isChatActive: () => boolean;
  private readonly osIdleSeconds: () => number | null;
  private readonly events?: Pick<ChatEventBus, 'publishGlobalEvent'> &
    Partial<Pick<ChatEventBus, 'subscribeAll'>>;
  private readonly intervalMs: number;
  private readonly startupDelayMs: number;
  private readonly now: () => Date;

  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private running = false;

  constructor(opts: MeesterStatusGeneratorOptions) {
    this.store = opts.store;
    this.history = opts.history;
    this.tasks = opts.tasks;
    this.activity = opts.activity;
    this.oneShot = opts.oneShot;
    this.isNightShiftActive = opts.isNightShiftActive ?? (() => false);
    this.isChatActive = opts.isChatActive ?? (() => false);
    this.osIdleSeconds = opts.osIdleSeconds ?? (() => null);
    this.events = opts.events;
    this.intervalMs = opts.intervalMs ?? SWEEP_INTERVAL_MS;
    this.startupDelayMs = opts.startupDelayMs ?? STARTUP_DELAY_MS;
    this.now = opts.now ?? (() => new Date());
  }

  start(): void {
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.sweep().catch((err) => log.warn(`startup sweep failed: ${describe(err)}`));
    }, this.startupDelayMs);
    this.startupTimer.unref?.();
    this.sweepTimer = setInterval(() => {
      void this.sweep().catch((err) => log.warn(`sweep failed: ${describe(err)}`));
    }, this.intervalMs);
    this.sweepTimer.unref?.();
    // An answered question can make the report wrong at once; look again soon
    // rather than at the next half-hourly sweep.
    this.unsubscribe =
      this.events?.subscribeAll?.(({ event }) => {
        if (event.type === 'question_answered' || event.type === 'task_event') this.soon();
      }) ?? null;
  }

  stop(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.unsubscribe?.();
    this.startupTimer = null;
    this.sweepTimer = null;
    this.settleTimer = null;
    this.unsubscribe = null;
  }

  /** A sweep shortly after things settle down, coalescing a burst of events. */
  private soon(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      void this.sweep().catch((err) => log.warn(`sweep failed: ${describe(err)}`));
    }, SETTLE_SWEEP_DELAY_MS);
    this.settleTimer.unref?.();
  }

  /**
   * How many of what was waiting on the person when the report was written
   * have been settled since: answered questions, tasks no longer paused.
   */
  async settledSince(report: MeesterStatusReport | null): Promise<number> {
    const waiting = report?.waitingOn ?? [];
    if (waiting.length === 0) return 0;
    const pendingByProject = new Map<string, Set<string>>();
    let settled = 0;
    for (const key of waiting) {
      if (key.startsWith('question:')) {
        const [projectId, id] = splitOnce(key.slice('question:'.length), '/');
        if (!projectId || !id) continue;
        let pending = pendingByProject.get(projectId);
        if (!pending) {
          const questions = await this.store.listProjectQuestions(projectId).catch(() => []);
          pending = new Set(questions.filter((q) => !q.answer).map((q) => q.id));
          pendingByProject.set(projectId, pending);
        }
        if (!pending.has(id)) settled++;
      } else if (key.startsWith('paused:')) {
        const [projectId, num] = splitOnce(key.slice('paused:'.length), '/');
        const task = await this.store
          .readTask(projectId ?? '', Number.parseInt(num ?? '', 10))
          .catch(() => null);
        if (!task || task.status !== 'paused') settled++;
      }
    }
    return settled;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** One automatic pass through the full gating chain. Exposed for tests. */
  async sweep(): Promise<boolean> {
    if (this.running) return false;
    const config = await this.store.readConfig().catch(() => null);
    const meesterId = config?.meesterGezelId;
    if (!config || config.meesterStatus?.enabled === false || !meesterId) return false;

    const nightShift = this.isNightShiftActive();
    if (!isProactiveAllowed(config) && !(isSchedulingAllowed(config) && nightShift)) return false;

    // Idle gate, mirroring IndexEnrichmentManager.isIdle: an in-flight
    // chat turn always blocks; night shift short-circuits to idle;
    // otherwise require OS idle past the threshold (unknown = idle, so
    // headless daemons still run).
    if (this.isChatActive()) return false;
    if (!nightShift) {
      const idle = this.osIdleSeconds();
      if (idle !== null && idle < OS_IDLE_THRESHOLD_S) return false;
    }

    const now = this.now();
    const state = await this.store.readMeesterStatusState();
    // A report about something already settled is wrong now, not merely old.
    const settled = await this.settledSince(await this.store.readMeesterStatus().catch(() => null));
    const day = localDay(now);
    const runsToday = state.runDay === day ? (state.runsOnDay ?? 0) : 0;
    const maxRuns = config.meesterStatus?.maxRunsPerDay ?? DEFAULT_MAX_RUNS_PER_DAY;
    if (runsToday >= maxRuns) return false;
    if (state.lastRunAt && settled === 0) {
      const sinceLast = now.getTime() - Date.parse(state.lastRunAt);
      if (Number.isFinite(sinceLast) && sinceLast < MIN_RUN_GAP_MS) return false;
    }

    const candidates = await this.collectCandidates();
    const windowMs =
      (config.meesterStatus?.changeWindowHours ?? DEFAULT_CHANGE_WINDOW_HOURS) * 60 * 60_000;
    const lastRunMs = state.lastRunAt ? Date.parse(state.lastRunAt) : 0;
    const changed = candidates.filter((c) => {
      const at = c.lastActivityAt ? Date.parse(c.lastActivityAt) : Number.NaN;
      if (!Number.isFinite(at)) return false;
      return now.getTime() - at <= windowMs && at > lastRunMs;
    });
    if (changed.length === 0 && settled === 0) return false;

    const inputHash = hashProjectContexts(candidates);
    if (inputHash === state.inputHash && settled === 0) return false;

    return this.generate(config, meesterId, candidates, {
      trigger: 'auto',
      state,
      inputHash,
      countRun: true,
    });
  }

  /**
   * User-requested run. Bypasses the idle, budget, and change gates —
   * only the enabled/meester/engagement floor applies.
   */
  async runNow(): Promise<boolean> {
    if (this.running) return false;
    const config = await this.store.readConfig().catch(() => null);
    const meesterId = config?.meesterGezelId;
    if (!config || config.meesterStatus?.enabled === false || !meesterId) return false;
    if (!isEngagementAllowed(config)) return false;
    const state = await this.store.readMeesterStatusState();
    const candidates = await this.collectCandidates();
    return this.generate(config, meesterId, candidates, {
      trigger: 'manual',
      state,
      inputHash: hashProjectContexts(candidates),
      countRun: false,
    });
  }

  private async generate(
    config: GezelConfig,
    meesterId: string,
    candidates: ProjectContext[],
    opts: {
      trigger: 'auto' | 'manual';
      state: MeesterStatusState;
      inputHash: string;
      countRun: boolean;
    },
  ): Promise<boolean> {
    this.running = true;
    this.events?.publishGlobalEvent({ type: 'meester_status', state: 'started' });
    try {
      const now = this.now();
      const prompt = buildStatusPrompt(candidates);
      const raw = await this.oneShot(prompt, ONE_SHOT_TIMEOUT_MS, {
        gezelId: meesterId,
        jobLabel: 'meester status report',
        modelNeed: 'light',
        // A short structured answer inside a fixed budget. Spark-X2.6 on a
        // CPU build thought for 2,000+ tokens and timed out (2026-12-08).
        tuning: { reasoning: { enableThinking: false } },
      });

      const output = parseModelOutput(raw);
      if (!output) {
        log.warn('model output had no parseable json fence — keeping prior report');
        await this.writeState(opts, now, { preserveInputHash: true });
        this.events?.publishGlobalEvent({ type: 'meester_status', state: 'failed' });
        return false;
      }

      const headline = output.headline.trim().slice(0, MEESTER_STATUS_HEADLINE_MAX);
      const cta = await this.validateCta(output.cta);
      const { actions, actionKeys } = await this.materializeActions(
        output.actions ?? [],
        candidates,
        meesterId,
        opts.state.recentActionKeys ?? [],
      );

      const report: MeesterStatusReport = {
        headline,
        ...(cta ? { cta } : {}),
        report: output.report.trim(),
        generatedAt: now.toISOString(),
        trigger: opts.trigger,
        actions,
        waitingOn: waitingOnKeys(candidates),
      };
      await this.store.writeMeesterStatus(report);
      await this.writeState(opts, now, { actionKeys });
      await this.history.log({
        kind: 'meester.status.generated',
        gezelId: meesterId,
        summary: `Meester status report generated: "${headline}"`,
        details: {
          trigger: opts.trigger,
          projects: candidates.length,
          actions: actions.length,
        },
      });
      this.events?.publishGlobalEvent({
        type: 'meester_status',
        state: 'ended',
        generatedAt: report.generatedAt,
      });
      log.info(`status report generated (${opts.trigger}, ${actions.length} follow-ups)`);
      return true;
    } catch (err) {
      log.warn(`status run failed: ${describe(err)}`);
      await this.writeState(opts, this.now(), { preserveInputHash: true }).catch(() => undefined);
      this.events?.publishGlobalEvent({ type: 'meester_status', state: 'failed' });
      return false;
    } finally {
      this.running = false;
    }
  }

  /**
   * A failed run still consumes budget and advances `lastRunAt` — a
   * chronically-failing model must not retry every sweep. The input
   * hash is only advanced on success, so the next allowed run retries
   * the same input.
   */
  private async writeState(
    opts: { state: MeesterStatusState; inputHash: string; countRun: boolean },
    now: Date,
    extra: { preserveInputHash?: boolean; actionKeys?: string[] } = {},
  ): Promise<void> {
    const day = localDay(now);
    const runsToday = opts.state.runDay === day ? (opts.state.runsOnDay ?? 0) : 0;
    await this.store.writeMeesterStatusState({
      lastRunAt: now.toISOString(),
      inputHash: extra.preserveInputHash ? opts.state.inputHash : opts.inputHash,
      runDay: day,
      runsOnDay: opts.countRun ? runsToday + 1 : runsToday,
      recentActionKeys: extra.actionKeys ?? opts.state.recentActionKeys,
    });
  }

  private async collectCandidates(): Promise<ProjectContext[]> {
    return collectProjectContexts(
      { store: this.store, history: this.history, activity: this.activity },
      { now: this.now(), excludeEventKinds: ['meester.status.generated'] },
    );
  }

  /** Drop CTAs pointing at things that don't exist — a dead click is worse than none. */
  private async validateCta(
    cta: MeesterStatusCta | undefined,
  ): Promise<MeesterStatusCta | undefined> {
    if (!cta) return undefined;
    const target = cta.target;
    if (target.kind === 'view') return cta;
    const project = await this.store.getProject(target.projectId).catch(() => null);
    if (!project) return undefined;
    if (target.kind === 'task') {
      const num = Number.parseInt(target.taskRef.split('/').pop() ?? '', 10);
      if (!Number.isFinite(num)) return undefined;
      const task = await this.store.readTask(target.projectId, num).catch(() => null);
      if (!task) return undefined;
    }
    return cta;
  }

  /**
   * Turn the model's proposed follow-ups into inert draft tasks for the
   * project voorman (meester when none). Deduped two ways: an open task
   * with the same normalized title already in the project, and the
   * recent-action-key ring so a suggestion the user completed or
   * dismissed isn't re-drafted next run.
   */
  private async materializeActions(
    proposed: NonNullable<MeesterStatusModelOutput['actions']>,
    candidates: ProjectContext[],
    meesterId: string,
    recentKeys: string[],
  ): Promise<{ actions: MeesterStatusAction[]; actionKeys: string[] }> {
    const actions: MeesterStatusAction[] = [];
    const keys = [...recentKeys];
    for (const action of proposed.slice(0, MAX_ACTIONS_PER_RUN)) {
      const candidate = candidates.find((c) => c.project.id === action.projectId);
      if (!candidate) continue;
      const key = actionKey(action.projectId, action.title);
      if (keys.includes(key)) continue;
      const existing = await this.store.listProjectTasks(action.projectId).catch(() => []);
      const normalized = normalizeTitle(action.title);
      if (
        existing.some(
          (t) =>
            t.status !== 'complete' &&
            t.status !== 'canceled' &&
            normalizeTitle(t.title) === normalized,
        )
      ) {
        keys.push(key);
        continue;
      }
      try {
        const task = await this.tasks.create(action.projectId, {
          title: action.title,
          description: action.description,
          assignee: {
            kind: 'gezel',
            gezelId: candidate.project.voormanGezelId ?? meesterId,
          },
          status: 'draft',
          steps: [
            {
              id: 'follow-up',
              name: action.title,
              prompt: action.description,
            },
          ],
          entryStepId: 'follow-up',
          createdBy: { kind: 'gezel', gezelId: meesterId },
        });
        actions.push({ projectId: action.projectId, taskRef: task.ref, title: action.title });
        keys.push(key);
      } catch (err) {
        log.warn(`follow-up task in ${action.projectId} failed: ${describe(err)}`);
      }
    }
    return { actions, actionKeys: keys.slice(-MAX_ACTION_KEYS) };
  }
}

/** Local-calendar day, so the daily budget resets at the user's midnight. */
/** What is waiting on the person across the candidates; see `MeesterStatusReport.waitingOn`. */
export function waitingOnKeys(candidates: readonly ProjectContext[]): string[] {
  const keys: string[] = [];
  for (const c of candidates) {
    for (const id of c.pendingQuestionIds) keys.push(`question:${c.project.id}/${id}`);
    for (const task of c.openTasks) if (task.status === 'paused') keys.push(`paused:${task.ref}`);
  }
  return keys;
}

function splitOnce(text: string, separator: string): [string | undefined, string | undefined] {
  const at = text.indexOf(separator);
  return at < 0 ? [text, undefined] : [text.slice(0, at), text.slice(at + separator.length)];
}

export function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function actionKey(projectId: string, title: string): string {
  return createHash('sha256')
    .update(`${projectId}\n${normalizeTitle(title)}`)
    .digest('hex');
}

function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ');
}

function parseModelOutput(raw: string): MeesterStatusModelOutput | null {
  const fence = raw.match(/```(?:json)?\s*\n([\s\S]*?)\n?```/);
  const body = fence?.[1] ?? (raw.trim().startsWith('{') ? raw.trim() : null);
  if (!body) return null;
  try {
    const parsed = MeesterStatusModelOutputSchema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function buildStatusPrompt(candidates: ProjectContext[]): string {
  const sections = renderProjectContextSections(candidates);
  const input = sections.join('\n\n').slice(0, PROMPT_INPUT_CAP);
  const projectIds = candidates.map((c) => `"${c.project.id}"`).join(', ');
  const taskRefs = candidates
    .flatMap((c) => c.openTasks.map((t) => `"${t.ref}"`))
    .slice(0, 40)
    .join(', ');

  return `You are writing the status that greets the user on the Home screen. Below is the current state of every active project.

${input}

Return ONLY one \`\`\`json fence with this exact shape (no prose before or after):

\`\`\`json
{
  "headline": "string, at most ${MEESTER_STATUS_HEADLINE_MAX} characters",
  "cta": { "label": "string, at most 60 characters", "target": { "kind": "project", "projectId": "..." } },
  "report": "markdown string",
  "actions": [ { "projectId": "...", "title": "...", "description": "..." } ]
}
\`\`\`

Rules:
- "headline": warm and concrete, grounded in the projects above, ideally ending in a call to action. Example: "Your space war game is done! Click to play it!" Never generic filler like "Everything is on track."
- "cta" (optional): where clicking the headline lands. "target" is one of {"kind":"project","projectId":...}, {"kind":"task","projectId":...,"taskRef":...}, or {"kind":"view","view":"projects"|"gezels"|"documents"|"settings"}. Valid projectId values: ${projectIds || '(none)'}. Valid taskRef values: ${taskRefs || '(none)'}. Use only these.
- "report": a brief markdown dashboard (at most ~300 words) for the user — per-project status, what moved, what is stuck, what needs them. Ground every statement in the activity above; no speculation.
- "actions" (optional, at most ${MAX_ACTIONS_PER_RUN}): concrete follow-ups worth drafting as tasks for a project's crew lead — e.g. reviewing a stalled task, answering an open question, finishing something nearly done. Each needs a projectId from the list above, a short title, and a description telling the crew lead exactly what to do and why. Only propose follow-ups that genuinely move a project forward; an empty list is fine.
- In "headline", "cta.label" and "report": ${PERSON_FACING_IDS_RULE}`;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
