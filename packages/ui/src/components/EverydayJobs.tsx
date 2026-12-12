import type { InterestAreaId, Task } from '@bendyline/gezel';
import { useEffect, useRef, useState } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { Dialog } from '../primitives/index.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import { useProcessing } from './ProcessingNotice.js';
import { type EverydayJob, jobsFor } from './everyday-jobs.js';
import { navigateToTab } from './nav-actions.js';
import { useInterests } from './useInterests.js';

export function ResumeDraft() {
  const [latest, setLatest] = useState<Task>();
  useEffect(() => {
    if (!runtimeCapabilities().tasks) return;
    let disposed = false;
    void api
      .listTasks({ status: 'draft' })
      .then(({ tasks }) => {
        if (disposed) return;
        setLatest(
          tasks
            .filter(
              (t) =>
                t.status === 'draft' &&
                !t.parentTaskRef &&
                t.origin?.kind !== 'system-job' &&
                t.createdBy?.kind === 'user',
            )
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0],
        );
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  if (!latest) return null;
  return (
    <button
      type="button"
      className="gz-key resume-draft"
      onClick={() => navigateToTab({ kind: 'task', ref: latest.ref })}
    >
      Open saved draft · {latest.title}
    </button>
  );
}

export function EverydayJobs({
  projectId = 'default',
  only,
  query,
  onCreated,
  limit = 3,
}: {
  projectId?: string;
  only?: readonly InterestAreaId[];
  query?: string;
  limit?: number;
  onCreated?: (task: Task) => void;
}) {
  const interests = useInterests();
  const [job, setJob] = useState<EverydayJob>();
  if (!runtimeCapabilities().tasks) return null;
  const choices = jobsFor(only ?? interests.areas, query, only ? 20 : limit)
    .filter((item) => !only || item.areas.some((area) => only.includes(area)))
    .slice(0, limit);
  if (!choices.length) return null;
  return (
    <>
      <fieldset className="gz-tray everyday-keys" aria-label="Quick tasks">
        {choices.map((item) => (
          <button key={item.title} type="button" className="gz-key" onClick={() => setJob(item)}>
            {item.title}
          </button>
        ))}
      </fieldset>
      {job && (
        <JobBrief
          job={job}
          projectId={projectId}
          close={() => setJob(undefined)}
          created={(task) => {
            setJob(undefined);
            if (onCreated) onCreated(task);
            else navigateToTab({ kind: 'task', ref: task.ref });
          }}
        />
      )}
    </>
  );
}

export function JobBrief({
  job,
  projectId,
  close,
  created,
}: {
  job: EverydayJob;
  projectId: string;
  close: () => void;
  created: (task: Task) => void;
}) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const [previous, setPrevious] = useState<Task>();
  const [group, setGroup] = useState(false);
  const [name, setName] = useState(job.title);
  const [purpose, setPurpose] = useState(job.request);
  const [savedDraft, setSavedDraft] = useState<Task>();
  const [folder, setFolder] = useState<string>();
  useEffect(() => {
    if (projectId !== 'default') return;
    let disposed = false;
    void api
      .listTasks()
      .then(({ tasks }) => {
        const last = tasks
          .filter(
            (t) =>
              t.status !== 'canceled' &&
              t.title === job.title &&
              t.craftbook?.steps[0]?.id === 'everyday-brief',
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
        if (!disposed) setPrevious(last);
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [projectId, job.title]);
  const processing = useProcessing();
  async function save(start: boolean) {
    if (!input.trim() || (group && !name.trim()) || submitting.current || !processing.config)
      return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const ownerId = processing.config.meesterGezelId;
      const owner = start && ownerId ? await api.getGezel(ownerId) : undefined;
      if (
        start &&
        !(await processing.authorize(
          job.title.toLowerCase(),
          'Your brief and the relevant project context, including any files the helper reads.',
          owner ? [owner] : [],
        ))
      )
        return;
      let destination = projectId;
      if (group && previous) {
        if (previous.projectId !== 'default') destination = previous.projectId;
        else if (folder) destination = folder;
        else {
          const project = await api.createProject({
            name: name.trim(),
            about: purpose.trim(),
            autoMode: true,
          });
          setFolder(project.id);
          destination = project.id;
          window.dispatchEvent(new CustomEvent('gezel:projects-changed'));
        }
      }
      const saved = await api.createTask(destination, {
        title: job.title,
        description: `${job.request}\n\n${input.trim()}`,
        steps: [{ id: 'everyday-brief', name: job.title }],
        status: 'draft',
        ...(ownerId ? { assignee: { kind: 'gezel', gezelId: ownerId } } : {}),
      });
      let result = saved;
      if (start && saved.assignee.kind === 'gezel') {
        // A single user-approved brief has no multi-step plan to review.
        try {
          result = await api.activateTask(destination, saved.num, true);
        } catch (err) {
          result = await api.getTask(destination, saved.num).catch(() => saved);
          if (result.status === 'draft' || result.status === 'paused') {
            setSavedDraft(result);
            setError(`Your brief is saved. ${apiErrorMessage(err)}`);
            return;
          }
        }
      }
      created(result);
    } catch (e) {
      setError(apiErrorMessage(e));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className="everyday-dialog">
          <Dialog.Title>{job.title}</Dialog.Title>
          <Dialog.Description>{job.request}</Dialog.Description>
          {savedDraft ? (
            <>
              <p role="alert">{error}</p>
              <button type="button" onClick={() => created(savedDraft)}>
                Open saved task
              </button>
            </>
          ) : (
            <>
              <label>
                {job.question}
                <textarea
                  rows={5}
                  value={input}
                  disabled={busy}
                  onChange={(e) => setInput(e.target.value)}
                />
              </label>
              {!input && (
                <button
                  type="button"
                  className="gz-link-button"
                  onClick={() => setInput(job.example)}
                >
                  Try an example
                </button>
              )}
              {previous && (
                <>
                  <label style={{ display: 'flex' }}>
                    <input
                      type="checkbox"
                      checked={group}
                      disabled={busy || !!folder}
                      onChange={(e) => setGroup(e.target.checked)}
                    />
                    Keep these together
                  </label>
                  {group &&
                    (previous.projectId === 'default' ? (
                      <>
                        <small>
                          Start a project for this and future drafts. Earlier work stays in Default.
                        </small>
                        <label>
                          Project name
                          <input
                            value={name}
                            disabled={!!folder || busy}
                            onChange={(e) => setName(e.target.value)}
                          />
                        </label>
                        <label>
                          Purpose
                          <input
                            value={purpose}
                            disabled={!!folder || busy}
                            onChange={(e) => setPurpose(e.target.value)}
                          />
                        </label>
                      </>
                    ) : (
                      <p>
                        Use the same project as your last “{previous.title}” task (
                        {previous.projectId}).
                      </p>
                    ))}
                </>
              )}
              {processing.notice}
              {processing.blocked && (
                <p>
                  Save your draft, then choose “{processing.blocked}” on the task. It will wait for
                  you to start it.
                </p>
              )}
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <Dialog.Actions>
                <button type="button" onClick={close} disabled={busy}>
                  Cancel
                </button>
                <button
                  type="button"
                  className={processing.blocked ? 'primary' : ''}
                  disabled={busy || !input.trim() || (group && !name.trim()) || !processing.config}
                  onClick={() => void save(false)}
                >
                  Save draft
                </button>
                {!processing.blocked && (
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      busy || !input.trim() || (group && !name.trim()) || !processing.config
                    }
                    onClick={() => void save(true)}
                  >
                    Start now
                  </button>
                )}
              </Dialog.Actions>
            </>
          )}
          {processing.dialog}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
