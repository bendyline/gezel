import type { BoekwachterIssue, ProjectDetail, ProjectViewId } from '@bendyline/gezel';
import { Suspense } from 'react';
import { Select } from '../../primitives/index.js';
import { ViewInspectorHost, type ViewSelection } from './ViewInspectorHost.js';
import { lazyProjectView, projectViewDefinition, projectViewTabLabel } from './registry.js';
import '../../styles/project-views.css';

const noInspectorExtras = () => undefined;

/**
 * The body of the project Views tab: the current view with the shared file
 * inspector beside it. On a phone the tab shows only its icon, so the panel
 * names the view and offers the others in a picker of its own.
 */
export function ProjectViewsPanel({
  project,
  view,
  available,
  onChooseView,
  selection,
  onSelectPath,
  compact,
  onFixIssue,
}: {
  project: ProjectDetail;
  view: ProjectViewId;
  /** The views the picker offers. */
  available: readonly ProjectViewId[];
  onChooseView: (view: ProjectViewId) => void;
  selection: ViewSelection | null;
  onSelectPath: (path: string | null, opts?: { line?: number }) => void;
  compact: boolean;
  onFixIssue?: (path: string, issue: BoekwachterIssue) => void;
}) {
  const definition = projectViewDefinition(view);
  const View = lazyProjectView(view);
  if (!definition || !View) return null;
  const viewLabel = projectViewTabLabel(definition);

  return (
    <div className="project-views">
      {compact && available.length > 1 && (
        <div className="project-views-picker">
          <span className="project-views-picker-label">Showing</span>
          <Select.Root value={view} onValueChange={(next) => onChooseView(next as ProjectViewId)}>
            <Select.Trigger aria-label="Choose a view">
              <Select.Value />
            </Select.Trigger>
            <Select.Content>
              {available.map((id) => {
                const def = projectViewDefinition(id);
                return def ? (
                  <Select.Item key={id} value={id}>
                    {projectViewTabLabel(def)}
                  </Select.Item>
                ) : null;
              })}
            </Select.Content>
          </Select.Root>
        </div>
      )}
      <div className="project-views-body">
        {definition.inspector === false ? (
          // The file selection is kept for the views that use it; this one
          // shows no inspector, so a file chosen elsewhere waits for them.
          <Suspense fallback={null}>
            <View
              key={view}
              projectId={project.id}
              project={project}
              compact={compact}
              selectedPath={null}
              onSelectPath={onSelectPath}
              setInspectorExtras={noInspectorExtras}
            />
          </Suspense>
        ) : (
          <ViewInspectorHost
            projectId={project.id}
            selection={selection}
            onSelectPath={onSelectPath}
            compact={compact}
            backLabel={viewLabel}
            onFixIssue={onFixIssue}
          >
            {({ setInspectorExtras }) => (
              <Suspense fallback={null}>
                <View
                  key={view}
                  projectId={project.id}
                  project={project}
                  compact={compact}
                  selectedPath={selection?.path ?? null}
                  onSelectPath={onSelectPath}
                  setInspectorExtras={setInspectorExtras}
                />
              </Suspense>
            )}
          </ViewInspectorHost>
        )}
      </div>
    </div>
  );
}
