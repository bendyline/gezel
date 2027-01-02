import { createHash } from 'node:crypto';
import {
  type HistoryEvent,
  type HistoryEventKind,
  type Project,
  type Task,
  isSharedLibraryProject,
  projectAllowsUnattendedWork,
  resolvePromptTimeZone,
} from '@bendyline/gezel';
import type { ActivityTracker } from '../fs/activity-tracker.js';
import type { Store } from '../fs/store.js';
import type { HistoryManager } from '../history/manager.js';
import { unattendedNightWork } from '../tasks/unattended.js';

/**
 * Cross-project survey shared by the meester's ambient generators (the
 * status report and the ambient dashboard): every ambient-work project
 * with its recent activity, open tasks, pending questions, history
 * events, and chat titles, capped per project so the prompt stays flat.
 */

export const MAX_EVENTS_PER_PROJECT = 15;
export const MAX_TASKS_PER_PROJECT = 8;
export const MAX_SESSIONS_PER_PROJECT = 5;
export const EVENT_WINDOW_MS = 48 * 60 * 60_000;

/**
 * Nothing the person did or would follow up on: bookkeeping about a prompt,
 * and the night's own tally, which the morning card reports.
 */
const RUNTIME_ONLY_KINDS: ReadonlySet<HistoryEventKind> = new Set<HistoryEventKind>([
  'night-shift.window-settled',
  'prompt.compiled',
  'retrieval.context-injected',
]);

export interface ProjectContext {
  project: Project;
  lastActivityAt: string | null;
  voormanName: string | null;
  openTasks: Task[];
  pendingQuestions: number;
  /** Ids of the pending questions counted in `pendingQuestions`. */
  pendingQuestionIds: string[];
  events: HistoryEvent[];
  sessionTitles: string[];
}

export interface CollectProjectContextsDeps {
  store: Store;
  history: HistoryManager;
  activity: ActivityTracker;
}

export interface CollectProjectContextsOptions {
  now: Date;
  /**
   * Event kinds invisible to this caller — always its own generated
   * kind, or every run would see "new activity" it produced itself and
   * the input hash would never converge (the digest-generator lesson).
   */
  excludeEventKinds: readonly HistoryEventKind[];
}

export async function collectProjectContexts(
  deps: CollectProjectContextsDeps,
  opts: CollectProjectContextsOptions,
): Promise<ProjectContext[]> {
  const projects = await deps.store.listProjects().catch(() => [] as Project[]);
  // The shared library is a reference shelf, not a jobsite: it has no
  // voorman, no progress to chase, and an ambient check-in saying so
  // every idle period is pure noise. Deliberate task work filed there
  // still runs — only these ambient surveys skip it.
  const ambient = projects.filter(
    (p) => projectAllowsUnattendedWork(p) && !isSharedLibraryProject(p),
  );
  const from = new Date(opts.now.getTime() - EVENT_WINDOW_MS).toISOString();
  const out: ProjectContext[] = [];
  for (const project of ambient) {
    const [lastActivityAt, tasks, questions, rawEvents, sessions] = await Promise.all([
      deps.activity.lastActivityAt(project.id),
      deps.store.listProjectTasks(project.id).catch(() => [] as Task[]),
      deps.store.listProjectQuestions(project.id).catch(() => []),
      deps.history
        .listEvents({ projectId: project.id, from, limit: MAX_EVENTS_PER_PROJECT * 4 })
        .catch(() => [] as HistoryEvent[]),
      deps.store.listSessions({ projectId: project.id }).catch(() => []),
    ]);
    // "Your work is ready" cards ask nothing of anyone.
    const pending = questions.filter((q) => !q.answer && q.intent?.kind !== 'task-finished');
    // The runtime's own night work is not the person's to follow up on. The
    // status line drafted chores about paused fix sweeps (2026-10-09), and told
    // a new install that its "night-shift oversight review is ready" from the
    // task's own creation event (2027-01-02), so its events and chats go too.
    const nightRefs = new Set(
      tasks
        .filter(
          (t) =>
            unattendedNightWork(t, tasks.find((p) => p.ref === t.parentTaskRef) ?? null) !== null,
        )
        .map((t) => t.ref),
    );
    const ownSessions = sessions.filter((s) => !s.taskRef || !nightRefs.has(s.taskRef));
    const nightSessions = new Set(
      sessions.filter((s) => s.taskRef && nightRefs.has(s.taskRef)).map((s) => s.id),
    );
    const voorman = project.voormanGezelId
      ? await deps.store.getGezel(project.voormanGezelId).catch(() => null)
      : null;
    out.push({
      project,
      lastActivityAt,
      voormanName: voorman?.name ?? null,
      openTasks: tasks
        .filter((t) => t.status === 'active' || t.status === 'paused' || t.status === 'draft')
        .filter((t) => !nightRefs.has(t.ref))
        .slice(0, MAX_TASKS_PER_PROJECT),
      pendingQuestions: pending.length,
      pendingQuestionIds: pending.map((q) => q.id),
      events: rawEvents
        .filter((e) => !opts.excludeEventKinds.includes(e.kind) && !RUNTIME_ONLY_KINDS.has(e.kind))
        .filter((e) => !eventTaskRefs(e).some((ref) => nightRefs.has(ref)))
        .filter((e) => !nightSessions.has(String(e.details?.sessionId ?? '')))
        .slice(0, MAX_EVENTS_PER_PROJECT),
      sessionTitles: ownSessions
        .slice()
        .sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1))
        .slice(0, MAX_SESSIONS_PER_PROJECT)
        .map((s) => s.title),
    });
  }
  return out;
}

