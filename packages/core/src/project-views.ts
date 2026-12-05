import { folderKindOf } from './folder-kind.js';
import { resolveProjectTypeId } from './schemas/project.js';

/**
 * The views a project's **Views** tab can show (the tab once called Village).
 * Ids are stored on project.json as plain strings, so an id a newer build
 * wrote survives an older one: it is never rewritten, only passed over by
 * {@link resolveProjectView} until the person picks something this build has.
 */
export const KNOWN_PROJECT_VIEWS = [
  'village',
  'guide',
  'diagram',
  'reports',
  'gallery',
  'timeline',
  'web',
  'overview',
] as const;
export type ProjectViewId = (typeof KNOWN_PROJECT_VIEWS)[number];

/**
 * The project at a glance: what it is, what the index has learned, and what
 * happened lately. It fits every project, and a project opens on it until the
 * person picks another view. It was a tab of its own before it joined Views.
 */
export const OVERVIEW_PROJECT_VIEW = 'overview' satisfies ProjectViewId;

export function isKnownProjectView(id: string | undefined | null): id is ProjectViewId {
  return (KNOWN_PROJECT_VIEWS as readonly string[]).includes(id ?? '');
}

export interface ProjectViewSubject {
  projectTypeId?: string;
  detectedProjectType?: { id: string };
  properties?: Record<string, string>;
  tabVisibility?: { map?: boolean };
  /** Connector bindings, by type; the Web pages view follows the website ones. */
  connectors?: readonly { type: string }[];
}

/** The connector type whose bindings the Web pages view shows. */
export const WEBSITE_CONNECTOR_TYPE = 'website';

/** Whether the project follows any web site. */
export function projectFollowsWebsites(p: Pick<ProjectViewSubject, 'connectors'>): boolean {
  return (p.connectors ?? []).some((b) => b.type === WEBSITE_CONNECTOR_TYPE);
}

/** Types whose files make a poor settlement: prose, media and design work. */
const NON_VILLAGE_TYPES = new Set(['content-writing', 'media-production', 'design-prototype']);

/**
 * Whether a settlement of files suits the project: code-ish and data types,
 * and projects not yet classified. The auto-detected type is recomputed on
 * every content-index scan, so this follows the file mix.
 */
export function isVillageProject(p: ProjectViewSubject): boolean {
  const typeId = resolveProjectTypeId(p);
  return !typeId || !NON_VILLAGE_TYPES.has(typeId);
}

/**
 * Whether a view fits this project at all, before asking whether this build
 * offers it. An explicit `tabVisibility.map` opt-in keeps offering the
 * Village on the types that hide it by default, as it did when the tab was
 * the Village alone.
 */
export function projectViewApplies(p: ProjectViewSubject, view: ProjectViewId): boolean {
  switch (view) {
    case 'village':
      return isVillageProject(p) || p.tabVisibility?.map === true;
    // What each folder is for: written where the Village is offered, since a
    // writing or media project never had a Views tab to grow one in.
    case 'guide':
      return (
        (isVillageProject(p) || p.tabVisibility?.map === true) && folderKindOf(p) !== 'pictures'
      );
    case 'diagram':
      return folderKindOf(p) !== 'pictures';
    case 'web':
      return projectFollowsWebsites(p);
    default:
      return true;
  }
}

/** The views `offered` by this build that fit the project, in `offered` order. */
export function availableProjectViews(
  p: ProjectViewSubject,
  offered: readonly ProjectViewId[],
): ProjectViewId[] {
  return offered.filter((view) => projectViewApplies(p, view));
}

/**
 * Where a project opens before the person has chosen, when its Overview is
 * not on offer: by what the folder mostly holds.
 */
export function defaultProjectView(p: ProjectViewSubject): ProjectViewId {
  switch (folderKindOf(p)) {
    case 'code':
      return 'village';
    case 'pictures':
    case 'documents':
    case 'mixed':
      return 'gallery';
    default:
      // Nothing in a folder says what the project is, but it follows sites:
      // those pages are its content, and a Village of an empty workspace isn't.
      if (projectFollowsWebsites(p) && !resolveProjectTypeId(p)) return 'web';
      return isVillageProject(p) ? 'village' : 'gallery';
  }
}

/**
 * The view to show: the stored choice when this build offers it, else the
 * Overview, else the project's default, else the first available. Null only
 * when nothing is available. Never writes, so an unknown stored id is kept
 * on disk.
 */
export function resolveProjectView(
  p: ProjectViewSubject & { selectedView?: string },
  available: readonly ProjectViewId[],
): ProjectViewId | null {
  const stored = p.selectedView;
  if (isKnownProjectView(stored) && available.includes(stored)) return stored;
  if (available.includes(OVERVIEW_PROJECT_VIEW)) return OVERVIEW_PROJECT_VIEW;
  const fallback = defaultProjectView(p);
  if (available.includes(fallback)) return fallback;
  return available[0] ?? null;
}

/**
 * Whether the Views tab shows when the project carries no explicit
 * `tabVisibility.map`: whenever any view fits. While the Village is the only
 * view offered, that is the Village's historical rule.
 */
export function projectViewsTabDefault(
  p: ProjectViewSubject,
  offered: readonly ProjectViewId[],
): boolean {
  return availableProjectViews(p, offered).length > 0;
}
