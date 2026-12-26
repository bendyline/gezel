import type { CraftbookSummary, NewCraftbookStep } from '@bendyline/gezel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { useCompactLayout } from '../components/useCompactLayout.js';
import { Dialog } from '../primitives/index.js';
import { CraftbookEditor } from './CraftbookEditor.js';

type Source = 'bundled' | 'local' | 'project';
interface Selection {
  id: string;
  source: Source;
}

const SOURCE_GROUPS: Array<{ source: Source; label: string; hint: string }> = [
  { source: 'local', label: 'My plans', hint: 'editable' },
  { source: 'project', label: 'Project', hint: 'read-only' },
  { source: 'bundled', label: 'Gilde catalog', hint: 'read-only' },
];

export function CraftbooksView() {
  const layoutRef = useRef<HTMLDivElement>(null);
  // Below this the library and the editor cannot share a row, so the list
  // and the book take turns, the same way Tasks does.
  const compact = useCompactLayout(layoutRef, 640);
  const [showCompactDetail, setShowCompactDetail] = useState(false);
  const [craftbooks, setCraftbooks] = useState<CraftbookSummary[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Selection | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await api.listCraftbooks({ source: 'all' });
      setCraftbooks(res.craftbooks);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return craftbooks;
    return craftbooks.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        (c.description ?? '').toLowerCase().includes(q),
    );
  }, [craftbooks, query]);

  const open = useCallback((id: string, source: Source) => {
    setCreating(false);
    setSelected({ id, source });
    setShowCompactDetail(true);
  }, []);

  // Land on the person's own plan when they have one. Otherwise nothing is
  // selected and the pane says what plans are: opening on the catalog's
  // alphabetical first ("A/B Ad Copy Variations") in its step editor told a
  // new owner nothing (2026-11-09). Never stomps an existing selection, and
  // runs once, so closing a book is not undone by the next refresh.
  const landed = useRef(false);
  useEffect(() => {
    if (landed.current || selected || craftbooks.length === 0) return;
    landed.current = true;
    const own = craftbooks.find((c) => c.source === 'local');
    if (own) setSelected({ id: own.id, source: own.source });
  }, [selected, craftbooks]);

  const onCreated = useCallback(
    async (id: string) => {
      setCreating(false);
      await refresh();
      open(id, 'local');
    },
    [refresh, open],
  );

  // Craftbooks the "based on existing" picker can clone from: everything we
  // can fully hydrate via getCraftbook (bundled/local/project all qualify).
  const cloneSources = useMemo(
    () => [...craftbooks].sort((a, b) => a.name.localeCompare(b.name)),
    [craftbooks],
  );

  return (
    <div
      ref={layoutRef}
      className={`tasks-view craftbooks-view${compact ? ' tasks-view-compact' : ''}`}
      data-testid="craftbooks-view"
    >
      {compact && showCompactDetail && (
        <button type="button" className="secondary" onClick={() => setShowCompactDetail(false)}>
          Back to plans
        </button>
      )}
      <div className="tasks-layout craftbooks-layout">
        <aside
          className="craftbooks-sidebar"
          aria-label="Plan library"
          hidden={compact && showCompactDetail}
        >
          <div className="craftbooks-toolbar">
            <label className="craftbooks-search-field">
              <span className="sr-only">Search plans</span>
              <input
                type="search"
                className="craftbook-search"
                placeholder="Search plans…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              + New plan
            </button>
          </div>

          {error && <p className="error craftbooks-list-error">{error}</p>}

          <div className="tasks-list craftbooks-list">
            {SOURCE_GROUPS.map((group) => {
              const items = filtered.filter((c) => c.source === group.source);
              if (items.length === 0) return null;
              return (
                <div key={group.source} className="craftbook-group">
                  <div className="craftbook-group-header small muted">
                    {group.label} <span className="craftbook-group-hint">· {group.hint}</span>
                  </div>
                  <ul>
                    {items.map((c) => (
                      <li key={`${c.source}:${c.id}`}>
                        <button
                          type="button"
                          className={`task-row${
                            selected?.id === c.id && selected?.source === c.source
                              ? ' task-row-selected'
                              : ''
                          }`}
                          onClick={() => open(c.id, c.source)}
                        >
                          <span className="task-row-body">
                            <span className="task-title">{c.name}</span>
                            <span className="task-row-meta">
                              <span className="task-ref">{c.id}</span>
                              <span className="task-assignee">
                                {c.stepCount} step{c.stepCount === 1 ? '' : 's'}
                              </span>
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <p className="muted craftbooks-empty">
                No plans{query ? ' match your search' : ' yet'}.
              </p>
            )}
          </div>
        </aside>

        <section
          className="task-detail-panel craftbooks-detail"
          aria-label="Plan editor"
          hidden={compact && !showCompactDetail}
        >
          {selected ? (
            <CraftbookEditor
              key={`${selected.source}:${selected.id}`}
              craftbookId={selected.id}
              source={selected.source}
              onChanged={() => void refresh()}
            />
          ) : (
            <div className="placeholder craftbooks-intro">
              <p>
                A plan is a recipe your crew follows step by step, such as an invoice run or a
                newsletter issue. Pick one on the left to read its steps and start a task with it.
              </p>
              <p className="muted">
                Plans from the catalog are read-only. Copy one to change it, or make your own with
                New plan.
              </p>
            </div>
          )}
        </section>
      </div>

      <NewCraftbookDialog
        open={creating}
        cloneSources={cloneSources}
        onClose={() => setCreating(false)}
        onCreated={onCreated}
      />
    </div>
  );
}

type CreateMode = 'blank' | 'existing';

function NewCraftbookDialog({
  open,
  cloneSources,
  onClose,
  onCreated,
}: {
  open: boolean;
  cloneSources: CraftbookSummary[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [mode, setMode] = useState<CreateMode>('blank');
  const [name, setName] = useState('');
  const [nameTouched, setNameTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [stepNames, setStepNames] = useState('Build\nReview');
  const [baseQuery, setBaseQuery] = useState('');
  const [base, setBase] = useState<CraftbookSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset every time the dialog opens so it never reopens half-filled.
  useEffect(() => {
    if (!open) return;
    setMode('blank');
    setName('');
    setNameTouched(false);
    setDescription('');
    setStepNames('Build\nReview');
    setBaseQuery('');
    setBase(null);
    setBusy(false);
    setError(null);
  }, [open]);

  const filteredBases = useMemo(() => {
    const q = baseQuery.trim().toLowerCase();
    if (!q) return cloneSources;
    return cloneSources.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q) ||
        (c.description ?? '').toLowerCase().includes(q),
    );
  }, [cloneSources, baseQuery]);

  const pickBase = (c: CraftbookSummary) => {
    setBase(c);
    // Prefill a sensible copy name unless the user has already typed one.
    if (!nameTouched) setName(`${c.name} copy`);
  };

  const canSubmit = !busy && name.trim().length > 0 && (mode === 'blank' || base !== null);

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const own = {
        name: name.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
      };
      let res: Awaited<ReturnType<typeof api.createCraftbook>>;
      if (mode === 'existing') {
        if (!base) {
          setError('Pick a plan to base this on.');
          setBusy(false);
          return;
        }
        res = await api.copyCraftbook(base.id, { ...own, source: base.source });
      } else {
        const steps: NewCraftbookStep[] = stepNames
          .split(/\n|,/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((n) => ({ name: n }));
        if (steps.length === 0) {
          setError('A plan needs at least one step.');
          setBusy(false);
          return;
        }
        res = await api.createCraftbook({ ...own, steps });
      }
      onCreated(res.craftbook.id);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay />
        <Dialog.Content className="new-craftbook-dialog">
          <Dialog.Title asChild>
            <h3>New plan</h3>
          </Dialog.Title>

          <div className="new-craftbook-modes" role="radiogroup" aria-label="How to start the plan">
            <button
              type="button"
              // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of card buttons; a native <input type="radio"> can't host the strong+span card layout
              role="radio"
              aria-checked={mode === 'blank'}
              className={`new-craftbook-mode${mode === 'blank' ? ' active' : ''}`}
              onClick={() => setMode('blank')}
              disabled={busy}
            >
              <strong>Blank</strong>
              <span className="muted small">Start from a fresh list of steps.</span>
            </button>
            <button
              type="button"
              // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA radiogroup of card buttons; a native <input type="radio"> can't host the strong+span card layout
              role="radio"
              aria-checked={mode === 'existing'}
              className={`new-craftbook-mode${mode === 'existing' ? ' active' : ''}`}
              onClick={() => setMode('existing')}
              disabled={busy}
            >
              <strong>Based on existing</strong>
              <span className="muted small">Copy another plan, then edit it.</span>
            </button>
          </div>

          {mode === 'existing' && (
            <div className="new-craftbook-picker">
              <span className="new-craftbook-field-label">Base plan</span>
              <input
                type="text"
                className="craftbook-search"
                placeholder="Search plans…"
                aria-label="Search base plans"
                value={baseQuery}
                onChange={(e) => setBaseQuery(e.target.value)}
                disabled={busy}
              />
              <ul className="new-craftbook-picker-list" aria-label="Pick a plan to copy">
                {filteredBases.map((c) => (
                  <li key={`${c.source}:${c.id}`}>
                    <button
                      type="button"
                      aria-pressed={base?.id === c.id && base?.source === c.source}
                      className={`new-craftbook-picker-row${
                        base?.id === c.id && base?.source === c.source ? ' active' : ''
                      }`}
                      onClick={() => pickBase(c)}
                      disabled={busy}
                    >
                      <span className="new-craftbook-picker-name">{c.name}</span>
                      <span className="muted small">
                        {c.source} · {c.stepCount} step{c.stepCount === 1 ? '' : 's'}
                      </span>
                    </button>
                  </li>
                ))}
                {filteredBases.length === 0 && (
                  <li className="muted small new-craftbook-picker-empty">No plans match.</li>
                )}
              </ul>
            </div>
          )}

          <label>
            Name
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
              disabled={busy}
            />
          </label>
          <label>
            Description
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder={
                mode === 'existing'
                  ? "Leave blank to keep the original's description."
                  : 'What this plan is for.'
              }
              disabled={busy}
            />
          </label>
          {mode === 'blank' && (
            <label>
              Steps (one per line)
              <textarea
                value={stepNames}
                onChange={(e) => setStepNames(e.target.value)}
                rows={4}
                disabled={busy}
              />
            </label>
          )}

          {error && <p className="gz-dialog-error">{error}</p>}

          <Dialog.Actions>
            <button type="button" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {busy ? 'Creating…' : 'Create'}
            </button>
          </Dialog.Actions>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
