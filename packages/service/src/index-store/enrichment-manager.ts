import {
  AwakeBudget,
  type GezelDetail,
  type HistoryEvent,
  createLogger,
  isSharedLibraryProject,
  isTaskWorkAllowed,
  projectNightWorkEnabled,
} from '@bendyline/gezel';
import { embeddingsDisabledReason } from '@bendyline/gezel-inference/internal/memory/embeddings';
import type { ChatEventBus } from '../chat/events.js';
import type { ChatManager } from '../chat/manager.js';
import type { Store } from '../fs/store.js';
import { resolveProjectBoekwachter } from '../gezels/autonomous-roles.js';
import {
  audioVideoEmbedAvailability,
  faceEmbedAvailability,
  imageEmbedAvailability,
} from '../memory/image-embeddings.js';
import type { SystemIdleState } from '../system/idle-state.js';
import type { AiShadowProducers } from './ai-shadow.js';
import type { ContentIndex } from './content-index.js';
import { EnrichTimeoutBreaker } from './enrich-breaker.js';
import { type EnrichDeps, type NightSpendHold, buildEnrichDeps } from './enrich.js';
import { type ResolvedRubric, resolveRubrics } from './rubrics.js';
import { summarizeWebPages } from './web-page-summaries.js';

/**
 * Background "boekwachter" enrichment loop. When the machine is idle, it picks a
 * project with un-enriched files and computes summaries (local LLM, best-effort)
 * + embeddings (local transformers.js) for a small batch, then yields. Mirrors
 * WorkspaceIndexManager's lifecycle (deferred start + unref'd interval + skip
 * while chat is active) so it never competes with live work.
 *
 * Two idle gates, both must pass:
 *   1. session idle — no chat turn in flight anywhere (`chat.isAnyActive`)
 *   2. OS idle — `SystemIdleState` reports ≥ threshold (null/unknown ⇒ allowed)
 */

const log = createLogger('enrich');

const NIGHT_HELD =
  'summaries and reviews wait — the service they would use tonight is held for its quota, its spending limit or your permission';

const STARTUP_DELAY_MS = 20_000;
const TICK_INTERVAL_MS = 120_000;
// A short coffee break must not wake the AI passes — 3 minutes fired during
// ordinary pauses at the desk and read as the app churning on its own
// (2026-09-02 UX review follow-up). 10 minutes means the user has actually
// stepped away; Night Shift remains the explicit bulk window, so throughput
// lost to the calmer gate comes back overnight.
const OS_IDLE_THRESHOLD_MS = 10 * 60_000;
const BATCH = 5;
// Night shift is the explicit bulk window: bigger batches, drain project after
// project until the wall-clock budget for one tick runs out (the interval then
// re-fires, so the shift sustains ~BUDGET/INTERVAL duty cycle all night).
const NIGHT_BATCH = 25;
const NIGHT_TICK_BUDGET_MS = 90_000;
// Embed-only tier batch (day). Larger than BATCH because it makes no LLM
// calls — the local embeddings worker is the only cost — but still bounded so
// a tick stays polite on shared hardware.
const EMBED_ONLY_BATCH = 10;
// Image-embed tier batches (lane A). Smaller than the text tier: each image
// costs a decode (100+ ms on a big photo) plus a vision-tower forward.
const IMAGE_EMBED_BATCH = 5;
/** Audio/video files per media-tier pass: one file can be dozens of windows. */
const AUDIO_VIDEO_BATCH = 1;
const AUDIO_VIDEO_NIGHT_BATCH = 4;
const IMAGE_EMBED_NIGHT_BATCH = 20;
// Face tier batch (lane B): a detector pass plus one ArcFace forward per
// detected face — the heaviest of the local image tiers.
const FACE_BATCH = 5;

export interface IndexEnrichmentActivity {
  id: 'index-enrichment';
  title: 'Workspace indexing';
  detail: string;
  projectId?: string;
  projectName?: string;
}

export interface IndexEnrichmentManagerOptions {
  /**
   * New synopses for saved web pages (artifact path → summary); the website
   * connector shows them in its overview and the Web pages view.
   */
  onWebPageSummaries?: (projectId: string, summaries: { path: string; summary: string }[]) => void;
  store: Store;
  chat: ChatManager;
  contentIndex: ContentIndex;
  idle: SystemIdleState;
  /**
   * Synchronous read of Night Shift active state. While ON, the OS-idle
   * threshold is skipped — night shift is the explicit "do background work
   * now" signal — though the no-chat-turn-in-flight gate still applies.
   * Defaults to always-off.
   */
  isNightShiftActive?: () => boolean;
  /**
   * Whether tonight's sweep must leave a model alone: its service is down to
   * the quota or spending limit kept for the person, has no limit at all, or
   * bills an API key the person has not let night work use.
   * Defaults to never.
   */
  nightSpendHold?: NightSpendHold;
  /**
   * The indexing job's pause switch — wired to the system "nachtwacht" task's
   * status so pausing that task in the Tasks UI genuinely stops this loop.
   * Defaults to never-paused.
   */
  isPaused?: () => Promise<boolean> | boolean;
  /**
   * Whether the background loop waits for now (a new install's first-use
   * hold). Unlike `isPaused`, it never stops an explicit drive.
   */
  isBackgroundHeld?: () => Promise<boolean> | boolean;
  /** Chat event bus for `index_progress` heartbeats (optional in tests). */
  events?: Pick<ChatEventBus, 'publishGlobalEvent'>;
  /** Test seam; production resolves the role from each project's roster. */
  resolveBoekwachter?: (projectId: string) => Promise<GezelDetail | null>;
  /**
   * AI-shadow producers (vision describe / STT transcribe). Absent when the
   * install has neither capability; the shadow tier is skipped entirely then.
   */
  shadowProducers?: AiShadowProducers;
  /** Audit log for the once-per-wave `project.index.reviewed` drain event. */
  history?: {
    log: (event: Omit<HistoryEvent, 'id' | 'at'> & { at?: string; id?: string }) => Promise<void>;
  };
  /**
   * Awaitable structural refresh (WorkspaceIndexManager.refreshAndWait) run
   * at the head of every drive so the AI tiers see current files. When
   * absent (tests), the drive falls back to `contentIndex.refresh` directly.
   */
  refreshStatic?: (projectId: string) => Promise<unknown>;
  /**
   * Ask the media-search manager for what video and audio need (the audio
   * encoder; an ffmpeg must already be there). Called when audio/video files
   * are waiting and their lane is still closed. Absent in tests.
   */
  ensureAudioVideo?: () => Promise<boolean>;
  /**
   * Awake time one project gets per round of the night-shift catch-up before
   * the sweep moves on (see {@link IndexEnrichmentManager.catchUpAll}).
   * Defaults to {@link CATCH_UP_SLICE_MS}; tests shrink it.
   */
  catchUpSliceMs?: number;
}

