import type {
  ChatEventEnvelope,
  Lookout,
  LookoutAction,
  LookoutFiring,
  LookoutListResponse,
  LookoutWithStatus,
} from '@bendyline/gezel';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { formatAbsoluteTime, formatRelativeTime } from '../../relative-time.js';
import { streamSharedProjectChatEvents } from '../../shared-chat-events.js';
import { ConfirmDialog } from '../ConfirmDialog.js';
import { SettingsSectionHead } from '../SettingsSection.js';
import { type LookoutChoices, LookoutSentenceBuilder } from './LookoutSentenceBuilder.js';
import './lookouts.css';

const ACTION_WORDS: Record<LookoutAction['kind'], string> = {
  notify: 'tell me',
  sound: 'play a sound',
  speak: 'say something',
  push: 'send to my phone',
  email: 'email',
  'ask-gezel': 'ask Gezel',
  'run-craftbook': 'run a plan',
};

function conditionWords(lookout: Lookout): string {
  const c = lookout.condition;
  switch (c.kind) {
    case 'opportunities':
      return 'new discussions worth reviewing';
    case 'motion':
      return 'anything moving';
    case 'subject':
      return c.subjects.includes('person') ? 'a person' : 'a pet';
    case 'ask':
      return `“${c.question}”${c.strictness === 'sure' ? ' (clearly)' : ''}`;
    case 'page-changed':
      return `a page that changed${c.pathPrefix ? ` under ${c.pathPrefix}` : ''}`;
    case 'page-added':
      return `a new page${c.pathPrefix ? ` under ${c.pathPrefix}` : ''}`;
    case 'text-appears':
      return `“${c.text}” appearing${c.pathPrefix ? ` under ${c.pathPrefix}` : ''}`;
    case 'pull-request': {
      const what =
        c.events.length > 1
          ? 'a new pull request or new commits'
          : c.events[0] === 'updated'
            ? 'new commits on a pull request'
            : 'a new pull request';
      return `${what}${c.includeDrafts ? ', drafts too' : ''}`;
    }
  }
}

/** Whose words a firing's quoted line is, by what the lookout follows. */
const SUMMARY_LEAD: Record<Lookout['source']['kind'], string> = {
  camera: 'The camera’s model saw:',
  website: 'On the page:',
  repo: 'On GitHub:',
  social: 'In Opportunities:',
};

function sentence(lookout: Lookout, cameraName: string): string {
  const actions = lookout.actions.map((a) =>
    a.kind === 'sound' ? `play the ${a.clip}` : ACTION_WORDS[a.kind],
  );
  const then =
    actions.length <= 1
      ? (actions[0] ?? '')
      : `${actions.slice(0, -1).join(', ')} and ${actions[actions.length - 1]}`;
  const verb = lookout.source.kind === 'camera' ? 'sees' : 'has';
  return `When ${cameraName} ${verb} ${conditionWords(lookout)}, ${then}.`;
}

function outcomeWords(firing: LookoutFiring): string {
  if (!firing.settled) return 'Running…';
  return firing.outcomes
    .map((o) => {
      const what = ACTION_WORDS[o.action as LookoutAction['kind']] ?? o.action;
      if (o.status === 'done') return `${what}: done${o.reason ? ` (${o.reason})` : ''}`;
      const status = o.status === 'held' ? 'held' : o.status === 'skipped' ? 'skipped' : 'failed';
      return `${what}: ${status}${o.reason ? ` — ${o.reason}` : ''}`;
    })
    .join(' · ');
}

function FiringFrame({ projectId, path }: { projectId: string; path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let current: string | null = null;
    let stopped = false;
    void api
      .fetchProjectArtifactBlob(projectId, path)
      .then((blob) => {
        if (stopped) return;
        current = URL.createObjectURL(blob);
        setUrl(current);
      })
      .catch(() => {});
    return () => {
      stopped = true;
      if (current) URL.revokeObjectURL(current);
    };
  }, [projectId, path]);
  return url ? (
    <img className="lookout-firing-frame" src={url} alt="What the camera saw" />
  ) : (
    <span className="lookout-firing-frame lookout-firing-frame--empty" aria-hidden="true" />
  );
}

