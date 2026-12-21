import { OVERVIEW_PROJECT_VIEW } from '@bendyline/gezel';
import type { ViewPart } from '../components/view-history/view-history.js';

/** A project's tabs, as the project view and its history name them. */
export type ProjectTab =
  | 'settings'
  | 'about'
  | 'chat'
  | 'tasks'
  | 'packages'
  // One tree: Artifacts, Workspace and Shared documents are its top folders.
  | 'files'
  | 'proposals'
  | 'github'
  | 'mail'
  | 'map'
  | 'history'
  // Compact-only: when the project area is too narrow for the output
  // pane to sit beside the content, it becomes its own tab instead.
  | 'output';

/** Each tab's name as its key shows it, for the history menu. */
export const PROJECT_TAB_LABELS: Record<ProjectTab, string> = {
  settings: 'Settings',
  about: 'Settings',
  chat: 'Chat',
  tasks: 'Tasks',
  packages: 'Tools',
  files: 'Files',
  proposals: 'Proposals',
  github: 'GitHub',
  mail: 'Mail',
  map: 'Views',
  history: 'History',
  output: 'Output',
};

/** Where a project view stood, as the view stack keeps it. */
export interface ProjectLocation {
  projectId: string;
  tab: ProjectTab;
  /** The view to show in the Views tab, for a location saved as the old Overview tab. */
  view?: typeof OVERVIEW_PROJECT_VIEW;
}

export function projectLocationOf(part: ViewPart | undefined): ProjectLocation | null {
  const value = part?.value as { projectId?: unknown; tab?: unknown } | undefined;
  if (!value || typeof value.projectId !== 'string' || typeof value.tab !== 'string') return null;
  // The Overview was a tab of its own before it became the first of the
  // Views. Its old locations open the Overview itself: the Views tab alone
  // reopened whichever view was last chosen, a Village where the person had
  // left an Overview.
  if (value.tab === 'overview') {
    return { projectId: value.projectId, tab: 'map', view: OVERVIEW_PROJECT_VIEW };
  }
  // Workspace and Artifacts were tabs of their own before they became the
  // Files tree's top folders.
  if (value.tab === 'workspace' || value.tab === 'artifacts') {
    return { projectId: value.projectId, tab: 'files' };
  }
  // Connections had a tab of its own before its sections joined Tools.
  if (value.tab === 'connections') {
    return { projectId: value.projectId, tab: 'packages' };
  }
  if (!(value.tab in PROJECT_TAB_LABELS)) return null;
  return { projectId: value.projectId, tab: value.tab as ProjectTab };
}
