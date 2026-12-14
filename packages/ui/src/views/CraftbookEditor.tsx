import type {
  Craftbook,
  CraftbookStep,
  GezelSummary,
  UpdateTaskStepRequest,
} from '@bendyline/gezel';
import {
  applyStepPatch,
  removeStepAndCleanEdges,
  reorderStepsArray,
  uniqueStepId,
} from '@bendyline/gezel';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { CraftbookChatPane } from '../components/CraftbookChatPane.js';
import { CraftbookStepPanel } from '../components/CraftbookStepPanel.js';
import { DeepLinkDialogs } from '../components/DeepLinkDialogs.js';
import { MarkdownField } from '../components/MarkdownField.js';
import { StepTracker } from '../components/StepTracker.js';
import type { RecentTabInput } from '../components/recent-tabs.js';

type Source = 'bundled' | 'local' | 'project';

interface CraftbookEditorProps {
  craftbookId: string;
  source?: Source;
  /** Notifies the parent (list view) that the craftbook changed, so it can refresh. */
  onChanged?: () => void;
}

function openTab(input: RecentTabInput) {
  window.dispatchEvent(new CustomEvent('gezel:open-tab', { detail: input }));
}

/** PATCH body that replaces the whole book (the editor holds the full draft). */
function toUpdateBody(book: Craftbook) {
  return {
    name: book.name,
    description: book.description ?? null,
    plan: book.plan ?? null,
    defaultAssignee: book.defaultAssignee ?? null,
    steps: book.steps,
    entryStepId: book.entryStepId,
  };
}

/**
 * The craftbook editor — the design-mode sibling of `TaskDetail`. Header +
 * Overview / AI assist tabs beside the shared workshop-bench StepTracker
 * (reorderable, no lifecycle status) + the docked page for whichever is
 * selected. Local craftbooks are editable; bundled/project books render
 * read-only with a "Copy to edit" affordance (the PATCH route refuses
 * non-local books anyway). Using a plan comes first: "Start a task" opens
 * the same launch form New Task does, and copying is the secondary key.
 */
