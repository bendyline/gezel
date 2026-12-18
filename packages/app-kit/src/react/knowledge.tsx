/**
 * Knowledge catalogs in an app's interface: managing them in Settings, and
 * saying which ones informed a piece of AI output.
 *
 * Ported from DocBlocks' `Settings/AiKnowledgeSettings.tsx` and
 * `Ai/AiKnowledgeIndicator.tsx`.
 */

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  type AiChatEvidence,
  type AiChatKnowledge,
  type AiKnowledgeAPI,
  type AiKnowledgeAction,
  type AiKnowledgeCatalog,
  type AiKnowledgeState,
  type WorkspacePassageReference,
  parseWorkspacePassageUri,
} from '../port/knowledge.js';
import { useAiKit } from './context.js';

// ── labels ───────────────────────────────────────────────────────────

export interface KnowledgeLabels {
  readonly heading: string;
  readonly intro: string;
  readonly loading: string;
  readonly loadFailed: string;
  readonly changeFailed: string;
  readonly tryAgain: string;
  readonly improvementDownloading: string;
  /** "Your catalogs need a 23 MB model to find relevant passages." */
  readonly improvementNeeded: (sized: string) => string;
  readonly improve: string;
  readonly binTitle: string;
  readonly addCatalog: string;
  readonly binEmpty: string;
  readonly downloadingSummary: (percent: number | null) => string;
  readonly needsAttention: string;
  readonly inUse: string;
  readonly notInUse: string;
  readonly updateAvailable: string;
  readonly facts: (catalog: AiKnowledgeCatalog, version: string) => string;
  readonly downloadProgress: (name: string) => string;
  readonly cancelDownload: string;
  readonly use: (name: string) => string;
  readonly updateTo: (version: string) => string;
  readonly remove: (name: string) => string;
  readonly confirmRemovalGroup: (name: string) => string;
  readonly confirmRemovalText: (name: string) => string;
  readonly confirmRemoval: string;
  readonly keep: string;
  readonly dialogTitle: string;
  readonly dialogIntro: string;
  readonly search: string;
  readonly noneOffered: string;
  readonly noMatch: (query: string) => string;
  readonly catalogList: string;
  readonly cancel: string;
  readonly cancelNamed: (name: string) => string;
  readonly downloaded: string;
  readonly download: string;
  readonly downloadNamed: (name: string) => string;
  readonly refresh: string;
  readonly done: string;
}

/** "a 23 MB", "an 8 MB", "an 18 MB": the article follows the spoken number. */
export function sizedArticle(bytes: number): string {
  const megabytes = String(Math.max(1, Math.round(bytes / 1024 ** 2)));
  const an =
    megabytes.startsWith('8') ||
    (megabytes.length % 3 === 2 && (megabytes.startsWith('11') || megabytes.startsWith('18')));
  return `${an ? 'an' : 'a'} ${megabytes} MB`;
}

