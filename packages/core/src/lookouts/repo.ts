import {
  LOOKOUT_FOLLOW_UP_ACTIONS,
  type Lookout,
  type LookoutCondition,
  type LookoutCounter,
} from '../schemas/lookout.js';
import { type LookoutHoldReason, currentCounter, withinActiveHours } from './admission.js';

/**
 * Repo lookouts: a pull request opening or gaining commits.
 *
 * A camera's episode and a website's pass are over once they are seen. A pull
 * request is still there on the next look, so a repo lookout works from
 * state, not from events: it remembers, per pull request, the commit it last
 * acted on, and each pass asks which open pull requests are ahead of that.
 * Whatever a limit holds back (a run still going, a cooldown, the day's
 * count, the wrong hour) is still ahead on the next pass, so nothing is lost,
 * and a pull request pushed three times while a review ran is reviewed once,
 * at its newest commit. A restart needs no replay for the same reason.
 *
 * Model-free like the other sources. Only the number and the commit, which
 * the runtime read from the API, decide anything; the title is carried along
 * as untrusted text for the alert.
 */

/** One open pull request as a pass listed it. */
export interface RepoPull {
  number: number;
  /** The commit its branch points at. */
  headSha: string;
  draft: boolean;
  /** Untrusted: written by whoever opened the pull request. */
  title: string;
}

/** The open pull requests of one repository, as one pass found them. */
export interface RepoLookoutSnapshot {
  projectId: string;
  bindingId: string;
  at: string;
  /** The repository as a person reads it (`owner/name`). */
  repoLabel: string;
  /** Newest activity first, as the listing returns them. */
  pulls: RepoPull[];
  /** The listing held every open pull request, so one missing from it has closed. */
  complete: boolean;
  /** Artifact-relative folder holding the mirrored pull requests (`data/github-pulls`). */
  corpusDir?: string;
  /** Pull requests the connection mirrors; only these have a saved copy. */
  mirrored?: number[];
}

export type RepoPullEvent = 'opened' | 'updated';

export interface RepoCandidate {
  pull: RepoPull;
  event: RepoPullEvent;
}

type PullRequestCondition = Extract<LookoutCondition, { kind: 'pull-request' }>;

/** Pull requests remembered per lookout when the listing cannot say which closed. */
const SUBJECTS_KEPT = 300;

const COMMIT_SHA = /^[0-9a-f]{7,64}$/i;

export function repoSubjectKey(number: number): string {
  return `pr-${number}`;
}

function capSubjects(subjects: Record<string, string>): Record<string, string> {
  const keys = Object.keys(subjects);
  if (keys.length <= SUBJECTS_KEPT) return subjects;
  const numberOf = (key: string) => Number(key.slice(3)) || 0;
  const kept = keys.sort((a, b) => numberOf(b) - numberOf(a)).slice(0, SUBJECTS_KEPT);
  return Object.fromEntries(kept.map((key) => [key, subjects[key] as string]));
}

/**
 * What a lookout has left to act on in a snapshot, oldest activity first, and
 * its memory brought up to date: closed pull requests forgotten, and changes
 * its condition does not ask about marked as seen. The first look at a
 * repository only takes stock, so arming a lookout never starts work on the
 * pull requests that were already open.
 */
export function repoLookoutCandidates(
  condition: PullRequestCondition,
  memory: Readonly<Record<string, string>> | undefined,
  snapshot: Pick<RepoLookoutSnapshot, 'pulls' | 'complete'>,
): { subjects: Record<string, string>; candidates: RepoCandidate[] } {
  const listed = snapshot.pulls.filter(
    (pull) => Number.isSafeInteger(pull.number) && pull.number > 0 && COMMIT_SHA.test(pull.headSha),
  );
  const watched = (pull: RepoPull) => !pull.draft || condition.includeDrafts;
  if (!memory) {
    const subjects: Record<string, string> = {};
    for (const pull of listed) {
      if (watched(pull)) subjects[repoSubjectKey(pull.number)] = pull.headSha;
    }
    return { subjects: capSubjects(subjects), candidates: [] };
  }

  const open = new Set(listed.map((pull) => repoSubjectKey(pull.number)));
  const subjects: Record<string, string> = {};
  for (const [key, sha] of Object.entries(memory)) {
    if (snapshot.complete && !open.has(key)) continue;
    subjects[key] = sha;
  }
  const candidates: RepoCandidate[] = [];
  for (const pull of [...listed].reverse()) {
    // A draft is left as it was last seen, so leaving draft reads as opened
    // (or, for one already reviewed, as having new commits).
    if (!watched(pull)) continue;
    const key = repoSubjectKey(pull.number);
    const seen = subjects[key];
    if (seen === pull.headSha) continue;
    const event: RepoPullEvent = seen === undefined ? 'opened' : 'updated';
    if (condition.events.includes(event)) candidates.push({ pull, event });
    else subjects[key] = pull.headSha;
  }
  return { subjects: capSubjects(subjects), candidates };
}

