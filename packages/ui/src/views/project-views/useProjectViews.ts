import {
  OVERVIEW_PROJECT_VIEW,
  type ProjectDetail,
  type ProjectViewId,
  availableProjectViews,
  isKnownProjectView,
  resolveProjectView,
} from '@bendyline/gezel';
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { api } from '../../api.js';
import type { FittedTabMenu } from '../../components/FittedTabsList.js';
import type { ProjectSectionTab } from '../../components/ProjectSectionTabs.js';
import {
  OPEN_PROJECT_VIEW_EVENT,
  type OpenProjectViewDetail,
} from '../../components/pending-project-section.js';
import type { ViewSelection } from './ViewInspectorHost.js';
import {
  OFFERED_PROJECT_VIEWS,
  preloadProjectView,
  projectViewDefinition,
  projectViewTabLabel,
} from './registry.js';

/** The Overview, and every other view, taken together. */
export interface ProjectViewGroups {
  overview: boolean;
  others: boolean;
}

/**
 * The project Views tab's state: which views fit this project, which one is
 * showing, and the file selected in it. The choice lives on project.json
 * (`selectedView`) so it survives the desktop shell's moving origin; an
 * optimistic override shows it at once while the write lands.
 *
 * `supported` is what this host can draw at all; `shown` is what the
 * project's tab settings list. A view a link asks for is shown for the visit
 * even when the settings hide it, as a hidden tab stays while it is open.
 */
export function useProjectViews({
  project,
  setProject,
  onError,
  onOpenRequested,
  supported,
  shown,
}: {
  project: ProjectDetail | null;
  setProject: Dispatch<SetStateAction<ProjectDetail | null>>;
  onError: (message: string) => void;
  /** A link asked for the Views tab of the project on screen; switch to it. */
  onOpenRequested?: () => void;
  supported: ProjectViewGroups;
  shown: ProjectViewGroups;
}) {
  const { overview: supportsOverview, others: supportsOthers } = supported;
  const { overview: showsOverview, others: showsOthers } = shown;
  const available = useMemo(
    () =>
      project
        ? availableProjectViews(project, OFFERED_PROJECT_VIEWS).filter((id) =>
            id === OVERVIEW_PROJECT_VIEW ? supportsOverview : supportsOthers,
          )
        : [],
    [project, supportsOverview, supportsOthers],
  );
  const listed = useMemo(
    () => available.filter((id) => (id === OVERVIEW_PROJECT_VIEW ? showsOverview : showsOthers)),
    [available, showsOverview, showsOthers],
  );
  const [override, setOverride] = useState<{
    projectId: string;
    view: ProjectViewId;
    fromLink: boolean;
  } | null>(null);
  const overrideView =
    override &&
    override.projectId === project?.id &&
    available.includes(override.view) &&
    (override.fromLink || listed.includes(override.view))
      ? override.view
      : null;
  const view = project
    ? (overrideView ??
      resolveProjectView(
        override?.projectId === project.id ? { ...project, selectedView: override.view } : project,
        listed.length > 0 ? listed : available,
      ))
    : null;

  const chooseView = useCallback(
    (next: ProjectViewId, opts?: { fromLink?: boolean }) => {
      if (!project || next === view) return;
      const projectId = project.id;
      setOverride({ projectId, view: next, fromLink: opts?.fromLink === true });
      void api
        .updateProject(projectId, { selectedView: next })
        .then((updated) => {
          setProject((current) => (current?.id === projectId ? updated : current));
        })
        .catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)));
    },
    [onError, project, setProject, view],
  );

  // The file selected in the Views tab, kept here so it outlives a switch of
  // view (and of tab) within the same project.
  const [selection, setSelection] = useState<(ViewSelection & { projectId: string }) | null>(null);
  const selectPath = useCallback(
    (path: string | null, opts?: { line?: number }) => {
      if (!project) return;
      setSelection(
        path ? { projectId: project.id, path, ...(opts?.line ? { line: opts.line } : {}) } : null,
      );
    },
    [project],
  );
  const currentSelection = selection && selection.projectId === project?.id ? selection : null;

  // A request to show a view (and select a file), from the section mailbox
  // or the live event. Held until its project is the one on screen, because
  // it can arrive while the project is still loading.
  const [request, setRequest] = useState<OpenProjectViewDetail | null>(null);
  useEffect(() => {
    if (!request || !project || request.projectId !== project.id) return;
    setRequest(null);
    if (isKnownProjectView(request.view) && available.includes(request.view)) {
      chooseView(request.view, { fromLink: true });
    }
    if (request.path) setSelection({ projectId: project.id, path: request.path });
  }, [available, chooseView, project, request]);

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenProjectViewDetail>).detail;
      if (!detail?.projectId || detail.projectId !== project?.id) return;
      setRequest(detail);
      onOpenRequested?.();
    };
    window.addEventListener(OPEN_PROJECT_VIEW_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PROJECT_VIEW_EVENT, onOpen);
  }, [onOpenRequested, project?.id]);

  // What the menu offers: the listed views, plus the one on screen when a
  // link opened a view the settings hide.
  const choices = useMemo(
    () =>
      view && !listed.includes(view)
        ? available.filter((id) => id === view || listed.includes(id))
        : listed,
    [available, listed, view],
  );
  const definition = view ? projectViewDefinition(view) : undefined;
  const menu: FittedTabMenu | undefined =
    view && choices.length > 1
      ? {
          label: 'Choose a view',
          value: view,
          items: choices.flatMap((id) => {
            const def = projectViewDefinition(id);
            return def ? [{ value: id, label: def.label, hint: def.hint, icon: def.icon }] : [];
          }),
          onSelect: (next) => chooseView(next as ProjectViewId),
          onPreview: (next) => preloadProjectView(next as ProjectViewId),
        }
      : undefined;
  const tabItem: ProjectSectionTab = {
    value: 'map',
    label: definition ? projectViewTabLabel(definition) : 'Views',
    icon: definition?.icon ?? 'overview',
    ...(menu ? { menu } : {}),
  };

  return {
    /** The views the menu and the phone picker offer. */
    choices,
    /** The views the project's tab settings list; none means the tab hides. */
    listed,
    view,
    chooseView,
    tabItem,
    selection: currentSelection,
    selectPath,
    /** Apply a request the section mailbox held for a project being opened. */
    queueRequest: setRequest,
  };
}