export const DEFAULT_KNOWLEDGE_LABELS: KnowledgeLabels = Object.freeze({
  heading: 'Knowledge catalogs',
  intro:
    'Add reference material for AI. Relevant passages from enabled catalogs are included in each request.',
  loading: 'Loading knowledge catalogs…',
  loadFailed: 'Could not refresh knowledge catalogs. Try again.',
  changeFailed: 'Could not change this catalog. Try again.',
  tryAgain: 'Try again',
  improvementDownloading: 'Downloading the model that finds relevant passages in your catalogs…',
  improvementNeeded: (sized: string) =>
    `Your catalogs need ${sized} model to find relevant passages.`,
  improve: 'Download the model',
  binTitle: 'Downloaded catalogs',
  addCatalog: 'Add catalog…',
  binEmpty: 'No catalogs downloaded yet. Add a catalog to give AI reference material.',
  downloadingSummary: (percent: number | null) =>
    percent === null ? 'Downloading…' : `Downloading ${Math.round(percent)}%`,
  needsAttention: 'Needs attention',
  inUse: 'In use',
  notInUse: 'Not in use',
  updateAvailable: 'Update available',
  facts: (catalog: AiKnowledgeCatalog, version: string) =>
    [
      `Version ${version}`,
      catalog.documents === null ? null : `${catalog.documents.toLocaleString()} documents`,
      catalog.downloadBytes === null
        ? null
        : `${(catalog.downloadBytes / 1024 ** 2).toFixed(1)} MB`,
    ]
      .filter((part) => part !== null)
      .join(' · '),
  downloadProgress: (name: string) => `${name} download progress`,
  cancelDownload: 'Cancel download',
  use: (name: string) => `Use ${name}`,
  updateTo: (version: string) => `Update to ${version}`,
  remove: (name: string) => `Remove ${name}…`,
  confirmRemovalGroup: (name: string) => `Confirm removal of ${name}`,
  confirmRemovalText: (name: string) =>
    `Remove ${name} from the connected AI service? Other apps using that service will also lose access to this catalog.`,
  confirmRemoval: 'Confirm removal',
  keep: 'Keep catalog',
  dialogTitle: 'Add knowledge catalog',
  dialogIntro:
    'Catalogs come from the connected AI service. Once one is downloaded, relevant passages from it are included in AI requests. The first catalog you add also downloads a small model that finds those passages.',
  search: 'Search catalogs',
  noneOffered: 'The connected AI service doesn’t offer any catalogs right now.',
  noMatch: (query: string) => `No catalogs match “${query}”.`,
  catalogList: 'Catalogs',
  cancel: 'Cancel',
  cancelNamed: (name: string) => `Cancel ${name} download`,
  downloaded: 'Downloaded',
  download: 'Download',
  downloadNamed: (name: string) => `Download ${name}`,
  refresh: 'Refresh catalogs',
  done: 'Done',
});

// ── state ────────────────────────────────────────────────────────────

export interface KnowledgeCatalogsState {
  readonly state: AiKnowledgeState | null;
  /** The provider's reason it offers no catalogs: an explanation, not an error. */
  readonly unsupported: string | null;
  readonly loadError: string | null;
  /** The last action's failure, cleared by the next action. */
  readonly actionError: string | null;
  readonly busy: boolean;
  /** Catalogs downloaded or downloading: the ones a person manages. */
  readonly downloaded: readonly AiKnowledgeCatalog[];
  /** Resolves true when the provider accepted the action. */
  update(action: AiKnowledgeAction): Promise<boolean>;
  refresh(): void;
  clearActionError(): void;
}

/**
 * Catalog state for an interface of the app's own. Reads on mount and polls
 * while a download runs; changes only on `update`, which an interface calls
 * from a gesture.
 */
export function useKnowledgeCatalogs(
  knowledge: AiKnowledgeAPI,
  labels: Pick<KnowledgeLabels, 'loadFailed' | 'changeFailed'> = DEFAULT_KNOWLEDGE_LABELS,
): KnowledgeCatalogsState {
  const [state, setState] = useState<AiKnowledgeState | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const { loadFailed, changeFailed } = labels;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new `knowledge` makes answers still in flight stale.
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [knowledge],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `revision` is the refresh trigger.
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const result = await knowledge.state();
        if (!live) return;
        if (!result.ok) {
          if (result.error.code === 'unsupported') setUnsupported(result.error.message);
          else setLoadError(result.error.message);
          return;
        }
        setState(result.value);
        setLoadError(null);
        setUnsupported(null);
        if (
          result.value.improvement?.downloading ||
          result.value.catalogs.some((catalog) => catalog.state === 'downloading')
        ) {
          timer = setTimeout(() => void read(), 1_500);
        }
      } catch {
        if (live) setLoadError(loadFailed);
      }
    };
    void read();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [knowledge, revision, loadFailed]);

  const update = useCallback(
    async (action: AiKnowledgeAction): Promise<boolean> => {
      const current = generation.current;
      setBusy(true);
      setActionError(null);
      try {
        const result = await knowledge.update(action);
        if (current !== generation.current) return false;
        if (!result.ok) {
          setActionError(result.error.message);
          return false;
        }
        setRevision((value) => value + 1);
        return true;
      } catch {
        if (current === generation.current) setActionError(changeFailed);
        return false;
      } finally {
        if (current === generation.current) setBusy(false);
      }
    },
    [knowledge, changeFailed],
  );

  const downloaded =
    state?.catalogs.filter(
      (catalog) => catalog.installedVersion !== null || catalog.state === 'downloading',
    ) ?? [];
  return {
    state,
    unsupported,
    loadError,
    actionError,
    busy,
    downloaded,
    update,
    refresh: useCallback(() => setRevision((value) => value + 1), []),
    clearActionError: useCallback(() => setActionError(null), []),
  };
}