/**
 * The project's lookouts: what each one watches for and does, when it last
 * acted and why anything was held, and the sentence builder to add one.
 * Shown once the project has something a lookout can follow: a camera, a
 * website, or its pull requests.
 */
export function ProjectLookoutsSection({
  projectId,
  participation,
}: { projectId: string; participation?: boolean }) {
  const [data, setData] = useState<LookoutListResponse | null>(null);
  const [choices, setChoices] = useState<LookoutChoices | null>(null);
  const [editing, setEditing] = useState<'new' | string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [list, connectors] = await Promise.all([
        api.listLookouts(projectId),
        api.listConnectors(projectId),
      ]);
      setData(list);
      setChoices((current) => ({
        cameras: connectors.bindings
          .filter((b) => b.driver === 'device')
          .map((b) => ({ id: b.id, name: b.displayName || 'Camera' })),
        websites: connectors.bindings
          .filter((b) => b.type === 'website')
          .map((b) => ({ id: b.id, name: b.displayName || 'Website' })),
        social: participation
          ? connectors.bindings
              .filter((b) => b.type === 'bluesky-posts' || b.type === 'x-posts')
              .map((b) => ({
                id: b.id,
                name: b.displayName || (b.type === 'x-posts' ? 'X' : 'Bluesky'),
              }))
          : [],
        repos: connectors.bindings
          .filter((b) => b.type === 'github-pulls')
          .map((b) => ({ id: b.id, name: b.displayName || 'Pull requests' })),
        mailAccounts: connectors.bindings
          .filter((b) => b.type.startsWith('mail-'))
          .map((b) => ({ id: b.id, name: b.displayName || b.type })),
        gezels: current?.gezels ?? [],
        craftbooks: current?.craftbooks ?? [],
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [projectId, participation]);

  useEffect(() => {
    void refresh();
    void Promise.all([
      api.listGezels().catch(() => ({ gezels: [] })),
      api.listProjectCraftbooks(projectId).catch(() => ({ items: [] })),
    ]).then(([g, c]) =>
      setChoices((current) => ({
        cameras: current?.cameras ?? [],
        websites: current?.websites ?? [],
        repos: current?.repos ?? [],
        social: current?.social ?? [],
        mailAccounts: current?.mailAccounts ?? [],
        gezels: (g.gezels as Array<{ id: string; name: string }>).map((x) => ({
          id: x.id,
          name: x.name,
        })),
        craftbooks: (c.items as Array<{ manifest: { id: string; name: string } }>).map((x) => ({
          id: x.manifest.id,
          name: x.manifest.name,
        })),
      })),
    );
  }, [refresh, projectId]);

  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        for await (const env of streamSharedProjectChatEvents({
          url: api.projectEventsUrl(projectId),
          headers: api.authHeader(),
          signal: ctrl.signal,
          fetch: api.getFetch(),
        })) {
          const ev = (env as ChatEventEnvelope).event;
          if (ev.type === 'lookouts_updated' && ev.projectId === projectId) void refresh();
        }
      } catch {
        /* stream ended */
      }
    })();
    return () => ctrl.abort();
  }, [projectId, refresh]);

  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await work();
      if (done) setNotice(done);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  if (!data || !choices) return null;
  const canFollow =
    choices.cameras.length > 0 ||
    choices.websites.length > 0 ||
    choices.repos.length > 0 ||
    !!choices.social?.length;
  if (!canFollow && data.lookouts.length === 0) return null;

  const cameraName = (id: string) =>
    choices.cameras.find((c) => c.id === id)?.name ??
    choices.websites.find((c) => c.id === id)?.name ??
    choices.repos.find((c) => c.id === id)?.name ??
    choices.social?.find((c) => c.id === id)?.name ??
    'the camera';
  const nameOf = (id: string) => data.lookouts.find((l) => l.id === id)?.name ?? 'A lookout';
  const summaryLead = (lookoutId: string) =>
    SUMMARY_LEAD[data.lookouts.find((l) => l.id === lookoutId)?.source.kind ?? 'camera'];

  const row = (lookout: LookoutWithStatus) => {
    const snoozed = lookout.snoozedUntil && Date.parse(lookout.snoozedUntil) > Date.now();
    const proposed = lookout.state === 'proposed';
    if (editing === lookout.id) {
      return (
        <li key={lookout.id}>
          <LookoutSentenceBuilder
            choices={choices}
            initial={lookout}
            busy={busy === lookout.id}
            onCancel={() => setEditing(null)}
            onSave={(input) =>
              void run(lookout.id, async () => {
                await api.updateLookout(projectId, lookout.id, input);
                setEditing(null);
              })
            }
          />
        </li>
      );
    }
    return (
      <li key={lookout.id} className="lookout-row">
        <div className="lookout-row-text">
          <strong>{lookout.name}</strong>
          {proposed ? <span className="badge">Proposed by Gezel</span> : null}
          {!proposed && !lookout.enabled ? <span className="badge">Off</span> : null}
          {snoozed ? <span className="badge">Snoozed</span> : null}
          <div className="small">{sentence(lookout, cameraName(lookout.source.bindingId))}</div>
          <div className="small muted">
            {lookout.lastFiredAt
              ? `Last acted ${formatRelativeTime(lookout.lastFiredAt)} · ${lookout.firedToday} today (at most ${lookout.limits.maxPerDay})`
              : 'Has not acted yet.'}
            {lookout.activeHours
              ? ` · only ${lookout.activeHours.from}–${lookout.activeHours.to}`
              : ''}
          </div>
        </div>
        <div
          className="gz-tray lookout-row-actions"
          role="toolbar"
          aria-label={`Actions for ${lookout.name}`}
        >
          {proposed ? (
            <button
              type="button"
              className="gz-key lookout-key-accent"
              disabled={busy === lookout.id}
              onClick={() =>
                void run(
                  lookout.id,
                  () => api.approveLookout(projectId, lookout.id),
                  'Lookout approved.',
                )
              }
            >
              Approve
            </button>
          ) : (
            <button
              type="button"
              className="gz-key"
              disabled={busy === lookout.id}
              onClick={() =>
                void run(lookout.id, () =>
                  api.updateLookout(projectId, lookout.id, { enabled: !lookout.enabled }),
                )
              }
            >
              {lookout.enabled ? 'Turn off' : 'Turn on'}
            </button>
          )}
          <button
            type="button"
            className="gz-key"
            disabled={busy === lookout.id || proposed}
            onClick={() =>
              void run(
                lookout.id,
                () => api.testLookout(projectId, lookout.id),
                'Tested: its sounds and alerts ran; AI follow-ups only reported what they would do.',
              )
            }
          >
            Test
          </button>
          <button
            type="button"
            className="gz-key"
            disabled={busy === lookout.id}
            onClick={() =>
              void run(lookout.id, () =>
                api.snoozeLookout(projectId, lookout.id, snoozed ? null : 60),
              )
            }
          >
            {snoozed ? 'Wake' : 'Snooze 1 hour'}
          </button>
          <button
            type="button"
            className="gz-key"
            disabled={busy === lookout.id}
            onClick={() => setEditing(lookout.id)}
          >
            Edit
          </button>
          <button
            type="button"
            className="gz-key"
            disabled={busy === lookout.id}
            onClick={() => setConfirmDelete(lookout.id)}
          >
            Remove
          </button>
        </div>
      </li>
    );
  };

  const hint =
    choices.cameras.length > 0
      ? 'Tell a camera what to keep a lookout for and what to do when it sees it: play a sound, tell you, or have Gezel follow up.'
      : choices.websites.length > 0
        ? 'Tell Gezel what to watch for on a site, such as a page that changed, a new page or words that appear, and what to do then: play a sound, tell you, or have Gezel follow up.'
        : choices.repos.length > 0
          ? 'Tell Gezel what to do when a pull request opens or gets new commits: tell you, have someone on the crew look, or run a plan such as a review.'
          : choices.social?.length
            ? 'Get a local notification when an enabled search in Sources finds discussions to review.'
            : undefined;

  return (
    <section
      id="project-lookouts"
      className="gz-settings-section settings-section"
      aria-labelledby="project-lookouts-title"
    >
      <SettingsSectionHead
        titleId="project-lookouts-title"
        title="Lookouts"
        hint={hint}
        actions={
          editing !== 'new' && canFollow ? (
            <button type="button" onClick={() => setEditing('new')}>
              Add a lookout
            </button>
          ) : undefined
        }
      />
      {data.paused ? (
        <p className="small camera-setup-notice">
          Every lookout is paused. Gezel keeps watching, but nothing acts on what it sees.{' '}
          <button
            type="button"
            disabled={busy === 'resume-all'}
            onClick={() =>
              void run(
                'resume-all',
                () => api.updateConfig({ lookouts: { paused: false } }),
                'Lookouts resumed.',
              )
            }
          >
            Resume lookouts
          </button>
        </p>
      ) : null}
      {data.lookouts.length > 0 && <ul className="settings-list">{data.lookouts.map(row)}</ul>}
      {editing === 'new' ? (
        <LookoutSentenceBuilder
          choices={choices}
          busy={busy === 'new'}
          onCancel={() => setEditing(null)}
          onSave={(input) =>
            void run(
              'new',
              async () => {
                await api.createLookout(projectId, input);
                setEditing(null);
              },
              'Lookout added.',
            )
          }
        />
      ) : null}

      {data.firings.length > 0 ? (
        <div className="settings-subsection">
          <h4>Recently</h4>
          <ul className="lookout-firings">
            {data.firings.slice(0, 10).map((f) => (
              <li
                key={f.id}
                className={`lookout-firing${f.feedback ? ' lookout-firing--dismissed' : ''}`}
              >
                {f.frame ? <FiringFrame projectId={projectId} path={f.frame} /> : null}
                <div>
                  <div>
                    <strong>
                      {f.test ? `Test: ${f.lookoutName}` : nameOf(f.lookoutId) || f.lookoutName}
                    </strong>{' '}
                    <span className="muted small" title={formatAbsoluteTime(f.at)}>
                      {formatRelativeTime(f.at)}
                    </span>
                  </div>
                  {f.summary ? (
                    <div className="small muted">
                      {summaryLead(f.lookoutId)} “{f.summary}”
                    </div>
                  ) : null}
                  <div className="small">
                    {f.interrupted ? 'Interrupted when Gezel stopped.' : outcomeWords(f)}
                  </div>
                </div>
                {!f.test ? (
                  <button
                    type="button"
                    className="lookout-firing-feedback"
                    disabled={busy === f.id}
                    onClick={() =>
                      void run(f.id, () =>
                        api.lookoutFeedback(projectId, f.id, f.feedback ? null : 'false-alarm'),
                      )
                    }
                  >
                    {f.feedback ? 'Undo' : 'Not this'}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? <p className="error small">{error}</p> : null}
      {notice ? <p className="muted small">{notice}</p> : null}

      <ConfirmDialog
        open={confirmDelete !== null}
        title="Remove lookout?"
        message="It stops watching for this. What it already recorded stays."
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          const id = confirmDelete;
          setConfirmDelete(null);
          if (id) void run(id, () => api.deleteLookout(projectId, id));
        }}
        onCancel={() => setConfirmDelete(null)}
      />
    </section>
  );
}
