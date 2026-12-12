import {
  type Project,
  type Task,
  type TaskDeliverable,
  isScheduleHost,
  taskEffectiveStatus,
  taskPersonName,
} from '@bendyline/gezel';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { DeliverableCard } from '../../components/DeliverableCard.js';
import { openSavedResult } from '../../components/nav-actions.js';
import { useAllChatEvents } from '../../components/use-chat-events.js';
import { useApiRead } from '../../data/index.js';
import { runtimeCapabilities } from '../../runtime-capabilities.js';

export interface SavedWork {
  taskRef?: string;
  project: Project;
  file: TaskDeliverable;
  title?: string | undefined;
  state: 'final' | 'draft';
  at: string;
  openLabel?: string;
  verifyFile?: boolean;
}

const pageSize = 6;
/** A file opened from here gets its project's room: the output pane steps aside for the visit. */
const RECENT_WORK_OPEN = { hideOutput: true } as const;
const key = (item: SavedWork) => JSON.stringify([item.project.id, item.file.kind, item.file.path]);

// A teacher can make a deck and an estimator can export a quote directly
// from their project page, without creating a task.
async function pageResults(project: Project): Promise<SavedWork[]> {
  const type = project.projectType?.id;
  if (type !== 'flashcards' && type !== 'quotes-and-bids') return [];
  const path = type === 'flashcards' ? 'deck.json' : 'quotes.json';
  const { content } = await api.readProjectWorkspaceFile(project.id, path);
  const data = JSON.parse(content);
  const board: TaskDeliverable = { kind: 'workspace', path, view: 'output-page' };
  if (type === 'flashcards') {
    if (!Array.isArray(data?.cards) || !data.cards.length || !runtimeCapabilities().htmlPreview)
      return [];
    return [
      {
        project,
        file: board,
        title:
          typeof data.subject === 'string' && data.subject.trim()
            ? `${data.subject} flashcards`
            : project.name,
        openLabel: 'Open deck',
        state: 'final',
        at: typeof data.updatedAt === 'string' ? data.updatedAt : project.updatedAt,
      },
    ];
  }
  if (!Array.isArray(data?.records) || !data.records.length) return [];
  const results: SavedWork[] = [];
  let latest = '';
  for (const record of data.records) {
    if (!record?.fields) continue;
    if (typeof record.updatedAt === 'string' && record.updatedAt > latest)
      latest = record.updatedAt;
    if (!Array.isArray(record.fields.exports)) continue;
    for (const [index, copy] of record.fields.exports.entries()) {
      if (
        typeof copy?.title !== 'string' ||
        typeof copy.at !== 'string' ||
        typeof copy.path !== 'string' ||
        !/^Quote exports\/q-\d+-[\w-]+\.md$/.test(copy.path)
      )
        continue;
      results.push({
        project,
        file: { kind: 'workspace', path: copy.path, modifiedAt: copy.at },
        title: `${copy.title} · exported copy ${index + 1}`,
        state: 'final',
        at: copy.at,
        verifyFile: true,
      });
    }
  }
  if (runtimeCapabilities().htmlPreview)
    results.push({
      project,
      file: board,
      title: 'Quote register',
      state: 'final',
      at: latest || project.updatedAt,
    });
  return results;
}

