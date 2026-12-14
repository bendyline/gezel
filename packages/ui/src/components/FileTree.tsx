import {
  type DragEvent as ReactDragEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ContextMenu, DropdownMenu } from '../primitives/index.js';
import { FileTypeIcon } from './FileTypeIcon.js';
import { sortTreeNodes } from './file-view-modes.js';

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  /** File mtime (ms epoch). Present only when the listing opted into stats. */
  mtimeMs?: number;
}

export interface TreeNode {
  name: string;
  path: string;
  isDirectory: boolean;
  mtimeMs?: number;
  children: TreeNode[];
}

export interface FileTreeAction {
  label: string;
  onSelect: (entry: FileEntry) => void | Promise<void>;
  disabled?: boolean;
}

export interface FileTreeProps {
  entries: FileEntry[];
  selectedPath?: string;
  onSelect: (entry: FileEntry) => void;
  /** Warm an expensive destination after hover/focus/pointer-down. */
  onIntent?: (entry: FileEntry) => void;
  /** Optional per-row rename action, exposed through ⋯ and right-click menus. */
  onRename?: (entry: FileEntry) => void;
  /** Optional per-row delete action, exposed through ⋯ and right-click menus. */
  onDelete?: (entry: FileEntry) => void;
  /**
   * Whether a row offers Rename and Delete; omitted means every row does. A
   * combined tree answers no for its root folders and read-only roots.
   */
  canModify?: (entry: FileEntry) => boolean;
  /** Move a file by dropping it onto a folder row. Folders are never draggable. */
  onMove?: (entry: FileEntry, destination: FileEntry) => void | Promise<void>;
  /** Optional host-defined actions, exposed through both row menus. */
  actionsForEntry?: (entry: FileEntry) => readonly FileTreeAction[];
  /** Optional read-only row status rendered after the label. */
  trailingForEntry?: (entry: FileEntry) => ReactNode;
  /** Depth at which child nodes are initially collapsed. Default 2. */
  defaultExpandedDepth?: number;
  /** Custom icon override. Receives the entry and returns a ReactNode
   *  (e.g. a FontAwesome `<i>` element or an emoji string). */
  iconFor?: (entry: FileEntry) => ReactNode;
  /**
   * Row label override. Defaults to the raw entry name. Hosts that show a
   * single known format (the documents library) pass `documentLabel` to drop
   * the redundant extension; anything file-manager-shaped leaves it alone.
   */
  labelFor?: (entry: FileEntry) => string;
  /**
   * When true, clicking a folder's *label* selects it (`onSelect`) instead
   * of toggling its expansion; the chevron still expands/collapses. Lets a
   * host show a folder-detail surface on selection. Default false — the
   * label toggles expansion (the sidebar/navigation behavior).
   */
  selectableFolders?: boolean;
  /**
   * Ordering applied to the built tree. `'none'` (the default) preserves the
   * server's walk order byte-for-byte — existing hosts rely on it. `'alpha'`
   * sorts folders-first alphabetically; `'modified'` keeps folders
   * alphabetical but orders files newest-first by `mtimeMs` (entries without
   * a stamp sink to the end).
   */
  sortMode?: 'none' | 'alpha' | 'modified';
  /**
   * Keep the top-level rows in the order given and sort only beneath them: a
   * combined tree's top folders are places in a fixed order, not files.
   */
  keepRootOrder?: boolean;
  /**
   * Show one path: open every folder on the way to it (and the folder
   * itself), mark its row, and scroll it into view. A new `requestId` asks
   * again for the same path.
   */
  reveal?: { path: string; requestId: number } | null;
}

