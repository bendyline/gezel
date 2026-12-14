import {
  type Project,
  type ReferencedFile,
  type TaskDeliverable,
  deliverableFormatLabel,
  deliverableFormatNoun,
  documentExportTypes,
  isSharedLibraryProject,
  projectManagedWorkspaceWritable,
  saveCopyFileName,
} from '@bendyline/gezel';
import { useContext, useEffect, useState } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { formatAbsoluteTime, formatRelativeTime } from '../relative-time.js';
import { DeliverableCover, hasTextCover } from './DeliverableCover.js';
import { FileTypeIcon } from './FileTypeIcon.js';
import { GezelIcon } from './GezelIcon.js';
import { ReportResultButton } from './ReportResultButton.js';
import { formatFileSize } from './file-view-modes.js';
import { type SavedResultOpenOptions, navigateToTab, openSavedResult } from './nav-actions.js';
import { noteResultOpened } from './result-opened.js';
import { ResultStageContext } from './result-stage.js';

/**
 * The one file a task hands its owner, set as a card rather than as one
 * path among many. A PowerPoint run used to end on a bubble whose deck was
 * the fifth backticked path in a list of working files, unlinked because
 * the workspace index had not caught up; the person had to read a task note
 * to find what they asked for.
 *
 * `final` is the finished work (a wrap-up, a completed task); `draft` is the
 * latest copy of a task still running, so the tracker can point at the
 * product before the last step signs it off.
 *
 * The card names the work, not where it is stored. With a `title` it leads
 * with what the person asked for and the file name moves to the small line;
 * the path is the file name's tooltip. A catering proposal used to read
 * `report.docx`, "In the artifacts drawer · tasks/2".
 */
export interface DeliverableCardProps {
  taskRef?: string | undefined;
  deliverable: TaskDeliverable;
  projectId: string;
  state?: 'final' | 'draft';
  /** One line instead of the full card — for step receipts inside a turn. */
  compact?: boolean;
  /** Open the file in the app. Absent → the card offers no Open key. */
  onOpen?: (file: ReferencedFile) => void;
  /**
   * The finished-work card closing a task's wrap-up: the gezel who made it,
   * credited by face, a cover of the document's first page, and a way to ask
   * for changes. The end of a first request used to be a file tile.
   */
  maker?: {
    name: string;
    icon?: string | null;
    poppetje?: import('@bendyline/gezel').Poppetje | null;
    iconOverride?: boolean;
  };
  /** Talk to the maker about changes. */
  onMakeChanges?: () => void;
  /** The project's name, for a deliverable that is its Output page. */
  projectName?: string;
  /**
   * What the person asked for (core's `taskPersonName`): the main line of a
   * document's card, and the name "Save a copy…" offers. Absent, the file
   * name leads.
   */
  title?: string | undefined;
  /** A page action such as practicing the current deck. */
  openLabel?: string;
  project?: Project | undefined;
  /** How the Edit key opens the file; Recent work hides the output pane. */
  editOptions?: SavedResultOpenOptions;
}

/** The desktop shell's reveal / save-a-copy bridges share this shape. */
type BridgeAction = (request: {
  projectId: string;
  kind: 'artifact' | 'document' | 'workspace';
  path: string;
  suggestedName?: string;
}) => Promise<{ ok: true } | { ok: false; error: string }>;

/** Files a report calls "picture or media" rather than "file". */
const MEDIA_FILE = /\.(png|jpe?g|webp|gif|svg|mp3|wav|m4a|mp4|mov|webm)$/i;

