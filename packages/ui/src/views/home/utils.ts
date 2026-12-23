import { type Project, isSharedLibraryProject, isUserCreatedProject } from '@bendyline/gezel';
import type { ConfigResponse } from '@bendyline/gezel-client';
import { formatRelativeTime } from '../../relative-time.js';

/** The views HomeView can route to (matches App.tsx's nav handler). */
export type HomeNavView =
  | 'home'
  | 'gezels'
  | 'projects'
  | 'documents'
  | 'tasks'
  | 'scripts'
  | 'history'
  | 'settings';

/** A status chip at the end of the tab row: a colored dot + a short label. */
export interface HomeChip {
  dot: string;
  label: string;
  /** Makes the chip a small-radius button (see docs/ux.md, Corners). */
  onClick?: () => void;
  /** What the click does, for the tooltip and screen readers. */
  actionLabel?: string;
}

export {
  STATUS_FRESH_MS,
  freshStatusReport,
  givenMeesterName,
  greetingForHour,
  isFreshStatus,
  isNightWorthReading,
} from './greeting.js';
// Lives with the recent-tabs model because the shell needs it: importing this file from the
// shell made Rolldown split the entry chunk, 38 -> 58 startup requests at the same byte size.
export { deriveLaunchProjectId } from '../../components/recent-tabs.js';

/** Compact relative time, e.g. "just now" · "18m ago" · "yesterday" · "2w ago". */
export function timeAgo(iso: string | undefined, now: number = Date.now()): string {
  return formatRelativeTime(iso, { now });
}

/**
 * Which project is "on the bench" right now:
 *   1. the most-recently-touched visible project tab that still exists, else
 *   2. the first user-created project, else
 *   3. `default` (or the first visible project, or the literal 'default').
 */
export function deriveActiveProjectId(config: ConfigResponse | null, projects: Project[]): string {
  const visibleProjects = projects.filter((p) => !isSharedLibraryProject(p));
  const ids = new Set(visibleProjects.map((p) => p.id));
  const recentProjects = (config?.recentTabs ?? [])
    .filter((t) => t.kind === 'project')
    .slice()
    .sort((a, b) => b.at - a.at);
  for (const t of recentProjects) {
    if (t.kind === 'project' && ids.has(t.id)) return t.id;
  }
  const firstCustom = visibleProjects.find(isUserCreatedProject);
  if (firstCustom) return firstCustom.id;
  return visibleProjects.find((p) => p.id === 'default')?.id ?? visibleProjects[0]?.id ?? 'default';
}
