import './FileBrowserPane.css';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { formatAbsoluteTime } from '../../relative-time.js';
import { AreaIcon } from '../AreaIcon.js';
import { FileFlatList } from '../FileFlatList.js';
import { type FileEntry, FileTree, type FileTreeAction } from '../FileTree.js';
import { FileHiddenKey, FileRevealKey, FileViewModeKeys } from '../FileViewModeKeys.js';
import { SectionIcon } from '../SectionIcon.js';
import { openInFileManagerLabel } from '../file-manager-label.js';
import {
  type FileViewMode,
  compareFilesByMtimeDesc,
  formatRelativeFileTime,
} from '../file-view-modes.js';
import { useCompactLayout } from '../useCompactLayout.js';
import { FoldChevronGlyph, NewFileGlyph, NewFolderGlyph } from './glyphs.js';
import type { FileBrowserSource } from './source.js';
import type { FileMutations } from './useFileMutations.js';

// File-tree pane width for every file browser. Stored in pixels rather than
// as a fraction of the layout: the useful width of a file tree is set by how
// long filenames are, not by how wide the window is, and the collapse
// threshold below is a physical size for the same reason. Shared across
// projects, tabs, and the documents library.
const FILE_TREE_WIDTH_STORAGE_KEY = 'gezel:project-file-tree-width:v1';
const FILE_TREE_COLLAPSED_STORAGE_KEY = 'gezel:project-file-tree-collapsed:v1';
const MIN_FILE_TREE_WIDTH = 150;
const MAX_FILE_TREE_WIDTH = 560;
const DEFAULT_FILE_TREE_WIDTH = 240;
// Below this the tree can no longer show a filename, so the drag snaps to
// the collapsed rail instead of leaving an unreadable sliver.
const FILE_TREE_COLLAPSE_WIDTH = 100;
const FILE_TREE_RAIL_WIDTH = 34;

export function clampFileTreeWidth(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_FILE_TREE_WIDTH;
  return Math.max(MIN_FILE_TREE_WIDTH, Math.min(MAX_FILE_TREE_WIDTH, Math.round(px)));
}

function readStoredFileTreeWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_FILE_TREE_WIDTH;
  try {
    const raw = window.localStorage.getItem(FILE_TREE_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_FILE_TREE_WIDTH;
    return clampFileTreeWidth(Number.parseFloat(raw));
  } catch {
    return DEFAULT_FILE_TREE_WIDTH;
  }
}