export async function recentWork(
  limit: number,
  projects: readonly Project[],
  signal: AbortSignal,
  scanLimit = Number.POSITIVE_INFINITY,
) {
  let partial = false;
  const { tasks } = await api.listTasks();
  const owners = new Map(projects.map((p) => [p.id, p]));
  const rows = new Map<string, SavedWork>();
  function add(item: SavedWork) {
    const id = key(item);
    if (!rows.has(id) || (rows.get(id)?.at ?? '') < item.at) rows.set(id, item);
  }
  const boards = projects
    .filter((p) => p.projectType?.id === 'flashcards' || p.projectType?.id === 'quotes-and-bids')
    .slice(0, scanLimit);
  for (let i = 0; i < boards.length && !signal.aborted; i += 4) {
    for (const result of await Promise.allSettled(boards.slice(i, i + 4).map(pageResults))) {
      if (result.status === 'fulfilled') result.value.forEach(add);
      else partial = true;
    }
  }
  const eligible = tasks
    .filter(
      (t) =>
        owners.has(t.projectId) &&
        !t.parentTaskRef &&
        t.origin?.kind !== 'system-job' &&
        !isScheduleHost(t) &&
        taskEffectiveStatus(t) !== 'canceled',
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const taskKeys = new Set<string>();
  for (
    let i = 0;
    i < Math.min(scanLimit, eligible.length) && taskKeys.size < limit && !signal.aborted;
    i += 4
  ) {
    const batch = eligible.slice(i, i + 4);
    const found = await Promise.allSettled(
      batch.map((t) => api.getTaskOutputs(t.projectId, t.num)),
    );
    for (const [index, result] of found.entries()) {
      if (result.status === 'rejected') {
        partial = true;
        continue;
      }
      if (!result.value.deliverable) continue;
      const file = result.value.deliverable;
      const task = batch[index]!;
      const project = owners.get(file.projectId ?? task.projectId);
      if (!project) continue;
      const item: SavedWork = {
        project,
        file,
        taskRef: task.ref,
        title: taskPersonName(task),
        state: taskEffectiveStatus(task) === 'complete' ? 'final' : 'draft',
        at: task.updatedAt,
      };
      taskKeys.add(key(item));
      add(item);
    }
  }
  const saved: SavedWork[] = [];
  for (const row of [...rows.values()].sort((a, b) => b.at.localeCompare(a.at))) {
    if (saved.length >= limit || signal.aborted) break;
    if (row.verifyFile) {
      try {
        if ((await api.statProjectWorkspacePath(row.project.id, row.file.path)).kind !== 'file')
          continue;
      } catch {
        partial = true;
        continue;
      }
    }
    saved.push(row);
  }
  return { saved, partial, active: eligible.some(isRunning) };
}

/**
 * Whether a task is working now. A scheduled task (the Night Shift's, a cron
 * job) stays active between runs, so counting it would poll all day.
 */
function isRunning(task: Task): boolean {
  return !task.cron && !task.nightShift && taskEffectiveStatus(task) === 'active';
}

export function RecentWork({ latest = false }: { latest?: boolean } = {}) {
  const projectsRead = useApiRead('listProjects', []);
  const projects = projectsRead.data?.projects;
  const [items, setItems] = useState<SavedWork[] | null>(null);
  const [limit, setLimit] = useState(latest ? 1 : pageSize);
  const [error, setError] = useState(false);
  const refresh = useRef<() => void>(() => {});
  useAllChatEvents(({ event }) => {
    if (
      event.type === 'task_event' ||
      event.type === 'complete' ||
      (event.type === 'tool' && event.success)
    )
      refresh.current();
  });
  useEffect(() => {
    if (!projects) return;
    const owners = projects;
    const ctrl = new AbortController();
    let timer: number | undefined;
    let reading = false;
    let changed = false;
    function schedule(delay = 200) {
      window.clearTimeout(timer);
      if (ctrl.signal.aborted || document.hidden) return;
      if (reading) {
        changed = true;
        return;
      }
      timer = window.setTimeout(read, delay);
    }
    async function read() {
      reading = true;
      changed = false;
      let active = false;
      try {
        const result = await recentWork(limit + 1, owners, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setItems(result.saved);
        setError(result.partial);
        active = result.active;
      } catch {
        if (!ctrl.signal.aborted) setError(true);
      } finally {
        reading = false;
      }
      // Files produced by scripts can land between two task or chat events.
      if (changed || active) schedule(changed ? 200 : 5000);
    }
    refresh.current = schedule;
    const onVisible = () => schedule(0);
    document.addEventListener('visibilitychange', onVisible);
    schedule(0);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [limit, projects]);
  if (latest && !items?.length) return null;
  const failed = error || (!projects && !!projectsRead.error);
  return (
    <div className="home-recent-work" aria-label="Recent work">
      {failed && (
        <p role="alert">
          Some saved work could not be loaded.{' '}
          <button
            type="button"
            onClick={() => {
              projectsRead.refresh();
              refresh.current();
            }}
          >
            Try again
          </button>
        </p>
      )}
      {!failed && !items && <output>Looking for saved work…</output>}
      {items?.length === 0 && !failed && <p>Your saved results will appear here.</p>}
      {items?.slice(0, limit).map((item) => (
        <DeliverableCard
          key={key(item)}
          taskRef={item.taskRef}
          deliverable={item.file}
          state={item.state}
          title={item.title}
          {...(item.openLabel ? { openLabel: item.openLabel } : {})}
          projectId={item.project.id}
          projectName={item.project.name}
          project={item.project}
          onOpen={() => openSavedResult(item.project.id, item.file, RECENT_WORK_OPEN)}
          editOptions={RECENT_WORK_OPEN}
        />
      ))}
      {!latest && items && items.length > limit && (
        <button type="button" onClick={() => setLimit((n) => n + pageSize)}>
          Show older work
        </button>
      )}
    </div>
  );
}