/**
 * Awake time per project per round of the night catch-up. Long enough that a
 * normal project finishes in its first slice; short enough that a first-night
 * photo library (hours of captioning) can't keep every other project — and,
 * through the dispatch hold, every night task — waiting until morning.
 */
const CATCH_UP_SLICE_MS = 10 * 60_000;

/**
 * On-demand drive intensity:
 *   - `background` — start now (skip the idle wait) but stay polite: ambient
 *     one-shots that the local engine holds behind live chat, day-size
 *     batches.
 *   - `full` — occupy the engine: non-ambient one-shots that compete like any
 *     interactive work, night-size batches, run to drain without yielding.
 * Both honor the indexing job's pause switch between batches.
 */
export type DriveIntensity = 'background' | 'full';

export interface DriveOptions {
  intensity: DriveIntensity;
  /** Run the review tier after summaries drain (default true). */
  reviews?: boolean;
}

/**
 * Per-sweep stand-down flag. A token rather than a manager-level boolean so a
 * cancel can never leak onto a sweep started after it.
 */
interface CatchUpToken {
  aborted: boolean;
}

/**
 * A sweep token that also stands down once this project's slice of awake
 * time is spent. Polled at the drive's batch boundaries, like the sweep's
 * own token, so no timer is armed. The clock starts at the drive's first
 * check, so a slow start can't spend a slice before any work is done.
 * `ranOut` tells a slice that ended the drive apart from a drive that
 * finished (or a sweep that was cancelled).
 */
function catchUpSlice(sweep: CatchUpToken, budgetMs: number): CatchUpToken & { ranOut(): boolean } {
  let budget: AwakeBudget | null = null;
  const spent = (): boolean => {
    if (!budget) {
      budget = new AwakeBudget(Math.max(1, budgetMs));
      return false;
    }
    return budget.expired();
  };
  return {
    get aborted() {
      return sweep.aborted || spent();
    },
    set aborted(value: boolean) {
      sweep.aborted = value;
    },
    ranOut: () => !sweep.aborted && budget !== null && budget.expired(),
  };
}

export class IndexEnrichmentManager {
  private readonly store: Store;
  private readonly chat: ChatManager;
  private readonly contentIndex: ContentIndex;
  private readonly idle: SystemIdleState;
  private readonly isNightShiftActive: () => boolean;
  private readonly nightSpendHold: NightSpendHold | undefined;
  private readonly isPaused: () => Promise<boolean> | boolean;
  private readonly isBackgroundHeld: () => Promise<boolean> | boolean;
  private readonly events: Pick<ChatEventBus, 'publishGlobalEvent'> | undefined;
  private readonly onWebPageSummaries: IndexEnrichmentManagerOptions['onWebPageSummaries'];
  private readonly resolveBoekwachter: (projectId: string) => Promise<GezelDetail | null>;
  private readonly shadowProducers: AiShadowProducers | undefined;
  private readonly history: IndexEnrichmentManagerOptions['history'];
  private readonly refreshStatic: ((projectId: string) => Promise<unknown>) | undefined;
  private readonly ensureAudioVideo: (() => Promise<boolean>) | undefined;
  private readonly catchUpSliceMs: number;
  /**
   * Shared across projects and across deps rebuilds: the summarizer target is
   * one engine, so a streak of timeouts on project A is evidence about project
   * B's next call too. Backing the whole sweep off is also what breaks the
   * thermal feedback loop — see {@link EnrichTimeoutBreaker}.
   */
  private readonly summarizerBreaker = new EnrichTimeoutBreaker({
    onOpen: ({ streak, cooldownMs }) =>
      log.warn(
        `[enrich] summarizer timed out ${streak}x in a row — pausing the AI tiers for ` +
          `${Math.round(cooldownMs / 60_000)}m instead of re-issuing straight into the same wall`,
      ),
    onClose: () => log.info('[enrich] summarizer back-off cleared — AI tiers resume'),
    onStandDown: ({ cycles }) =>
      log.warn(
        [
          `[enrich] summarizer has not completed a single call across ${cycles} back-offs — `,
          'standing the AI tiers down until the next shift. The static, embed, and face tiers ',
          'keep running; check whether another process is holding the accelerator.',
        ].join(''),
      ),
  });
  /** In-flight on-demand drives, one per project (joiners get the same run). */
  private readonly drives = new Map<string, { mode: DriveIntensity; run: Promise<void> }>();
  /** Projects whose running drive was asked to stop; checked between batches. */
  private readonly driveStops = new Set<string>();
  /** In-flight immediate embed drains (drainEmbedOnly), one per project. */
  private readonly embedDrains = new Map<string, Promise<void>>();
  /** Nonzero while a night-shift catch-up sweep is holding task dispatch. */
  private catchUpRuns = 0;
  private readonly catchUps = new Set<Promise<void>>();
  /** Drained hooks (fix planning, observation upkeep) still running. */
  private drainedInFlight = 0;
  /**
   * Stand-down flags for the running catch-up sweeps. A set rather than one
   * field because a shift can end and restart while the first sweep is still
   * walking projects — a cancel then has to reach both.
   */
  private readonly catchUpAborts = new Set<CatchUpToken>();

  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private readonly backgroundTicks = new Set<Promise<void>>();
  private running = false;
  /** Latched while service teardown stands every enrichment lane down. */
  private stopping = false;
  private activity: IndexEnrichmentActivity | null = null;

  constructor(opts: IndexEnrichmentManagerOptions) {
    this.store = opts.store;
    this.chat = opts.chat;
    this.contentIndex = opts.contentIndex;
    this.idle = opts.idle;
    this.isNightShiftActive = opts.isNightShiftActive ?? (() => false);
    this.nightSpendHold = opts.nightSpendHold;
    this.isPaused = opts.isPaused ?? (() => false);
    this.isBackgroundHeld = opts.isBackgroundHeld ?? (() => false);
    this.events = opts.events;
    this.onWebPageSummaries = opts.onWebPageSummaries;
    this.resolveBoekwachter =
      opts.resolveBoekwachter ??
      ((projectId) => resolveProjectBoekwachter(this.store, projectId).catch(() => null));
    this.shadowProducers = opts.shadowProducers;
    this.history = opts.history;
    this.refreshStatic = opts.refreshStatic;
    this.ensureAudioVideo = opts.ensureAudioVideo;
    this.catchUpSliceMs = opts.catchUpSliceMs ?? CATCH_UP_SLICE_MS;
  }

