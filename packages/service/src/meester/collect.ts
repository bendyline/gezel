import { createHash } from 'node:crypto';
import {
  type HistoryEvent,
  type HistoryEventKind,
  type Project,
  type Task,
  isSharedLibraryProject,
  projectAllowsUnattendedWork,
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
        .listEvents({ projectId: project.id, from, limit: MAX_EVENTS_PER_PROJECT * 2 })
        .catch(() => [] as HistoryEvent[]),
      deps.store.listSessions({ projectId: project.id }).catch(() => []),
    ]);
    // "Your work is ready" cards ask nothing of anyone.
    const pending = questions.filter((q) => !q.answer && q.intent?.kind !== 'task-finished');
    const voorman = project.voormanGezelId
      ? await deps.store.getGezel(project.voormanGezelId).catch(() => null)
      : null;
    out.push({
      project,
      lastActivityAt,
      voormanName: voorman?.name ?? null,
      // The runtime's own night work is not the person's to follow up on: the
      // status line drafted chores about paused fix sweeps (2026-10-09).
      openTasks: tasks
        .filter((t) => t.status === 'active' || t.status === 'paused' || t.status === 'draft')
        .filter(
          (t) =>
            unattendedNightWork(t, tasks.find((p) => p.ref === t.parentTaskRef) ?? null) === null,
        )
        .slice(0, MAX_TASKS_PER_PROJECT),
      pendingQuestions: pending.length,
      pendingQuestionIds: pending.map((q) => q.id),
      events: rawEvents
        .filter((e) => !opts.excludeEventKinds.includes(e.kind))
        .filter((e) => {
          const ref = (e.details as { taskRef?: unknown } | undefined)?.taskRef;
          const task = typeof ref === 'string' ? tasks.find((t) => t.ref === ref) : undefined;
          return (
            !task ||
            unattendedNightWork(task, tasks.find((p) => p.ref === task.parentTaskRef) ?? null) ===
              null
          );
        })
        .slice(0, MAX_EVENTS_PER_PROJECT),
      sessionTitles: sessions
        .slice()
        .sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : -1))
        .slice(0, MAX_SESSIONS_PER_PROJECT)
        .map((s) => s.title),
    });
  }
  return out;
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

/** One markdown section per project — the shared prompt-input body. */
export function renderProjectContextSections(candidates: ProjectContext[]): string[] {
  return candidates.map((c) => {
    const lines: string[] = projectIntro(c.project);
    if (c.voormanName) lines.push(`Crew lead: ${c.voormanName}`);
    if (c.lastActivityAt) lines.push(`Last activity: ${c.lastActivityAt}`);
    if (c.pendingQuestions > 0) {
      lines.push(`${c.pendingQuestions} question(s) waiting on the user.`);
    }
    if (c.openTasks.length > 0) {
      lines.push('Open tasks:', ...c.openTasks.map((t) => `- [${t.status}] ${t.ref} ${t.title}`));
    }
    if (c.events.length > 0) {
      lines.push('Recent activity:', ...c.events.map((e) => `- ${e.at.slice(0, 16)} ${e.summary}`));
    }
    if (c.sessionTitles.length > 0) {
      lines.push('Recent chats:', ...c.sessionTitles.map((t) => `- ${t}`));
    }
    return lines.join('\n');
  });
}
