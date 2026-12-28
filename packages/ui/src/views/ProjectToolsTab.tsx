import './ProjectToolsTab.css';
import type { ProjectApprovalsResponse, ProjectDetail } from '@bendyline/gezel';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { SettingsSection } from '../components/SettingsSection.js';

/**
 * The code half of the project Tools tab: npm packages installed in the
 * workspace, the `package.json` scripts a gezel may ask to run, and the
 * answers the user gave when a gezel asked. ProjectsView draws it after the
 * Connections and Toolsets sections every project has, and only where the
 * `approvals` visibility key is on (code projects and debug mode). The tab's
 * value (`packages`) and that key are persisted names and predate the Tools
 * label.
 */

type Decision = 'approved' | 'declined' | 'shipped';

const DECISION_BADGES: Record<Decision, { label: string; tone: 'ok' | 'info' | 'warn' }> = {
  approved: { label: 'Approved', tone: 'ok' },
  shipped: { label: 'Allowed by default', tone: 'info' },
  declined: { label: 'Declined', tone: 'warn' },
};

interface DecisionRow {
  name: string;
  version?: string;
  decision: Decision;
}

function DecisionList({ rows, empty }: { rows: DecisionRow[]; empty: string }) {
  if (rows.length === 0) return <p className="project-tools-empty">{empty}</p>;
  return (
    <ul className="project-tools-list">
      {rows.map((row) => {
        const badge = DECISION_BADGES[row.decision];
        return (
          <li key={`${row.name}@${row.version ?? ''}`} className="project-tools-row">
            <span className="project-tools-name">{row.name}</span>
            {row.version && <code className="project-tools-version">{row.version}</code>}
            <span className={`gz-status-pill gz-status-pill--${badge.tone} project-tools-badge`}>
              {badge.label}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function recordRows(record: Record<string, 'approved' | 'declined'> | undefined): DecisionRow[] {
  return Object.entries(record ?? {}).map(([name, decision]) => ({ name, decision }));
}

export interface ProjectToolsTabProps {
  project: ProjectDetail;
  onProjectChange: (project: ProjectDetail) => void;
}

export function ProjectToolsTab({ project, onProjectChange }: ProjectToolsTabProps) {
  const [pkgName, setPkgName] = useState('');
  const [installing, setInstalling] = useState(false);
  const [log, setLog] = useState('');
  const [packageScripts, setPackageScripts] = useState<Record<string, string>>({});
  const [approvals, setApprovals] = useState<ProjectApprovalsResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listPackageScripts(project.id)
      .then((res) => {
        if (!cancelled) setPackageScripts(res.scripts);
      })
      .catch((err) => {
        console.warn('[ProjectToolsTab] listPackageScripts failed', err);
        if (!cancelled) setPackageScripts({});
      });
    api
      .getProjectApprovals(project.id)
      .then((res) => {
        if (!cancelled) setApprovals(res);
      })
      .catch((err) => {
        console.warn('[ProjectToolsTab] getProjectApprovals failed', err);
        if (!cancelled) setApprovals(null);
      });
    return () => {
      cancelled = true;
    };
  }, [project]);

  const install = useCallback(async () => {
    const name = pkgName.trim();
    if (!name || installing) return;
    setInstalling(true);
    setLog('Installing…');
    try {
      const res = await api.installPackage(project.id, { name });
      setLog(res.log);
      onProjectChange(res.project);
      setPkgName('');
    } catch (err) {
      setLog((err as Error).message);
    } finally {
      setInstalling(false);
    }
  }, [installing, onProjectChange, pkgName, project.id]);

  const scripts = Object.entries(packageScripts);
  const npmRows: DecisionRow[] = [
    ...(approvals?.npmApproved ?? []).map((p) => ({
      name: p.package,
      version: p.version,
      decision: (p.approvedBy === 'shipped' ? 'shipped' : 'approved') as Decision,
    })),
    ...(approvals?.npmDeclined ?? []).map((p) => ({
      name: p.package,
      version: p.version,
      decision: 'declined' as Decision,
    })),
  ];
  const scriptRows = recordRows(approvals?.scriptApprovals);
  const npxRows = recordRows(approvals?.npxApprovals);
  const planRows: DecisionRow[] = (approvals?.planApprovals ?? []).map((p) => ({
    name: `${p.craftbookId}: ${p.toolsetId}`,
    decision: p.decision,
  }));

  return (
    <>
      <SettingsSection
        id="project-tools-packages"
        title="Packages"
        hint="Installed in this project's workspace. Gezel asks before it installs a package or runs a script for the first time, and remembers your answer under Approvals."
      >
        <form
          className="new-row project-tools-install"
          onSubmit={(e) => {
            e.preventDefault();
            void install();
          }}
        >
          <input
            aria-label="npm package to install"
            placeholder="npm package name"
            value={pkgName}
            onChange={(e) => setPkgName(e.target.value)}
          />
          <button type="submit" disabled={installing || !pkgName.trim()}>
            {installing ? 'Installing…' : 'Install'}
          </button>
        </form>
        {log && <pre className="log project-tools-log">{log}</pre>}
        {project.packages.length > 0 ? (
          <ul className="project-tools-list">
            {project.packages.map((p) => (
              <li key={p.name} className="project-tools-row">
                <span className="project-tools-name">{p.name}</span>
                <code className="project-tools-version">{p.version}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="project-tools-empty">
            No packages installed in this project's workspace yet.
          </p>
        )}
      </SettingsSection>

      <SettingsSection
        id="project-tools-scripts"
        title="Scripts"
        hint={
          <>
            Defined in the workspace's <code>package.json</code>. Gezel can ask to run any of these.
          </>
        }
      >
        {scripts.length > 0 ? (
          <ul className="project-tools-list">
            {scripts.map(([name, body]) => (
              <li key={name} className="project-tools-row project-tools-row--script">
                <span className="project-tools-name">{name}</span>
                <code className="project-tools-command">{body}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="project-tools-empty">No scripts defined in package.json.</p>
        )}
      </SettingsSection>

      <SettingsSection
        id="project-tools-approvals"
        title="Approvals"
        hint="What you answered when Gezel asked. Anything approved runs without asking again."
      >
        {/* Each label stays with its list; the section body spaces the groups. */}
        <div className="project-tools-group">
          <h4 className="project-tools-subtitle">npm packages</h4>
          <DecisionList rows={npmRows} empty="No npm packages approved for this project yet." />
        </div>
        <div className="project-tools-group">
          <h4 className="project-tools-subtitle">Scripts</h4>
          <DecisionList rows={scriptRows} empty="No script approvals yet." />
        </div>
        {npxRows.length > 0 && (
          <div className="project-tools-group">
            <h4 className="project-tools-subtitle">npx commands</h4>
            <DecisionList rows={npxRows} empty="" />
          </div>
        )}
        {planRows.length > 0 && (
          <div className="project-tools-group">
            <h4 className="project-tools-subtitle">Tools that plans in this folder may use</h4>
            <DecisionList rows={planRows} empty="" />
          </div>
        )}
      </SettingsSection>
    </>
  );
}
