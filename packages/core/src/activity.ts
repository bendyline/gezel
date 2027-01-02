import type { ActivityItem, ActivityStatusResponse } from './schemas/activity.js';
import type { ProviderName } from './schemas/gezel.js';
import type { Question } from './schemas/question.js';
import type { QueueStatusResponse } from './schemas/queue-status.js';
import { type RequestTrack, requestUnderWay } from './schemas/request-track.js';
import { type Task, type TaskWaitState, taskEffectiveStatus } from './schemas/task.js';
import { taskActiveAssignee } from './task-execution.js';

export interface ActivityTurn {
  sessionId: string;
  gezelId: string;
  projectId: string;
  taskRef?: string;
  userText: string;
  startedAt: number;
  lastProgressAgoMs?: number;
  /** The engine is holding this turn (see the `engine_phase` event's `hold`). */
  engineHold?: 'behind' | 'yielding';
  providerName?: ProviderName;
}

export function isReadyQuestion(question: Question): boolean {
  return (
    question.intent?.kind === 'task-finished' || question.intent?.kind === 'night-shift-review'
  );
}

/** Runtime facts take precedence over durable lifecycle ("active" is not "running"). */
export function resolveActivity(input: {
  tasks: Task[];
  waiting: TaskWaitState[];
  questions: Question[];
  inflight: ActivityTurn[];
  queues: QueueStatusResponse;
  inactiveProjectIds?: Set<string>;
  sessionOwners?: Array<{
    sessionId: string;
    projectId: string;
    gezelId: string;
    taskRef?: string;
  }>;
  /** Each request becomes one row holding its tasks, sessions and questions. */
  requests?: readonly RequestTrack[];
}): ActivityStatusResponse {
  const { queues, tasks } = input;
  const questions = input.questions.filter((q) => !q.answer);
  const items = new Map<string, ActivityItem>();
  const taskByRef = new Map(tasks.map((t) => [t.ref, t]));
  const waits = new Map(input.waiting.map((w) => [w.ref, w]));
  const sessionOwners = new Map(input.sessionOwners?.map((owner) => [owner.sessionId, owner]));
  const taskBySession = new Map<string, string>();
  for (const w of input.waiting) if (w.sessionId) taskBySession.set(w.sessionId, w.ref);
  for (const t of input.inflight) if (t.taskRef) taskBySession.set(t.sessionId, t.taskRef);
  for (const s of input.sessionOwners ?? [])
    if (s.taskRef) taskBySession.set(s.sessionId, s.taskRef);
  for (const q of questions)
    if (q.taskRef && q.sessionId) taskBySession.set(q.sessionId, q.taskRef);
  const identity = (sessionId: string) => {
    const ref = taskBySession.get(sessionId);
    return ref ? `task:${ref}` : `session:${sessionId}`;
  };

  for (const task of tasks) {
    // A paused task, or one in a paused project, is not going to run until
    // someone resumes it. Listing it under Next buried live work beneath
    // every paused fanout shard; the Tasks view is where paused work lives.
    if (taskEffectiveStatus(task) !== 'active') continue;
    if (input.inactiveProjectIds?.has(task.projectId)) continue;
    if (task.origin?.kind === 'system-job') continue;
    // Fanout hosts coordinate their children; recurring hosts represent a
    // future run and belong under Next, never under Working by lifecycle alone.
    if (task.spawnsCraftbook && task.fanout && !task.cron) continue;
    const wait = waits.get(task.ref);
    const assignee = taskActiveAssignee(task);
    const step = task.craftbook.steps.find((candidate) => candidate.id === task.activeStepId);
    const item: ActivityItem = {
      id: `task:${task.ref}`,
      section: 'next',
      title: task.title,
      detail: step ? `Not running. Current step: ${step.name}.` : 'Not running.',
      projectId: task.projectId,
      taskRef: task.ref,
      questionIds: [],
      ...(assignee.kind === 'gezel' ? { gezelId: assignee.gezelId } : {}),
      ...(wait ? { since: wait.since, sessionId: wait.sessionId } : {}),
    };
    if (task.cron) {
      item.detail = task.cron.nextTickAt ? `Scheduled · ${task.cron.nextTickAt}` : 'Scheduled.';
      item.scheduled = true;
    } else if (assignee.kind === 'user') {
      item.section = 'needs-you';
      item.detail = step
        ? `Current step: ${step.name}. Waiting for your direction.`
        : 'Waiting for your direction.';
    } else if (wait) {
      switch (wait.reason) {
        case 'dispatching':
          item.section = 'working';
          item.detail = 'Starting…';
          break;
        case 'engagement-off':
        case 'engagement-paused':
          item.detail =
            wait.reason === 'engagement-off'
              ? 'AI work is off. Change Activity in Settings to let this start.'
              : 'Automatic work is paused. Gezel still replies when you ask.';
          item.heldByActivity = true;
          break;
        case 'night-shift':
          item.detail = queues.taskRunner.nightShift?.opensAt
            ? `Scheduled for Night Shift · ${queues.taskRunner.nightShift.opensAt}`
            : 'Scheduled for the next Night Shift.';
          item.scheduled = true;
          break;
        case 'night-quota':
          item.detail = wait.needsKeyPermission
            ? 'Waiting for your OK to use an OpenAI or Anthropic API key at night. Allow it in Settings → Night Shift.'
            : wait.needsSpendingLimit
              ? 'Waiting for a spending limit on your OpenRouter key. Set one, or allow night work without it, in Settings → OpenRouter.'
              : 'Waiting for the cloud quota reserve to free up.';
          item.scheduled = true;
          break;
        case 'provider-busy':
          item.detail = 'Waiting for other work to finish using the model.';
          break;
        default:
          item.detail = 'Queued. Waiting for earlier work to finish.';
      }
    }
    items.set(item.id, item);
  }

  const pendingSessions = new Set(
    Object.values(queues.providers).flatMap(
      (p) => p?.pending.flatMap((q) => (q.sessionId ? [q.sessionId] : [])) ?? [],
    ),
  );
  const runningIds = new Set([
    ...input.inflight
      .filter((turn) => !pendingSessions.has(turn.sessionId))
      .map((turn) => identity(turn.sessionId)),
    ...Object.values(queues.providers).flatMap(
      (state) =>
        state?.active.flatMap((row) => (row.sessionId ? [identity(row.sessionId)] : [])) ?? [],
    ),
  ]);
  for (const turn of input.inflight) {
    const id = identity(turn.sessionId);
    const existing = items.get(id);
    const waiting = pendingSessions.has(turn.sessionId);
    items.set(id, {
      ...existing,
      id,
      section: waiting ? 'next' : 'working',
      title:
        existing?.title ??
        (turn.taskRef ? taskByRef.get(turn.taskRef)?.title : undefined) ??
        (turn.userText.trim().slice(0, 180) || 'Conversation'),
      detail: waiting
        ? 'Waiting for a free model slot.'
        : turn.lastProgressAgoMs !== undefined
          ? turn.lastProgressAgoMs > 120_000
            ? 'Still active. No new progress reported in the last two minutes.'
            : 'Working on it.'
          : 'Starting the conversation…',
      projectId: turn.projectId,
      gezelId: turn.gezelId,
      sessionId: turn.sessionId,
      taskRef: turn.taskRef ?? existing?.taskRef,
      questionIds: [],
      since: new Date(turn.startedAt).toISOString(),
      heldByActivity: false,
      scheduled: false,
    });
  }

  // Add provider-only work, but never count a task's handoff, turn, and queue
  // slot as three jobs. Anonymous housekeeping is a single background row.
  let backgroundRunning = 0;
  let backgroundWaiting = 0;
  for (const state of Object.values(queues.providers)) {
    if (!state) continue;
    backgroundRunning += Math.max(0, state.running - state.active.length);
    backgroundWaiting += Math.max(
      0,
      state.queuedInteractive + state.queuedBackground - state.pending.length,
    );
    for (const row of state.active) {
      if (!row.sessionId) {
        backgroundRunning++;
        continue;
      }
      const id = identity(row.sessionId);
      const existing = items.get(id);
      if (existing) {
        // Keep live-turn progress detail when we already know this job is
        // working; the provider slot is corroboration, not a newer phase.
        if (existing.section !== 'working') existing.detail = 'Working on it.';
        existing.section = 'working';
        existing.sessionId = row.sessionId;
        existing.heldByActivity = false;
        existing.scheduled = false;
        continue;
      }
      const owner = sessionOwners.get(row.sessionId);
      items.set(id, {
        ...owner,
        id,
        section: 'working',
        title: row.job ?? row.actorLabel ?? 'Conversation',
        detail: 'Working on it.',
        sessionId: row.sessionId,
        gezelId: row.gezelId ?? owner?.gezelId,
        projectId: row.projectId ?? owner?.projectId,
        questionIds: [],
        since: new Date(Date.parse(queues.at) - row.runningForMs).toISOString(),
      });
    }
    for (const row of state.pending) {
      if (!row.sessionId) {
        backgroundWaiting++;
        continue;
      }
      const id = identity(row.sessionId);
      const existing = items.get(id);
      if (existing) {
        if (!runningIds.has(id) && existing.section !== 'needs-you') {
          existing.section = 'next';
          existing.detail = 'Waiting for a free model slot.';
          existing.sessionId = row.sessionId;
          existing.heldByActivity = false;
          existing.scheduled = false;
        }
        continue;
      }
      const owner = sessionOwners.get(row.sessionId);
      items.set(id, {
        ...owner,
        id,
        section: 'next',
        title: row.job ?? row.actorLabel ?? 'Conversation',
        detail: 'Waiting for a free model slot.',
        sessionId: row.sessionId,
        gezelId: row.gezelId ?? owner?.gezelId,
        projectId: row.projectId ?? owner?.projectId,
        questionIds: [],
      });
    }
  }
  if (backgroundRunning)
    items.set('background:running', {
      id: 'background:running',
      section: 'working',
      title: 'Background work',
      detail: `${backgroundRunning} background operation${backgroundRunning === 1 ? '' : 's'} running.`,
      questionIds: [],
    });
  if (backgroundWaiting)
    items.set('background:waiting', {
      id: 'background:waiting',
      section: 'next',
      title: 'Background work',
      detail: `${backgroundWaiting} background operation${backgroundWaiting === 1 ? '' : 's'} waiting.`,
      questionIds: [],
    });

  for (const queue of queues.sessions) {
    if (!queue.depth) continue;
    const id = identity(queue.sessionId);
    const existing = items.get(id);
    const detail = `${queue.depth} message${queue.depth === 1 ? '' : 's'} waiting in this conversation.`;
    if (existing) existing.detail += ` ${detail}`;
    else {
      const owner = sessionOwners.get(queue.sessionId);
      items.set(id, {
        ...owner,
        id,
        section: 'next',
        title: queue.nextPreview || 'Queued conversation',
        detail,
        sessionId: queue.sessionId,
        questionIds: [],
      });
    }
  }

  for (const q of questions) {
    const ready = isReadyQuestion(q);
    const taskRef = q.taskRef ?? taskBySession.get(q.sessionId);
    // A ready receipt must not hide a newer live turn for the same task.
    const id = ready
      ? `question:${q.id}`
      : taskRef
        ? `task:${taskRef}`
        : q.sessionId
          ? identity(q.sessionId)
          : `question:${q.id}`;
    const existing = items.get(id);
    items.set(id, {
      ...existing,
      id,
      section: ready ? 'ready' : 'needs-you',
      title:
        (taskRef && taskByRef.get(taskRef)?.title) ||
        existing?.title ||
        (ready ? 'Ready to review' : 'A question for you'),
      detail: ready ? 'Finished work to review.' : 'Waiting for your response.',
      projectId: q.projectId,
      gezelId: q.gezelId,
      taskRef,
      sessionId: q.sessionId || undefined,
      questionIds: [...(existing?.questionIds ?? []), q.id],
      since: existing?.since ?? q.createdAt,
    });
  }
  const rowed = input.requests?.length ? mergeRequests(items, input.requests) : new Set<string>();
  const live = input.requests?.filter(requestUnderWay);
  const earlier = (input.requests ?? [])
    .filter((r) => r.kind === 'work' && r.state === 'ready' && !r.trailing && !rowed.has(r.key))
    .sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)))
    .slice(0, ACTIVITY_EARLIER_LIMIT);
  return {
    items: [...items.values()],
    questions,
    queues,
    at: queues.at,
    ...(live?.length ? { requests: live } : {}),
    ...(earlier.length ? { earlier } : {}),
  };
}