  start(): void {
    this.stopping = false;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      this.launchBackgroundTick('startup');
    }, STARTUP_DELAY_MS);
    unref(this.startupTimer);
    this.tickTimer = setInterval(() => {
      this.launchBackgroundTick('periodic');
    }, TICK_INTERVAL_MS);
    unref(this.tickTimer);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.startupTimer = null;
    this.tickTimer = null;
    for (const token of this.catchUpAborts) token.aborted = true;
    for (const projectId of this.drives.keys()) this.driveStops.add(projectId);
    await Promise.allSettled([
      ...this.backgroundTicks,
      ...this.catchUps,
      ...[...this.drives.values()].map(({ run }) => run),
      ...this.embedDrains.values(),
    ]);
  }

  private launchBackgroundTick(kind: 'startup' | 'periodic'): void {
    const run = this.tick()
      .catch((err) => {
        const label = kind === 'startup' ? 'startup tick' : 'tick';
        log.warn(`[enrich] ${label} failed: ${describe(err)}`);
      })
      .finally(() => this.backgroundTicks.delete(run));
    this.backgroundTicks.add(run);
  }

  /** Live, durable-for-the-tick status consumed by the Night Shift menu. */
  getActivity(): IndexEnrichmentActivity | null {
    return this.activity ? { ...this.activity } : null;
  }

  /**
   * Emit the once-per-wave `project.index.reviewed` audit event: only on the
   * transition where this tick stored reviews AND the queue is now empty.
   * Per-file events would flood the ~150-kind flat log (day batches alone
   * would emit dozens per sweep); the drain is the meaningful moment.
   */
  private async logReviewDrain(
    projectId: string,
    boekwachter: GezelDetail,
    deps: EnrichDeps,
    storedThisTick: number,
  ): Promise<void> {
    if (!this.history || storedThisTick === 0) return;
    const counts = await this.contentIndex.reviewCounts(projectId).catch(() => null);
    if (!counts || counts.pending > 0) return;
    const issues = await this.contentIndex.listFileIssues(projectId, {}).catch(() => null);
    await this.history
      .log({
        kind: 'project.index.reviewed',
        projectId,
        gezelId: boekwachter.id,
        summary: `${boekwachter.name} finished reviewing ${counts.reviewed} workspace files`,
        details: {
          files: counts.reviewed,
          ...(issues ? { issues: issues.counts.total } : {}),
          ...(deps.model ? { model: deps.model } : {}),
        },
      })
      .catch(() => {});
  }

  /**
   * True while a night-shift catch-up sweep runs — the TaskRunner holds
   * night-shift task dispatch on it so batch work starts against a current
   * index, per the explicit "index first, then tasks" activation contract.
   */
  isCatchUpActive(): boolean {
    return this.catchUpRuns > 0;
  }

  /**
   * Whether any night work this manager owns is still going: a catch-up
   * sweep, one that just finished and hasn't fired its drained hook yet, or
   * that hook's downstream work (fix planning, observation maintenance). The
   * Night Shift reads it to stay on until the sweep's work is done.
   */
  isNightWorkRunning(): boolean {
    return this.catchUpRuns > 0 || this.catchUps.size > 0 || this.drainedInFlight > 0;
  }

  /** True while an on-demand drive is running (optionally for one project). */
  isDriving(projectId?: string): boolean {
    return projectId ? this.drives.has(projectId) : this.drives.size > 0;
  }

  /** Mode of the drive running for a project, or null when idle. */
  driveMode(projectId: string): DriveIntensity | null {
    return this.drives.get(projectId)?.mode ?? null;
  }

  /**
   * Join the running on-demand drive for a project, or null when none is
   * running. The promise never rejects (drive errors are logged inside
   * `drive`). For callers that sequence bounded work on a drained index —
   * the index-readiness ensure races this against an awake-time budget.
   */
  awaitDrive(projectId: string): Promise<void> | null {
    return this.drives.get(projectId)?.run ?? null;
  }

  /**
   * Ask a running drive to stop at its next batch boundary. Already-completed
   * work stays in the index; the remainder is picked up by the next tick or
   * drive. Returns false when no drive is running for the project.
   */
  stopDrive(projectId: string): boolean {
    if (!this.drives.has(projectId)) return false;
    this.driveStops.add(projectId);
    return true;
  }

  /** Batch-boundary halt check shared by every drive loop. */
  private async driveHalted(projectId: string): Promise<boolean> {
    return this.stopping || this.driveStops.has(projectId) || (await this.isPaused());
  }

  /**
   * Start an on-demand drive for one project: static refresh first, then the
   * AI tiers (shadows → summaries → areas → reviews) to drain. Returns
   * immediately; progress flows over the usual `index_progress` events and
   * `/index/status` polling. One drive per project — a second request joins
   * the running one.
   */
  drive(projectId: string, opts: DriveOptions): { started: boolean; alreadyRunning: boolean } {
    if (this.stopping) return { started: false, alreadyRunning: false };
    if (this.drives.has(projectId)) return { started: false, alreadyRunning: true };
    const run = this.runDrive(projectId, opts)
      .catch((err) => log.warn(`[enrich] drive ${projectId} failed: ${describe(err)}`))
      .finally(() => {
        this.drives.delete(projectId);
        this.driveStops.delete(projectId);
      });
    this.drives.set(projectId, { mode: opts.intensity, run });
    return { started: true, alreadyRunning: false };
  }

  /**
   * Bring every indexing-enabled project's static AND AI index up to date
   * at full intensity — the night-shift activation sweep. Projects take
   * turns in time slices ({@link CATCH_UP_SLICE_MS} of awake time each per
   * round), so a first-night photo library can't hold every other project
   * until morning. The catch-up flag is raised synchronously so a caller
   * that kicks this (not awaited) and then wakes the TaskRunner still gets
   * the dispatch hold; it is released once every project has had its first
   * slice, so queued night tasks run while big folders keep indexing.
   */
  catchUpAll(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    // A new shift is a fresh chance: whatever held the accelerator last night
    // is usually gone by tonight, and a stand-down that outlived its cause
    // would silently cost every subsequent shift its AI tiers.
    this.summarizerBreaker.reset();
    const token: CatchUpToken = { aborted: false };
    this.catchUpAborts.add(token);
    const run = this.runCatchUpAll(token).finally(() => {
      this.catchUpAborts.delete(token);
      this.catchUps.delete(run);
      // Downstream night work that reads the index — today, planning bug
      // fixes from open issues — has to run AFTER the sweep, or it plans
      // against yesterday's findings. Not fired on an aborted sweep: the
      // window closed, and there is no point starting work that will be
      // held until tomorrow anyway.
      if (!token.aborted && !this.stopping) {
        // Model-dependent night work planned off this sweep needs the same
        // target the sweep just proved unreachable. Starting it anyway queues
        // a fresh batch of turns into the wall the stand-down exists to stop.
        if (this.summarizerBreaker.isStoodDown()) {
          log.info(
            '[enrich] catch-up drained with the AI tiers stood down — not starting downstream night work',
          );
          return;
        }
        this.fireDrainedHook('catch-up drained', () => this.onCatchUpDrained?.());
      }
    });
    this.catchUps.add(run);
    return run;
  }

  /**
   * Late-bound callback for work that must see a current index. Mirrors the
   * NightShiftManager's `setOnActivated` shape — the wiring order in
   * `service.ts` is index first, then whatever reads it.
   */
  setOnCatchUpDrained(fn: () => void | Promise<void>): void {
    this.onCatchUpDrained = fn;
  }

  /**
   * Late-bound callback fired as soon as ONE project's catch-up finishes,
   * without waiting for the rest of the sweep: night work that reads a
   * project's index (fix planning, observation upkeep) starts while bigger
   * folders are still indexing. Not fired for a project whose slice ran out.
   */
  setOnProjectCaughtUp(fn: (projectId: string) => void | Promise<void>): void {
    this.onProjectCaughtUp = fn;
  }

  private onProjectCaughtUp?: (projectId: string) => void | Promise<void>;

  /**
   * Run a downstream hook off the sweep. A hook that throws SYNCHRONOUSLY
   * must not escape into the sweep and take down indexing because a
   * downstream planner had a bad day. Counted while in flight: the Night
   * Shift stays on until the work it hands off has finished.
   */
  private fireDrainedHook(label: string, fn: () => void | Promise<void>): void {
    this.drainedInFlight++;
    let hook: Promise<void>;
    try {
      hook = Promise.resolve(fn());
    } catch (err) {
      hook = Promise.reject(err);
    }
    void hook
      .catch((err) => log.warn(`[enrich] ${label} hook failed: ${describe(err)}`))
      .finally(() => {
        this.drainedInFlight--;
      });
  }

  /** One project is current: hand it to its downstream night work. */
  private projectCaughtUp(projectId: string): void {
    const hook = this.onProjectCaughtUp;
    if (!hook || this.stopping) return;
    // Same reasoning as the sweep-level hook: model-dependent work planned
    // off a sweep whose summarizer never answered would queue straight into
    // the wall the stand-down exists to stop.
    if (this.summarizerBreaker.isStoodDown()) return;
    this.fireDrainedHook(`project ${projectId} caught-up`, () => hook(projectId));
  }

  /**
   * Stand the running catch-up sweep down — the ON → OFF counterpart of the
   * activation kick. Signals only: the file in flight finishes, then the
   * sweep stops between batches and leaves the remainder to the ordinary
   * background tick at day cadence and the day model. The token is
   * per-sweep, so a cancel that lands after a sweep already ended cannot
   * abort the next one.
   *
   * Deliberately does NOT touch on-demand drives: a user who pressed
   * "index now" at 05:58 asked for that work, and the window closing is not
   * a retraction. Their drive still stops routing to the night model — see
   * the mid-drive resample in {@link runDrive}.
   */
  cancelCatchUp(): void {
    let cancelled = 0;
    for (const token of this.catchUpAborts) {
      if (token.aborted) continue;
      token.aborted = true;
      cancelled++;
    }
    if (cancelled > 0) log.info('[enrich] night shift ended — catch-up sweep standing down');
  }

  private onCatchUpDrained?: () => void | Promise<void>;

  private async runCatchUpAll(token: CatchUpToken): Promise<void> {
    this.catchUpRuns++;
    let holding = true;
    const releaseHold = () => {
      if (!holding) return;
      holding = false;
      this.catchUpRuns--;
    };
    try {
      const projects = await this.store.listProjects().catch(() => []);
      let queue = projects
        .filter((p) => p.indexingEnabled !== false && projectNightWorkEnabled(p))
        .map((p) => p.id);
      while (queue.length > 0) {
        const unfinished: string[] = [];
        for (const projectId of queue) {
          if (this.stopping || token.aborted) return;
          const existing = this.drives.get(projectId);
          if (existing) {
            // An on-demand drive already covers this project; wait for it
            // rather than open the index twice.
            await existing.run.catch(() => {});
            if (this.stopping || token.aborted) return;
            this.projectCaughtUp(projectId);
            continue;
          }
          const slice = catchUpSlice(token, this.catchUpSliceMs);
          const run = this.runDrive(projectId, { intensity: 'full' }, slice).finally(() => {
            this.drives.delete(projectId);
            this.driveStops.delete(projectId);
          });
          this.drives.set(projectId, { mode: 'full', run });
          await run.catch((err) =>
            log.warn(`[enrich] catch-up ${projectId} failed: ${describe(err)}`),
          );
          if (this.stopping || token.aborted) return;
          if (slice.ranOut()) unfinished.push(projectId);
          else this.projectCaughtUp(projectId);
        }
        // Every project has had a slice: queued night tasks may run now,
        // against indexes that are current everywhere except the folders
        // still in progress.
        releaseHold();
        if (unfinished.length > 0) {
          log.info(
            `[enrich] catch-up round done — ${unfinished.length} project(s) still indexing: ${unfinished.join(', ')}`,
          );
        }
        queue = unfinished;
      }
    } finally {
      releaseHold();
    }
  }

  /**
   * Kick the always-on local embed tiers (text + lane-A images) for one
   * project RIGHT NOW — no idle wait, no roster gate. This is what makes
   * "semantic search minutes after pointing gezel at a folder" true: the
   * background tick requires ~3 min of OS idle, which is exactly the state
   * a user who just created a project is never in. Politeness comes from
   * yielding to live chat between batches instead — a turn starting mid-
   * drain stops it, and the next tick or scan resumes the remainder.
   * Fired by the workspace scan-complete hook and the roster-less fallback
   * of `POST /index/enrich`.
   */
  drainEmbedOnly(
    projectId: string,
    opts: { refreshFirst?: boolean } = {},
  ): { started: boolean; alreadyRunning: boolean } {
    if (this.stopping) return { started: false, alreadyRunning: false };
    // A full drive already covers this work; don't double-open the index.
    if (this.drives.has(projectId) || this.embedDrains.has(projectId)) {
      return { started: false, alreadyRunning: true };
    }
    const run = (async () => {
      if (await this.isPaused()) return;
      // Guarded like isSharedLibrary: narrow test doubles may not carry it.
      const indexingEnabled =
        typeof this.store.projectIndexingEnabled === 'function'
          ? await this.store.projectIndexingEnabled(projectId).catch(() => true)
          : true;
      if (!indexingEnabled) return;
      // An explicit "update the index" on a folder nobody has scanned had
      // nothing to embed: the drain only embeds chunks a scan already wrote,
      // and the route answered as if work were under way. The scan-complete
      // hook passes no flag (it runs after a scan), and its own call while
      // this refresh runs finds this drain in flight, so nothing loops.
      if (opts.refreshFirst) {
        if (this.refreshStatic) await this.refreshStatic(projectId).catch(() => {});
        else await this.contentIndex.refresh(projectId).catch(() => {});
      }
      await this.drainLocalEmbedTiers(projectId, { night: true, yieldToChat: true });
    })()
      .catch((err) => log.warn(`[enrich] embed drain ${projectId} failed: ${describe(err)}`))
      .finally(() => this.embedDrains.delete(projectId));
    this.embedDrains.set(projectId, run);
    return { started: true, alreadyRunning: false };
  }

  /**
   * Drain the text embed-only tier, then the image-embed tier. Shared by
   * the drive path (pause-sensitive, chat-blind — a drive is explicit user
   * intent) and the immediate kick above (also yields to live chat).
   */
  private async drainLocalEmbedTiers(
    projectId: string,
    opts: { night: boolean; yieldToChat?: boolean; abort?: CatchUpToken },
  ): Promise<'done' | 'paused' | 'yielded'> {
    const textBatch = opts.night ? NIGHT_BATCH : EMBED_ONLY_BATCH;
    const imageBatch = opts.night ? IMAGE_EMBED_NIGHT_BATCH : IMAGE_EMBED_BATCH;
    if (!embeddingsDisabledReason()) {
      for (;;) {
        if (opts.abort?.aborted) return 'paused';
        if (await this.driveHalted(projectId)) return 'paused';
        if (opts.yieldToChat && this.chat.isAnyActive()) return 'yielded';
        const r = await this.contentIndex.embedOnly(projectId, textBatch).catch(() => null);
        if (!r || r.files === 0) break;
        if (r.embedded > 0) {
          log.info(`[enrich] ${projectId}: ${r.embedded} files embed-only (semantic search)`);
        }
        if (r.embedded === 0) break; // embeddings unavailable — don't spin
      }
    }
    if (imageEmbedAvailability().ok) {
      for (;;) {
        if (opts.abort?.aborted) return 'paused';
        if (await this.driveHalted(projectId)) return 'paused';
        if (opts.yieldToChat && this.chat.isAnyActive()) return 'yielded';
        const r = await this.contentIndex.embedImages(projectId, imageBatch).catch(() => null);
        if (!r || r.files === 0 || r.unavailable) break;
        if (r.embedded > 0) {
          log.info(`[enrich] ${projectId}: ${r.embedded} images embedded (visual similarity)`);
        }
      }
    }
    const avBatch = opts.night ? AUDIO_VIDEO_NIGHT_BATCH : AUDIO_VIDEO_BATCH;
    if (await this.audioVideoReady(projectId)) {
      for (;;) {
        if (opts.abort?.aborted) return 'paused';
        if (await this.driveHalted(projectId)) return 'paused';
        if (opts.yieldToChat && this.chat.isAnyActive()) return 'yielded';
        const r = await this.contentIndex.embedAudioVideo(projectId, avBatch).catch(() => null);
        if (!r || r.files === 0 || r.unavailable) break;
        if (r.embedded > 0) {
          log.info(
            `[enrich] ${projectId}: ${r.embedded} audio/video files embedded (media search)`,
          );
        }
      }
    }
    return 'done';
  }

  /**
   * Whether the audio/video lane can run for this project now. When files
   * are waiting and the lane is closed, ask for what it lacks (the audio
   * encoder) — a no-op without an ffmpeg or with media search off.
   */
  private async audioVideoReady(projectId: string): Promise<boolean> {
    if (audioVideoEmbedAvailability().ok) return true;
    if (!this.ensureAudioVideo) return false;
    const pending = await this.contentIndex.countAudioVideoPending(projectId).catch(() => 0);
    if (pending === 0) return false;
    await this.ensureAudioVideo().catch(() => false);
    return audioVideoEmbedAvailability().ok;
  }

  /** Face tier gate: the explicit biometric opt-in AND a healthy face stack. */
  private async faceRecognitionEnabled(): Promise<boolean> {
    if (!faceEmbedAvailability().ok) return false;
    const config = await this.store.readConfig().catch(() => null);
    return config?.faceRecognition?.enabled === true;
  }

  /**
   * Engagement gate for the model-backed tiers. "Reactive only" promises the
   * AI answers the user and starts no work of its own, and a Boekwachter turn
   * on a project the user never opened is exactly that work — competing for
   * the same engine their next message needs. `isTaskWorkAllowed` rather than
   * `isProactiveAllowed`: enrichment is a scheduled system job (the
   * nachtwacht task IS its control surface), so it belongs with task work.
   *
   * The local tiers upstream of this — structural scan, text/image
   * embeddings, faces — are deliberately NOT gated. They make no model call,
   * and the retrieval that reactive-mode chat still depends on would decay
   * silently if they stopped.
   */
  private async aiTiersAllowed(): Promise<boolean> {
    // Guarded like `isSharedLibrary`: a narrow test double without
    // `readConfig` must not take the whole drive down.
    if (typeof this.store.readConfig !== 'function') return true;
    const config = await this.store.readConfig().catch(() => null);
    return isTaskWorkAllowed(config ?? {});
  }

  private async isSharedLibrary(projectId: string): Promise<boolean> {
    // Guarded rather than optional-chained on the call alone: a store that
    // does not expose `getProject` (narrow test doubles) would otherwise
    // throw synchronously here and take the whole drive down with it.
    if (typeof this.store.getProject !== 'function') return false;
    const meta = await this.store.getProject(projectId).catch(() => null);
    return meta ? isSharedLibraryProject(meta) : false;
  }

  private async runDrive(
    projectId: string,
    opts: DriveOptions,
    abort?: CatchUpToken,
  ): Promise<void> {
    const full = opts.intensity === 'full';
    // One stand-down check for every batch boundary: the sweep's abort token,
    // a mid-drive loss of the enrich target, an explicit stopDrive, and the
    // indexing job's pause switch all mean the same thing here — stop between
    // files and leave the remainder to the next tick.
    let standDown = false;
    // Flipped once the drive reaches the tiers that actually call the
    // summarizer. The breaker must not gate the static, embed, or face tiers
    // above it: those are local and LLM-free, so a target that stopped
    // answering says nothing about whether they can run.
    let aiPhase = false;
    const halt = async (): Promise<boolean> =>
      abort?.aborted === true ||
      standDown ||
      (aiPhase && this.summarizerBreaker.isOpen()) ||
      (await this.driveHalted(projectId));
    // The review tier judges files against code-shaped rubrics (structure,
    // dead code, test coverage). Pointed at a policy document or a style
    // guide it produces confident nonsense, so the library gets the tiers
    // that transfer — media shadows, summaries, embeddings — and not this
    // one. Forced here rather than at the call sites so every path (idle
    // tick, night shift, manual drive) inherits it.
    const libraryScope = await this.isSharedLibrary(projectId);
    const reviews = opts.reviews !== false && !libraryScope;
    if (await halt()) return;
    if (!(await this.store.projectIndexingEnabled(projectId).catch(() => true))) return;
    const label = (state: 'started' | 'ended', detail: string) =>
      this.events?.publishGlobalEvent({
        type: 'index_progress',
        phase: 'scan',
        state,
        projectId,
        detail,
      });
    label('started', full ? 'Full index catch-up' : 'Index catch-up');
    try {
      // (a) static first — every AI tier below must see current files. The
      // structural refresh drives ContentIndex.refresh itself; the direct
      // call is the test-seam fallback.
      if (this.refreshStatic) await this.refreshStatic(projectId).catch(() => {});
      else await this.contentIndex.refresh(projectId).catch(() => {});

      // (b)+(b2) always-on local embed tiers (text + lane-A images), drained
      // BEFORE the roster gate: the embedders are local and LLM-free, so
      // semantic search needs no Boekwachter — a drive on an unstaffed
      // project still delivers it. This placement is also the image lane's
      // governance containment — upstream of buildEnrichDeps, so no Night
      // Shift override or Boekwachter model pin can route image bytes
      // anywhere but the local worker.
      if (
        (await this.drainLocalEmbedTiers(projectId, {
          night: full,
          ...(abort ? { abort } : {}),
        })) === 'paused'
      ) {
        return;
      }

      // (b3) face tier (lane B) — explicit biometric opt-in, same local-only
      // slot and containment as (b2). The one-time model download happens
      // here (the disclosed cost of the opt-in), never inside faceIndex.
      if (
        (await this.faceRecognitionEnabled()) &&
        (await this.contentIndex.ensureFaceModelsInstalled().catch(() => false))
      ) {
        for (;;) {
          if (await halt()) return;
          const r = await this.contentIndex.faceIndex(projectId, FACE_BATCH).catch(() => null);
          if (!r || r.files === 0 || r.unavailable) break;
          if (r.faces > 0) {
            log.info(`[enrich] ${projectId}: ${r.faces} faces indexed in ${r.files} images`);
          }
        }
      }

      // Engagement gate, checked here rather than at the head of the drive:
      // everything above is local and LLM-free and must still run under
      // "Reactive only", everything below is a model turn and must not.
      if (!(await this.aiTiersAllowed())) {
        log.info(
          `[enrich] ${projectId}: AI tiers standing down — AI activity is set to reactive or off`,
        );
        return;
      }
      const boekwachter = await this.resolveBoekwachter(projectId);
      if (!boekwachter) return; // static is current; AI needs the roster opt-in
      aiPhase = true;
      if (this.summarizerBreaker.isStoodDown()) {
        log.info(
          `[enrich] ${projectId}: AI tiers stood down — the summarizer never answered this shift`,
        );
        return;
      }
      if (this.summarizerBreaker.isOpen()) {
        log.info(
          `[enrich] ${projectId}: summarizer is not answering — holding the AI tiers for ` +
            `${this.summarizerBreaker.describe()} before trying again`,
        );
        return;
      }
      if (await halt()) return;
      const buildDeps = (nightShift: boolean) =>
        buildEnrichDeps(this.store, this.chat, {
          nightShift,
          ...(this.nightSpendHold ? { nightSpendHold: this.nightSpendHold } : {}),
          // Full-bore competes like interactive work; background stays ambient
          // so the local engine holds it behind live chat.
          ambient: !full,
          boekwachter,
          projectId,
          // Breaker lives on the manager, not on deps: a night-shift retarget
          // rebuilds deps mid-drive and a per-deps streak would reset with it.
          onOutcome: (outcome) => this.summarizerBreaker.observe(outcome),
        });
      let night = this.isNightShiftActive();
      let deps = await buildDeps(night);
      if (deps.held) log.info(`[enrich] ${projectId}: ${NIGHT_HELD}`);
      // The night flag picks the target model (`config.nightShift.modelOverride`),
      // and a drive over a large project outlives the window: sampled once at
      // the head, a drive that started at 05:50 was still routing files to the
      // night model at 06:40. Re-sampled between batches instead, so the
      // moment the shift ends the remaining files go to the day target — this
      // is what protects on-demand drives, which the sweep's abort deliberately
      // leaves running. The same check catches a model that came to be held
      // partway: the sweep itself is what uses up a subscription's quota.
      const retargetDue = async (): Promise<boolean> =>
        this.isNightShiftActive() !== night || (await deps.spendHeld?.()) === true;
      const syncDeps = async (): Promise<void> => {
        if (!(await retargetDue())) return;
        const now = this.isNightShiftActive();
        const shiftChanged = now !== night;
        night = now;
        const next = await buildDeps(now);
        if (next.held) {
          deps = next;
          log.info(`[enrich] ${projectId}: ${NIGHT_HELD}`);
          return;
        }
        // No day-side target (no local model configured, no Boekwachter pin)
        // means the night override was the ONLY thing making this drive
        // possible. Stop rather than grind the remaining files through the
        // no-op summarizer and burn their attempt caps on empty output.
        if ((deps.model || deps.held) && !next.model) {
          standDown = true;
          log.info(`[enrich] ${projectId}: night shift ended and no day target — stopping drive`);
          return;
        }
        deps = next;
        const why = shiftChanged
          ? `night shift ${now ? 'started' : 'ended'} mid-drive`
          : 'the night model is held for its quota, its spending limit or your permission';
        log.info(
          `[enrich] ${projectId}: ${why} — ` +
            `enriching with ${deps.model ?? 'the default target'} from here`,
        );
      };
      const gezel = { gezelId: boekwachter.id, gezelName: boekwachter.name };
      const batch = full ? NIGHT_BATCH : BATCH;
      // Full-bore fills the target's queue: dispatch width-many per-file
      // scans at once (the live queue concurrency — 4 on a codex-style CLI
      // pool, the batch width on a local engine) and drain-refill so the
      // pool stays full instead of tapering to zero at each batch tail.
      // Pause and progress keep their per-batch cadence via the drain
      // callbacks. Background stays serial; the media tier below stays
      // serial too — its producers are the local vision/STT stacks, not
      // the summarizer target this width describes.
      // Read off `deps` at call time, not once: a mid-drive retarget changes
      // the queue width along with the model.
      const driveOpts = (phase: 'enrich' | 'review') => {
        const drivePool =
          full && deps.oneShotWidth ? { concurrency: deps.oneShotWidth } : undefined;
        return drivePool
          ? {
              ...drivePool,
              drain: {
                shouldStop: async () => (await halt()) || (await retargetDue()),
                onProgress: ({ files }: { files: number }) =>
                  this.events?.publishGlobalEvent({
                    type: 'index_progress',
                    phase,
                    state: 'progress',
                    projectId,
                    detail: `${files} files ${phase === 'enrich' ? 'enriched' : 'reviewed'}`,
                    ...gezel,
                  }),
              },
            }
          : undefined;
      };
      const rubrics: Map<string, ResolvedRubric> =
        deps.model && reviews
          ? await resolveRubrics(this.store).catch(() => new Map<string, ResolvedRubric>())
          : new Map<string, ResolvedRubric>();

      if (this.shadowProducers) {
        for (;;) {
          await syncDeps();
          if (await halt()) return;
          const sh = await this.contentIndex
            .aiShadows(
              projectId,
              {
                ...this.shadowProducers,
                ...(deps.provenance ? { provenance: deps.provenance } : {}),
              },
              batch,
            )
            .catch(() => null);
          if (!sh || sh.files === 0) break;
          this.events?.publishGlobalEvent({
            type: 'index_progress',
            phase: 'shadow',
            state: 'progress',
            projectId,
            detail: `${sh.produced} media files described`,
            ...gezel,
          });
        }
      }
      // Describing media above runs on this computer whatever is held; from
      // here on every step is a call to the summarizer.
      for (;;) {
        await syncDeps();
        if (deps.held || (await halt())) return;
        const r = await this.contentIndex
          .enrich(projectId, deps, batch, driveOpts('enrich'))
          .catch(() => null);
        if (!r || r.files === 0) break;
        this.events?.publishGlobalEvent({
          type: 'index_progress',
          phase: 'enrich',
          state: 'progress',
          projectId,
          detail: `${r.files} files enriched`,
          ...gezel,
        });
      }
      await syncDeps();
      if (deps.held || (await halt())) return;
      await this.contentIndex.enrichAreas(projectId, deps).catch(() => null);
      if (await halt()) return;
      if (rubrics.size > 0) {
        let stored = 0;
        for (;;) {
          await syncDeps();
          if (deps.held || (await halt())) return;
          const r = await this.contentIndex
            .review(projectId, deps, batch, rubrics, driveOpts('review'))
            .catch(() => null);
          stored += r?.reviewed ?? 0;
          if (!r || r.files === 0) break;
          this.events?.publishGlobalEvent({
            type: 'index_progress',
            phase: 'review',
            state: 'progress',
            projectId,
            detail: `${r.files} files reviewed`,
            ...gezel,
          });
        }
        await this.logReviewDrain(projectId, boekwachter, deps, stored);
      }
      log.info(`[enrich] ${projectId}: ${opts.intensity} drive complete`);
    } finally {
      label('ended', full ? 'Full index catch-up finished' : 'Index catch-up finished');
    }
  }

  /** Exposed for tests: run one batch ignoring the timers (still idle-gated). */
  async tick(): Promise<void> {
    if (this.stopping) return;
    if (this.running) return;
    // An on-demand drive is already the bulk consumer of the engine — the
    // background loop stands down until it finishes.
    if (this.drives.size > 0) return;
    if (await this.isPaused()) return;
    if (await this.isBackgroundHeld()) return;
    if (this.stopping) return;
    if (!this.isIdle()) return;
    this.running = true;
    this.activity = {
      id: 'index-enrichment',
      title: 'Workspace indexing',
      detail: 'Checking projects for new files',
    };
    try {
      const night = this.isNightShiftActive();
      const batch = night ? NIGHT_BATCH : BATCH;
      const deadline = night ? Date.now() + NIGHT_TICK_BUDGET_MS : null;
      const projects = await this.store.listProjects().catch(() => []);
      // Read once per tick, not per project: the answer is install-wide.
      const aiTiers = await this.aiTiersAllowed();
      let didWork = false;
      for (const p of projects) {
        if (this.stopping) return;
        // `indexingEnabled: false` is a full workspace-index opt-out, not
        // merely a request to skip the cheap structural pass. Do not consume
        // an older on-disk index if the project was disabled after a scan.
        if (p.indexingEnabled === false) continue;
        if (night && !projectNightWorkEnabled(p)) continue;
        if (this.chat.isProjectActive(p.id)) continue;
        // Always-on embed-only tier, ahead of the roster gate: the embedder
        // is local and LLM-free, so every indexing-enabled project gets
        // semantic search — recruiting a Boekwachter upgrades it with
        // summaries/reviews/media rather than gating it.
        if (!embeddingsDisabledReason()) {
          const embedded = await this.contentIndex
            .embedOnly(p.id, night ? NIGHT_BATCH : EMBED_ONLY_BATCH)
            .catch(() => null);
          if (embedded && embedded.embedded > 0) {
            didWork = true;
            log.info(`[enrich] ${p.id}: ${embedded.embedded} files embed-only (semantic search)`);
            this.events?.publishGlobalEvent({
              type: 'index_progress',
              phase: 'enrich',
              state: 'progress',
              projectId: p.id,
              detail: `${embedded.embedded} files embedded for search`,
            });
          }
        }
        if (this.stopping) return;
        // Always-on image-embed tier (lane A), same pre-roster slot and the
        // same governance containment as the drive path: local worker only,
        // upstream of every model-routing seam.
        if (imageEmbedAvailability().ok) {
          const imgs = await this.contentIndex
            .embedImages(p.id, night ? IMAGE_EMBED_NIGHT_BATCH : IMAGE_EMBED_BATCH)
            .catch(() => null);
          if (imgs && imgs.embedded > 0) {
            didWork = true;
            log.info(`[enrich] ${p.id}: ${imgs.embedded} images embedded (visual similarity)`);
            this.events?.publishGlobalEvent({
              type: 'index_progress',
              phase: 'enrich',
              state: 'progress',
              projectId: p.id,
              detail: `${imgs.embedded} images embedded for visual similarity`,
            });
          }
        }
        if (this.stopping) return;
        // Audio/video windows (media search): heavier per file, so a small
        // batch per tick; the lane opens once the audio encoder and ffmpeg are there.
        if (await this.audioVideoReady(p.id)) {
          const av = await this.contentIndex
            .embedAudioVideo(p.id, night ? AUDIO_VIDEO_NIGHT_BATCH : AUDIO_VIDEO_BATCH)
            .catch(() => null);
          if (av && av.embedded > 0) {
            didWork = true;
            log.info(`[enrich] ${p.id}: ${av.embedded} audio/video files embedded (media search)`);
          }
        }
        if (this.stopping) return;
        // Face tier (lane B) — biometric opt-in, same local-only slot.
        if (
          (await this.faceRecognitionEnabled()) &&
          (await this.contentIndex.ensureFaceModelsInstalled().catch(() => false))
        ) {
          const fr = await this.contentIndex.faceIndex(p.id, FACE_BATCH).catch(() => null);
          if (fr && fr.faces > 0) {
            didWork = true;
            log.info(`[enrich] ${p.id}: ${fr.faces} faces indexed in ${fr.files} images`);
            this.events?.publishGlobalEvent({
              type: 'index_progress',
              phase: 'enrich',
              state: 'progress',
              projectId: p.id,
              detail: `${fr.files} images checked for people`,
            });
          }
        }
        // Same boundary as `runDrive`: the local tiers above ran for every
        // project, the model-backed tiers below stand down unless the
        // engagement mode allows task work.
        if (!aiTiers) continue;
        // Roster presence is the explicit opt-in for AI indexing (summaries,
        // reviews, media). The cheap WorkspaceIndexManager scan and the
        // embed-only tier above run independently for every project.
        const boekwachter = await this.resolveBoekwachter(p.id);
        if (!boekwachter) continue;
        if (this.stopping) return;
        this.activity = {
          id: 'index-enrichment',
          title: 'Workspace indexing',
          detail: 'Studying workspace files',
          projectId: p.id,
          ...(p.name ? { projectName: p.name } : {}),
        };
        const deps = await this.buildDeps(night, boekwachter, p.id);
        const rubrics: Map<string, ResolvedRubric> = deps.model
          ? await resolveRubrics(this.store).catch(() => new Map<string, ResolvedRubric>())
          : new Map<string, ResolvedRubric>();
        // AI-shadow tier first: a produced description/transcript immediately
        // joins the enrichment work-list below, so one tick can take an image
        // from "filename only" to summarized + embedded. Small batches —
        // vision + STT calls are heavy.
        if (this.shadowProducers) {
          this.activity = {
            id: 'index-enrichment',
            title: 'Workspace indexing',
            detail: 'Describing images and transcribing audio',
            projectId: p.id,
            ...(p.name ? { projectName: p.name } : {}),
          };
          const sh = await this.contentIndex
            .aiShadows(
              p.id,
              {
                ...this.shadowProducers,
                ...(deps.provenance ? { provenance: deps.provenance } : {}),
              },
              night ? 5 : 2,
            )
            .catch(() => null);
          if (sh && sh.produced > 0) {
            didWork = true;
            log.info(`[enrich] ${p.id}: ${sh.produced} shadow files (${sh.called} model calls)`);
            this.events?.publishGlobalEvent({
              type: 'index_progress',
              phase: 'shadow',
              state: 'progress',
              projectId: p.id,
              detail: `${sh.produced} media files described`,
              gezelId: boekwachter.id,
              gezelName: boekwachter.name,
            });
          }
        }
        if (deps.held) {
          log.debug(`[enrich] ${p.id}: ${NIGHT_HELD}`);
          continue;
        }
        let drained = false;
        for (;;) {
          if (this.stopping) return;
          if (this.chat.isAnyActive()) return; // yield to live work immediately
          if (await deps.spendHeld?.()) return; // the next tick picks another model or waits
          const r = await this.contentIndex.enrich(p.id, deps, batch).catch(() => null);
          const files = r?.files ?? 0;
          if (files > 0) {
            didWork = true;
            log.info(
              `[enrich] ${p.id}: ${files} files, ${r!.summarized} summaries, ${r!.embedded} vectors`,
            );
            this.events?.publishGlobalEvent({
              type: 'index_progress',
              phase: 'enrich',
              state: 'progress',
              projectId: p.id,
              detail: `${files} files enriched`,
              gezelId: boekwachter.id,
              gezelName: boekwachter.name,
            });
          }
          if (files === 0) {
            drained = r !== null;
            break;
          }
          if (!night) break; // day: one batch per project per tick
          if (deadline && Date.now() >= deadline) return;
        }
        if (drained) {
          // Saved web pages get a synopsis once the project's own files are
          // done; their text is a connector's, so it waits its turn.
          const pages = await summarizeWebPages(
            this.contentIndex.webPageSummaryHost(p.id),
            deps,
            batch,
          ).catch(() => null);
          if (pages && pages.summaries.length > 0) {
            didWork = true;
            log.info(`[enrich] ${p.id}: ${pages.summaries.length} saved page synopses`);
            this.onWebPageSummaries?.(p.id, pages.summaries);
          }
          // File tier done for this project → hash-gated deep pass (folder +
          // architecture rollups). Costs nothing when nothing changed.
          this.activity = {
            id: 'index-enrichment',
            title: 'Workspace indexing',
            detail: 'Updating the project map',
            projectId: p.id,
            ...(p.name ? { projectName: p.name } : {}),
          };
          const areas = await this.contentIndex.enrichAreas(p.id, deps).catch(() => null);
          if (areas && (areas.areasUpdated > 0 || areas.architectureUpdated)) {
            didWork = true;
            log.info(
              `[enrich] ${p.id}: ${areas.areasUpdated} area summaries${areas.architectureUpdated ? ' + architecture note' : ''}`,
            );
            this.events?.publishGlobalEvent({
              type: 'index_progress',
              phase: 'enrich',
              state: 'ended',
              projectId: p.id,
              detail: `${areas.areasUpdated} folder summaries${areas.architectureUpdated ? ' + architecture note' : ''}`,
              gezelId: boekwachter.id,
              gezelName: boekwachter.name,
            });
          }
          // Review tier — strictly behind summaries + areas: the summary/
          // embedding pipeline feeds search coverage (the benchmarked metric)
          // and must never wait behind reviews.
          if (rubrics.size > 0) {
            this.activity = {
              id: 'index-enrichment',
              title: 'Workspace indexing',
              detail: 'Reviewing indexed files',
              projectId: p.id,
              ...(p.name ? { projectName: p.name } : {}),
            };
            let storedThisTick = 0;
            for (;;) {
              if (this.stopping) return;
              if (this.chat.isAnyActive()) return; // yield to live work immediately
              if (await deps.spendHeld?.()) return;
              const r = await this.contentIndex
                .review(p.id, deps, batch, rubrics)
                .catch(() => null);
              const files = r?.files ?? 0;
              storedThisTick += r?.reviewed ?? 0;
              if (files > 0) {
                didWork = true;
                log.info(`[enrich] ${p.id}: ${files} files reviewed (${r!.reviewed} stored)`);
                this.events?.publishGlobalEvent({
                  type: 'index_progress',
                  phase: 'review',
                  state: 'progress',
                  projectId: p.id,
                  detail: `${files} files reviewed`,
                  gezelId: boekwachter.id,
                  gezelName: boekwachter.name,
                });
              }
              if (files === 0) break;
              if (!night) break; // day: one review batch per project per tick
              if (deadline && Date.now() >= deadline) return;
            }
            await this.logReviewDrain(p.id, boekwachter, deps, storedThisTick);
          }
        }
        if (!night && didWork) return; // day: one project's worth of work per tick
        if (deadline && Date.now() >= deadline) return;
      }
    } finally {
      this.activity = null;
      this.running = false;
    }
  }

  private isIdle(): boolean {
    if (this.chat.isAnyActive()) return false;
    // Night Shift is the explicit "do background work now" signal — skip the
    // OS-idle threshold so enrichment runs through the window without
    // waiting for the user to step away from the keyboard.
    if (this.isNightShiftActive()) return true;
    // A daemon that has never heard an idle report and only just booted is
    // NOT evidence of an away user — it is what login, install, and update
    // look like from a headless machine service. Enrichment one-shots
    // cold-load local models, so firing them in that window put a
    // multi-GB engine on the machine while the user was actively setting
    // it up. Wait out the grace; a genuinely headless always-on daemon
    // still gets its enrichment once the grace lapses.
    if (this.idle.unreportedBootGraceActive()) return false;
    const os = this.idle.osIdleSeconds();
    if (os !== null && os * 1000 < OS_IDLE_THRESHOLD_MS) return false;
    return true;
  }

  /** Resolve the configured summarizer (if any) + the always-local embedder. */
  private async buildDeps(
    nightShift: boolean,
    boekwachter: GezelDetail,
    projectId: string,
  ): Promise<EnrichDeps> {
    return buildEnrichDeps(this.store, this.chat, {
      nightShift,
      ...(this.nightSpendHold ? { nightSpendHold: this.nightSpendHold } : {}),
      ambient: true,
      boekwachter,
      projectId,
    });
  }
}

function unref(timer: ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>): void {
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref();
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