// ── settings ─────────────────────────────────────────────────────────

/** What the add-catalog dialog needs from whatever draws it. */
export interface KnowledgeDialogProps {
  readonly title: string;
  readonly onClose: () => void;
  /** Focus this when the dialog opens. */
  readonly initialFocusRef: RefObject<HTMLInputElement | null>;
  readonly footer: ReactNode;
  readonly children: ReactNode;
}

export interface KnowledgeCatalogsProps {
  /** Defaults to the `knowledge` of the host from `<AiProvider>`. */
  readonly knowledge?: AiKnowledgeAPI;
  readonly labels?: Partial<KnowledgeLabels>;
  /**
   * Draw the add-catalog dialog with the app's own dialog, to share its
   * focus and Escape handling. A render prop: it is called, not mounted, so
   * an inline function does not remount the dialog. Defaults to a native
   * `<dialog>`.
   */
  readonly renderDialog?: (props: KnowledgeDialogProps) => ReactNode;
}

/** Every occurrence of an already-lowercased `query` in `text`, marked. */
function highlighted(text: string, query: string): ReactNode {
  if (!query) return text;
  const haystack = text.toLowerCase();
  const parts: ReactNode[] = [];
  let last = 0;
  for (let at = haystack.indexOf(query); at >= 0; at = haystack.indexOf(query, at + query.length)) {
    if (at > last) parts.push(text.slice(last, at));
    parts.push(<mark key={at}>{text.slice(at, at + query.length)}</mark>);
    last = at + query.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts.length ? parts : text;
}

/**
 * Manage the person's knowledge catalogs: the ones downloaded, each changed
 * only by a gesture, and a dialog to add more. Render it only while AI is on:
 * it reads the catalogs when it mounts.
 */
export function KnowledgeCatalogs(props: KnowledgeCatalogsProps) {
  const kit = useOptionalKit();
  const knowledge = props.knowledge ?? kit?.host.knowledge;
  if (!knowledge) return null;
  return <Catalogs {...props} knowledge={knowledge} />;
}

function useOptionalKit() {
  try {
    return useAiKit();
  } catch {
    return null;
  }
}

function Catalogs({
  knowledge,
  labels: overrides,
  renderDialog = renderNativeDialog,
}: KnowledgeCatalogsProps & { knowledge: AiKnowledgeAPI }) {
  const labels = { ...DEFAULT_KNOWLEDGE_LABELS, ...overrides };
  const catalogs = useKnowledgeCatalogs(knowledge, labels);
  const { state, unsupported, loadError, actionError, busy, downloaded, update, refresh } =
    catalogs;
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [removing, setRemoving] = useState<string | null>(null);
  const binHeadingId = useId();

  const act = (action: AiKnowledgeAction) => {
    void update(action).then((accepted) => {
      if (accepted) setRemoving(null);
    });
  };
  // An action's error belongs to the surface it was taken on: opening or
  // closing the add dialog starts that surface without a stale message.
  const showAdd = (open: boolean) => {
    catalogs.clearActionError();
    setAdding(open);
    if (open) refresh();
  };
  const toggle = (catalogId: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(catalogId)) next.add(catalogId);
      return next;
    });

  const problem = actionError ?? loadError;
  if (unsupported)
    return (
      <section className="gk-knowledge" aria-label={labels.heading}>
        <h3 className="gk-heading">{labels.heading}</h3>
        <p className="gk-hint">{unsupported}</p>
      </section>
    );
  return (
    <section className="gk-knowledge" aria-label={labels.heading}>
      <h3 className="gk-heading">{labels.heading}</h3>
      <p className="gk-hint">{labels.intro}</p>
      {problem && !adding && (
        <p className="gk-hint gk-hint--error" role="alert">
          {problem}
        </p>
      )}
      {!state && !loadError && <output className="gk-hint">{labels.loading}</output>}
      {!state && loadError && (
        <button type="button" className="gk-button" onClick={refresh}>
          {labels.tryAgain}
        </button>
      )}
      {/* A catalog in use finds next to nothing without this model, so the
          host starts its download with the catalog. The provider reports it
          only while a catalog is in use and the model is missing. Opening
          Settings never starts it. */}
      {state?.improvement &&
        (state.improvement.downloading ? (
          <output className="gk-hint">{labels.improvementDownloading}</output>
        ) : (
          <p className="gk-hint">
            {labels.improvementNeeded(sizedArticle(state.improvement.downloadBytes))}{' '}
            <button
              type="button"
              className="gk-link-button"
              disabled={busy}
              onClick={() => act({ action: 'improve' })}
            >
              {labels.improve}
            </button>
          </p>
        ))}
      {state && (
        <div className="gk-knowledge-bin">
          <div className="gk-knowledge-bin-header">
            <h4 id={binHeadingId} className="gk-knowledge-bin-title">
              {labels.binTitle}
            </h4>
            <span className="gk-knowledge-bin-count" aria-hidden="true">
              {downloaded.length}
            </span>
            <button type="button" className="gk-button" onClick={() => showAdd(true)}>
              {labels.addCatalog}
            </button>
          </div>
          {downloaded.length === 0 ? (
            <p className="gk-hint gk-knowledge-bin-empty">{labels.binEmpty}</p>
          ) : (
            <ul className="gk-knowledge-bin-list" aria-labelledby={binHeadingId}>
              {downloaded.map((catalog) => (
                <DownloadedCatalog
                  key={catalog.id}
                  catalog={catalog}
                  labels={labels}
                  expanded={expanded.has(catalog.id)}
                  removing={removing === catalog.id}
                  busy={busy}
                  onToggle={() => toggle(catalog.id)}
                  onRemoving={(confirming) => setRemoving(confirming ? catalog.id : null)}
                  onAction={act}
                />
              ))}
            </ul>
          )}
        </div>
      )}
      {adding && state && (
        <AddCatalog
          catalogs={state.catalogs}
          labels={labels}
          busy={busy}
          problem={problem}
          renderDialog={renderDialog}
          onAction={act}
          onRefresh={refresh}
          onClose={() => showAdd(false)}
        />
      )}
    </section>
  );
}