/** How many finished requests the panel keeps on record once their result is put away. */
export const ACTIVITY_EARLIER_LIMIT = 12;

/** When a finished request's result was last written, else when it was asked for. */
function finishedAt(track: RequestTrack): string {
  return track.deliverable?.modifiedAt ?? track.at;
}

const REQUEST_SECTIONS: Readonly<Record<RequestTrack['state'], ActivityItem['section']>> = {
  'needs-you': 'needs-you',
  working: 'working',
  waiting: 'next',
  ready: 'ready',
  stopped: 'next',
};

/** "is drafting the invoices" → "Drafting the invoices". */
function requestDetail(track: RequestTrack): string {
  const doing = track.line?.doing.replace(/^is /, '') ?? '';
  const sentence = doing ? `${doing[0]!.toUpperCase()}${doing.slice(1)}.` : 'Ready to look at.';
  return track.eta && track.state !== 'ready' ? `${sentence} ${track.eta.text}.` : sentence;
}

/**
 * Fold every row that belongs to a request into one row for it: a task and
 * its shards, the step sessions running them, their questions, and the
 * finished-work receipt. A finished request adds a row only when it absorbed
 * one, so old work never floods Activity. Returns the requests given a row.
 */
function mergeRequests(
  items: Map<string, ActivityItem>,
  requests: readonly RequestTrack[],
): Set<string> {
  const rowed = new Set<string>();
  for (const track of requests) {
    const refs = new Set(track.taskRefs);
    const sessions = new Set([...track.liveSessionIds]);
    const absorbed: ActivityItem[] = [];
    for (const [id, item] of items) {
      const belongs =
        (item.taskRef && refs.has(item.taskRef)) ||
        (item.sessionId && sessions.has(item.sessionId) && !id.startsWith('background:'));
      if (!belongs) continue;
      absorbed.push(item);
      items.delete(id);
    }
    // A finished request keeps a row only for what it absorbed (its receipt);
    // a stopped one only for a question still open, since nothing else of it
    // is coming. Either way its tasks' own rows are gone with it.
    const asks =
      track.questionIds.length > 0 || absorbed.some((item) => item.questionIds.length > 0);
    if (!requestUnderWay(track) && (track.state === 'stopped' ? !asks : absorbed.length === 0)) {
      continue;
    }
    const since = absorbed
      .map((item) => item.since)
      .filter((at): at is string => Boolean(at))
      .sort()[0];
    rowed.add(track.key);
    const id = `request:${track.key}`;
    items.set(id, {
      id,
      section: track.trailing ? 'ready' : REQUEST_SECTIONS[track.state],
      title: track.summary,
      detail: requestDetail(track),
      projectId: track.projectId,
      sessionId: track.sessionId,
      ...(track.leadGezelId ? { gezelId: track.leadGezelId } : {}),
      ...(track.taskRefs[0] ? { taskRef: track.taskRefs[0] } : {}),
      questionIds: [...new Set([...track.questionIds, ...absorbed.flatMap((i) => i.questionIds)])],
      since: since ?? track.at,
      heldByActivity: absorbed.some((item) => item.heldByActivity),
      scheduled: track.state === 'waiting' && absorbed.every((item) => item.scheduled),
      requestKey: track.key,
    });
    // The parts still to start are what comes next, so they are listed under
    // Next, as one row for the request; the request stays under Working.
    const next = track.parts?.next;
    if (track.state === 'working' && !track.trailing && next?.length) {
      const queued = track.parts?.queued ?? next.length;
      items.set(`request-next:${track.key}`, {
        id: `request-next:${track.key}`,
        section: 'next',
        title: track.summary,
        detail: `${queued} ${queued === 1 ? 'part' : 'parts'} still to start.`,
        projectId: track.projectId,
        // No session: the request's own row stands for its thread.
        ...(track.leadGezelId ? { gezelId: track.leadGezelId } : {}),
        ...(track.taskRefs[0] ? { taskRef: track.taskRefs[0] } : {}),
        questionIds: [],
        since: since ?? track.at,
        upNextFor: track.key,
      });
    }
  }
  return rowed;
}
