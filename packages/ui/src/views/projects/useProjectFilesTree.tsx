import {
  type ListFileIssuesResponse,
  type WorkspaceIndexFile,
  isConnectorBookkeepingPath,
} from '@bendyline/gezel';
import { useCallback, useMemo } from 'react';
import { AreaIcon } from '../../components/AreaIcon.js';
import { type FileEntry, type FileTreeAction, defaultIconFor } from '../../components/FileTree.js';
import { SectionIcon } from '../../components/SectionIcon.js';
import {
  isOutsideInInternalPath,
  resolveOutsideInLayout,
  supportsOutsideInMarkdownEditing,
} from '../../components/SquisqIntegration/index.js';
import { documentLabel } from '../../components/document-label.js';
import {
  type FileBrowserCustomList,
  type FileBrowserPaneProps,
  type FileBrowserSource,
  type FileRoot,
  combinedFileSource,
  documentsFileSource,
  projectFileSource,
  resolveRootedPath,
  rootedEntries,
  rootedPath,
  useFileMutations,
} from '../../components/file-browser/index.js';
import { openInFileManagerLabel } from '../../components/file-manager-label.js';
import {
  ARTIFACT_VIEW_MODES,
  type FileViewMode,
  WORKSPACE_VIEW_MODES,
  aggregateIssuesByFile,
  compareFilesByMtimeDesc,
  describeSeverities,
  fileEntryFromPath,
  formatRelativeFileTime,
  sortAggregates,
} from '../../components/file-view-modes.js';
import { formatAbsoluteTime } from '../../relative-time.js';
import { runtimeCapabilities } from '../../runtime-capabilities.js';
import { pathBasename } from '../project-activity-line.js';

/** One of a project's own places: what its file reads, editors and saves address. */
export type FileTab = 'workspace' | 'artifacts';

/** A top folder of the Files tree: one of the project's places, or the shared library. */
export type FilePlace = FileTab | 'documents';

/** The Files tab's one tree holds every place, each a top folder of this name. */
export const FILE_ROOT_NAMES: Record<FilePlace, string> = {
  artifacts: 'Artifacts',
  workspace: 'Workspace',
  documents: 'Shared documents',
};

/** Tracked review issues in a workspace file, or anywhere under a folder. */
export function indexedIssueCountForEntry(
  entry: FileEntry,
  issues: ListFileIssuesResponse | null,
): number {
  if (!issues) return 0;
  if (!entry.isDirectory) {
    return issues.issues.filter((issue) => issue.path === entry.path).length;
  }
  const prefix = `${entry.path.replace(/\/$/, '')}/`;
  return issues.issues.filter((issue) => issue.path.startsWith(prefix)).length;
}

export interface ProjectFilesTreeInput {
  projectId: string | null;
  /** The folder the workspace points at, if any. */
  workingDir?: string | undefined;
  /** Which places the tree shows as top folders. */
  roots: Record<FilePlace, boolean>;
  /** Each place's walked listing, hidden files included when asked for. */
  listings: Record<FilePlace, readonly FileEntry[]>;
  truncated: Record<FilePlace, boolean>;
  showHidden: boolean;
  /** The person's stored view mode; one the tree cannot offer falls back to the tree. */
  viewMode: FileViewMode;
  canWriteWorkspace: boolean;
  /** The workspace's complete index-backed list, for the flat "by modified" view. */
  workspaceIndexFiles: readonly WorkspaceIndexFile[] | null;
  workspaceIssues: ListFileIssuesResponse | null;
  /** What the viewer shows: a project file, or a shared document. */
  open: {
    file: { source: FileTab; path: string; outsideIn?: { editingEnabled: boolean } } | null;
    documentPath: string | null;
  };
  /** A folder in Artifacts a link asked to show, in Artifacts' own paths. */
  artifactsReveal: { path: string; requestId: number } | null;
  onOpenFile: (entry: FileEntry, source: FileTab) => void;
  onOpenDocument: (path: string) => void;
  onCloseFile: () => void;
  /** A file picked from the issue views opens with its review pane. */
  onOpenIssueFile: () => void;
  onAllowMarkdownEditing: (entry: FileEntry, source: FileTab) => void;
  refresh: () => Promise<void>;
}

type TreePaneProps = Pick<
  FileBrowserPaneProps,
  | 'source'
  | 'entries'
  | 'truncated'
  | 'viewMode'
  | 'modes'
  | 'selectedPath'
  | 'onSelect'
  | 'emptyMessage'
  | 'mutations'
  | 'customList'
  | 'canModifyEntry'
  | 'iconFor'
  | 'labelFor'
  | 'newEntryParent'
  | 'trailingForEntry'
  | 'actionsForEntry'
  | 'reveal'
