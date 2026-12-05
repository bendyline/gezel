import { ProjectOverviewView } from '../../ProjectOverviewView.js';
import type { ProjectViewProps } from '../types.js';

/**
 * The project at a glance, as the first of the Views. It is about the
 * project rather than one file, so it takes the whole width and scrolls on
 * its own (the registry gives it no file inspector).
 */
export default function OverviewProjectView({ projectId, project }: ProjectViewProps) {
  return (
    <div className="project-views-overview">
      <ProjectOverviewView projectId={projectId} project={project} />
    </div>
  );
}