function catalogSummary(catalog: AiKnowledgeCatalog, labels: KnowledgeLabels): string {
  if (catalog.state === 'downloading') return labels.downloadingSummary(catalog.percent);
  if (catalog.state === 'error') return labels.needsAttention;
  const use = catalog.enabled ? labels.inUse : labels.notInUse;
  return catalog.updateAvailable ? `${use} · ${labels.updateAvailable}` : use;
}

function DownloadedCatalog({
  catalog,
  labels,
  expanded,
  removing,
  busy,
  onToggle,
  onRemoving,
  onAction,
}: {
  catalog: AiKnowledgeCatalog;
  labels: KnowledgeLabels;
  expanded: boolean;
  removing: boolean;
  busy: boolean;
  onToggle: () => void;
  onRemoving: (confirming: boolean) => void;
  onAction: (action: AiKnowledgeAction) => void;
}) {
  const bodyId = useId();
  return (
    <li className="gk-knowledge-item">
      <button
        type="button"
        className="gk-knowledge-item-toggle"
        aria-expanded={expanded}
        aria-controls={expanded ? bodyId : undefined}
        onClick={onToggle}
      >
        <span
          className={`gk-knowledge-item-caret${expanded ? ' gk-knowledge-item-caret--open' : ''}`}
          aria-hidden="true"
        />
        <span className="gk-knowledge-item-name">{catalog.name}</span>
        <span
          className={`gk-knowledge-item-summary${
            catalog.state === 'error' ? ' gk-knowledge-item-summary--error' : ''
          }`}
        >
          {catalogSummary(catalog, labels)}
        </span>
      </button>
      {expanded && (
        <div id={bodyId} className="gk-knowledge-item-body">
          <p className="gk-hint">{catalog.description}</p>
          <p className="gk-hint">
            {labels.facts(catalog, catalog.installedVersion ?? catalog.version)}
          </p>
          {catalog.message &&
            (catalog.state === 'error' ? (
              <p className="gk-hint" role="alert">
                {catalog.message}
              </p>
            ) : (
              <output className="gk-hint">{catalog.message}</output>
            ))}
          {catalog.state === 'downloading' ? (
            <div className="gk-actions">
              <progress
                max={100}
                value={catalog.percent ?? undefined}
                aria-label={labels.downloadProgress(catalog.name)}
              />
              <button
                type="button"
                className="gk-button"
                disabled={busy}
                onClick={() => onAction({ action: 'cancel', catalogId: catalog.id })}
              >
                {labels.cancelDownload}
              </button>
            </div>
          ) : (
            <div className="gk-actions">
              <label className="gk-checkbox">
                <input
                  type="checkbox"
                  checked={catalog.enabled}
                  disabled={busy}
                  onChange={(event) =>
                    onAction({
                      action: event.currentTarget.checked ? 'enable' : 'disable',
                      catalogId: catalog.id,
                    })
                  }
                />
                {labels.use(catalog.name)}
              </label>
              {catalog.updateAvailable && (
                <button
                  type="button"
                  className="gk-button gk-button--primary"
                  disabled={busy}
                  onClick={() => onAction({ action: 'install', catalogId: catalog.id })}
                >
                  {labels.updateTo(catalog.version)}
                </button>
              )}
              <button
                type="button"
                className="gk-button"
                disabled={busy}
                onClick={() => onRemoving(true)}
              >
                {labels.remove(catalog.name)}
              </button>
            </div>
          )}
          {removing && (
            <fieldset className="gk-confirm" aria-label={labels.confirmRemovalGroup(catalog.name)}>
              <p className="gk-hint">{labels.confirmRemovalText(catalog.name)}</p>
              <div className="gk-actions">
                <button
                  type="button"
                  className="gk-button gk-button--primary"
                  disabled={busy}
                  onClick={() => onAction({ action: 'remove', catalogId: catalog.id })}
                >
                  {labels.confirmRemoval}
                </button>
                <button type="button" className="gk-button" onClick={() => onRemoving(false)}>
                  {labels.keep}
                </button>
              </div>
            </fieldset>
          )}
        </div>
      )}
    </li>
  );
}