export function DeliverableCard({
  taskRef,
  deliverable,
  projectId,
  state = 'final',
  compact = false,
  onOpen,
  maker,
  onMakeChanges,
  projectName,
  title,
  openLabel = 'Open',
  project,
  editOptions,
}: DeliverableCardProps) {
  const owner = deliverable.projectId ?? projectId;
  const savedIn = project?.name ?? projectName;
  const sharedLibrary = !!project && isSharedLibraryProject(project);
  const workspaceEditable = !!project && projectManagedWorkspaceWritable(project);
  const board = deliverable.view === 'output-page';
  const [error, setError] = useState<string | null>(null);
  const stage = useContext(ResultStageContext);
  const name = deliverable.path.slice(deliverable.path.lastIndexOf('/') + 1) || deliverable.path;
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase() : '';
  const eyebrow = board
    ? state === 'final'
      ? 'Ready to look at'
      : 'Board · in progress'
    : state === 'final'
      ? `Your ${deliverableFormatNoun(deliverable.path)}`
      : `${deliverableFormatLabel(deliverable.path)} · in progress`;
  const workTitle = title?.trim() || undefined;
  const shownName = workTitle ?? (board ? (savedIn ?? 'The project board') : name);
  // An untitled board is already headed by its project's name.
  const showSavedIn = !!savedIn && !(board && !workTitle);
  const covered = !board && state === 'final' && hasTextCover(deliverable.path);
  const bridge = typeof window === 'undefined' ? undefined : window.__GEZEL__;
  const file: ReferencedFile = { kind: deliverable.kind, path: deliverable.path };
  // Finished work gets the stage in the pane beside its conversation.
  const resultStage = state === 'final' ? stage : null;
  // Opening finished work is what lets Home ask about folders (result-opened.ts).
  const opened = () => {
    if (state === 'final') void noteResultOpened();
  };
  const open = onOpen
    ? () => {
        opened();
        if (resultStage) resultStage.openFromCard(() => onOpen(file));
        else onOpen(file);
      }
    : undefined;

  // A board opens in its project, and a receipt's chip is one file among many.
  const presents = !board && !compact;
  useEffect(() => {
    if (!resultStage || !presents) return;
    resultStage.present(
      { kind: deliverable.kind, path: deliverable.path },
      projectId,
      deliverable.modifiedAt,
    );
  }, [
    resultStage,
    presents,
    deliverable.kind,
    deliverable.path,
    deliverable.modifiedAt,
    projectId,
  ]);

  const runBridge = async (action: BridgeAction | undefined, suggestedName?: string) => {
    if (!action) return;
    opened();
    setError(null);
    try {
      const result = await action({
        projectId: owner,
        kind: deliverable.kind,
        path: deliverable.path,
        ...(suggestedName ? { suggestedName } : {}),
      });
      if (!result.ok) setError(result.error);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  const markdown = !board && /\.(?:md|markdown)$/i.test(name);
  const textFile = markdown || (!board && /\.txt$/i.test(name));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const saveDocument = async () => {
    setBusy(true);
    setError(null);
    try {
      const blob =
        deliverable.kind === 'artifact'
          ? await api.fetchProjectArtifactBlob(owner, deliverable.path)
          : await api.fetchProjectWorkspaceBlob(owner, deliverable.path);
      const { saveDocumentExport } = await import('./DocumentExport/save-document-export.js');
      await saveDocumentExport(blob, saveCopyFileName(workTitle, deliverable.path) ?? name);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const actOnText = async (action: 'copy' | 'pdf' | 'docx') => {
    setBusy(true);
    setNotice('');
    setError(null);
    try {
      const read =
        deliverable.kind === 'artifact'
          ? api.readProjectArtifact(owner, deliverable.path)
          : api.readProjectWorkspaceFile(owner, deliverable.path);
      if (action === 'copy') {
        // WebKit requires the clipboard call in the original click gesture.
        if (
          typeof ClipboardItem !== 'undefined' &&
          typeof navigator.clipboard.write === 'function'
        ) {
          const blob = read.then(({ content }) => new Blob([content], { type: 'text/plain' }));
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
        } else {
          await navigator.clipboard.writeText((await read).content);
        }
        setNotice('Copied.');
      } else {
        const [{ runExport }, { DEFAULT_OPTIONS }] = await Promise.all([
          import('./DocumentExport/run-export.js'),
          import('./DocumentExport/export-options.js'),
        ]);
        await runExport(
          (await read).content,
          saveCopyFileName(workTitle, deliverable.path) ?? name,
          {
            ...DEFAULT_OPTIONS,
            format: action,
          },
        );
      }
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (compact) {
    return (
      <button
        type="button"
        className="deliverable-card-compact"
        onClick={open}
        disabled={!open}
        title={`Open ${deliverable.path}`}
      >
        <FileTypeIcon name={name} className="deliverable-card-compact-icon" />
        <span className="deliverable-card-compact-eyebrow">{eyebrow}</span>
        <span className="deliverable-card-compact-name">{shownName}</span>
      </button>
    );
  }

  return (
    <section
      className={`deliverable-card deliverable-card--${state}${maker ? ' deliverable-card--completion' : ''}`}
      aria-label={eyebrow}
      data-testid="deliverable-card"
    >
      {maker && (
        <p className="deliverable-card-maker">
          <GezelIcon
            svg={maker.icon ?? null}
            poppetje={maker.poppetje ?? null}
            iconOverride={maker.iconOverride === true}
            name={maker.name}
            size={24}
          />
          <span>
            <strong>{maker.name}</strong> made this for you
          </span>
        </p>
      )}
      {covered && (
        // A larger target for the pointer only: the face below opens the same
        // file with a proper name. Focusable, this was a second, unnamed tab
        // stop, and an invisible one while the cover was loading or empty.
        <button
          type="button"
          className="deliverable-card-cover-button"
          onClick={open}
          disabled={!open}
          tabIndex={-1}
          aria-hidden="true"
          title={open ? `Open ${shownName}` : shownName}
        >
          <DeliverableCover deliverable={deliverable} projectId={projectId} />
        </button>
      )}
      <button
        type="button"
        className="deliverable-card-face"
        onClick={open}
        disabled={!open}
        title={open ? `Open ${shownName}` : shownName}
      >
        <span className="deliverable-card-tile" aria-hidden="true">
          <FileTypeIcon name={board ? 'board.html' : name} className="deliverable-card-tile-icon" />
          {!board && ext && ext.length <= 5 && (
            <span className="deliverable-card-tile-ext">{ext}</span>
          )}
        </span>
        <span className="deliverable-card-text">
          <span className="deliverable-card-eyebrow">{eyebrow}</span>
          <span
            className="deliverable-card-name"
            {...(!board && !workTitle ? { title: deliverable.path } : {})}
          >
            {shownName}
          </span>
          {showSavedIn && (
            <span className="deliverable-card-meta">
              {sharedLibrary && deliverable.kind === 'workspace'
                ? 'Saved in Documents · available to all projects'
                : `Saved in ${savedIn}`}
            </span>
          )}
          {board
            ? !showSavedIn && <span className="deliverable-card-meta">Opens in the project</span>
            : (workTitle || deliverable.modifiedAt) && (
                <span className="deliverable-card-meta">
                  {workTitle && (
                    <span className="deliverable-card-file" title={deliverable.path}>
                      {name}
                    </span>
                  )}
                  {deliverable.modifiedAt && (
                    <>
                      {workTitle && ' · '}
                      <time
                        dateTime={deliverable.modifiedAt}
                        title={formatAbsoluteTime(deliverable.modifiedAt)}
                      >
                        {formatRelativeTime(deliverable.modifiedAt)}
                      </time>
                    </>
                  )}
                </span>
              )}
        </span>
      </button>
      {(open || onMakeChanges || bridge?.showReferenceInFolder || bridge?.saveReferenceCopy) && (
        <div
          className="deliverable-card-actions"
          role="toolbar"
          aria-label={`Actions for ${shownName}`}
        >
          {open && (
            <button type="button" className="deliverable-card-open" onClick={open}>
              {openLabel}
            </button>
          )}
          {!board &&
            !textFile &&
            bridge?.saveExportedFile &&
            Object.hasOwn(documentExportTypes, ext.toLowerCase()) && (
              <button
                type="button"
                className="secondary deliverable-card-action"
                disabled={busy}
                onClick={() => void saveDocument()}
              >
                Save to device
              </button>
            )}
          {textFile && (deliverable.kind === 'artifact' || workspaceEditable) && (
            <button
              type="button"
              className="secondary deliverable-card-action"
              onClick={() => openSavedResult(projectId, deliverable, editOptions)}
            >
              Edit
            </button>
          )}
          {markdown && (
            <button
              type="button"
              className="secondary deliverable-card-action"
              disabled={busy}
              onClick={() => void actOnText('pdf')}
            >
              Export PDF
            </button>
          )}
          {markdown && project?.projectType?.id === 'quotes-and-bids' && (
            <button
              type="button"
              className="secondary deliverable-card-action"
              disabled={busy}
              onClick={() => void actOnText('docx')}
            >
              Export Word
            </button>
          )}
          {textFile && typeof navigator.clipboard?.writeText === 'function' && (
            <button
              type="button"
              className="secondary deliverable-card-action"
              disabled={busy}
              onClick={() => void actOnText('copy')}
            >
              {/\b(list|checklist)\b/i.test(shownName) ? 'Copy list' : 'Copy text'}
            </button>
          )}
          {onMakeChanges && (
            <button
              type="button"
              className="secondary deliverable-card-action"
              onClick={onMakeChanges}
            >
              <span className="deliverable-card-action-label">Make changes</span>
            </button>
          )}
          {!board && bridge?.showReferenceInFolder && (
            <button
              type="button"
              className="secondary deliverable-card-action"
              title="Show in folder"
              aria-label="Show in folder"
              onClick={() => void runBridge(bridge.showReferenceInFolder)}
            >
              <span
                className="fa-solid fa-folder-open deliverable-card-action-icon"
                aria-hidden="true"
              />
              <span className="deliverable-card-action-label">Show in folder</span>
            </button>
          )}
          {!board && bridge?.saveReferenceCopy && (
            <button
              type="button"
              className="secondary deliverable-card-action"
              title="Save a copy…"
              aria-label="Save a copy…"
              onClick={() =>
                void runBridge(
                  bridge.saveReferenceCopy,
                  saveCopyFileName(workTitle, deliverable.path),
                )
              }
            >
              <span
                className="fa-solid fa-download deliverable-card-action-icon"
                aria-hidden="true"
              />
              <span className="deliverable-card-action-label">Save a copy…</span>
            </button>
          )}
        </div>
      )}
      <details className="result-details">
        <summary>Details</summary>
        <span>
          {deliverable.path}{' '}
          {deliverable.bytes !== undefined && ` · ${formatFileSize(deliverable.bytes)}`}
        </span>
        {taskRef && (
          <button
            type="button"
            className="gz-link-button"
            onClick={() => navigateToTab({ kind: 'task', ref: taskRef })}
          >
            Task history
          </button>
        )}
        <ReportResultButton kind={MEDIA_FILE.test(name) ? 'media' : 'file'} />
      </details>
      {notice && <output>{notice}</output>}
      {error && (
        <p className="error small deliverable-card-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