/** Convert a flat list of file entries (with slash-separated `path`) into a tree. */
export function buildTree(flat: FileEntry[]): TreeNode[] {
  const roots: TreeNode[] = [];
  const byPath = new Map<string, TreeNode>();
  for (const f of flat) {
    byPath.set(f.path, {
      name: f.name,
      path: f.path,
      isDirectory: f.isDirectory,
      ...(f.mtimeMs !== undefined ? { mtimeMs: f.mtimeMs } : {}),
      children: [],
    });
  }
  for (const f of flat) {
    const node = byPath.get(f.path);
    if (!node) continue;
    const parentPath = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    const parent = parentPath ? byPath.get(parentPath) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export function defaultIconFor(entry: FileEntry): ReactNode {
  // FontAwesome Free icons. The webfont + `.fa-*` utility classes are
  // loaded app-wide via `@bendyline/squisq-editor-react/styles` (which
  // bundles `@fortawesome/fontawesome-free`), so no extra import is needed.
  // `fa-fw` fixed-width keeps file and folder labels aligned. The icons are
  // purely decorative — the glyph is injected via a CSS `::before` pseudo-element,
  // so `aria-hidden` keeps screen readers from announcing it as a stray glyph.
  // A plain `<i>` isn't focusable, so the rule is a false positive here.
  if (entry.isDirectory) {
    return (
      // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative icon, not focusable
      <i className="tree-icon tree-icon-folder fa-regular fa-folder fa-fw" aria-hidden="true" />
    );
  }
  return <FileTypeIcon name={entry.name} className="tree-icon" />;
}

function defaultLabelFor(entry: FileEntry): string {
  return entry.name;
}

export function FileTree({
  entries,
  selectedPath,
  onSelect,
  onIntent,
  onRename,
  onDelete,
  canModify,
  onMove,
  actionsForEntry,
  trailingForEntry,
  defaultExpandedDepth = 2,
  iconFor = defaultIconFor,
  labelFor = defaultLabelFor,
  selectableFolders = false,
  sortMode = 'none',
  keepRootOrder = false,
  reveal = null,
}: FileTreeProps) {
  const [draggedEntry, setDraggedEntry] = useState<FileEntry | null>(null);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const tree = useMemo(() => {
    const built = buildTree(entries);
    if (sortMode === 'none') return built;
    if (!keepRootOrder) return sortTreeNodes(built, sortMode);
    return built.map((node) => ({ ...node, children: sortTreeNodes(node.children, sortMode) }));
  }, [entries, sortMode, keepRootOrder]);
  return (
    <>
      {tree.map((node) => (
        <TreeItem
          key={node.path}
          node={node}
          depth={0}
          selectedPath={selectedPath}
          onSelect={onSelect}
          onIntent={onIntent}
          onRename={onRename}
          onDelete={onDelete}
          canModify={canModify}
          onMove={onMove}
          actionsForEntry={actionsForEntry}
          trailingForEntry={trailingForEntry}
          defaultExpandedDepth={defaultExpandedDepth}
          iconFor={iconFor}
          labelFor={labelFor}
          selectableFolders={selectableFolders}
          reveal={reveal}
          draggedEntry={draggedEntry}
          dropTargetPath={dropTargetPath}
          onDragStart={(entry, event) => {
            setDraggedEntry(entry);
            setDropTargetPath(null);
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-gezel-file-path', entry.path);
            // Chromium requires at least one broadly-supported type before it
            // will start a native drag. The path never leaves this window.
            event.dataTransfer.setData('text/plain', entry.path);
          }}
          onDragEnd={() => {
            setDraggedEntry(null);
            setDropTargetPath(null);
          }}
          onDropTargetChange={setDropTargetPath}
        />
      ))}
    </>
  );
}

interface TreeItemProps {
  node: TreeNode;
  depth: number;
  selectedPath?: string;
  onSelect: (entry: FileEntry) => void;
  onIntent?: (entry: FileEntry) => void;
  onRename?: (entry: FileEntry) => void;
  onDelete?: (entry: FileEntry) => void;
  canModify?: (entry: FileEntry) => boolean;
  onMove?: (entry: FileEntry, destination: FileEntry) => void | Promise<void>;
  actionsForEntry?: (entry: FileEntry) => readonly FileTreeAction[];
  trailingForEntry?: (entry: FileEntry) => ReactNode;
  defaultExpandedDepth: number;
  iconFor: (entry: FileEntry) => ReactNode;
  labelFor: (entry: FileEntry) => string;
  selectableFolders: boolean;
  reveal: { path: string; requestId: number } | null;
  draggedEntry: FileEntry | null;
  dropTargetPath: string | null;
  onDragStart: (entry: FileEntry, event: ReactDragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onDropTargetChange: (path: string | null) => void;
}

function parentPath(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

function TreeItem({
  node,
  depth,
  selectedPath,
  onSelect,
  onIntent,
  onRename,
  onDelete,
  canModify,
  onMove,
  actionsForEntry,
  trailingForEntry,
  defaultExpandedDepth,
  iconFor,
  labelFor,
  selectableFolders,
  reveal,
  draggedEntry,
  dropTargetPath,
  onDragStart,
  onDragEnd,
  onDropTargetChange,
}: TreeItemProps) {
  const [expanded, setExpanded] = useState(depth < defaultExpandedDepth);
  const rowRef = useRef<HTMLDivElement>(null);
  const revealPath = reveal?.path;
  const revealRequest = reveal?.requestId;
  const revealed = revealPath === node.path;
  useEffect(() => {
    if (revealRequest === undefined || !revealPath) return;
    const onTheWay = revealPath === node.path || revealPath.startsWith(`${node.path}/`);
    if (onTheWay && node.isDirectory) setExpanded(true);
    if (revealPath === node.path) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [revealRequest, revealPath, node.path, node.isDirectory]);
  const entry: FileEntry = {
    name: node.name,
    path: node.path,
    isDirectory: node.isDirectory,
    ...(node.mtimeMs !== undefined ? { mtimeMs: node.mtimeMs } : {}),
  };
  const label = labelFor(entry);
  const modifiable = canModify?.(entry) ?? true;
  const renameRow = modifiable ? onRename : undefined;
  const deleteRow = modifiable ? onDelete : undefined;
  const customActions = actionsForEntry?.(entry) ?? [];
  const trailing = trailingForEntry?.(entry);
  const hasActions = Boolean(renameRow || deleteRow || customActions.length > 0);
  const canExpand = node.isDirectory && node.children.length > 0;
  const draggable = Boolean(onMove && modifiable && !entry.isDirectory);
  const canReceiveDrop = Boolean(
    onMove &&
      entry.isDirectory &&
      draggedEntry &&
      draggedEntry.path !== entry.path &&
      parentPath(draggedEntry.path) !== entry.path,
  );
  const isDragging = draggedEntry?.path === entry.path;
  const isDropTarget = canReceiveDrop && dropTargetPath === entry.path;

  const row = (
    <div
      ref={rowRef}
      className={`tree-row${selectedPath === node.path || revealed ? ' tree-row-selected' : ''}${
        draggable ? ' tree-row-draggable' : ''
      }${isDragging ? ' tree-row-dragging' : ''}${isDropTarget ? ' tree-row-drop-target' : ''}`}
      style={{ paddingLeft: `${depth * 12 + 2}px` }}
      draggable={draggable}
      onPointerEnter={() => onIntent?.(entry)}
      onFocus={() => onIntent?.(entry)}
      onPointerDown={() => onIntent?.(entry)}
      onDragStart={(event) => {
        if (!draggable) return;
        onDragStart(entry, event);
      }}
      onDragEnd={onDragEnd}
      onDragEnter={(event) => {
        if (!canReceiveDrop) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        onDropTargetChange(entry.path);
      }}
      onDragOver={(event) => {
        if (!canReceiveDrop) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'move';
        if (dropTargetPath !== entry.path) onDropTargetChange(entry.path);
      }}
      onDragLeave={(event) => {
        if (!isDropTarget) return;
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        onDropTargetChange(null);
      }}
      onDrop={(event) => {
        if (!canReceiveDrop || !draggedEntry || !onMove) return;
        event.preventDefault();
        event.stopPropagation();
        const moving = draggedEntry;
        onDropTargetChange(null);
        setExpanded(true);
        onDragEnd();
        void onMove(moving, entry);
      }}
    >
      {canExpand ? (
        <button
          type="button"
          className="tree-toggle"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
          aria-label={expanded ? `Collapse ${label}` : `Expand ${label}`}
        >
          {/* Rotating chevron matching the sidebar group caret, so folder
              toggles read consistently with the section headers (\u25B8 \u2192 \u2304)
              rather than a filled triangle. */}
          <span className={`tree-toggle-caret${expanded ? ' expanded' : ''}`} aria-hidden="true">
            <svg
              width={14}
              height={14}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              focusable="false"
              aria-hidden="true"
            >
              <polyline points="9 6 15 12 9 18" />
            </svg>
          </span>
        </button>
      ) : (
        <span className="tree-toggle-spacer" />
      )}
      <button
        type="button"
        className="tree-label"
        onClick={() => {
          // Files always select. Folders select only when the host opts
          // in via `selectableFolders`; otherwise the label toggles
          // expansion (the chevron handles expansion in both modes).
          if (!node.isDirectory || selectableFolders) onSelect(entry);
          else setExpanded(!expanded);
        }}
      >
        {iconFor(entry)}
        {label}
      </button>
      {trailing && <span className="tree-row-trailing">{trailing}</span>}
      {hasActions && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              className="tree-actions-trigger"
              aria-label={`Actions for ${label}`}
              title={`Actions for ${label}`}
            >
              <span aria-hidden="true">⋯</span>
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="app-nav-menu tree-actions-menu"
              sideOffset={4}
              align="end"
            >
              {renameRow && (
                <DropdownMenu.Item className="app-nav-menu-item" onSelect={() => renameRow(entry)}>
                  Rename…
                </DropdownMenu.Item>
              )}
              {deleteRow && (
                <DropdownMenu.Item
                  className="app-nav-menu-item danger"
                  onSelect={() => deleteRow(entry)}
                >
                  Delete…
                </DropdownMenu.Item>
              )}
              {customActions.length > 0 && (renameRow || deleteRow) && (
                <DropdownMenu.Separator className="app-nav-menu-separator" />
              )}
              {customActions.map((action) => (
                <DropdownMenu.Item
                  key={action.label}
                  className="app-nav-menu-item"
                  disabled={action.disabled}
                  onSelect={() => void action.onSelect(entry)}
                >
                  {action.label}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </div>
  );

  return (
    <div>
      {hasActions ? (
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>{row}</ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content className="app-nav-menu tree-actions-menu">
              {renameRow && (
                <ContextMenu.Item className="app-nav-menu-item" onSelect={() => renameRow(entry)}>
                  Rename…
                </ContextMenu.Item>
              )}
              {deleteRow && (
                <ContextMenu.Item
                  className="app-nav-menu-item danger"
                  onSelect={() => deleteRow(entry)}
                >
                  Delete…
                </ContextMenu.Item>
              )}
              {customActions.length > 0 && (renameRow || deleteRow) && (
                <ContextMenu.Separator className="app-nav-menu-separator" />
              )}
              {customActions.map((action) => (
                <ContextMenu.Item
                  key={action.label}
                  className="app-nav-menu-item"
                  disabled={action.disabled}
                  onSelect={() => void action.onSelect(entry)}
                >
                  {action.label}
                </ContextMenu.Item>
              ))}
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      ) : (
        row
      )}
      {canExpand && expanded && (
        <div>
          {node.children.map((child) => (
            <TreeItem
              key={child.path}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
              onIntent={onIntent}
              onRename={onRename}
              onDelete={onDelete}
              canModify={canModify}
              onMove={onMove}
              actionsForEntry={actionsForEntry}
              trailingForEntry={trailingForEntry}
              defaultExpandedDepth={defaultExpandedDepth}
              iconFor={iconFor}
              labelFor={labelFor}
              selectableFolders={selectableFolders}
              reveal={reveal}
              draggedEntry={draggedEntry}
              dropTargetPath={dropTargetPath}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDropTargetChange={onDropTargetChange}
            />
          ))}
        </div>
      )}
    </div>
  );
}