export function CraftbookEditor({ craftbookId, source, onChanged }: CraftbookEditorProps) {
  const [editing, setEditing] = useState(false);
  const [book, setBook] = useState<Craftbook | null>(null);
  const [resolvedSource, setResolvedSource] = useState<Source>(source ?? 'local');
  const [gezels, setGezels] = useState<GezelSummary[]>([]);
  // The open launch form, keyed so a second click opens a fresh one.
  const [launchKey, setLaunchKey] = useState<number | null>(null);
  // Overview / AI assist / each bench step form one mutually-exclusive tab
  // set, as in TaskDetail. `null` means Overview or AI assist is showing.
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [tab, setTab] = useState<'overview' | 'chat'>('overview');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameDraft = useRef('');
  const descDraft = useRef('');
  const loadedId = useRef<string | null>(null);

  const readOnly = resolvedSource !== 'local';

  const handleSelectTab = useCallback((next: 'overview' | 'chat') => {
    setSelectedStepId(null);
    setTab(next);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await api.getCraftbook(craftbookId, source ? { source } : {});
      setBook(res.craftbook);
      nameDraft.current = res.craftbook.name;
      descDraft.current = res.craftbook.description ?? '';
      // A book opens on its entry step. A reload (an AI assist edit, a
      // rejected save) must not pull the person off Overview or AI assist.
      const reload = loadedId.current === craftbookId;
      loadedId.current = craftbookId;
      setSelectedStepId((prev) =>
        prev && res.craftbook.steps.some((s) => s.id === prev)
          ? prev
          : reload && prev === null
            ? null
            : (res.craftbook.entryStepId ?? res.craftbook.steps[0]?.id ?? null),
      );
    } catch (err) {
      setError((err as Error).message);
    }
  }, [craftbookId, source]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api
      .listGezels()
      .then((r) => setGezels(r.gezels))
      .catch(() => {});
  }, []);

  // Best-effort: learn the real source (the list view passes it, but a
  // direct open may not) so read-only mode is correct.
  useEffect(() => {
    if (source) {
      setResolvedSource(source);
      return;
    }
    api
      .listCraftbooks({ source: 'all' })
      .then((r) => {
        const hit = r.craftbooks.find((c) => c.id === craftbookId);
        if (hit) setResolvedSource(hit.source);
      })
      .catch(() => {});
  }, [craftbookId, source]);

  // Live refresh when the AI assist edits the book (dispatched by the chat pane).
  useEffect(() => {
    const onEdited = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string }>).detail;
      if (!detail?.id || detail.id === craftbookId) void load();
    };
    window.addEventListener('gezel:craftbook-edited', onEdited);
    return () => window.removeEventListener('gezel:craftbook-edited', onEdited);
  }, [craftbookId, load]);

  const persist = useCallback(
    async (next: Craftbook) => {
      setBook(next);
      if (readOnly) return;
      setBusy(true);
      setError(null);
      try {
        const res = await api.updateCraftbook(next.id, toUpdateBody(next));
        setBook(res.craftbook);
        onChanged?.();
      } catch (err) {
        setError((err as Error).message);
        await load(); // server rejected the edit — resync to the truth
      } finally {
        setBusy(false);
      }
    },
    [readOnly, onChanged, load],
  );

  if (error && !book) return <p className="error">{error}</p>;
  if (!book) return null;

  const onPatch = (stepId: string, patch: UpdateTaskStepRequest) => {
    void persist({
      ...book,
      steps: book.steps.map((s) => (s.id === stepId ? applyStepPatch(s, patch) : s)),
    });
  };
  const onReorder = (orderedIds: string[]) => {
    void persist({ ...book, steps: reorderStepsArray(book.steps, orderedIds) });
  };
  const onRemove = (stepId: string) => {
    try {
      const steps = removeStepAndCleanEdges(book.steps, stepId);
      const entryStepId = book.entryStepId === stepId ? steps[0]!.id : book.entryStepId;
      if (selectedStepId === stepId) setSelectedStepId(entryStepId);
      void persist({ ...book, steps, entryStepId });
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const onSetEntry = (stepId: string) => {
    void persist({ ...book, entryStepId: stepId });
  };
  const onAddStep = () => {
    const id = uniqueStepId(book.steps, 'New step');
    const step: CraftbookStep = { id, name: 'New step' };
    setSelectedStepId(id);
    void persist({ ...book, steps: [...book.steps, step] });
  };

  const saveName = () => {
    const v = nameDraft.current.trim();
    if (!v || v === book.name) return;
    void persist({ ...book, name: v });
  };
  const saveDesc = () => {
    if (descDraft.current === (book.description ?? '')) return;
    void persist({ ...book, description: descDraft.current || undefined });
  };

  const fork = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.createCraftbook({
        name: `${book.name} (copy)`,
        ...(book.description ? { description: book.description } : {}),
        ...(book.plan ? { plan: book.plan } : {}),
        steps: book.steps,
        entryStepId: book.entryStepId,
      });
      openTab({ kind: 'craftbook', id: res.craftbook.id, source: 'local' });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="craftbook-editor" data-testid="craftbook-editor">
      <header className="craftbook-editor-header">
        <div className="craftbook-editor-title">
          {readOnly || !editing ? (
            <h3>{book.name}</h3>
          ) : (
            <input
              className="craftbook-name-input"
              defaultValue={book.name}
              onChange={(e) => {
                nameDraft.current = e.target.value;
              }}
              onBlur={saveName}
              aria-label="Plan name"
            />
          )}
          {editing && (
            <span className="task-ref">
              {book.id} · {resolvedSource}
            </span>
          )}
          <button type="button" aria-expanded={editing} onClick={() => setEditing(!editing)}>
            {editing ? 'Back to plan' : readOnly ? 'Plan details' : 'Edit plan'}
          </button>
          {/* A project's own plan runs only inside that project, which this
            page does not know; it starts from that project's New task. */}
          {resolvedSource !== 'project' && (
            <button type="button" className="primary" onClick={() => setLaunchKey(Date.now())}>
              Start a task
            </button>
          )}
          {editing && readOnly && (
            <button type="button" className="secondary" onClick={() => void fork()} disabled={busy}>
              Copy to edit
            </button>
          )}
        </div>
        {error && <p className="error small">{error}</p>}
      </header>
      {launchKey !== null && (
        <DeepLinkDialogs
          target={{ kind: 'craftbook', id: book.id, key: launchKey }}
          onClose={() => setLaunchKey(null)}
          onUnavailable={() => {
            setLaunchKey(null);
            setError('The launch form could not open. Try again in a moment.');
          }}
        />
      )}

      {!editing ? (
        <section className="task-view-panel">
          <p>{book.description}</p>
          <h4>What you need</h4>
          <p>
            {(book.paramSchema as { required?: string[] } | undefined)?.required?.join(', ') ||
              'A short description of the result you want.'}
          </p>
          {book.triggers?.[0] && <p>For example, “{book.triggers[0]}”.</p>}
          {resolvedSource === 'project' && <p>Open New task in this project to run this plan.</p>}
        </section>
      ) : (
        <>
          <div
            className={`task-bench-row craftbook-bench-row${
              selectedStepId !== null || tab === 'overview' ? ' has-docked-panel' : ''
            }${selectedStepId !== null ? ' has-selected-step' : ''}`}
          >
            <div className="task-bench-sidebar">
              <fieldset className="task-tab-rail" aria-label="Plan view">
                <button
                  type="button"
                  aria-pressed={selectedStepId === null && tab === 'overview'}
                  className={`task-tab-btn${
                    selectedStepId === null && tab === 'overview' ? ' active' : ''
                  }`}
                  onClick={() => handleSelectTab('overview')}
                >
                  Overview
                </button>
                <button
                  type="button"
                  aria-pressed={selectedStepId === null && tab === 'chat'}
                  className={`task-tab-btn${selectedStepId === null && tab === 'chat' ? ' active' : ''}`}
                  onClick={() => handleSelectTab('chat')}
                >
                  AI assist
                </button>
              </fieldset>
            </div>
            <StepTracker
              steps={book.steps}
              selectedStepId={selectedStepId}
              onSelect={setSelectedStepId}
              entryStepId={book.entryStepId}
              busy={busy}
              ariaLabel="Plan steps"
              addLabel="Add step"
              variant="bench"
              {...(readOnly ? {} : { onAddStep, onReorder })}
            />
          </div>

          {selectedStepId !== null && (
            <CraftbookStepPanel
              craftbookId={book.id}
              steps={book.steps}
              stepId={selectedStepId}
              entryStepId={book.entryStepId}
              gezels={gezels}
              readOnly={readOnly}
              busy={busy}
              onPatch={onPatch}
              onRemove={onRemove}
              onSetEntry={onSetEntry}
            />
          )}

          {selectedStepId === null && tab === 'overview' && (
            <div className="task-view-panel craftbook-overview">
              <div className="task-step-field full-width">
                <span className="task-step-field-label">Description</span>
                <MarkdownField
                  accessibleName="Plan description"
                  key={`cbdesc-${book.id}`}
                  value={book.description ?? ''}
                  readOnly={readOnly}
                  placeholder="What this plan is for and when to reach for it."
                  onCommit={(md) => {
                    descDraft.current = md;
                    saveDesc();
                  }}
                />
              </div>
              {book.plan && (
                <div className="task-step-field full-width">
                  <span className="task-step-field-label">Plan</span>
                  <p className="muted small">{book.plan}</p>
                </div>
              )}
            </div>
          )}

          {selectedStepId === null && tab === 'chat' && (
            <CraftbookChatPane
              craftbookId={book.id}
              craftbookName={book.name}
              readOnly={readOnly}
            />
          )}
        </>
      )}
    </div>
  );
}