/** What the manager knows that the lookout's own counter does not. */
export interface RepoAdmissionContext {
  /** A run this lookout started is still going. */
  busy: boolean;
  /** The install reached today's ceiling on lookout firings. */
  firingsExhausted: boolean;
  /** The install reached today's ceiling on AI follow-ups. */
  followUpsExhausted: boolean;
}

export type RepoLookoutDecision =
  | { fire: true; counter: LookoutCounter; pull: RepoPull; event: RepoPullEvent }
  | { fire: false; reason: LookoutHoldReason; counter?: LookoutCounter };

/**
 * Whether a repo lookout acts on a snapshot, and on which pull request. At
 * most one per call; the manager calls again for the next. Save the returned
 * counter whatever the verdict: it carries the lookout's memory.
 *
 * Off and snoozed skip what happened meanwhile (the person said "not these").
 * Every other hold leaves the pull request for a later pass. A lookout that
 * starts AI work also waits on the follow-up limits here, before anything is
 * marked, so a review the day's budget cannot cover is done tomorrow instead
 * of never.
 */
export function admitRepoLookout(
  lookout: Lookout,
  stored: LookoutCounter | undefined,
  snapshot: RepoLookoutSnapshot,
  now: Date,
  ctx: RepoAdmissionContext,
): RepoLookoutDecision {
  if (lookout.source.kind !== 'repo' || lookout.source.bindingId !== snapshot.bindingId) {
    return { fire: false, reason: 'no-match' };
  }
  const condition = lookout.condition;
  if (condition.kind !== 'pull-request') return { fire: false, reason: 'no-match' };

  const counter = currentCounter(stored, now);
  const { subjects, candidates } = repoLookoutCandidates(condition, counter.subjects, snapshot);
  counter.subjects = subjects;

  const armed = lookout.state === 'armed' && lookout.enabled;
  const snoozed = Boolean(lookout.snoozedUntil && Date.parse(lookout.snoozedUntil) > now.getTime());
  if (!armed || snoozed) {
    for (const { pull } of candidates) subjects[repoSubjectKey(pull.number)] = pull.headSha;
    return { fire: false, reason: armed ? 'snoozed' : 'not-armed', counter };
  }

  const next = candidates[0];
  if (!next) return { fire: false, reason: 'no-match', counter };
  if (!withinActiveHours(lookout.activeHours, now)) {
    return { fire: false, reason: 'outside-hours', counter };
  }
  if (ctx.busy && lookout.actions.some((action) => action.kind === 'run-craftbook')) {
    return { fire: false, reason: 'busy', counter };
  }
  if (
    counter.lastFiredAt &&
    now.getTime() - Date.parse(counter.lastFiredAt) < lookout.limits.cooldownMinutes * 60_000
  ) {
    return { fire: false, reason: 'cooldown', counter };
  }
  if (ctx.firingsExhausted || counter.fired >= lookout.limits.maxPerDay) {
    return { fire: false, reason: 'daily-limit', counter };
  }
  // A lookout whose follow-ups are set to none still tells the person.
  const followUps = lookout.limits.followUpsPerDay;
  if (
    followUps > 0 &&
    lookout.actions.some((action) => LOOKOUT_FOLLOW_UP_ACTIONS.has(action.kind)) &&
    (ctx.followUpsExhausted || counter.followUps >= followUps)
  ) {
    return { fire: false, reason: 'daily-limit', counter };
  }

  subjects[repoSubjectKey(next.pull.number)] = next.pull.headSha;
  counter.fired += 1;
  counter.lastFiredAt = now.toISOString();
  return { fire: true, counter, pull: next.pull, event: next.event };
}

/** What happened, in words the runtime wrote: the number is ours, the title is not. */
export function repoEventWords(pull: Pick<RepoPull, 'number'>, event: RepoPullEvent): string {
  return event === 'opened'
    ? `Pull request ${pull.number} opened`
    : `Pull request ${pull.number} has new commits`;
}

/**
 * The craftbook parameters a pull request event supplies. Only values the
 * runtime read as structured data; nobody's prose becomes a parameter.
 */
export function repoEventParams(pull: Pick<RepoPull, 'number'>): Record<string, string> {
  return { number: String(pull.number) };
}

/** One firing's identity: a pull request at a commit. */
export function repoEpisodeId(pull: Pick<RepoPull, 'number' | 'headSha'>): string {
  return `${repoSubjectKey(pull.number)}@${pull.headSha.slice(0, 12)}`;
}