>;

/**
 * The model of a project's Files tree: Artifacts, Workspace and Shared
 * documents as top folders of one tree over one combined source. It decides
 * what shows, how each row reads and what it offers, and where a pick or a
 * change goes; the project view loads the listings and owns the viewer.
 */
export function useProjectFilesTree(input: ProjectFilesTreeInput): {
  /** Everything `FileBrowserPane` needs about the tree itself. */
  paneProps: TreePaneProps;
  /** Each place's own source, for the viewer's media reads. */
  placeSource: (place: FilePlace) => FileBrowserSource;
  /** The project's open review issues, low-confidence ones left out. */
  workspaceIssueCount: number;
} {
  const {
    projectId,
    workingDir,
    roots,
    listings,
    truncated,
    showHidden,
    canWriteWorkspace,
    workspaceIndexFiles,
    workspaceIssues,
    open,
    onOpenFile,
    onOpenDocument,
    onCloseFile,
    onOpenIssueFile,
    onAllowMarkdownEditing,
    refresh,
  } = input;

  // The outside-in sidecar folders (`_squisq`, `*_files`) are hidden for the
  // same reason the walker hides dot-folders — "show hidden files" reveals
  // both, otherwise the artifacts shadow/ folder would open onto nothing.
  // Connector bookkeeping (`_meta.json`, `_flags.json`) is hidden here rather
  // than in the walker because gezels and scripts read the same listing.
  const visible = useMemo(() => {
    const keep = (entries: readonly FileEntry[], artifacts = false) =>
      showHidden
        ? entries
        : entries.filter(
            (entry) =>
              !isOutsideInInternalPath(entry.path) &&
              !(artifacts && isConnectorBookkeepingPath(entry.path)),
          );
    return {
      artifacts: keep(listings.artifacts, true),
      workspace: keep(listings.workspace),
      documents: keep(listings.documents),
    };
  }, [listings, showHidden]);

  // One adapter per place, and the tree over all of them: each place's files
  // under a top folder of its name. Tree paths carry that folder; the viewer,
  // editors and saves work in the place's own paths.
  const artifactsSource = useMemo(
    () => projectFileSource(projectId ?? '', 'artifacts', { canWrite: projectId !== null }),
    [projectId],
  );
  const workspaceSource = useMemo(
    () =>
      projectFileSource(projectId ?? '', 'workspace', {
        canWrite: canWriteWorkspace,
        folder: workingDir ? { name: pathBasename(workingDir), path: workingDir } : undefined,
      }),
    [projectId, canWriteWorkspace, workingDir],
  );
  const documentsSource = useMemo(() => documentsFileSource(), []);
  const placeSource = useCallback(
    (place: FilePlace) =>
      place === 'documents'
        ? documentsSource
        : place === 'workspace'
          ? workspaceSource
          : artifactsSource,
    [documentsSource, workspaceSource, artifactsSource],
  );
  /** The shared library and Artifacts are always the person's to change. */
  const canWritePlace = useCallback(
    (place: FilePlace) => place !== 'workspace' || canWriteWorkspace,
    [canWriteWorkspace],
  );
  const shownPlaces = useMemo(
    () => (['artifacts', 'workspace', 'documents'] as const).filter((place) => roots[place]),
    [roots],
  );
  const fileRoots = useMemo(
    (): FileRoot[] =>
      shownPlaces.map((place) => ({ name: FILE_ROOT_NAMES[place], source: placeSource(place) })),
    [shownPlaces, placeSource],
  );
  const source = useMemo(
    () =>
      combinedFileSource(fileRoots, {
        title: 'Files',
        headingHint:
          'This project’s artifacts, the workspace folder it works in, and the shared documents every project reads.',
      }),
    [fileRoots],
  );
  /** The place a tree path is in, and the path inside it; null for anything else. */
  const placeOf = useCallback(
    (path: string): { source: FilePlace; path: string } | null => {
      const resolved = resolveRootedPath(fileRoots, path);
      return resolved
        ? { source: resolved.root.source.kind as FilePlace, path: resolved.path }
        : null;
    },
    [fileRoots],
  );
  const entries = useMemo(
    () =>
      rootedEntries(
        shownPlaces.map((place) => ({ name: FILE_ROOT_NAMES[place], entries: visible[place] })),
      ),
    [shownPlaces, visible],
  );
  // Every file, hidden ones too: renames and drops check against all of them.
  const allEntries = useMemo(
    () =>
      rootedEntries(
        shownPlaces.map((place) => ({ name: FILE_ROOT_NAMES[place], entries: listings[place] })),
      ),
    [shownPlaces, listings],
  );

  const selectedPath = open.documentPath
    ? rootedPath(FILE_ROOT_NAMES.documents, open.documentPath)
    : open.file
      ? rootedPath(FILE_ROOT_NAMES[open.file.source], open.file.path)
      : undefined;
  const openEntry = useCallback(
    (entry: FileEntry) => {
      const place = placeOf(entry.path);
      if (!place?.path || entry.isDirectory) return;
      if (place.source === 'documents') onOpenDocument(place.path);
      else onOpenFile({ ...entry, path: place.path }, place.source);
    },
    [placeOf, onOpenDocument, onOpenFile],
  );

  const modes = (roots.workspace ? WORKSPACE_VIEW_MODES : ARTIFACT_VIEW_MODES).filter(
    (mode) => runtimeCapabilities().index || !['flat-issues', 'flat-criticality'].includes(mode),
  );
  const viewMode: FileViewMode = modes.includes(input.viewMode) ? input.viewMode : 'tree-alpha';

  // Flat "by modified": the shared browser builds it from the walked entries,
  // except where the workspace has its complete index-backed list (not capped
  // by the walker); then the other places' files join that list here.
  const indexBackedFlatList =
    viewMode === 'flat-modified' &&
    roots.workspace &&
    workspaceIndexFiles !== null &&
    workspaceIndexFiles.length > 0;
  const flatModifiedEntries = useMemo(() => {
    if (!indexBackedFlatList || !workspaceIndexFiles) return [];
    const walked = (place: 'artifacts' | 'documents') =>
      roots[place]
        ? visible[place]
            .filter((entry) => !entry.isDirectory)
            .map((entry) => ({ ...entry, path: rootedPath(FILE_ROOT_NAMES[place], entry.path) }))
        : [];
    const workspace = workspaceIndexFiles
      .filter((file) => showHidden || !isOutsideInInternalPath(file.path))
      .map((file) =>
        fileEntryFromPath(rootedPath(FILE_ROOT_NAMES.workspace, file.path), file.mtimeMs),
      );
    return [...walked('artifacts'), ...workspace, ...walked('documents')].sort(
      compareFilesByMtimeDesc,
    );
  }, [indexBackedFlatList, workspaceIndexFiles, roots, visible, showHidden]);

  // Triage views: aggregate the already-polled live issues by file.
  const issueAggregates = useMemo(
    () => aggregateIssuesByFile(workspaceIssues?.issues ?? []),
    [workspaceIssues],
  );
  const workspaceIssueCount = workspaceIssues
    ? workspaceIssues.counts.total - (workspaceIssues.counts.lowConfidence ?? 0)
    : 0;
  const issueAggByPath = useMemo(
    () => new Map(issueAggregates.map((agg) => [agg.path, agg])),
    [issueAggregates],
  );
  const customList: FileBrowserCustomList | null = useMemo(() => {
    if (viewMode === 'flat-issues' || viewMode === 'flat-criticality') {
      return {
        entries: sortAggregates(
          issueAggregates,
          viewMode === 'flat-issues' ? 'count' : 'score',
        ).map((agg) => fileEntryFromPath(rootedPath(FILE_ROOT_NAMES.workspace, agg.path))),
        emptyMessage: 'No open review issues.',
        onSelect: (entry) => {
          openEntry(entry);
          onOpenIssueFile();
        },
        trailingForEntry: (entry) => {
          const agg = issueAggByPath.get(placeOf(entry.path)?.path ?? '');
          if (!agg) return null;
          return (
            <>
              {viewMode === 'flat-criticality' ? (
                <span className="file-flat-score" title={`Criticality score ${agg.score}`}>
                  {agg.score}
                </span>
              ) : (
                <span
                  className="workspace-tree-issue-count"
                  title={`${agg.total} tracked issue${agg.total === 1 ? '' : 's'} in this file`}
                >
                  {agg.total}
                </span>
              )}
              <span className="file-flat-severities">{describeSeverities(agg.bySeverity)}</span>
            </>
          );
        },
      };
    }
    if (!indexBackedFlatList) return null;
    return {
      entries: flatModifiedEntries,
      emptyMessage: 'No files yet.',
      trailingForEntry: (entry) =>
        entry.mtimeMs !== undefined ? (
          <span className="file-flat-time" title={formatAbsoluteTime(new Date(entry.mtimeMs))}>
            {formatRelativeFileTime(new Date(entry.mtimeMs).toISOString())}
          </span>
        ) : null,
    };
  }, [
    viewMode,
    issueAggregates,
    flatModifiedEntries,
    indexBackedFlatList,
    issueAggByPath,
    openEntry,
    onOpenIssueFile,
    placeOf,
  ]);

  const mutations = useFileMutations({
    source,
    entries: allEntries,
    selectedPath: selectedPath ?? null,
    onSelectPath: useCallback(
      (path: string | null) => {
        if (path) openEntry(fileEntryFromPath(path));
        else onCloseFile();
      },
      [openEntry, onCloseFile],
    ),
    refresh,
  });

  // A place's own top folder is never renamed or deleted, and a read-only
  // workspace offers neither for anything in it.
  const canModifyEntry = useCallback(
    (entry: FileEntry) => {
      const place = placeOf(entry.path);
      return place !== null && place.path !== '' && canWritePlace(place.source);
    },
    [placeOf, canWritePlace],
  );
  const fileManagerLabel = openInFileManagerLabel(window.__GEZEL__?.platform);
  const actionsForEntry = (entry: FileEntry): readonly FileTreeAction[] => {
    const place = placeOf(entry.path);
    if (!place) return [];
    const writable = canWritePlace(place.source);
    if (entry.isDirectory) {
      const reveal = place.path === '' ? placeSource(place.source).reveal : undefined;
      return [
        ...(writable
          ? [
              { label: 'New file…', onSelect: () => mutations.newFile?.(entry.path) },
              { label: 'New folder…', onSelect: () => mutations.newFolder?.(`${entry.path}/`) },
            ]
          : []),
        ...(reveal ? [{ label: fileManagerLabel, onSelect: () => void reveal() }] : []),
      ];
    }
    // A shared document's own editor offers its Markdown editing.
    if (place.source === 'documents') return [];
    const projectPlace = place.source;
    const layout = resolveOutsideInLayout(place.path);
    if (
      !layout ||
      !supportsOutsideInMarkdownEditing(layout.format) ||
      (open.file?.path === place.path &&
        open.file.source === place.source &&
        open.file.outsideIn?.editingEnabled)
    ) {
      return [];
    }
    return [
      {
        label: 'Allow editing via markdown',
        disabled: !writable,
        onSelect: () => onAllowMarkdownEditing({ ...entry, path: place.path }, projectPlace),
      },
    ];
  };

  // New things go into Artifacts unless the project shows only a writable workspace.
  const newEntryParent = roots.artifacts
    ? FILE_ROOT_NAMES.artifacts
    : roots.workspace && canWriteWorkspace
      ? FILE_ROOT_NAMES.workspace
      : undefined;

  return {
    paneProps: {
      source,
      entries,
      truncated: shownPlaces.some((place) => truncated[place]) && !indexBackedFlatList,
      viewMode,
      modes,
      selectedPath,
      onSelect: openEntry,
      emptyMessage: 'No files yet.',
      mutations,
      customList,
      canModifyEntry,
      iconFor: (entry) => {
        const place = entry.isDirectory ? placeOf(entry.path) : null;
        if (place?.path !== '') return defaultIconFor(entry);
        return place.source === 'documents' ? (
          <AreaIcon area="documents" size={15} className="tree-icon" />
        ) : (
          <SectionIcon name={place.source} size={15} className="tree-icon" />
        );
      },
      // The library names its documents without the .md, as Documents does.
      labelFor: (entry) => {
        const place = placeOf(entry.path);
        return place?.source === 'documents' && place.path ? documentLabel(entry.name) : entry.name;
      },
      ...(newEntryParent ? { newEntryParent } : {}),
      trailingForEntry: (entry) => {
        const place = placeOf(entry.path);
        if (place?.source !== 'workspace') return null;
        // The Workspace folder itself carries the project's total.
        const count =
          place.path === ''
            ? workspaceIssueCount
            : indexedIssueCountForEntry({ ...entry, path: place.path }, workspaceIssues);
        return count > 0 ? (
          <span
            className="workspace-tree-issue-count"
            title={`${count} tracked issue${count === 1 ? '' : 's'} ${entry.isDirectory ? 'in this folder' : 'in this file'}`}
            aria-label={`${count} indexing issue${count === 1 ? '' : 's'}`}
          >
            {count}
          </span>
        ) : null;
      },
      actionsForEntry,
      reveal: input.artifactsReveal
        ? {
            path: rootedPath(FILE_ROOT_NAMES.artifacts, input.artifactsReveal.path),
            requestId: input.artifactsReveal.requestId,
          }
        : null,
    },
    placeSource,
    workspaceIssueCount,
  };
}