function readStoredFileTreeCollapsed(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(FILE_TREE_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** A list branch the host supplies for a mode this shell does not compute itself. */
export interface FileBrowserCustomList {
  entries: FileEntry[];
  trailingForEntry?: (entry: FileEntry) => ReactNode;
  /** Per-row prose under the name — see `FileFlatList.detailForEntry`. */
  detailForEntry?: (entry: FileEntry) => ReactNode;
  emptyMessage: string;
  onSelect?: (entry: FileEntry) => void;
  actionsForEntry?: (entry: FileEntry) => readonly FileTreeAction[];
}

export interface FileBrowserPaneProps {
  source: FileBrowserSource;
  entries: FileEntry[];
  truncated?: boolean;
  viewMode: FileViewMode;
  modes: readonly FileViewMode[];
  onViewModeChange: (mode: FileViewMode) => void;
  showHidden: boolean;
  onShowHiddenChange: (next: boolean) => void;
  selectedPath?: string;
  onSelect: (entry: FileEntry) => void;
  selectableFolders?: boolean;
  labelFor?: (entry: FileEntry) => string;
  emptyMessage: ReactNode;
  mutations: FileMutations;
  /** The right-hand pane: viewer, editor, or folder browser. */
  viewer: ReactNode;
  /** A bar above the viewer, e.g. the way back to where the file was opened from. */
  viewerNotice?: ReactNode;
  /** Optional fourth column (the workspace's index/review pane). */
  extraPane?: ReactNode;
  /** Status/summary chip rendered in the tree header (index state). */
  headerExtra?: ReactNode;
  /** Takes the title row's place — a search field that names the pane itself. */
  titleReplacement?: ReactNode;
  /** Notices between the header and the list (index freshness). */
  notices?: ReactNode;
  trailingForEntry?: (entry: FileEntry) => ReactNode;
  actionsForEntry?: (entry: FileEntry) => readonly FileTreeAction[];
  /** Whether a row offers Rename and Delete (see `FileTree.canModify`). */
  canModifyEntry?: (entry: FileEntry) => boolean;
  /** Row icon override for the tree (a combined tree's root folders). */
  iconFor?: (entry: FileEntry) => ReactNode;
  /**
   * Where the header's New file and New folder keys, and a drop on the tree,
   * put things. A combined tree names its default root; omitted is the top.
   */
  newEntryParent?: string;
  /** Replaces the computed list for host-owned modes (the issue triage views). */
  customList?: FileBrowserCustomList | null;
  /** Extra class on the layout root, e.g. `project-files-layout-workspace`. */
  layoutClassName?: string;
  /**
   * Folds the tree away without touching the stored preference. Each new id
   * is one ask; expanding the tree answers it. Ids must only grow, so an ask
   * already answered never folds the tree again.
   */
  collapseTreeRequest?: number | null;
  /**
   * Shows one path in the tree: its folders open, its row marked and in view.
   * A folded tree comes back for this ask without changing the stored
   * preference; folding it again answers the ask.
   */
  reveal?: { path: string; requestId: number } | null;
}

/**
 * The one file browser: a resizable, collapsible tree beside a viewer.
 *
 * Every surface that browses a tree of files — the project Workspace, the
 * project Artifacts drawer, and the global Documents library — renders this
 * component against a `FileBrowserSource`. Panels differ only in what their
 * source can do and which extras they slot in; the layout, view modes, hidden
 * toggle, mutations, and truncation reporting are shared so the surfaces
 * cannot drift apart again.
 */
export function FileBrowserPane({
  source,
  entries,
  truncated,
  viewMode,
  modes,
  onViewModeChange,
  showHidden,
  onShowHiddenChange,
  selectedPath,
  onSelect,
  selectableFolders,
  labelFor,
  emptyMessage,
  mutations,
  viewer,
  viewerNotice,
  extraPane,
  headerExtra,
  titleReplacement,
  notices,
  trailingForEntry,
  actionsForEntry,
  canModifyEntry,
  iconFor,
  newEntryParent = '',
  customList,
  layoutClassName,
  collapseTreeRequest,
  reveal = null,
}: FileBrowserPaneProps) {
  const [width, setWidth] = useState<number>(() => readStoredFileTreeWidth());
  const [collapsed, setCollapsed] = useState<boolean>(() => readStoredFileTreeCollapsed());
  const [answeredCollapseRequest, setAnsweredCollapseRequest] = useState<number | null>(null);
  const [answeredReveal, setAnsweredReveal] = useState<number | null>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const narrow = useCompactLayout(layoutRef, 520);
  const [viewerOpen, setViewerOpen] = useState(Boolean(selectedPath));
  const backRef = useRef<HTMLButtonElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    setViewerOpen(Boolean(selectedPath));
  }, [selectedPath]);

  // A revealed folder is shown in the tree, so a narrow layout shows the tree.
  const revealRequest = reveal?.requestId;
  useEffect(() => {
    if (revealRequest !== undefined) setViewerOpen(false);
  }, [revealRequest]);

  const selectEntry = (entry: FileEntry, select = onSelect) => {
    select(entry);
    setViewerOpen(true);
    if (narrow) requestAnimationFrame(() => backRef.current?.focus());
  };

  const showFiles = () => {
    setViewerOpen(false);
    requestAnimationFrame(() => {
      const selectedFile = treeRef.current?.querySelector<HTMLButtonElement>(
        '.tree-row-selected .tree-label',
      );
      (selectedFile ?? treeRef.current)?.focus();
    });
  };

  const hostCollapsed =
    collapseTreeRequest != null && collapseTreeRequest !== answeredCollapseRequest;
  const revealing = reveal != null && reveal.requestId !== answeredReveal;
  const effectiveCollapsed = (collapsed && !revealing) || hostCollapsed;
  // Phone navigation is temporary; it must never overwrite the desktop
  // split preference or unmount an editor holding an unsaved draft.
  const treeCollapsed = !narrow && effectiveCollapsed;

  const commitWidth = useCallback((next: number) => {
    const clamped = clampFileTreeWidth(next);
    setWidth(clamped);
    try {
      window.localStorage.setItem(FILE_TREE_WIDTH_STORAGE_KEY, String(clamped));
    } catch {
      /* quota / private mode — state still in memory */
    }
  }, []);
  const commitCollapsed = useCallback(
    (next: boolean) => {
      setCollapsed(next);
      if (!next) setAnsweredCollapseRequest(collapseTreeRequest ?? null);
      if (next) setAnsweredReveal(reveal?.requestId ?? null);
      try {
        window.localStorage.setItem(FILE_TREE_COLLAPSED_STORAGE_KEY, next ? '1' : '0');
      } catch {
        /* quota / private mode — state still in memory */
      }
    },
    [collapseTreeRequest, reveal?.requestId],
  );

  const onGripMouseDown = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragState.current = {
        startX: e.clientX,
        startWidth: effectiveCollapsed ? FILE_TREE_RAIL_WIDTH : width,
      };
      document.body.classList.add('chat-rail-resizing');
      document.body.style.cursor = 'col-resize';
      const onMove = (ev: MouseEvent) => {
        const st = dragState.current;
        if (!st) return;
        const next = st.startWidth + (ev.clientX - st.startX);
        if (next < FILE_TREE_COLLAPSE_WIDTH) {
          commitCollapsed(true);
          return;
        }
        commitCollapsed(false);
        commitWidth(next);
      };
      const onUp = () => {
        dragState.current = null;
        document.body.style.cursor = '';
        document.body.classList.remove('chat-rail-resizing');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [effectiveCollapsed, commitCollapsed, commitWidth, width],
  );

  const onGripKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 24 : 8;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const delta = e.key === 'ArrowLeft' ? -step : step;
        if (effectiveCollapsed) {
          if (delta < 0) return;
          commitCollapsed(false);
          return;
        }
        const next = width + delta;
        if (next < FILE_TREE_COLLAPSE_WIDTH) {
          commitCollapsed(true);
          return;
        }
        commitWidth(next);
      } else if (e.key === 'Home') {
        e.preventDefault();
        commitCollapsed(false);
        commitWidth(MAX_FILE_TREE_WIDTH);
      } else if (e.key === 'End') {
        e.preventDefault();
        commitCollapsed(true);
      }
    },
    [effectiveCollapsed, commitCollapsed, commitWidth, width],
  );

  const treeMode = viewMode === 'tree-alpha' || viewMode === 'tree-modified';
  const flatModified = viewMode === 'flat-modified' && !customList;
  const flatEntries = flatModified
    ? entries
        .filter((entry) => !entry.isDirectory)
        .slice()
        .sort(compareFilesByMtimeDesc)
    : [];

  // What the controls call this place's files. A combined tree is "Files"
  // already, so it is just "files", not "Files files".
  const filesName = source.kind === 'files' ? 'files' : `${source.title} files`;
  const listLabel = source.kind === 'files' ? '' : `${source.title.toLowerCase()} `;
  const heading = source.heading ?? source.title;
  const newFileLabel = source.kind === 'documents' ? 'New document' : 'New file';
  const revealLabel = openInFileManagerLabel(window.__GEZEL__?.platform);
  const revealKey = source.reveal ? (
    <FileRevealKey label={revealLabel} onReveal={() => void source.reveal?.()} />
  ) : null;

  // Actions every panel offers, after the host's own for that row.
  const { setStatus } = mutations;
  const locate = source.locate;
  const withPanelActions = (host?: (entry: FileEntry) => readonly FileTreeAction[]) => {
    if (!locate) return host;
    return (entry: FileEntry): readonly FileTreeAction[] => {
      const own = host?.(entry) ?? [];
      if (entry.isDirectory) return own;
      const copyPath: FileTreeAction = {
        label: 'Copy file path',
        onSelect: async () => {
          try {
            await navigator.clipboard.writeText(await locate(entry.path));
            setStatus(`Copied the path of ${entry.name}.`);
          } catch (err) {
            setStatus(`copy path failed: ${(err as Error).message}`);
          }
        },
      };
      return [...own, copyPath];
    };
  };
  const rowActions = withPanelActions(actionsForEntry);

  return (
    <div
      ref={layoutRef}
      className={`project-files-layout has-tree-grip${treeCollapsed ? ' tree-collapsed' : ''}${narrow ? ' is-narrow' : ''}${
        extraPane ? ' has-index-pane' : ''
      }${layoutClassName ? ` ${layoutClassName}` : ''}`}
      style={{ ['--file-tree-user-width' as string]: `${width}px` }}
    >
      {mutations.dialogs}
      {treeCollapsed && (
        // The key strip stood on end: the way back on top, the place's name
        // down its length, and the keys that need no tree at its foot.
        <div className="file-tree-panel file-tree-panel-collapsed gz-key-strip gz-key-strip--rail">
          <button
            type="button"
            className="file-tree-expand-btn"
            onClick={() => commitCollapsed(false)}
            aria-expanded={false}
            aria-label={`Show ${filesName}`}
            title={`Show ${filesName}`}
          >
            {/* One control, so one Tab stop and one name: the key face is its
                picture and the name beneath stays part of the target. */}
            <span className="gz-key gz-key--icon" aria-hidden="true">
              {/* At the keys' own glyph size, so this key matches those at the foot. */}
              <FoldChevronGlyph direction="right" size={14} />
            </span>
            <span className="file-tree-collapsed-label">{heading}</span>
          </button>
          {(mutations.newFile || revealKey) && (
            <div className="gz-key-strip-end">
              {mutations.newFile && (
                <button
                  type="button"
                  className="gz-key gz-key--icon"
                  aria-label={newFileLabel}
                  title={newFileLabel}
                  onClick={() => mutations.newFile?.(newEntryParent)}
                >
                  <NewFileGlyph />
                </button>
              )}
              {revealKey}
            </div>
          )}
        </div>
      )}
      {!treeCollapsed && (
        <div
          ref={treeRef}
          tabIndex={-1}
          hidden={narrow && viewerOpen}
          className={`file-tree-panel document-drop-zone${
            mutations.activeDropZone === 'tree' ? ' document-drop-zone-active' : ''
          }`}
          {...mutations.dropZoneProps('tree', newEntryParent)}
        >
          <div className="file-tree-header">
            {titleReplacement ?? (
              <span className="file-tree-title" title={source.headingHint}>
                {source.kind === 'documents' ? (
                  <AreaIcon area="documents" size={15} className="file-tree-title-icon" />
                ) : (
                  <SectionIcon
                    name={source.kind === 'files' ? 'artifacts' : source.kind}
                    size={15}
                    className="file-tree-title-icon"
                  />
                )}
                <span className="file-tree-title-text">{heading}</span>
              </span>
            )}
            {/* What you do to the place rides the title row as quiet buttons;
                how you look at it is the key strip below. Five trays between
                them once made the header heavier than the list it heads. */}
            <div className="file-tree-header-actions">
              {mutations.newFolder && (
                <button
                  type="button"
                  className="file-tree-action"
                  aria-label="New folder"
                  title="New folder"
                  onClick={() => mutations.newFolder?.(newEntryParent ? `${newEntryParent}/` : '')}
                >
                  <NewFolderGlyph />
                </button>
              )}
              {mutations.newFile && (
                <button
                  type="button"
                  className="file-tree-action"
                  aria-label={newFileLabel}
                  title={newFileLabel}
                  onClick={() => mutations.newFile?.(newEntryParent)}
                >
                  <NewFileGlyph />
                </button>
              )}
              {!narrow && (
                <button
                  type="button"
                  className="file-tree-action"
                  onClick={() => commitCollapsed(true)}
                  aria-expanded={true}
                  aria-label={`Hide ${filesName}`}
                  title={`Hide ${filesName}`}
                >
                  <FoldChevronGlyph direction="left" />
                </button>
              )}
            </div>
            {headerExtra}
          </div>
          <div
            className="gz-key-strip file-tree-toolbar"
            // biome-ignore lint/a11y/useSemanticElements: a strip of keys, not a form; <fieldset> would bring a legend and form-group styling.
            role="group"
            aria-label={source.kind === 'files' ? 'File list' : `${source.title} file list`}
          >
            <FileViewModeKeys value={viewMode} modes={modes} onChange={onViewModeChange} />
            <span className="gz-tray-divider" aria-hidden="true" />
            <FileHiddenKey kind={source.kind} value={showHidden} onChange={onShowHiddenChange} />
            {revealKey && <div className="gz-key-strip-end">{revealKey}</div>}
          </div>
          {mutations.status && <output className="file-tree-status">{mutations.status}</output>}
          {notices}
          <div className="file-tree">
            {customList ? (
              <FileFlatList
                entries={customList.entries}
                selectedPath={selectedPath}
                onSelect={(entry) => selectEntry(entry, customList.onSelect ?? onSelect)}
                trailingForEntry={customList.trailingForEntry}
                detailForEntry={customList.detailForEntry}
                actionsForEntry={withPanelActions(customList.actionsForEntry ?? actionsForEntry)}
                emptyMessage={customList.emptyMessage}
              />
            ) : treeMode ? (
              entries.length === 0 ? (
                <p className="muted" style={{ padding: '0.5rem', fontSize: 'var(--text-sm)' }}>
                  {emptyMessage}
                </p>
              ) : (
                <FileTree
                  entries={entries}
                  selectedPath={selectedPath}
                  sortMode={viewMode === 'tree-modified' ? 'modified' : 'alpha'}
                  keepRootOrder={source.kind === 'files'}
                  labelFor={labelFor}
                  selectableFolders={selectableFolders}
                  onSelect={(entry) => selectEntry(entry)}
                  onRename={mutations.rename}
                  onDelete={mutations.remove}
                  canModify={canModifyEntry}
                  {...(iconFor ? { iconFor } : {})}
                  onMove={source.kind === 'documents' ? mutations.move : undefined}
                  trailingForEntry={trailingForEntry}
                  actionsForEntry={rowActions}
                  reveal={reveal}
                />
              )
            ) : (
              <FileFlatList
                entries={flatEntries}
                selectedPath={selectedPath}
                onSelect={(entry) => selectEntry(entry)}
                trailingForEntry={(entry) => {
                  const hostTrailing = trailingForEntry?.(entry);
                  const modified =
                    entry.mtimeMs !== undefined ? (
                      <span
                        className="file-flat-time"
                        title={formatAbsoluteTime(new Date(entry.mtimeMs))}
                      >
                        {formatRelativeFileTime(new Date(entry.mtimeMs).toISOString())}
                      </span>
                    ) : null;
                  return hostTrailing || modified ? (
                    <>
                      {hostTrailing}
                      {modified}
                    </>
                  ) : null;
                }}
                actionsForEntry={rowActions}
                emptyMessage={`No ${listLabel}files yet.`}
              />
            )}
            {!customList && truncated && (
              <p className="muted" style={{ padding: '0.5rem', fontSize: 'var(--text-xs)' }}>
                This folder has more files than can be shown — the listing is incomplete.
                {source.reveal ? ` Use "${revealLabel}" above to browse everything.` : ''}
              </p>
            )}
          </div>
          {mutations.activeDropZone === 'tree' && (
            <div className="document-drop-overlay" aria-hidden="true">
              <i className="fa-solid fa-file-arrow-down" />
              <span>Drop to add to {newEntryParent || source.title}</span>
            </div>
          )}
        </div>
      )}

      <div
        role="separator"
        hidden={narrow}
        aria-orientation="vertical"
        aria-label={`Resize ${listLabel}files`}
        tabIndex={0}
        className="chat-rail-grip file-tree-grip"
        onMouseDown={onGripMouseDown}
        onKeyDown={onGripKeyDown}
        onDoubleClick={() => commitCollapsed(!effectiveCollapsed)}
      />

      <div
        hidden={narrow && !viewerOpen}
        className={`file-viewer-panel document-drop-zone${
          mutations.activeDropZone === 'detail' ? ' document-drop-zone-active' : ''
        }`}
        {...mutations.dropZoneProps(
          'detail',
          dropDestination(selectedPath, entries) || newEntryParent,
        )}
      >
        {narrow && (
          <div className="file-mobile-navigation">
            <button ref={backRef} type="button" onClick={showFiles}>
              Back to files
            </button>
            {selectedPath && <span title={selectedPath}>{selectedPath.split('/').at(-1)}</span>}
          </div>
        )}
        {viewerNotice}
        {viewer}
        {mutations.activeDropZone === 'detail' && (
          <div className="document-drop-overlay" aria-hidden="true">
            <i className="fa-solid fa-file-arrow-down" />
            <span>
              Drop to add to {dropLabel(selectedPath, entries, newEntryParent || source.title)}
            </span>
          </div>
        )}
      </div>
      {extraPane}
    </div>
  );
}

function parentDirectory(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

/** A drop on the viewer lands beside what it is showing, not at the root. */
function dropDestination(selectedPath: string | undefined, entries: readonly FileEntry[]): string {
  if (!selectedPath) return '';
  const entry = entries.find((candidate) => candidate.path === selectedPath);
  return entry?.isDirectory ? selectedPath : parentDirectory(selectedPath);
}

function dropLabel(
  selectedPath: string | undefined,
  entries: readonly FileEntry[],
  fallback: string,
): string {
  const destination = dropDestination(selectedPath, entries);
  return destination ? destination.slice(destination.lastIndexOf('/') + 1) : fallback;
}