/** The tasks an event is about: TaskManager writes `ref`, everything else `taskRef`. */
function eventTaskRefs(event: HistoryEvent): string[] {
  const { ref, taskRef, parentRef } = event.details ?? {};
  return [ref, taskRef, parentRef].filter((value) => typeof value === 'string');
}

/**
 * Whether the person has anything here yet. A new install holds only Default
 * and what the runtime filed in it, and a status line about that is the app
 * talking about itself.
 */
export function holdsPersonsWork(candidate: ProjectContext): boolean {
  return (
    candidate.project.id !== 'default' ||
    candidate.openTasks.length > 0 ||
    candidate.pendingQuestions > 0 ||
    candidate.sessionTitles.length > 0
  );
}

/**
 * Change fingerprint over what the prompt actually sees. Two runs over
 * an unchanged workshop hash identically and skip the second LLM call.
 */
export function hashProjectContexts(candidates: ProjectContext[]): string {
  const lines = candidates.flatMap((c) => [
    `${c.project.id}:${c.lastActivityAt ?? ''}`,
    ...c.openTasks.map((t) => `${t.ref}:${t.status}`),
    ...c.events.map((e) => e.id),
  ]);
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/**
 * Default's name and seeded description ("The default project for
 * general-purpose chats.") mean nothing to the person, and the status line
 * repeated them: "Project Default is waiting for your input!" (2026-10-31).
 * It holds what they asked for outside any project, so it is introduced as
 * that.
 */
function projectIntro(project: Project): string[] {
  if (project.id === 'default') {
    return [
      `## Everyday requests (id: ${project.id})`,
      'What the user asked for outside any project. Call it "your everyday requests" or name the work itself, never a project and never "Default".',
    ];
  }
  return [
    `## Project "${project.name}" (id: ${project.id})`,
    ...(project.description ? [project.description] : []),
  ];
}

/** Ids and task refs are for the JSON fields; people know work by its title. */
export const PERSON_FACING_IDS_RULE =
  'Never show a project id or task ref (like "default" or "squisq/18") in text the user reads; name projects and work by their titles.';

/**
 * "Jan 1, 9:31 PM" in the person's zone. History is kept in UTC, and a model
 * given UTC repeats it: a task drafted at 9:48 PM said "created at 05:31".
 */
function localMoment(iso: string, timeZone: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return (
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
      .format(at)
      // ICU separates "9:31" from "PM" with a narrow no-break space.
      .replace(/\u202f/g, ' ')
  );
}

/** One markdown section per project — the shared prompt-input body. */
export function renderProjectContextSections(
  candidates: ProjectContext[],
  timeZone: string = resolvePromptTimeZone(),
): string[] {
  return candidates.map((c) => {
    const lines: string[] = projectIntro(c.project);
    if (c.voormanName) lines.push(`Crew lead: ${c.voormanName}`);
    if (c.lastActivityAt) lines.push(`Last activity: ${localMoment(c.lastActivityAt, timeZone)}`);
    if (c.pendingQuestions > 0) {
      lines.push(`${c.pendingQuestions} question(s) waiting on the user.`);
    }
    if (c.openTasks.length > 0) {
      lines.push('Open tasks:', ...c.openTasks.map((t) => `- [${t.status}] ${t.ref} ${t.title}`));
    }
    if (c.events.length > 0) {
      lines.push(
        'Recent activity:',
        ...c.events.map((e) => `- ${localMoment(e.at, timeZone)}: ${e.summary}`),
      );
    }
    if (c.sessionTitles.length > 0) {
      lines.push('Recent chats:', ...c.sessionTitles.map((t) => `- ${t}`));
    }
    return lines.join('\n');
  });
}