function AddCatalog({
  catalogs,
  labels,
  busy,
  problem,
  renderDialog,
  onAction,
  onRefresh,
  onClose,
}: {
  catalogs: readonly AiKnowledgeCatalog[];
  labels: KnowledgeLabels;
  busy: boolean;
  problem: string | null;
  renderDialog: (props: KnowledgeDialogProps) => ReactNode;
  onAction: (action: AiKnowledgeAction) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  // Catalogs still to add come first. The order is fixed when the dialog
  // opens, so a card never jumps away as its download finishes.
  const [order] = useState(() =>
    [...catalogs]
      .sort((a, b) => Number(a.installedVersion !== null) - Number(b.installedVersion !== null))
      .map((catalog) => catalog.id),
  );
  const rank = (catalog: AiKnowledgeCatalog) => {
    const index = order.indexOf(catalog.id);
    return index < 0 ? order.length : index;
  };
  const needle = query.trim().toLowerCase();
  const matches = catalogs
    .filter((catalog) => `${catalog.name} ${catalog.description}`.toLowerCase().includes(needle))
    .sort((a, b) => rank(a) - rank(b));
  return renderDialog({
    title: labels.dialogTitle,
    onClose,
    initialFocusRef: searchRef,
    footer: (
      <>
        <button type="button" className="gk-button" disabled={busy} onClick={onRefresh}>
          {labels.refresh}
        </button>
        <button type="button" className="gk-button gk-button--primary" onClick={onClose}>
          {labels.done}
        </button>
      </>
    ),
    children: (
      <>
        <p className="gk-hint">{labels.dialogIntro}</p>
        {problem && (
          <p className="gk-hint gk-hint--error" role="alert">
            {problem}
          </p>
        )}
        <label className="gk-knowledge-search">
          {labels.search}
          <input
            ref={searchRef}
            className="gk-input"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        {/* Stays mounted so a search that empties the list is announced. */}
        <output className="gk-hint gk-knowledge-search-status">
          {matches.length > 0
            ? ''
            : catalogs.length === 0
              ? labels.noneOffered
              : labels.noMatch(query.trim())}
        </output>
        {matches.length > 0 && (
          <ul className="gk-knowledge-catalog-list" aria-label={labels.catalogList}>
            {matches.map((catalog) => (
              <li key={catalog.id} className="gk-knowledge-catalog">
                <div className="gk-knowledge-catalog-text">
                  <strong className="gk-knowledge-catalog-name">
                    {highlighted(catalog.name, needle)}
                  </strong>
                  <p className="gk-hint">{highlighted(catalog.description, needle)}</p>
                  <p className="gk-hint">{labels.facts(catalog, catalog.version)}</p>
                  {catalog.message &&
                    (catalog.state === 'error' ? (
                      <p className="gk-hint" role="alert">
                        {catalog.message}
                      </p>
                    ) : (
                      <output className="gk-hint">{catalog.message}</output>
                    ))}
                </div>
                <div className="gk-knowledge-catalog-action">
                  {catalog.state === 'downloading' ? (
                    <>
                      <progress
                        max={100}
                        value={catalog.percent ?? undefined}
                        aria-label={labels.downloadProgress(catalog.name)}
                      />
                      <button
                        type="button"
                        className="gk-button"
                        disabled={busy}
                        aria-label={labels.cancelNamed(catalog.name)}
                        onClick={() => onAction({ action: 'cancel', catalogId: catalog.id })}
                      >
                        {labels.cancel}
                      </button>
                    </>
                  ) : catalog.installedVersion !== null ? (
                    <span className="gk-knowledge-catalog-added">
                      <span aria-hidden="true">✓ </span>
                      {labels.downloaded}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="gk-button gk-button--primary"
                      disabled={busy}
                      aria-label={labels.downloadNamed(catalog.name)}
                      onClick={() => onAction({ action: 'install', catalogId: catalog.id })}
                    >
                      {labels.download}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </>
    ),
  });
}

/** `renderDialog` is a render prop, called as a function: the default renders a component. */
function renderNativeDialog(props: KnowledgeDialogProps): ReactNode {
  return <NativeDialog {...props} />;
}

/** A modal `<dialog>`, for apps that bring no dialog of their own. */
export function NativeDialog({
  title,
  onClose,
  initialFocusRef,
  footer,
  children,
}: KnowledgeDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    initialFocusRef.current?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
    };
  }, [initialFocusRef]);
  return (
    <dialog
      ref={ref}
      className="gk-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Escape: close through the owner, so its state says the dialog is gone.
        event.preventDefault();
        close.current();
      }}
    >
      <h2 id={titleId} className="gk-dialog-title">
        {title}
      </h2>
      <div className="gk-dialog-body">{children}</div>
      <div className="gk-dialog-footer">{footer}</div>
    </dialog>
  );
}

// ── sources ──────────────────────────────────────────────────────────

export interface KnowledgeSourceLabels {
  readonly none: string;
  readonly skipped: string;
  readonly noneNote: string;
  readonly skippedNote: string;
  /** "Knowledge: Science, History" */
  readonly used: (names: string) => string;
  readonly noun: (kind: 'note' | 'source' | 'article', count: number) => string;
  readonly given: (kind: 'note' | 'source' | 'article') => string;
  readonly lines: (reference: WorkspacePassageReference) => string;
}

export const DEFAULT_KNOWLEDGE_SOURCE_LABELS: KnowledgeSourceLabels = Object.freeze({
  none: 'No matching knowledge',
  skipped: 'Knowledge not searched',
  noneNote: 'Your knowledge catalogs were searched, and nothing in them matched this request.',
  skippedNote:
    'Your knowledge catalogs could not be searched for this request. A long document can leave no room for reference passages.',
  used: (names: string) => `Knowledge: ${names}`,
  noun: (kind: 'note' | 'source' | 'article', count: number) =>
    `${count} ${count === 1 ? kind : `${kind}s`}`,
  given: (kind: 'note' | 'source' | 'article') =>
    `Passages from these ${kind}s were given to the model as reference material:`,
  lines: ({ lineStart, lineEnd }: WorkspacePassageReference) =>
    lineEnd > lineStart ? `lines ${lineStart}–${lineEnd}` : `line ${lineStart}`,
});

export interface KnowledgeSourcesProps {
  readonly knowledge: AiChatKnowledge | null;
  /**
   * Open a cited document of the app's own at its lines. Offer it only where
   * switching documents cannot cost the person work.
   */
  readonly onOpenNote?: (reference: WorkspacePassageReference) => void;
  readonly labels?: Partial<KnowledgeSourceLabels>;
  /** Shown before the summary. Defaults to a small book. */
  readonly icon?: ReactNode;
}

/** The app's own documents among the evidence, by catalog and title. */
function citedNotes(evidence: readonly AiChatEvidence[]): Map<string, WorkspacePassageReference> {
  const notes = new Map<string, WorkspacePassageReference>();
  for (const passage of evidence) {
    const reference = passage.uri ? parseWorkspacePassageUri(passage.uri) : null;
    const key = `${passage.catalogId}\u0000${passage.title.trim()}`;
    if (reference && !notes.has(key)) notes.set(key, reference);
  }
  return notes;
}

function BookIcon() {
  return (
    <svg
      className="gk-icon"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <path d="M2.5 3.5h4a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 0-1.5-1.5h-4z" />
      <path d="M13.5 3.5h-4A1.5 1.5 0 0 0 8 5v8a1.5 1.5 0 0 1 1.5-1.5h4z" />
    </svg>
  );
}

/**
 * Whether the person's catalogs, or their own documents, informed one piece
 * of AI output. Opens to list what was cited, with each document's place, or
 * to explain why nothing was.
 */
export function KnowledgeSources({
  knowledge,
  onOpenNote,
  labels: overrides,
  icon = <BookIcon />,
}: KnowledgeSourcesProps) {
  if (!knowledge) return null;
  const labels = { ...DEFAULT_KNOWLEDGE_SOURCE_LABELS, ...overrides };
  if (knowledge.outcome !== 'used') {
    return (
      <details className="gk-sources gk-sources--quiet">
        <summary>
          {icon}
          {knowledge.outcome === 'none' ? labels.none : labels.skipped}
        </summary>
        <p>{knowledge.outcome === 'none' ? labels.noneNote : labels.skippedNote}</p>
      </details>
    );
  }
  const several = knowledge.sources.length > 1;
  const count = knowledge.sources.reduce((sum, source) => sum + source.titles.length, 0);
  const notes = citedNotes(knowledge.evidence);
  const noteAt = (catalogId: string, title: string) => notes.get(`${catalogId}\u0000${title}`);
  const cited = knowledge.sources.flatMap((source) =>
    source.titles.map((title) => noteAt(source.catalogId, title) !== undefined),
  );
  const kind = cited.every(Boolean) ? 'note' : cited.some(Boolean) ? 'source' : 'article';
  return (
    <details className="gk-sources gk-sources--used">
      <summary>
        {icon}
        {/* One line: long catalog names truncate here and show in full when opened. */}
        <span className="gk-sources-names">
          {labels.used(knowledge.sources.map((source) => source.name).join(', '))}
        </span>
        {count > 0 && <span className="gk-sources-count"> · {labels.noun(kind, count)}</span>}
      </summary>
      <p>{labels.given(kind)}</p>
      {knowledge.sources.map((source) => (
        <div key={source.catalogId} className="gk-sources-source">
          {several && <p className="gk-sources-catalog">{source.name}</p>}
          <ul>
            {source.titles.map((title) => {
              const note = noteAt(source.catalogId, title);
              if (!note) return <li key={title}>{title}</li>;
              return (
                <li key={title}>
                  {onOpenNote ? (
                    <button
                      type="button"
                      className="gk-sources-note"
                      onClick={() => onOpenNote(note)}
                    >
                      {title}
                    </button>
                  ) : (
                    title
                  )}
                  <span className="gk-sources-where">
                    {' '}
                    · {note.path}, {labels.lines(note)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </details>
  );
}
