import {
  type ResultReport,
  type SaveResultReportRequest,
  readableResultReports,
  withResultReport,
  withoutResultReport,
} from '@bendyline/gezel';
import { pendingQuestions, sortQuestionsNewestFirst } from '@bendyline/gezel';
import {
  HttpStatusError,
  pickRoleBasedName,
  sessionSummary,
  slugifyEntityName as slugify,
} from '@bendyline/gezel/runtime';
import { migrateLegacyRoster } from './migrate-legacy-roster.js';
export { pickRoleBasedName } from '@bendyline/gezel/runtime';
import { ConfigStore } from '@bendyline/gezel-inference/internal/fs/config-store';
export { ConfigCorruptionError } from '@bendyline/gezel-inference/internal/fs/config-store';
import { randomUUID } from 'node:crypto';
import {
  appendFile,
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  type ChatModelTuning,
  type ChatSession,
  ChatSessionSchema,
  type ChatSessionSummary,
  type Craftbook,
  type CraftbookSummary,
  type GezelCharacter,
  type GezelConfig,
  type GezelDetail,
  type GezelFrontmatter,
  type GezelGender,
  type GezelGrowthState,
  GezelGrowthStateSchema,
  type GezelSummary,
  type GezelTrait,
  type HistoryEvent,
  type ImportProvenance,
  ImportProvenanceSchema,
  type InstalledPackage,
  type InstalledToolset,
  InstalledToolsetSchema,
  type KeptLocalEntry,
  type KeptLocalLedger,
  KeptLocalLedgerSchema,
  KeyedLock,
  type Lookout,
  LookoutSchema,
  type LookoutStateFile,
  LookoutStateFileSchema,
  type MeesterStatusReport,
  MeesterStatusReportSchema,
  type MeesterStatusState,
  MeesterStatusStateSchema,
  NEW_THREAD_TITLE,
  PROJECT_GEZEL_LOCAL_ID,
  type ParticipationState,
  ParticipationStateSchema,
  type PendingGezelMessage,
  PendingHandoffQueueSchema,
  type PendingImports,
  PendingImportsSchema,
  type Project,
  type ProjectActivity,
  ProjectActivitySchema,
  type ProjectCraftbookProvenance,
  type ProjectCustomIcon,
  type ProjectCustomIconFormat,
  ProjectCustomIconFormatSchema,
  type ProjectDetail,
  type ProjectFileEntry,
  type ProjectGitHub,
  type ProjectIconId,
  type ProjectIconImageFormat,
  type ProjectLocalConfig,
  ProjectLocalConfigSchema,
  type ProjectManagedWorkspaceWritePolicy,
  type ProjectNudgeConfig,
  type ProjectReminder,
  ProjectReminderSchema,
  ProjectSchema,
  type ProjectTabVisibility,
  type ProjectTypeOverlay,
  ProjectTypeOverlaySchema,
  type ProviderName,
  type Question,
  type RetrievalPolicy,
  SHARED_PROJECT_FALLBACK_ID,
  SHARED_PROJECT_ID,
  SHARED_PROJECT_MARKER,
  type SessionLink,
  type SessionParent,
  type SessionWireTranscript,
  SessionWireTranscriptSchema,
  type Task,
  type TaskNote,
  TaskNoteSchema,
  type TaskWorkCredit,
  type TerminalMessage,
  type TerminalThread,
  TerminalThreadSchema,
  type TerminalThreadSummary,
  type TerminalTimelineEntry,
  type TimelineMessage,
  type ToolsetConfig,
  type ToolsetsScope,
  compareSemver,
  createLogger,
  decodeProjectGezelId,
  deriveThreadTitleFromMessages,
  encodeProjectGezelId,
  inferGenderForName,
  isLegacyRoleTitle,
  isPackageManifestPath,
  isSafeEntityId,
  isScheduledRunSession,
  isSharedLibraryProject,
  isValidKokoroVoice,
  legacyDensityToGeneralistMode,
  nowIso,
  packageScriptsEdit,
  parseGezelMarkdown,
  pickKokoroVoiceForGender,
  plainRoleProse,
  plainRoleTitle,
  projectManagedWorkspaceWritePolicy,
  resolveFactualWriting,
  resolveSecurityPolicy,
  resolveSharedProjectId,
  seedCharacter,
  serializeGezelMarkdown,
} from '@bendyline/gezel';
import type { TrajectoryEvent } from '@bendyline/gezel';
import { copyFileAtomic, writeFileAtomic } from '@bendyline/gezel-inference/internal/fs/atomic';
import { ensurePrivateUserHome } from '@bendyline/gezel-inference/internal/fs/home-permissions';
import {
  assertNoTemplatePlaceholderPath,
  assertNotAgentCliSettingsDestination,
  assertNotAgentCliSettingsPath,
  assertNotGitControlPath,
  intoWorkspaceRelative,
  realpathNearest,
  resolveInside,
  safeJoin,
} from '@bendyline/gezel-inference/internal/fs/safe-paths';
import type { PageLibraryPins } from '@bendyline/gezel/pages';
import {
  type ExternalFolders,
  activeMachineSharedHome,
  gezelDir,
  gezelGrowthPath,
  gezelLocalDir,
  gezelPaths,
  gezelSessionFile,
  gezelSessionTrajectoryFile,
  gezelSessionWireTranscriptFile,
  gezelSessionsDir,
  gezelStorageScope,
  gezelToolsetsFile,
  gezelToolsetsInstallDir,
  machineSharedGezelDir,
  meesterStatusDir,
  meesterStatusFile,
  meesterStatusStateFile,
  pendingHandoffsFile,
  projectActivityFile,
  projectArtifactsDir,
  projectDir,
  projectDocsDir,
  projectFindingLifecycleFile,
  projectHistoryFile,
  projectIconArtFile,
  projectInternalGithubDir,
  projectKeptLocalFile,
  projectLocalConfigFile,
  projectLocalGezelDir,
  projectLocalGezelsRoot,
  projectLocalImportsFile,
  projectLocalPendingImportsFile,
  projectLocalRoot,
  projectLookoutStateFile,
  projectLookoutsFile,
  projectMetaFile,
  projectPageLibrariesFile,
  projectPrivateDir,
  projectQuestionsFile,
  projectReminderFile,
  projectStorageDir,
  projectStorageScope,
  projectTaskNotesFile,
  projectTerminalFile,
  projectTerminalsDir,
  projectToolsetsFile,
  projectToolsetsInstallDir,
  projectTypeOverlayFile,
  sharedToolsetsFile,
  sharedToolsetsInstallDir,
  systemInstalledToolsetsFile,
  systemToolsetsFile,
  systemToolsetsInstallDir,
  toolsetConfigFile,
  userGezelDir,
  userProjectDir,
} from '@bendyline/gezel/paths';
import { applyPatch, parsePatch } from 'diff';
import { createGitIgnoreResolver } from '../git/ignore.js';
import { inspectGitWorkdir } from '../git/inspect.js';
import { parseGitHubUrl, sameGitHubRepo } from '../github/url.js';
import { sanitizeSvg } from '../icon/sanitize.js';
import type { MemoryKind, MemoryScope, MemorySource } from '../memory/daily-markdown.js';
import { PoppetjeManager } from '../poppetje/manager.js';
import {
  type DiskProbeBudget,
  type FileInventoryIndex,
  artifactPathsOf,
  buildFileInventoryIndex,
  createWorkspaceFileProbe,
  hasQualifiedReferenceMismatch,
  matchReferencedFilesWithIndex,
  mergeReferencedFiles,
  referencedFilesFromArtifactPaths,
  unresolvedQualifiedPaths,
} from '../references/file-references.js';
import { matchReferencedTasksInContent } from '../references/task-references.js';
import {
  type WorkspaceEditResult,
  buildWorkspaceEditResult,
  computeInsertAtMarker,
  computeReplaceInFile,
  computeReplaceLines,
  readFileForEditOrThrow,
} from '../workspace/edit.js';
import {
  PackageScriptEditDeniedError,
  WorkspaceEditError,
  WorkspacePathExistsError,
  WorkspaceWriteDeniedError,
} from '../workspace/errors.js';
import { type JournalContext, appendJournalEntry } from '../workspace/journal.js';
import { bootstrapWorkspace } from '../workspace/template.js';
import {
  BoekwachterIssueStore,
  type BoekwachterReviewObservation,
  type ProjectBoekwachterIssueRecord,
} from './boekwachter-issue-store.js';
import { CraftbookStore, type CreateCraftbookOptions } from './craftbook-store.js';
import { defaultAboutMarkdown, defaultAgentMarkdown, stringSeed } from './default-gezel-docs.js';
import {
  DEFAULT_PROJECT_ABOUT_MD,
  DEFAULT_PROJECT_MISSION_MD,
  SHARED_LIBRARY_STARTER_DOC,
  SHARED_LIBRARY_STARTER_MD,
  SHARED_PROJECT_ABOUT_MD,
  SHARED_PROJECT_MISSION_MD,
} from './default-project-docs.js';
import { DocumentsStore } from './documents-store.js';
import { FileSnapshotCache } from './file-snapshot-cache.js';
import {
  assertNoSharedGezelAuthority,
  assertNoSharedProjectAuthority,
  withoutSharedGezelAuthority,
  withoutSharedProjectAuthority,
} from './machine-shared-trust.js';
import { extForMimeType, mimeTypeForFilename, safeBasename } from './media-types.js';
import { MemoryStore } from './memory-store.js';
import { isMissingError } from './missing-error.js';
import {
  type ArtifactWriteOptions,
  type ProjectArtifactGrepResult,
  type ProjectArtifactResolveResult,
  type ProjectArtifactSliceResult,
  ProjectArtifactsStore,
} from './project-artifacts-store.js';
import {
  inspectProjectJson,
  parseProjectHistory,
  rebuildProjectFromHistory,
} from './project-meta-recovery.js';
import { isViewStateOnlyPatch } from './project-view-state.js';
import { StartupHomeCache } from './startup-home.js';
import {
  type StoredRows,
  isPresent,
  readFileIfPresent,
  readJsonToUpdate,
  setAsideDamagedFile,
  splitStoredRows,
} from './state-file.js';
import { type ReadTaskOptions, TaskFilesStore } from './task-files-store.js';
import { TaskSessionIndex } from './task-session-index.js';
import type { LiveTaskStatus, ProjectTaskSummary } from './task-status-index.js';
import {
  type WalkDirResult,
  findHtmlPages,
  listDirEntries,
  safeReadBinaryFile,
  safeReadTextFile,
  safeResolveRead,
  walkDirDetailed,
} from './tree.js';

const log = createLogger('store');

/** The person's saved result reports, in the home's root. */
const RESULT_REPORTS_FILE = 'result-report-drafts.json';

/**
 * Stats one timeline page may spend linking workspace files its stored
 * replies name but the indexer had not listed yet. Each is one `stat`.
 */
const TIMELINE_DISK_PROBE_BUDGET = 48;

export type ProjectFindingStatus = 'open' | 'in_progress' | 'resolved';
export interface ProjectFindingLifecycleEntry {
  status: ProjectFindingStatus;
  taskRef?: string;
  resolvedAt?: string;
}
export type ProjectFindingLifecycle = Record<string, ProjectFindingLifecycleEntry>;

interface ProjectFindingLifecycleFile {
  version: 1;
  findings: Record<string, unknown>;
}

interface StoredFindingLifecycle {
  findings: ProjectFindingLifecycle;
  /** Rows this version cannot read; every save writes them back as they were. */
  unread: Record<string, unknown>;
}

export {
  type BoekwachterReviewObservation,
  type ProjectBoekwachterIssueRecord,
  boekwachterIssueFingerprint,
} from './boekwachter-issue-store.js';

export interface StoreOptions {
  home: string;
  /** Product-shipped runtimes, overlaid on system toolsets without persisting paths. */
  bundledToolsets?: readonly InstalledToolset[];
  /**
   * Whether `home` is private to one OS user. On Unix these homes are created
   * and repaired as 0700 so ordinary 0644 state files remain unreachable to
   * other local accounts. System/machine homes must opt out because their
   * installer-managed runtime discovery is intentionally shared.
   *
   * Defaults to true. Production system-scope stores opt out explicitly.
   */
  privateUserHome?: boolean;
  /**
   * Optional history recorder. When set, the Store emits audit events after
   * successful writes (create/rename/update/delete for gezels + projects +
   * documents + icons). Kept optional so unit tests that don't care about
   * history can construct a bare Store.
   */
  history?: import('../history/manager.js').HistoryManager;
  /**
   * Test seam: shorten the document-edit audit's quiet window so a test can
   * observe a sitting close without waiting minutes.
   */
  auditQuietWindowMs?: number;
  /**
   * Per-scope external roots, captured at boot from
   * `config.json#externalFolders`. When set, the Store routes reads/
   * writes for the externalized scopes (documents, gezels, projects)
   * to the configured paths. Subdirectories that stay local even when
   * their parent scope is externalized (gezel `toolsets/`, project
   * `workspace/`, `gh/`, `scripts/`, history.jsonl, etc.) use the
   * `*LocalDir` helpers that ignore this field. Live mutation isn't
   * supported — changing externalization requires a service restart
   * (the move worker enforces this).
   */
  external?: ExternalFolders;
  /**
   * The daemon role this Store serves. `machine-engine` owns native engines,
   * model downloads and resource queues — never gezels, projects or documents.
   *
   * Load-bearing, not decorative. `ensureLayout` used to create the product
   * scopes for every role, so a machine broker booting against
   * `C:\ProgramData\Gezel` (or `/var/lib/gezel`) recreated `gezels/` and
   * `projects/` beside the `shared/` tree those very directories had just been
   * drained into — and `adoptMachineSharedGezelPrivateState` then filled them
   * with per-entity stubs. The installer's `migrate-legacy-shared` step found
   * legacy and shared both populated and divergent on the next upgrade,
   * refused (correctly — it verifies before deleting), and the whole
   * machine-service registration was abandoned. v1.26219.45 could not be
   * installed over any machine whose broker had ever run.
   *
   * Defaults to the full-product layout so every existing caller and test
   * keeps its current behaviour.
   */
  serviceRole?: import('@bendyline/gezel').ServiceRole;
}

export interface SessionChangeEvent {
  type: 'write' | 'delete';
  gezelId: string;
  sessionId: string;
}

export interface DocumentChangeEvent {
  /** `mkdir` carries no content — listeners that index files skip it. */
  type: 'write' | 'delete' | 'mkdir';
  path: string;
}

export interface GezelChangeEvent {
  type: 'create';
  gezelId: string;
  name: string;
}

/** Thrown by {@link Store.deleteProject} for refusable cases. */
export class ProjectDeleteError extends Error {
  constructor(
    message: string,
    readonly reason: 'default_project' | 'shared_project' | 'machine_shared' | 'not_found',
  ) {
    super(message);
    this.name = 'ProjectDeleteError';
  }
}

export class Store {
  private readonly config: ConfigStore;
  /** Each save or delete rewrites the whole file, so they run one at a time. */
  private resultReportWrites: Promise<unknown> = Promise.resolve();

  /**
   * The person's saved result reports. A file that is not JSON is set aside
   * with its bytes intact, so it cannot block every later save and delete.
   */
  async listResultReports(): Promise<ResultReport[]> {
    const file = join(this.home, RESULT_REPORTS_FILE);
    let data: string;
    try {
      data = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    try {
      return readableResultReports(JSON.parse(data));
    } catch (error) {
      log.warn(
        '[store] saved result reports are not valid JSON; setting the file aside:',
        error instanceof Error ? error.message : error,
      );
      await rename(file, `${file}.corrupt-${Date.now()}`).catch(() => {});
      return [];
    }
  }
  saveResultReport(request: SaveResultReportRequest): Promise<ResultReport> {
    return this.writeResultReports(async () => {
      const { reports, saved } = withResultReport(
        await this.listResultReports(),
        request,
        nowIso(),
      );
      await writeFileAtomic(join(this.home, RESULT_REPORTS_FILE), JSON.stringify(reports));
      return saved;
    });
  }
  deleteResultReport(id: string): Promise<void> {
    return this.writeResultReports(async () => {
      const reports = await this.listResultReports();
      const next = withoutResultReport(reports, id);
      if (next.length !== reports.length)
        await writeFileAtomic(join(this.home, RESULT_REPORTS_FILE), JSON.stringify(next));
    });
  }
  private writeResultReports<T>(write: () => Promise<T>): Promise<T> {
    const next = this.resultReportWrites.then(write, write);
    this.resultReportWrites = next.catch(() => {});
    return next;
  }

  readConfig(): Promise<GezelConfig> {
    return this.config.readConfig();
  }
  writeConfig(config: Partial<Record<keyof GezelConfig, unknown>>): Promise<GezelConfig> {
    return this.config.writeConfig(config).then(async (saved) => {
      // Everything `StartupHomeCache.refresh` reads from the config.
      const shown = [
        'meesterGezelId',
        'themePref',
        'sidebarSide',
        'showPoppetjes',
        'roleBasedNameOnlyMode',
      ];
      if (shown.some((key) => key in config)) {
        await this.refreshStartupHome().catch(() => {});
      }
      return saved;
    });
  }

  private readonly startupHome: StartupHomeCache;

  async refreshStartupHome(): Promise<void> {
    if (this.engineOnly) return;
    await this.startupHome.refresh(this);
  }

  async cacheStartupNightReview(
    review: import('@bendyline/gezel').NightShiftReviewResponse,
  ): Promise<void> {
    if (this.engineOnly) return;
    await this.startupHome.cacheNightReview(this, review);
  }

  private readonly home: string;
  private readonly history?: import('../history/manager.js').HistoryManager;
  private readonly external?: ExternalFolders;
  /** True for a `machine-engine` broker: engines and models, no product state. */
  private readonly engineOnly: boolean;
  /** Whether the Store owns a home private to the current OS account. */
  private readonly privateUserHome: boolean;
  private readonly poppetjes: PoppetjeManager;
  private readonly documents: DocumentsStore;
  private readonly artifacts: ProjectArtifactsStore;
  private readonly memories: MemoryStore;
  private readonly taskFiles: TaskFilesStore;
  private readonly craftbooks: CraftbookStore;
  private projectCreationTail: Promise<void> = Promise.resolve();
  private readonly findingLifecycleLocks = new KeyedLock();
  private readonly participationLocks = new KeyedLock();
  private readonly questionWriteLocks = new KeyedLock();
  private readonly workspaceTextWriteLocks = new KeyedLock();
  /** The BW issue registry (`boekwachter-issues.json`) and its verdict log. */
  readonly boekwachterIssues: BoekwachterIssueStore;
  /**
   * Summary of every session file the listings have read, trusted only while
   * the file's mtime, size and inode are unchanged. `listSessions`, the
   * poisoned-project poll and every project timeline walk ALL session files in
   * the home, and each walk used to parse and schema-check every transcript:
   * ~110 ms per call for 300 sessions (9 MB), four calls per project-chat
   * mount. The identity check means an edit from outside gezel is still seen.
   */
  private readonly sessionScanCache = new Map<
    string,
    { mtimeMs: number; ctimeMs: number; size: number; ino: number; summary: ChatSessionSummary }
  >();
  private readonly timelineSessionCache = new FileSnapshotCache<ChatSession>();
  /** Task ref → bound sessions, so a task's sessions never need a full listing. */
  private readonly taskSessions = new TaskSessionIndex();
  private readonly questionsCache = new Map<string, { identity: string; questions: Question[] }>();

  /**
   * Notified after every session persist/delete — the single choke point all
   * ChatManager write paths funnel through, so a subscriber sees every
   * transcript mutation. Synchronous + best-effort: listeners must be
   * enqueue-only and never throw work back into the write path.
   */
  private readonly sessionListeners = new Set<(ev: SessionChangeEvent) => void>();

  /** Notified on every document write/delete, including overwrites. Same
   *  enqueue-only contract as session listeners. */
  private readonly documentListeners = new Set<(ev: DocumentChangeEvent) => void>();

  /** Notified after a shared gezel has been fully created and is listable.
   *  Project-local gezels use a separate Store path and intentionally do not
   *  enter this stream. */
  private readonly gezelListeners = new Set<(ev: GezelChangeEvent) => void>();

  private readonly bundledToolsets: readonly InstalledToolset[];

  constructor(opts: StoreOptions) {
    this.bundledToolsets =
      opts.serviceRole === 'machine-engine' ? [] : (opts.bundledToolsets ?? []);
    this.config = new ConfigStore(opts.home);
    this.home = opts.home;
    this.startupHome = new StartupHomeCache(opts.home);
    this.history = opts.history;
    this.external = opts.external;
    this.engineOnly = opts.serviceRole === 'machine-engine';
    this.privateUserHome = opts.privateUserHome ?? true;
    this.poppetjes = new PoppetjeManager({
      home: this.home,
      external: this.external,
      history: this.history,
    });
    this.documents = new DocumentsStore({
      home: this.home,
      external: this.external,
      history: this.history,
      ...(opts.auditQuietWindowMs !== undefined
        ? { auditQuietWindowMs: opts.auditQuietWindowMs }
        : {}),
      onChange: (ev) => {
        for (const listener of this.documentListeners) {
          try {
            listener(ev);
          } catch (err) {
            log.warn('[store] document listener failed:', err instanceof Error ? err.message : err);
          }
        }
      },
    });
    this.artifacts = new ProjectArtifactsStore({
      home: this.home,
      external: this.external,
      touchProject: (id) => this.touchProject(id),
    });
    this.memories = new MemoryStore({ home: this.home, external: this.external });
    this.boekwachterIssues = new BoekwachterIssueStore(this.home);
    this.taskFiles = new TaskFilesStore({ home: this.home, external: this.external });
    this.craftbooks = new CraftbookStore({
      home: this.home,
      projectWorkspaceDir: (id) => this.projectWorkspaceDir(id),
      assertWorkspaceWritable: (id, opts) => this.assertWorkspaceWritable(id, opts),
    });
  }

  /** Snapshot of the external-folder config this Store was constructed
   *  with. Useful for the move worker, which needs to compute source
   *  paths against the *current* external config (possibly different
   *  from the destination it's moving to). */
  get externalFolders(): ExternalFolders | undefined {
    return this.external;
  }

  /** Absolute path of the gezel home directory that owns this store. */
  get homePath(): string {
    return this.home;
  }

  /** Directory holding the daemon + engine logs (`<home>/logs`). */
  get logsDirPath(): string {
    return gezelPaths(this.home).logs;
  }

  /** Absolute path of a session's on-disk transcript JSON — the full
   *  turn-by-turn record surfaced in the debug bundle for deep digs. */
  sessionRecordPath(gezelId: string, sessionId: string): string {
    return gezelSessionFile(this.home, gezelId, sessionId, this.external);
  }

  /** Expose the history recorder for callers that want to emit events directly. */
  get historyManager(): import('../history/manager.js').HistoryManager | undefined {
    return this.history;
  }

  /**
   * Serialize project publication inside the single daemon. Directory rename
   * can replace an empty target on POSIX, so collision checks alone do not
   * protect a typed-project commit racing ordinary `createProject` between
   * mkdir and its first file write.
   */
  async acquireProjectCreationLock(): Promise<() => void> {
    const previous = this.projectCreationTail.catch(() => undefined);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.projectCreationTail = previous.then(() => gate);
    await previous;
    return release;
  }

  /** Subscribe to session persist/delete events. Returns an unsubscribe fn. */
  onSessionChange(listener: (ev: SessionChangeEvent) => void): () => void {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }

  /** Subscribe to document write/delete events. Returns an unsubscribe fn. */
  onDocumentChange(listener: (ev: DocumentChangeEvent) => void): () => void {
    this.documentListeners.add(listener);
    return () => this.documentListeners.delete(listener);
  }

  /** Subscribe to shared-roster changes. Returns an unsubscribe fn. */
  onGezelChange(listener: (ev: GezelChangeEvent) => void): () => void {
    this.gezelListeners.add(listener);
    return () => this.gezelListeners.delete(listener);
  }

  private notifyGezelChange(ev: GezelChangeEvent): void {
    for (const listener of this.gezelListeners) {
      try {
        listener(ev);
      } catch (err) {
        log.warn('[store] gezel listener failed:', err instanceof Error ? err.message : err);
      }
    }
  }

  private notifySessionChange(ev: SessionChangeEvent): void {
    for (const listener of this.sessionListeners) {
      try {
        listener(ev);
      } catch (err) {
        log.warn('[store] session listener failed:', err instanceof Error ? err.message : err);
      }
    }
  }

  /**
   * Expose the poppetje manager so HTTP routes and other modules can
   * read/persist the per-gezel character data without going through a
   * dedicated wrapper method on Store. Owns its own carve-out under
   * `~/.gezel/gezels/{id}/poppetje.json`.
   */
  get poppetjeManager(): PoppetjeManager {
    return this.poppetjes;
  }

  async ensureLayout(): Promise<void> {
    const local = gezelPaths(this.home);
    const p = gezelPaths(this.home, this.external);

    // Defends standalone Store consumers as well as the main service boot.
    // Only the local root is constrained: explicitly configured external
    // folders remain under the user's own permission policy.
    if (this.privateUserHome) await ensurePrivateUserHome(local.root);

    // A machine-engine broker gets the operational directories it genuinely
    // owns and nothing else. Creating the product scopes here is what produced
    // the divergent second copy that blocked every subsequent upgrade — see
    // StoreOptions.serviceRole. The adopters and backfills below are all
    // product-state operations and would have nothing legitimate to act on.
    if (this.engineOnly) {
      await Promise.all([
        mkdir(local.runtime.dir, { recursive: true }),
        mkdir(local.logs, { recursive: true }),
      ]);
      return;
    }
    await migrateLegacyRoster(local.root, local.gezels);
    // Read before the mkdirs below, which make every home look started.
    const [existingGezels, existingProjects] = await Promise.all([
      safeReaddir(p.gezels),
      safeReaddir(p.projects),
    ]);
    const emptyHome = existingGezels.length === 0 && existingProjects.length === 0;
    await Promise.all([
      mkdir(local.runtime.dir, { recursive: true }),
      mkdir(local.gezels, { recursive: true }),
      mkdir(local.projects, { recursive: true }),
      mkdir(local.logs, { recursive: true }),
      // Externalized roots: when external is unset these resolve to the
      // same local paths above (idempotent mkdir). When set, this is the
      // first time the external location gets initialized.
      mkdir(p.gezels, { recursive: true }),
      mkdir(p.projects, { recursive: true }),
      mkdir(p.documents, { recursive: true }),
    ]);
    if (emptyHome) await this.stampFirstUse();
    await this.adoptMachineSharedGezelPrivateState();
    await this.ensureMachineSharedProjectPrivateState();
    await this.migrateLegacyRoleTitles();
    await this.backfillRoleBasedNames();
    await this.backfillVoices();
    await this.backfillCharacters();
    await this.migrateLegacyTemperatureField();
    await this.migrateLegacyExecutionDensity();
    await this.migrateLegacyGhCheckouts();
    await this.cleanStaleWorkspaceBootstraps();
  }

  /**
   * A pre-split machine daemon stored identity and personal runtime state in
   * the same gezel directory. The installer preserves those bytes under the
   * shared root; the first user-daemon boot copies the legacy transcripts,
   * memories, and growth state into that account's private sidecar. From then
   * on, new activity is private while the shared root owns only identity.
   *
   * Local files win on collision so a retry can never replace newer work.
   * The memory vector index is derived and intentionally rebuilt per user.
   */
  private async adoptMachineSharedGezelPrivateState(): Promise<void> {
    const shared = activeMachineSharedHome();
    if (!shared) return;
    const ids = await safeReaddir(join(shared, 'gezels'));
    let adopted = 0;
    for (const id of ids) {
      const sharedDir = machineSharedGezelDir(id);
      if (!sharedDir || !(await pathExists(join(sharedDir, 'gezel.md')))) continue;
      const localDir = gezelLocalDir(this.home, id);
      // A real private definition shadows the shared entity and owns its own
      // runtime state; do not import unrelated machine history into it.
      if (await pathExists(join(userGezelDir(this.home, id, this.external), 'gezel.md'))) continue;
      const marker = join(localDir, '.machine-shared-import-v1.json');
      if (await pathExists(marker)) continue;
      await mkdir(localDir, { recursive: true });

      const sharedSessions = join(sharedDir, 'sessions');
      if (await pathExists(sharedSessions)) {
        await cp(sharedSessions, join(localDir, 'sessions'), {
          recursive: true,
          force: false,
          errorOnExist: false,
          preserveTimestamps: true,
        });
      }

      const sharedMemories = join(sharedDir, 'memories');
      const sharedMemoryIndex = join(sharedMemories, 'index');
      if (await pathExists(sharedMemories)) {
        await cp(sharedMemories, join(localDir, 'memories'), {
          recursive: true,
          force: false,
          errorOnExist: false,
          preserveTimestamps: true,
          filter: (source) =>
            source !== sharedMemoryIndex && !source.startsWith(`${sharedMemoryIndex}${sep}`),
        });
      }

      const sharedGrowth = join(sharedDir, 'growth.json');
      const localGrowth = join(localDir, 'growth.json');
      if ((await pathExists(sharedGrowth)) && !(await pathExists(localGrowth))) {
        await copyFile(sharedGrowth, localGrowth);
      }
      await writeFileAtomic(
        marker,
        `${JSON.stringify({ version: 1, sharedGezelId: id, importedAt: nowIso() }, null, 2)}\n`,
        { durable: true },
      );
      adopted++;
    }
    if (adopted > 0) {
      log.info(`[store] adopted private runtime state for ${adopted} machine-shared gezel(s)`);
    }
  }

  /**
   * Materialize an account-private sidecar for every mounted machine-shared
   * project. The sidecar intentionally has no `project.json`, so the shared
   * project remains the canonical definition while runtime state can be
   * written without crossing account boundaries.
   *
   * Existing runtime-looking files in the shared root are deliberately not
   * imported: another account could have modified executable selections,
   * approvals, or pending questions before this release.
   */
  private async ensureMachineSharedProjectPrivateState(): Promise<void> {
    const shared = activeMachineSharedHome();
    if (!shared) return;
    const ids = await safeReaddir(join(shared, 'projects'));
    for (const id of ids) {
      if (!(await pathExists(join(shared, 'projects', id, 'project.json')))) continue;
      const local = userProjectDir(this.home, id);
      // A real private project shadows the shared id and needs no sidecar work.
      if (await pathExists(join(local, 'project.json'))) continue;
      await mkdir(local, { recursive: true });
      const packageFile = join(local, 'package.json');
      if (!(await pathExists(packageFile))) {
        await writeFileAtomic(
          packageFile,
          `${JSON.stringify({ name: `gezel-project-${id}`, private: true, version: '0.0.0' }, null, 2)}\n`,
        );
      }
    }
  }

  /**
   * Phase 2 one-shot migration: projects with a legacy `gh/` checkout
   * get their clone moved INTO the workspace dir, so the post-Phase-2
   * principle holds (workspace === root of git repo). Without this
   * migration, projects created before Phase 2 stay split-brained —
   * their reads / writes go to the workspace (after the Phase 1
   * resolver fix) while their actual repo content sits in `gh/` and
   * is invisible to the model.
   *
   * Skipped when:
   *   - project has no github link, or no `gh/` directory present.
   *   - `workspace/` has user-authored content (anything beyond the
   *     three bootstrap files). Preserving user work always wins over
   *     a clean migration — the project keeps its split state and the
   *     user can resolve manually.
   *
   * On a clean migration: bootstrap files in `workspace/` are removed,
   * the (now empty) workspace dir is rmdir'd, and `gh/` is renamed to
   * `workspace/`. The project's `github.checkoutDir` is updated to the
   * new workspace path.
   */
  private async migrateLegacyGhCheckouts(): Promise<void> {
    let projects: Project[];
    try {
      projects = await this.listProjects();
    } catch {
      return;
    }
    const BOOTSTRAP_FILES = new Set(['package.json', 'tsconfig.json', '.gitignore']);
    let migrated = 0;
    let skippedWithUserContent = 0;
    for (const p of projects) {
      if (!p.github?.checkoutDir) continue;
      if (p.workingDir) continue;
      const legacyGh = projectInternalGithubDir(this.home, p.id);
      if (p.github.checkoutDir !== legacyGh) continue;
      // Verify the legacy gh/ actually exists as a directory.
      try {
        const s = await stat(legacyGh);
        if (!s.isDirectory()) continue;
      } catch {
        continue;
      }
      const workspaceDir = join(projectStorageDir(this.home, p.id), 'workspace');
      // Check workspace state — must be empty OR only bootstrap files.
      let safeToMigrate = true;
      try {
        const entries = await readdir(workspaceDir);
        for (const name of entries) {
          if (!BOOTSTRAP_FILES.has(name)) {
            safeToMigrate = false;
            break;
          }
        }
      } catch {
        // workspace doesn't exist — fine, we'll create it via rename
      }
      if (!safeToMigrate) {
        skippedWithUserContent++;
        log.warn(
          `[store] skipping legacy gh/ migration for project ${p.id}: workspace has user content`,
        );
        continue;
      }
      try {
        // Clear workspace (delete bootstrap files + the dir itself) so
        // rename can land cleanly. rm with recursive+force tolerates
        // missing dir.
        await rm(workspaceDir, { recursive: true, force: true });
        // Atomic move of gh/ → workspace/. Same parent dir, same
        // filesystem, so rename is atomic.
        await rename(legacyGh, workspaceDir);
        // Update metadata so projectWorkspaceDir + the github tab use
        // the new path.
        await this.updateProjectGitHub(p.id, {
          url: p.github.url,
          ...(p.github.branch ? { branch: p.github.branch } : {}),
          checkoutDir: workspaceDir,
        });
        migrated++;
      } catch (err) {
        log.warn(
          `[store] failed to migrate legacy gh/ for project ${p.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (migrated > 0 || skippedWithUserContent > 0) {
      log.info(
        `[store] legacy gh/ migration: ${migrated} project(s) migrated, ${skippedWithUserContent} skipped (user content in workspace)`,
      );
    }
  }

  /**
   * One-time cleanup for projects that were created from a GitHub URL
   * before the workspace-tab unification: their internal `workspace/`
   * dir got seeded with the three bootstrap files (package.json,
   * tsconfig.json, .gitignore), but the Workspace tab now points at
   * the github checkout instead — leaving the bootstrap files dangling
   * on disk and confusing anyone who `ls`'s the project dir.
   *
   * Only deletes the workspace dir when:
   *   - the project is github-linked AND has a checkoutDir
   *   - workspace/ contains nothing except those three bootstrap files
   * Anything else (real user files, non-github projects) is untouched.
   *
   * Note: as of Phase 2, fresh github-linked projects no longer create
   * the parallel `gh/` checkout — they clone directly into the
   * workspace. This cleanup remains for projects whose `gh/` got
   * migrated by `migrateLegacyGhCheckouts` (whose state should be
   * cleaned already) and for any never-cloned legacy projects whose
   * `workspace/` was bootstrapped but gh/ never landed.
   */
  private async cleanStaleWorkspaceBootstraps(): Promise<void> {
    let projects: Project[];
    try {
      projects = await this.listProjects();
    } catch {
      return;
    }
    const BOOTSTRAP_FILES = new Set(['package.json', 'tsconfig.json', '.gitignore']);
    let cleaned = 0;
    for (const p of projects) {
      if (!p.github?.checkoutDir) continue;
      // If workingDir is set, projectWorkspaceDir resolves to it, not
      // to the internal workspace/ — leave that untouched either way.
      if (p.workingDir) continue;
      const workspaceDir = join(projectStorageDir(this.home, p.id), 'workspace');
      try {
        const entries = await readdir(workspaceDir);
        if (entries.length === 0) continue;
        const allBootstrap = entries.every((name) => BOOTSTRAP_FILES.has(name));
        if (!allBootstrap) continue;
        await rm(workspaceDir, { recursive: true, force: true });
        cleaned++;
      } catch {
        /* dir doesn't exist or unreadable — nothing to clean */
      }
    }
    if (cleaned > 0) {
      log.info(`[store] cleaned ${cleaned} stale workspace bootstrap dir(s)`);
    }
  }

  /**
   * Rewrite each Dutch role title ("Boekwachter") to its plain-English one
   * ("Librarian") once, re-deriving `roleBasedName` from it, and the same
   * title where the gezel's about.md names itself ("You are the **Klerk**").
   * Only exact titles move — "Senior Voorman" is the person's own words.
   * Every role predicate reads the two titles as one role, so no tool kit
   * changes.
   */
  private async migrateLegacyRoleTitles(): Promise<void> {
    let all: GezelSummary[];
    try {
      all = await this.listGezels();
    } catch {
      return;
    }
    // Only a role still written in Dutch. `legacyRoleKey` also matches the
    // English titles, which re-ran the about.md rewrite on every boot and
    // reverted a Dutch title the person had put back (1.26299.99 audit).
    const renamed = all.filter((g) => isLegacyRoleTitle(g.role));
    if (renamed.length === 0) return;
    const taken = new Set<string>(all.map((g) => g.roleBasedName).filter((s): s is string => !!s));
    let migrated = 0;
    for (const g of [...renamed].sort((a, b) => a.id.localeCompare(b.id))) {
      const detail = await this.tryGetGezel(g.id);
      if (!detail?.role || !isLegacyRoleTitle(detail.role)) continue;
      const dir = gezelDir(this.home, g.id, this.external);
      try {
        // about.md first: once gezel.md carries the English title, this
        // gezel is never selected again.
        const about = plainRoleProse(detail.about, detail.role);
        if (!detail.parsed.frontmatter.fixedFunction && about !== detail.about) {
          await writeFileAtomic(join(dir, 'about.md'), about);
        }
        const role = plainRoleTitle(detail.role);
        if (detail.roleBasedName) taken.delete(detail.roleBasedName);
        const roleBasedName = pickRoleBasedName(role, taken);
        taken.add(roleBasedName);
        const updated = {
          ...detail.parsed,
          frontmatter: { ...detail.parsed.frontmatter, role, roleBasedName },
        };
        await writeFileAtomic(join(dir, 'gezel.md'), serializeGezelMarkdown(updated));
        migrated++;
      } catch {
        /* best-effort — the next boot retries */
      }
    }
    if (migrated > 0) log.info(`[store] migrated legacy role titles on ${migrated} gezels`);
  }

  /**
   * Idempotent one-pass migration: every gezel.md gets a `roleBasedName`
   * if it doesn't have one. Deterministic order (by id) so re-running
   * after a partial run produces the same assignments.
   */
  private async backfillRoleBasedNames(): Promise<void> {
    let all: GezelSummary[];
    try {
      all = await this.listGezels();
    } catch {
      return;
    }
    const needsBackfill = all.filter((g) => !g.roleBasedName);
    if (needsBackfill.length === 0) return;
    const taken = new Set<string>(all.map((g) => g.roleBasedName).filter((s): s is string => !!s));
    const ordered = [...needsBackfill].sort((a, b) => a.id.localeCompare(b.id));
    let backfilled = 0;
    for (const g of ordered) {
      const detail = await this.tryGetGezel(g.id);
      if (!detail) continue;
      const name = pickRoleBasedName(detail.role, taken);
      const updated = {
        ...detail.parsed,
        frontmatter: { ...detail.parsed.frontmatter, roleBasedName: name },
      };
      try {
        await writeFileAtomic(
          join(gezelDir(this.home, g.id, this.external), 'gezel.md'),
          serializeGezelMarkdown(updated),
        );
        taken.add(name);
        backfilled++;
      } catch {
        /* best-effort — log line below still fires for partial runs */
      }
    }
    if (backfilled > 0) {
      log.info(`[store] backfilled roleBasedName on ${backfilled} gezels`);
    }
  }

  /**
   * Idempotent one-pass migration: every gezel.md gets a `voice` (Kokoro
   * TTS voice id) if it doesn't have one. Deterministic per-id seed so the
   * same gezel always lands on the same voice across re-installs.
   */
  private async backfillVoices(): Promise<void> {
    let all: GezelSummary[];
    try {
      all = await this.listGezels();
    } catch {
      return;
    }
    const needsBackfill = all.filter((g) => !g.voice);
    if (needsBackfill.length === 0) return;
    let backfilled = 0;
    for (const g of needsBackfill) {
      const detail = await this.tryGetGezel(g.id);
      if (!detail) continue;
      const voice = pickKokoroVoiceForGender(g.gender, { seed: stringSeed(g.id) });
      const updated = {
        ...detail.parsed,
        frontmatter: { ...detail.parsed.frontmatter, voice },
      };
      try {
        await writeFileAtomic(
          join(gezelDir(this.home, g.id, this.external), 'gezel.md'),
          serializeGezelMarkdown(updated),
        );
        backfilled++;
      } catch {
        /* best-effort */
      }
    }
    if (backfilled > 0) {
      log.info(`[store] backfilled voice on ${backfilled} gezels`);
    }
  }

  /**
   * Stamp `firstUseAt` on a home booting for the first time. Never
   * backfilled: an install without the stamp is established, and the
   * first-use grace periods leave it alone. `GEZEL_DISABLE_FIRST_USE_GRACE=1`
   * makes a harness's fresh home established from its first boot, so tests
   * and evals see indexing and night reports at once.
   */
  private async stampFirstUse(): Promise<void> {
    if (process.env.GEZEL_DISABLE_FIRST_USE_GRACE === '1') return;
    try {
      const config = await this.readConfig();
      if (config.firstUseAt) return;
      await this.writeConfig({ firstUseAt: nowIso() });
    } catch (err) {
      log.warn(`[store] could not stamp first use: ${String(err)}`);
    }
  }

  /**
   * Give every gezel created before characters existed the character its id
   * seeds, written down once so later vocabulary changes never move it.
   */
  private async backfillCharacters(): Promise<void> {
    let all: GezelSummary[];
    try {
      all = await this.listGezels();
    } catch {
      return;
    }
    let backfilled = 0;
    for (const g of all.filter((summary) => !summary.character)) {
      const detail = await this.tryGetGezel(g.id);
      if (!detail || detail.parsed.frontmatter.character) continue;
      const updated = {
        ...detail.parsed,
        frontmatter: { ...detail.parsed.frontmatter, character: seedCharacter(g.id) },
      };
      try {
        await writeFileAtomic(
          join(gezelDir(this.home, g.id, this.external), 'gezel.md'),
          serializeGezelMarkdown(updated),
        );
        backfilled++;
      } catch {
        /* best-effort */
      }
    }
    if (backfilled > 0) log.info(`[store] backfilled character on ${backfilled} gezels`);
  }

  /**
   * One-time migration from the legacy gezel-frontmatter `temperature`
   * field (now removed from the schema) into the new structured
   * `tuning.sampling.temperature`. We can't go through
   * `parseGezelMarkdown` here because Zod strips the unknown key
   * before we'd see it. Instead, regex on the raw YAML block: find a
   * top-level `temperature: <number>` line and:
   *   - rewrite the file with that line removed
   *   - inject `tuning:\n  sampling:\n    temperature: <number>` if no
   *     existing tuning block sets a temperature
   *
   * Idempotent — subsequent runs see the field already gone. Best-
   * effort: read / write failures log and skip rather than abort
   * layout init.
   */
  /**
   * One-shot: the pre-v2 `executionDensity` key becomes `generalistMode`.
   * `flat` routed kickoff to a solo lead → `on`; `scaffold` forced the crew
   * → `off`; `auto` stays `auto`. A config that already carries
   * `generalistMode` keeps it and only loses the stale key. The schema still
   * declares the legacy key so `readConfig` can hand it to us (it is a
   * non-strict object and would otherwise strip it); nothing else reads it.
   */
  private async migrateLegacyExecutionDensity(): Promise<void> {
    let config: GezelConfig;
    try {
      config = await this.readConfig();
    } catch {
      return;
    }
    if (config.executionDensity === undefined) return;
    const mapped = legacyDensityToGeneralistMode(config.executionDensity);
    const patch: Partial<Record<keyof GezelConfig, unknown>> = { executionDensity: null };
    if (config.generalistMode === undefined && mapped !== undefined) patch.generalistMode = mapped;
    try {
      await this.writeConfig(patch);
      log.info(
        `[store] migrated legacy executionDensity=${config.executionDensity} to generalistMode=${config.generalistMode ?? mapped ?? 'unset'}`,
      );
    } catch (err) {
      log.warn(
        `[store] failed to migrate legacy executionDensity: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async migrateLegacyTemperatureField(): Promise<void> {
    let all: GezelSummary[];
    try {
      all = await this.listGezels();
    } catch {
      return;
    }
    const FRONTMATTER_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/;
    // Top-level `temperature: <number>` only — won't match a nested
    // `  temperature:` inside `tuning.sampling`. The `^` matches start
    // of line under the `m` flag.
    const TEMP_LINE = /^temperature:\s*([0-9]+(?:\.[0-9]+)?)\s*$/m;
    // Detect a pre-existing `tuning.sampling.temperature` so we don't
    // clobber. Looks for `tuning:`, then any depth of YAML, then a
    // `temperature:` inside the `sampling:` block. Conservative: any
    // `temperature:` not at top-level counts as "user already has one
    // somewhere under tuning."
    const NESTED_TEMP = /^\s+temperature:\s*[0-9]/m;
    let migrated = 0;
    for (const g of all) {
      const path = join(gezelDir(this.home, g.id, this.external), 'gezel.md');
      let source: string;
      try {
        source = await readFile(path, 'utf8');
      } catch {
        continue;
      }
      const fmMatch = FRONTMATTER_BLOCK.exec(source);
      if (!fmMatch) continue;
      const yaml = fmMatch[1]!;
      const tempMatch = TEMP_LINE.exec(yaml);
      if (!tempMatch) continue;
      const raw = Number(tempMatch[1]);
      const valid = Number.isFinite(raw) && raw >= 0 && raw <= 2;
      let newYaml = yaml
        .replace(TEMP_LINE, '')
        .replace(/\r?\n\r?\n+/g, '\n')
        .trimEnd();
      // Fold into tuning.sampling.temperature only when valid AND no
      // pre-existing nested temperature would be clobbered.
      if (valid && !NESTED_TEMP.test(newYaml)) {
        if (/^tuning:\s*$/m.test(newYaml)) {
          // Existing `tuning:` block — append/extend rather than
          // duplicate. This branch is rare; we fall through to a safe
          // no-op fold (just drop the legacy field, don't risk
          // corrupting an existing block).
        } else {
          newYaml += `\ntuning:\n  sampling:\n    temperature: ${raw}`;
        }
      }
      const newSource = `---\n${newYaml}\n---\n${source.slice(fmMatch[0].length)}`;
      try {
        await writeFileAtomic(path, newSource);
        migrated++;
      } catch {
        /* best-effort */
      }
    }
    if (migrated > 0) {
      log.info(`[store] migrated legacy temperature field on ${migrated} gezels`);
    }
  }

  async ensureDefaultProject(): Promise<void> {
    const existing = await this.tryGetProjectMeta('default');
    if (existing) {
      await this.backfillDefaultProjectDocs();
      return;
    }
    await this.createProject({
      name: 'Default',
      description: 'The default project for general-purpose chats.',
      about: DEFAULT_PROJECT_ABOUT_MD,
      missionObjectives: DEFAULT_PROJECT_MISSION_MD,
    });
  }

  /**
   * Ensure the canonical `shared` project exists and points at the resolved
   * documents root. Its workspace IS the shared document library, so every
   * per-project service (content index, shadow conversion, enrichment,
   * watcher, search) reaches the library without a parallel pipeline.
   *
   * The library folder is user-owned and possibly cloud-synced, so nothing
   * here writes into it beyond the one starter document on a first run.
   *
   * Returns whether it created the project, so boot can do the one-shot
   * roster wiring (Boekwachter) exactly once.
   */
  async ensureSharedProject(): Promise<{ id: string; created: boolean }> {
    const config = await this.readConfig();
    const preferredId = config.sharedProjectId ?? SHARED_PROJECT_ID;
    const documentsRoot = this.documentsDir();
    const existing = await this.tryGetProjectMeta(preferredId);

    if (existing) {
      if (isSharedLibraryProject(existing)) {
        // The documents root is relocatable (Settings -> Folders), so the
        // pointer is derived state that re-syncs on every boot rather than
        // a value the user edits on the project.
        if (existing.workingDir !== documentsRoot) {
          await this.projectUpdateLocks.run(preferredId, async () => {
            const current = await this.tryGetProjectMeta(preferredId);
            if (!current || current.workingDir === documentsRoot) return;
            await this.writeProjectMeta({
              ...current,
              workingDir: documentsRoot,
              updatedAt: nowIso(),
            });
          });
        }
        await this.backfillSharedProjectDocs(preferredId);
        return { id: preferredId, created: false };
      }
      // A project the user created first owns this id. Never adopt or
      // overwrite it, and never hand it back as the library either — the
      // Documents area is a facade over whatever this returns, so a foreign
      // project here would expose someone's workspace as the library.
      // `uniqueProjectId` settles on a free id, so this converges in one
      // boot rather than walking the id space forever.
      const fallbackId = await this.uniqueProjectId(SHARED_PROJECT_FALLBACK_ID);
      const created = await this.createSharedProject(fallbackId, documentsRoot);
      await this.writeConfig({ sharedProjectId: created.id });
      return { id: created.id, created: true };
    }

    const created = await this.createSharedProject(preferredId, documentsRoot);
    return { id: created.id, created: true };
  }

  /**
   * Id of the shared library project, or null when it does not exist yet
   * (machine-engine role, or a boot that has not reached the ensure).
   * Callers that need the library's index — document search, recall — go
   * through this rather than assuming the default id.
   */
  async sharedProjectId(): Promise<string | null> {
    const config = await this.readConfig().catch(() => null);
    const id = resolveSharedProjectId(config ?? undefined);
    const meta = await this.tryGetProjectMeta(id);
    return meta && isSharedLibraryProject(meta) ? id : null;
  }

  private async createSharedProject(id: string, documentsRoot: string): Promise<ProjectDetail> {
    await mkdir(documentsRoot, { recursive: true });
    const project = await this.createProject(
      {
        name: 'Shared Library',
        description: 'Shared knowledge Gezel can reach from any project.',
        about: SHARED_PROJECT_ABOUT_MD,
        missionObjectives: SHARED_PROJECT_MISSION_MD,
        workingDir: documentsRoot,
        indexingEnabled: true,
      },
      { id },
    );
    await this.projectUpdateLocks.run(id, async () => {
      const meta = await this.tryGetProjectMeta(id);
      if (!meta) return;
      await this.writeProjectMeta({
        ...meta,
        properties: { ...(meta.properties ?? {}), [SHARED_PROJECT_MARKER]: '1' },
        // The library is written through the document tools by design;
        // without this the external-workingDir gate denies those writes.
        managedWorkspaceWritePolicy: 'allow',
        // A library is not a jobsite: no lead to recruit, no progress to
        // chase. Pre-stamping the auto-assign marker keeps the first index
        // pass from creating a voorman nobody asked for.
        voormanAutoAssignedAt: nowIso(),
        projectTypeId: 'content-writing',
        updatedAt: nowIso(),
      });
    });
    await this.seedSharedLibraryStarterDoc();
    return project;
  }

  /**
   * One starter document, and only when the library is empty — an explanation
   * a first-run user can read and edit, not a file we re-create after they
   * delete it.
   */
  private async seedSharedLibraryStarterDoc(): Promise<void> {
    try {
      const entries = await this.listDocuments('');
      if (entries.length > 0) return;
      await this.writeDocument(SHARED_LIBRARY_STARTER_DOC, SHARED_LIBRARY_STARTER_MD);
    } catch (err) {
      log.warn(
        '[store] failed to seed shared library starter doc:',
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async backfillSharedProjectDocs(id: string): Promise<void> {
    const seeds: Array<[string, string]> = [
      ['about.md', SHARED_PROJECT_ABOUT_MD],
      ['missionObjectives.md', SHARED_PROJECT_MISSION_MD],
    ];
    for (const [name, content] of seeds) {
      if ((await this.readProjectDoc(id, name)) !== null) continue;
      await this.writeProjectDoc(id, name, content).catch((err) => {
        log.warn(
          `[store] failed to seed shared project ${name}:`,
          err instanceof Error ? err.message : err,
        );
      });
    }
  }

  /**
   * Seed the curated catch-all docs on installs whose `default` project
   * predates them. Only writes a doc that is genuinely absent — an existing
   * file (even an empty one) is the user's, and a later edit here must never
   * be clobbered on the next boot.
   */
  private async backfillDefaultProjectDocs(): Promise<void> {
    const seeds: Array<[string, string]> = [
      ['about.md', DEFAULT_PROJECT_ABOUT_MD],
      ['missionObjectives.md', DEFAULT_PROJECT_MISSION_MD],
    ];
    for (const [name, content] of seeds) {
      if ((await this.readProjectDoc('default', name)) !== null) continue;
      await this.writeProjectDoc('default', name, content).catch((err) => {
        log.warn(
          `[store] failed to seed default project ${name}:`,
          err instanceof Error ? err.message : err,
        );
      });
    }
  }

  /**
   * Ensure `config.meesterGezelId` points at a valid gezel. Order of preference:
   *   1. Existing pointer → a live gezel: no-op.
   *   2. A gezel whose role is already Meester: designate it.
   *   3. Any other gezels exist: auto-pick the first alphabetically.
   *   4. No gezels at all: create a fresh Meester with a random name and the
   *      curated about.md from packages/service/src/meester/prompt.ts.
   *
   * Step 2 exists because the roster is sorted by name, so taking the first
   * entry crowned whoever sorted earliest — a Klerk named Ilse ahead of a real
   * Meester named Ulrike. The badge is only half the job: a Meester's power is
   * its curated about.md teaching the team-management tools, which a Klerk
   * does not have, so the front door silently lost its abilities. Reachable
   * whenever the pointer goes stale (a deleted gezel, a restored backup) and
   * on any install that mounts a machine-shared roster.
   */
  async ensureDefaultMeester(): Promise<void> {
    const config = await this.readConfig();
    if (config.meesterGezelId) {
      const stillExists = await this.tryGetGezel(config.meesterGezelId);
      if (stillExists) {
        await this.refreshStaleMeesterAbout(config.meesterGezelId);
        return;
      }
    }

    const existing = await this.listGezels();
    if (existing.length > 0) {
      const chosen =
        existing.find((g) => g.role?.trim().toLowerCase() === 'meester') ?? existing[0]!;
      await this.writeConfig({ meesterGezelId: chosen.id });
      log.info(`[meester] auto-designated ${chosen.id} as meester`);
      await this.refreshStaleMeesterAbout(chosen.id);
      return;
    }

    await this.createFreshMeester();
  }

  /**
   * One-shot migration: if the active Meester's about.md carries
   * markers from any prior version of `MEESTER_ABOUT_MD`, overwrite
   * with the current curated text. Staleness detectors use exact historical
   * markers so a user-customized about (e.g. kept old
   * sections intentionally) doesn't get clobbered:
   *
   *   1. **Pre-tools-block era** — `## Your tools` heading + the
   *      "browser automation available as a system toolset" prose.
   *      Both removed when the auto-injected `## Tools available
   *      this turn` block shipped (~1.5K tokens/turn savings).
   *   2. **Pre-project-kickoff macro era** — `## The
   *      three-step project setup` heading + the `mode: 'solo'`
   *      reference in the old "Solo projects ('jobs')" section.
   *      Both removed when the two-macro split landed; without this
   *      refresh the existing Meester reads contradictory
   *      instructions (about.md says "create_project then update,
   *      then ..." while the cookbook says "use start_project") and
   *      the small model produces malformed tool calls trying to
   *      reconcile them.
   *
   * Idempotent: once refreshed, neither marker matches and the
   * function no-ops on subsequent boots.
   */
  private async refreshStaleMeesterAbout(gezelId: string): Promise<void> {
    const detail = await this.tryGetGezel(gezelId);
    if (!detail) return;
    const about = detail.about ?? '';
    // Each marker is a literal section header from a past version of
    // `MEESTER_ABOUT_MD`. The current text contains neither, so a
    // hit is a definitive stale signal — a user customizing their
    // Meester would not coincidentally write our exact prior
    // section headers verbatim.
    const hasPreToolsBlockMarker = /^## Your tools$/m.test(about);
    const hasPreMacroSplitMarker = about.includes('## The three-step project setup');
    // Post-macro-split content that *also* lacks ask_specialist
    // guidance — i.e. it has "Starting work — two macros, one
    // decision" but no mention of `ask_specialist` (the role-shaped
    // consultation macro). This catches gezels that already got the
    // pre-macro-split refresh and are now stale on the consultation
    // macro.
    const hasPostMacroPreSpecialistMarker =
      about.includes('## Starting work — two macros, one decision') &&
      !about.includes('ask_specialist');
    // The two-macro era asked the model to choose between start_project and
    // start_job. That choice is now runtime-owned; refresh even the later
    // variant that already mentioned ask_specialist so persisted prompts do
    // not advertise a compatibility-only tool.
    const hasTwoMacroEraMarker =
      about.includes('## Starting work — two macros, one decision') && about.includes('start_job');
    if (
      !hasPreToolsBlockMarker &&
      !hasPreMacroSplitMarker &&
      !hasPostMacroPreSpecialistMarker &&
      !hasTwoMacroEraMarker
    )
      return;
    const { MEESTER_ABOUT_MD } = await import('../meester/prompt.js');
    await this.updateGezelAbout(gezelId, MEESTER_ABOUT_MD);
    const reason = hasPreToolsBlockMarker
      ? 'pre-tools-block era'
      : hasPreMacroSplitMarker
        ? 'pre-macro-split era'
        : hasPostMacroPreSpecialistMarker
          ? 'pre-ask-specialist era'
          : 'two-macro era';
    log.info(`[meester] refreshed stale about.md for ${gezelId} (${reason})`);
  }

  /**
   * Forcibly create a brand-new gezel wearing the Meester role, with the
   * curated Meester about.md, and set it as the active meester. Used by the
   * "Change meester to: <New Meester Gezel>" option in the UI. An optional
   * `name` overrides the random pick from the curated list.
   */
  async createFreshMeester(name?: string): Promise<GezelDetail> {
    const { MEESTER_ABOUT_MD, randomMeesterName } = await import('../meester/prompt.js');
    const chosen = name?.trim() || randomMeesterName();
    const created = await this.createGezel({
      name: chosen,
      role: 'Meester',
      about: MEESTER_ABOUT_MD,
      // Match the Meester gilde template's frontmatter so the
      // fast-path here doesn't diverge from gilde-created Meesters.
      // The Meester is a concierge / delegator — a SUGGESTION (not a
      // hard pick) of low-temp `thinking-precise`, so it stays overridable
      // by an install preset or per-gezel choice. Coordinators drift /
      // mangle tool args at the old `thinking-general` temp 0.9 (eval
      // matrix).
      frontmatter: { suggestedTuningProfile: 'thinking-precise' },
    });
    await this.writeConfig({ meesterGezelId: created.id });
    log.info(`[meester] created fresh meester "${created.name}" (${created.id})`);
    return created;
  }

  /**
   * Ensure `config.klerkGezelId` points at a valid gezel. The Klerk owns
   * one-shot text utility work (about.md drafts, rewrites, summaries,
   * memory consolidation) so users can route grunt work to a different
   * model than their conversational gezels. Order of preference matches
   * {@link ensureDefaultMeester}: respect a live pointer; otherwise
   * create a fresh Klerk with the curated about.md from
   * packages/service/src/klerk/prompt.ts.
   *
   * Unlike the meester fallback, we do NOT auto-pick the first existing
   * gezel — the Klerk's about.md is purpose-built for utility writing,
   * and silently inheriting a "Reviewer" or "Designer" gezel's prompt
   * would tilt summary/rewrite output in the wrong direction. A fresh
   * Klerk on first miss keeps the role's voice intact.
   */
  async ensureDefaultKlerk(): Promise<void> {
    const config = await this.readConfig();
    if (config.klerkGezelId) {
      const stillExists = await this.tryGetGezel(config.klerkGezelId);
      if (stillExists) return;
    }
    await this.createFreshKlerk();
  }

  /**
   * Forcibly create a brand-new gezel wearing the Klerk role, with the
   * curated Klerk about.md, and set it as the active klerk. Used by the
   * "New Klerk gezel…" option in Settings.
   */
  async createFreshKlerk(name?: string): Promise<GezelDetail> {
    const { KLERK_ABOUT_MD, randomKlerkName } = await import('../klerk/prompt.js');
    const chosen = name?.trim() || randomKlerkName();
    const created = await this.createGezel({
      name: chosen,
      role: 'Scribe',
      about: KLERK_ABOUT_MD,
      // Klerk owns one-shot rewrites + summaries — short, decisive,
      // no chain-of-thought needed. `instruct` profile (no thinking,
      // moderate temp) is the right shape for utility work — a
      // SUGGESTION so an install preset / per-gezel pick still wins.
      frontmatter: { suggestedTuningProfile: 'instruct' },
    });
    await this.writeConfig({ klerkGezelId: created.id });
    log.info(`[klerk] created fresh klerk "${created.name}" (${created.id})`);
    return created;
  }

  /**
   * Forcibly create a brand-new gezel wearing the Keurmeester role, with
   * the curated inspector about.md, and set it as the active keurmeester.
   * Used by the "New Keurmeester gezel…" option in Settings and minted
   * lazily by KeurmeesterManager on the first consult when supervision is
   * enabled with no pointer. Deliberately NO boot-time ensure — the
   * feature is off by default, and disabled installs should never grow a
   * Keurmeester they didn't ask for.
   */
  async createFreshKeurmeester(
    name?: string,
    opts: { provider?: import('@bendyline/gezel').ProviderName; model?: string } = {},
  ): Promise<GezelDetail> {
    const { KEURMEESTER_ABOUT_MD, randomKeurmeesterName } = await import(
      '../keurmeester/prompt.js'
    );
    const chosen = name?.trim() || randomKeurmeesterName();
    const created = await this.createGezel({
      name: chosen,
      role: 'Inspector',
      about: KEURMEESTER_ABOUT_MD,
      // No suggestedTuningProfile: the Keurmeester runs on a frontier
      // provider (config.keurmeester.providerName/model), not a local
      // engine, so local tuning presets don't apply. When the consult
      // target is known at mint time it's pinned as frontmatter so the
      // Keurmeester's OWN sessions (takeover turns) run on the frontier
      // provider too — without the pin they'd land on config.provider,
      // typically the struggling local engine.
      frontmatter: {
        ...(opts.provider ? { provider: opts.provider } : {}),
        ...(opts.model ? { model: opts.model } : {}),
      },
    });
    await this.writeConfig({ keurmeesterGezelId: created.id });
    log.info(`[keurmeester] created fresh keurmeester "${created.name}" (${created.id})`);
    return created;
  }

  // ---------- index rubrics ----------

  /**
   * User rubric overrides for the boekwachter review pass: one markdown file
   * per classify.ts file kind at `~/.gezel/rubrics/<kind>.md`. A file for a
   * kind with a built-in default replaces it; a file for an uncovered kind
   * (e.g. `text.md`) ADDS review eligibility for that kind. The directory is
   * optional — no dir means built-ins only.
   */
  async listIndexRubrics(): Promise<Record<string, string>> {
    const dir = join(this.home, 'rubrics');
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return {};
    }
    const out: Record<string, string> = {};
    for (const name of names) {
      if (!name.endsWith('.md')) continue;
      const kind = name.slice(0, -'.md'.length);
      if (!kind) continue;
      const text = await readFile(join(dir, name), 'utf8').catch(() => null);
      if (text !== null) out[kind] = text;
    }
    return out;
  }

  // ---------- config ----------

  /**
   * Gezel-to-gezel messages accepted but never dispatched — see
   * {@link PendingGezelMessageSchema}. Small (a parked handoff lives
   * seconds to minutes) and rewritten wholesale, so no journal shape is
   * warranted. Only a missing file denotes an empty queue.
   */
  async readPendingHandoffs(): Promise<PendingGezelMessage[]> {
    const file = pendingHandoffsFile(this.home);
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    return PendingHandoffQueueSchema.parse(JSON.parse(raw)).messages;
  }

  async writePendingHandoffs(messages: PendingGezelMessage[]): Promise<void> {
    const file = pendingHandoffsFile(this.home);
    if (messages.length === 0) {
      await rm(file, { force: true });
      return;
    }
    await mkdir(dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify({ version: 1, messages }, null, 2)}\n`);
  }

  // ---------- agents ----------

  async listGezels(): Promise<GezelSummary[]> {
    const p = gezelPaths(this.home, this.external);
    const shared = activeMachineSharedHome();
    const [userDirs, sharedDirs] = await Promise.all([
      safeReaddir(p.gezels),
      shared ? safeReaddir(join(shared, 'gezels')) : Promise.resolve([]),
    ]);
    // Local definition wins on collision. A local sidecar containing only
    // sessions/memories does not count as a definition and must not hide the
    // shared identity it belongs to.
    const localDefinitions = new Set<string>();
    for (const id of userDirs) {
      try {
        await stat(join(p.gezels, id, 'gezel.md'));
        localDefinitions.add(id);
      } catch {
        // Sidecar-only shared state.
      }
    }
    const dirs = Array.from(
      new Set([...localDefinitions, ...sharedDirs.filter((id) => !localDefinitions.has(id))]),
    );
    // Skip encoded project-local ids that happen to have an app-data
    // sidecar dir (poppetje/sessions live there keyed by the encoded id) —
    // they are NOT global gezels and must not leak into the global roster.
    const globalDirs = dirs.filter((id) => isSafeEntityId(id) && !decodeProjectGezelId(id));
    const details = await Promise.all(globalDirs.map((id) => this.tryGetGezel(id)));
    const out: GezelSummary[] = details
      .filter((d): d is GezelDetail => d !== null)
      .map((d) => this.toGezelSummary(d));
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  /** Map a hydrated detail to the list-summary shape. `scope` badges project-local gezels. */
  private toGezelSummary(d: GezelDetail, scope?: 'global' | 'project'): GezelSummary {
    return {
      id: d.id,
      name: d.name,
      description: d.description,
      role: d.role,
      roleBasedName: d.roleBasedName,
      gender: d.parsed.frontmatter.gender,
      model: d.model,
      provider: d.provider,
      reasoningEffort: d.reasoningEffort,
      ...(d.factualWriting !== undefined ? { factualWriting: d.factualWriting } : {}),
      writesFactually: d.writesFactually ?? false,
      font: d.font,
      voice: d.parsed.frontmatter.voice,
      ...(d.parsed.frontmatter.character ? { character: d.parsed.frontmatter.character } : {}),
      templateId: d.templateId,
      templateVersion: d.parsed.frontmatter.templateVersion,
      sandboxCopilot: d.parsed.frontmatter.sandboxCopilot,
      claudePermissionMode: d.parsed.frontmatter.claudePermissionMode,
      codexPermissionMode: d.parsed.frontmatter.codexPermissionMode,
      fixedFunction: d.parsed.frontmatter.fixedFunction,
      icon: d.icon,
      poppetje: d.poppetje,
      iconOverride: d.iconOverride,
      recognition: d.parsed.frontmatter.recognition,
      ...(scope ? { scope } : {}),
      ...(d.storageScope ? { storageScope: d.storageScope } : {}),
      updatedAt: d.updatedAt,
    };
  }

  /**
   * List the project-local gezels defined in a project's workspace
   * `.gezel/gezels/` folder. These never appear in the global
   * {@link listGezels} roster; the project roster merges them in. The
   * canonical `@project` gezel (localId `project`) is included once it
   * has been minted on disk.
   */
  async listProjectGezels(projectId: string): Promise<GezelSummary[]> {
    let ws: string;
    try {
      ws = await this.projectWorkspaceDir(projectId);
    } catch {
      return [];
    }
    let localIds: string[] = [];
    try {
      const entries = await readdir(projectLocalGezelsRoot(ws), { withFileTypes: true });
      localIds = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
    const details = await Promise.all(
      localIds.map((localId) => this.tryGetProjectGezel(projectId, localId)),
    );
    const out = details
      .filter((d): d is GezelDetail => d !== null)
      .map((d) => this.toGezelSummary(d, 'project'));
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  async createGezel(rawInput: {
    name: string;
    description?: string;
    role?: string;
    /**
     * Optional explicit gender. When omitted, derived from the name via
     * {@link inferGenderForName} — which checks the gendered name pools
     * and applies a small NB conversion rate so even pool names sometimes
     * land non-binary. Callers that already chose a gender alongside the
     * name (UI form, `pickRandomNameWithGender`) should pass it through
     * so the NB rule isn't re-rolled.
     */
    gender?: GezelGender;
    model?: string;
    /** Optional curated about.md. When omitted, uses the generic placeholder.
     *  Ignored when `frontmatter.fixedFunction` is set — those gezels have no
     *  system prompt and no about.md is written. */
    about?: string;
    /**
     * Gilde catalog template id this gezel was created from, if any.
     * Persisted in frontmatter so the about editor can offer "reset to
     * original template" later.
     */
    templateId?: string;
    /**
     * Semver of the template version installed at create time. Paired
     * with `templateId`; absent on bespoke gezels and on legacy gezels
     * created before this field existed.
     */
    templateVersion?: string;
    /**
     * Extra frontmatter the template wants merged onto the new gezel.
     * Today only `fixedFunction` flows through here — when present, the
     * gezel skips the LLM and forwards messages to the named MCP tool,
     * and no `about.md` is written. Future templates can use the same
     * channel for any non-scalar field that doesn't fit the flat
     * arguments above.
     */
    frontmatter?: Partial<import('@bendyline/gezel').GezelFrontmatter>;
  }): Promise<GezelDetail> {
    // A Dutch title from an older catalog or model lands as its plain one.
    const input = {
      ...rawInput,
      ...(rawInput.role ? { role: plainRoleTitle(rawInput.role) } : {}),
      ...(rawInput.about ? { about: plainRoleProse(rawInput.about, rawInput.role) } : {}),
    };
    const id = await this.uniqueGezelId(slugify(input.name) || randomUUID().slice(0, 8));
    // Creation is always private. In particular, never let the shared-path
    // resolver turn a same-name create into an overwrite of a migrated gezel.
    const dir = userGezelDir(this.home, id, this.external);
    await mkdir(dir, { recursive: true });
    await mkdir(join(dir, 'memories'), { recursive: true });
    await mkdir(join(dir, 'resources'), { recursive: true });

    // Compute roleBasedName before write so the gezel lands on disk with
    // its boring-mode identifier already set. New gezel isn't in the
    // taken set yet (its dir was created above but `listGezels` reads
    // `gezel.md`, which we haven't written).
    const roleBasedName = await this.computeRoleBasedName(input.role);
    // Gender: caller-supplied wins (UI picker, paired name+gender draw).
    // Otherwise infer from the name — pool lookup with a flat NB share.
    const gender = input.gender ?? inferGenderForName(input.name);
    // Kokoro TTS voice. Caller-supplied wins (template frontmatter, UI
    // override). Otherwise pick deterministically from the gender-matched
    // pool, seeded by the gezel id so the same gezel always gets the
    // same voice across re-installs / migrations.
    const callerVoice = input.frontmatter?.voice;
    const voice =
      callerVoice && isValidKokoroVoice(callerVoice)
        ? callerVoice
        : pickKokoroVoiceForGender(gender, { seed: stringSeed(id) });
    const source = defaultAgentMarkdown({
      id,
      name: input.name,
      description: input.description,
      role: input.role,
      roleBasedName,
      gender,
      voice,
      character: input.frontmatter?.character ?? seedCharacter(id),
      model: input.model,
      templateId: input.templateId,
      templateVersion: input.templateVersion,
      extraFrontmatter: input.frontmatter,
    });
    await writeFileAtomic(join(dir, 'gezel.md'), source);
    // Fixed-function gezels skip the LLM entirely, so an about.md
    // (which becomes the system prompt for normal gezels) would be
    // misleading. The about pane / editor route refuses to write into
    // these gezels too — see the http routes and the UI gating.
    if (!input.frontmatter?.fixedFunction) {
      await writeFileAtomic(join(dir, 'about.md'), input.about ?? defaultAboutMarkdown(input.role));
    }
    // Generate-and-persist the poppetje before reading the detail, so
    // the create response carries the figure for the UI to render
    // immediately (no second round-trip). Deterministic from the id,
    // so the same name → same gezel → same initial appearance.
    // `gender` (resolved above) gates beard/mustache for female gezels.
    await this.poppetjes.get(id, input.name, gender);
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`failed to create agent ${id}`);
    await this.history?.log({
      kind: 'gezel.created',
      gezelId: detail.id,
      summary: `Created ${detail.name}${detail.role ? ` · ${detail.role}` : ''}`,
      details: {
        name: detail.name,
        role: detail.role,
        model: detail.model,
        provider: detail.provider,
      },
    });
    this.notifyGezelChange({ type: 'create', gezelId: detail.id, name: detail.name });
    return detail;
  }

  /**
   * Permanently remove a shared gezel and all service-owned files beneath
   * their gezel directories. Project rosters and voorman pointers are
   * cleared first so no active project keeps pointing at a missing gezel.
   * Historical task/audit records keep their original ids as provenance.
   */
  async deleteGezel(id: string): Promise<{ id: string; name: string }> {
    const existing = await this.tryGetGezel(id);
    if (!existing) throw new Error(`agent ${id} not found`);
    if (existing.storageScope === 'machine-shared') {
      throw new Error(
        'Machine-shared crew members cannot be removed from an individual account. Shared removal is not available yet.',
      );
    }

    const projects = await this.listProjects();
    for (const project of projects) {
      await this.projectUpdateLocks.run(project.id, async () => {
        const current = await this.tryGetProjectMeta(project.id);
        if (!current) return;
        const wasVoorman = current.voormanGezelId === id;
        const wasMember = current.gezelIds?.includes(id) ?? false;
        if (!wasVoorman && !wasMember) return;
        const updated: Project = {
          ...current,
          ...(wasVoorman ? { voormanGezelId: undefined, voormanAutoAssignedAt: undefined } : {}),
          ...(wasMember ? { gezelIds: current.gezelIds!.filter((gezelId) => gezelId !== id) } : {}),
          updatedAt: nowIso(),
        };
        await this.writeProjectMeta(updated);
      });
    }

    const config = await this.readConfig();
    const configPatch: Partial<Record<keyof GezelConfig, unknown>> = {};
    if (config.meesterGezelId === id) configPatch.meesterGezelId = null;
    if (config.klerkGezelId === id) configPatch.klerkGezelId = null;
    if (config.boekwachterGezelId === id) configPatch.boekwachterGezelId = null;
    if (config.keurmeesterGezelId === id) configPatch.keurmeesterGezelId = null;
    if (Object.keys(configPatch).length > 0) await this.writeConfig(configPatch);

    const contentDir = gezelDir(this.home, id, this.external);
    const localDir = gezelLocalDir(this.home, id);
    await rm(contentDir, { recursive: true, force: true });
    if (localDir !== contentDir) await rm(localDir, { recursive: true, force: true });

    await this.history?.log({
      kind: 'gezel.deleted',
      gezelId: id,
      summary: `Removed ${existing.name} from the crew`,
      details: { id, name: existing.name },
    });

    // The Meester is a product invariant. If the removed gezel wore that
    // role, immediately designate another existing gezel or mint a fresh one.
    if (config.meesterGezelId === id) {
      await this.ensureDefaultMeester().catch((err) => {
        log.warn('[meester] failed to replace deleted meester:', err);
      });
    }

    return { id, name: existing.name };
  }

  async updateGezelAbout(id: string, source: string): Promise<GezelDetail> {
    const existing = await this.tryGetGezel(id);
    if (!existing) throw new Error(`agent ${id} not found`);
    if (existing.parsed.frontmatter.fixedFunction) {
      throw new Error(
        `agent ${id} is a fixed-function gezel and has no about.md (no LLM is invoked)`,
      );
    }
    const dir = gezelDir(this.home, id, this.external);
    await writeFileAtomic(join(dir, 'about.md'), source);
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after about update`);
    return detail;
  }

  /**
   * Change a gezel's display name. The id stays: sessions, projects, config and
   * other accounts' private state all name the gezel by it, and a rename that
   * moved the folder to a new id left every one of them pointing at nothing.
   */
  async renameGezel(id: string, newName: string): Promise<GezelDetail> {
    const existing = await this.tryGetGezel(id);
    if (!existing) throw new Error(`agent ${id} not found`);
    const updated = {
      ...existing.parsed,
      frontmatter: { ...existing.parsed.frontmatter, id, name: newName },
    };
    await writeFileAtomic(
      join(gezelDir(this.home, id, this.external), 'gezel.md'),
      serializeGezelMarkdown(updated),
    );
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after rename`);
    await this.history?.log({
      kind: 'gezel.renamed',
      gezelId: id,
      summary: `Renamed ${existing.name} → ${detail.name}`,
      details: {
        oldName: existing.name,
        newName: detail.name,
        ...(existing.storageScope === 'machine-shared' ? { storageScope: 'machine-shared' } : {}),
      },
    });
    return detail;
  }

  async getGezel(id: string): Promise<GezelDetail | null> {
    return this.tryGetGezel(id);
  }

  async updateGezelMarkdown(id: string, source: string): Promise<GezelDetail> {
    const dir = gezelDir(this.home, id, this.external);
    const path = join(dir, 'gezel.md');
    const before = await this.tryGetGezel(id);
    const oldRole = before?.role;
    await writeFileAtomic(path, source);
    let detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after update`);
    // If the user changed `role` in the raw markdown, re-derive
    // roleBasedName so it stays consistent. Also catches the case
    // where roleBasedName was deleted from the frontmatter entirely.
    const roleChanged = detail.role !== oldRole;
    const roleBasedNameMissing = !detail.roleBasedName;
    if (roleChanged || roleBasedNameMissing) {
      // A Dutch title written into the markdown lands as its plain one.
      const role =
        roleChanged && isLegacyRoleTitle(detail.role) ? plainRoleTitle(detail.role!) : detail.role;
      const recomputed = await this.computeRoleBasedName(role, id);
      if (recomputed !== detail.roleBasedName || role !== detail.role) {
        const updated = {
          ...detail.parsed,
          frontmatter: {
            ...detail.parsed.frontmatter,
            ...(role ? { role } : {}),
            roleBasedName: recomputed,
          },
        };
        await writeFileAtomic(path, serializeGezelMarkdown(updated));
        detail = await this.getGezel(id);
        if (!detail) throw new Error(`agent ${id} not found after roleBasedName recompute`);
      }
    }
    return detail;
  }

  /**
   * Class-level wrapper around `pickRoleBasedName` that reads the
   * current set of in-use names from disk. Pass `excludeGezelId` when
   * recomputing for an existing gezel — its current name is removed
   * from the taken set so it can keep the same slug if nothing changed.
   */
  private async computeRoleBasedName(
    role: string | undefined,
    excludeGezelId?: string,
  ): Promise<string> {
    const all = await this.listGezels();
    const taken = new Set<string>();
    for (const g of all) {
      if (g.id === excludeGezelId) continue;
      if (g.roleBasedName) taken.add(g.roleBasedName);
    }
    return pickRoleBasedName(role, taken);
  }

  private async uniqueGezelId(base: string): Promise<string> {
    const ids = new Set((await this.listGezels()).map((gezel) => gezel.id));
    // The listing leaves out a gezel whose gezel.md does not parse. Its folder
    // still holds a person's gezel, and creating over it would replace that.
    const isFree = async (id: string) =>
      !ids.has(id) && (await isMissingFile(userGezelDir(this.home, id, this.external)));
    if (await isFree(base)) return base;
    for (let i = 2; i < 10000; i++) {
      const candidate = `${base}-${i}`;
      if (await isFree(candidate)) return candidate;
    }
    throw new Error(`gezel id collision overflow for "${base}"`);
  }

  /**
   * Patch a subset of frontmatter fields without rewriting prose sections.
   * Used for inline provider/model toggles. Pass `undefined` to leave a field
   * unchanged; pass `null` to clear it.
   */
  async updateGezelSettings(
    id: string,
    patch: {
      provider?: ProviderName | null;
      model?: string | null;
      reasoningEffort?: string | null;
      factualWriting?: boolean | null;
      numCtx?: number | null;
      autoRecall?: boolean | null;
      retrieval?: RetrievalPolicy | null;
      font?: string | null;
      character?: GezelCharacter;
      sandboxCopilot?: boolean | null;
      claudePermissionMode?: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions' | null;
      codexPermissionMode?:
        | 'plan'
        | 'edit'
        | 'reviewed'
        | 'full'
        | 'default'
        | 'acceptEdits'
        | 'bypassPermissions'
        | null;
      /**
       * Sparse `Partial<ChatModelTuning>` override on top of the
       * catalog manifest's recommended defaults. Pass `null` to clear
       * the override entirely (return to pure catalog defaults).
       * Anything else replaces the frontmatter `tuning` field
       * wholesale — callers are expected to send the merged set they
       * want persisted.
       */
      tuning?: ChatModelTuning | null;
      /**
       * Canonical tuning-profile id this gezel uses (e.g.
       * `thinking-coding`). Pass `null` to clear (revert to template
       * default or "automatic"). Sits between `installDefault` and
       * `catalog` in the resolution stack — see {@link resolveTuning}.
       */
      tuningProfile?: string | null;
      /**
       * When true, the UI renders the gezel's custom `icon.svg` instead
       * of their parametric poppetje. Toggled from Gezel Detail. Set to
       * `null` to clear (default: render poppetje).
       */
      iconOverride?: boolean | null;
      /**
       * Overrides `config.recognition.mode` for this gezel. `null` clears the
       * override so the install default applies again.
       */
      recognition?: 'auto' | 'always' | 'off' | null;
    },
  ): Promise<GezelDetail> {
    const existing = await this.tryGetGezel(id);
    if (!existing) throw new Error(`agent ${id} not found`);
    if (existing.storageScope === 'machine-shared') assertNoSharedGezelAuthority(patch);
    const frontmatter = { ...existing.parsed.frontmatter };
    if (patch.provider === null) delete frontmatter.provider;
    else if (patch.provider !== undefined) frontmatter.provider = patch.provider;
    if (patch.model === null) delete frontmatter.model;
    else if (patch.model !== undefined) frontmatter.model = patch.model;
    if (patch.reasoningEffort === null) delete frontmatter.reasoningEffort;
    else if (patch.reasoningEffort !== undefined)
      frontmatter.reasoningEffort = patch.reasoningEffort;
    if (patch.factualWriting === null) delete frontmatter.factualWriting;
    else if (patch.factualWriting !== undefined) frontmatter.factualWriting = patch.factualWriting;
    if (patch.numCtx === null) delete frontmatter.numCtx;
    else if (patch.numCtx !== undefined) frontmatter.numCtx = patch.numCtx;
    if (patch.autoRecall === null) delete frontmatter.autoRecall;
    else if (patch.autoRecall !== undefined) frontmatter.autoRecall = patch.autoRecall;
    if (patch.retrieval === null) delete frontmatter.retrieval;
    else if (patch.retrieval !== undefined) frontmatter.retrieval = patch.retrieval;
    if (patch.font === null) delete frontmatter.font;
    else if (patch.font !== undefined) frontmatter.font = patch.font;
    if (patch.sandboxCopilot === null) delete frontmatter.sandboxCopilot;
    else if (patch.sandboxCopilot !== undefined) frontmatter.sandboxCopilot = patch.sandboxCopilot;
    if (patch.claudePermissionMode === null) delete frontmatter.claudePermissionMode;
    else if (patch.claudePermissionMode !== undefined)
      frontmatter.claudePermissionMode = patch.claudePermissionMode;
    if (patch.codexPermissionMode === null) delete frontmatter.codexPermissionMode;
    else if (patch.codexPermissionMode !== undefined)
      frontmatter.codexPermissionMode = patch.codexPermissionMode;
    if (patch.tuning === null) delete frontmatter.tuning;
    else if (patch.tuning !== undefined) frontmatter.tuning = patch.tuning;
    if (patch.tuningProfile === null) delete frontmatter.tuningProfile;
    else if (patch.tuningProfile !== undefined) frontmatter.tuningProfile = patch.tuningProfile;
    if (patch.iconOverride === null) delete frontmatter.iconOverride;
    else if (patch.iconOverride !== undefined) frontmatter.iconOverride = patch.iconOverride;
    if (patch.recognition === null) delete frontmatter.recognition;
    else if (patch.recognition !== undefined) frontmatter.recognition = patch.recognition;
    if (patch.character !== undefined) frontmatter.character = patch.character;
    const updated = { ...existing.parsed, frontmatter };
    const source = serializeGezelMarkdown(updated);
    await writeFileAtomic(join(gezelDir(this.home, id, this.external), 'gezel.md'), source);
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after settings update`);
    const changed: string[] = [];
    if (patch.provider !== undefined) changed.push('provider');
    if (patch.model !== undefined) changed.push('model');
    if (patch.reasoningEffort !== undefined) changed.push('reasoningEffort');
    if (patch.factualWriting !== undefined) changed.push('factualWriting');
    if (patch.numCtx !== undefined) changed.push('numCtx');
    if (patch.autoRecall !== undefined) changed.push('autoRecall');
    if (patch.retrieval !== undefined) changed.push('retrieval');
    if (patch.font !== undefined) changed.push('font');
    if (patch.sandboxCopilot !== undefined) changed.push('sandboxCopilot');
    if (patch.claudePermissionMode !== undefined) changed.push('claudePermissionMode');
    if (patch.codexPermissionMode !== undefined) changed.push('codexPermissionMode');
    if (patch.tuning !== undefined) changed.push('tuning');
    if (patch.tuningProfile !== undefined) changed.push('tuningProfile');
    if (patch.iconOverride !== undefined) changed.push('iconOverride');
    if (patch.recognition !== undefined) changed.push('recognition');
    if (patch.character !== undefined) changed.push('character');
    if (changed.length > 0) {
      await this.history?.log({
        kind: 'gezel.settings.updated',
        gezelId: detail.id,
        summary: `Updated ${detail.name} settings (${changed.join(', ')})`,
        details: { changed, patch },
      });
    }
    return detail;
  }

  /**
   * Replace the `defaults` map on a fixed-function gezel's frontmatter.
   * Pass `null` to clear it. Throws when the gezel isn't fixed-function
   * — `tool` and `promptKey` are template-owned and not editable from
   * this surface.
   */
  async updateGezelFixedFunctionDefaults(
    id: string,
    defaults: Record<string, unknown> | null,
  ): Promise<GezelDetail> {
    const existing = await this.tryGetGezel(id);
    if (!existing) throw new Error(`agent ${id} not found`);
    const ff = existing.parsed.frontmatter.fixedFunction;
    if (!ff) {
      throw new Error(`agent ${id} is not a fixed-function gezel`);
    }
    const next = {
      ...existing.parsed.frontmatter,
      fixedFunction: {
        ...ff,
        ...(defaults && Object.keys(defaults).length > 0 ? { defaults } : { defaults: undefined }),
      },
    };
    if (next.fixedFunction && next.fixedFunction.defaults === undefined) {
      delete next.fixedFunction.defaults;
    }
    const updated = { ...existing.parsed, frontmatter: next };
    const source = serializeGezelMarkdown(updated);
    await writeFileAtomic(join(gezelDir(this.home, id, this.external), 'gezel.md'), source);
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after defaults update`);
    await this.history?.log({
      kind: 'gezel.settings.updated',
      gezelId: detail.id,
      summary: `Updated ${detail.name} fixed-function defaults`,
      details: { changed: ['fixedFunction.defaults'], defaults: defaults ?? null },
    });
    return detail;
  }

  /**
   * Append a trait to the gezel's frontmatter (the authoritative list of
   * active traits — rendered as the `### Traits` prompt block). Fresh
   * read-modify-write like `updateGezelSettings`. Throws on the visible
   * slot cap (8) and on duplicate normalized text.
   */
  async addGezelTrait(id: string, trait: GezelTrait): Promise<GezelDetail> {
    const existing = await this.tryGetGezel(id);
    if (!existing) throw new Error(`agent ${id} not found`);
    const traits = [...(existing.parsed.frontmatter.traits ?? [])];
    if (traits.length >= 8) {
      throw new Error(`agent ${id} already has 8 traits — retire one first`);
    }
    const normalized = trait.text.trim().toLowerCase();
    if (traits.some((t) => t.text.trim().toLowerCase() === normalized)) {
      throw new Error(`agent ${id} already has an equivalent trait`);
    }
    traits.push(trait);
    const updated = {
      ...existing.parsed,
      frontmatter: { ...existing.parsed.frontmatter, traits },
    };
    await writeFileAtomic(
      join(gezelDir(this.home, id, this.external), 'gezel.md'),
      serializeGezelMarkdown(updated),
    );
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after trait update`);
    await this.history?.log({
      kind: 'gezel.trait.adopted',
      gezelId: detail.id,
      summary: `${detail.name} adopted a trait: ${trait.text}`,
      details: { traitId: trait.id, text: trait.text, source: trait.source ?? 'manual' },
    });
    return detail;
  }

  async removeGezelTrait(id: string, traitId: string): Promise<GezelDetail> {
    const existing = await this.tryGetGezel(id);
    if (!existing) throw new Error(`agent ${id} not found`);
    const traits = existing.parsed.frontmatter.traits ?? [];
    const removed = traits.find((t) => t.id === traitId);
    if (!removed) throw new Error(`agent ${id} has no trait ${traitId}`);
    const next = traits.filter((t) => t.id !== traitId);
    const frontmatter = { ...existing.parsed.frontmatter };
    if (next.length > 0) frontmatter.traits = next;
    else delete frontmatter.traits;
    const updated = { ...existing.parsed, frontmatter };
    await writeFileAtomic(
      join(gezelDir(this.home, id, this.external), 'gezel.md'),
      serializeGezelMarkdown(updated),
    );
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after trait removal`);
    await this.history?.log({
      kind: 'gezel.trait.removed',
      gezelId: detail.id,
      summary: `${detail.name} retired a trait: ${removed.text}`,
      details: { traitId, text: removed.text },
    });
    return detail;
  }

  private async tryGetGezel(id: string): Promise<GezelDetail | null> {
    // Project-local gezels are addressed by an encoded id (`proj__…__…`).
    // Route those to the workspace `.gezel/` store; everything else is a
    // normal global gezel under `~/.gezel/gezels/<id>/`.
    const dec = decodeProjectGezelId(id);
    if (dec) return this.tryGetProjectGezel(dec.projectId, dec.localId);
    const dir = gezelDir(this.home, id, this.external);
    const storageScope = gezelStorageScope(this.home, id, this.external);
    return this.hydrateGezelDetail(id, dir, {
      ...(storageScope === 'machine-shared' ? { storageScope } : {}),
    });
  }

  /**
   * Read a gezel definition from a directory into a `GezelDetail`. Shared
   * by the global path and the project-local path; the only differences
   * are the directory and (for the canonical `@project` gezel) an
   * `aboutOverride` sourced from the workspace instruction file. The
   * poppetje is keyed by `id` — for project-local gezels that's the
   * encoded id, so the face lands in app-data under
   * `~/.gezel/gezels/<encoded-id>/poppetje.json`, never in the repo.
   */
  private async hydrateGezelDetail(
    id: string,
    dir: string,
    opts: {
      aboutOverride?: string;
      scope?: 'project';
      storageScope?: 'machine-shared';
      /** Read from the machine-shared tree, whatever `storageScope` says. */
      inSharedTree?: boolean;
    },
  ): Promise<GezelDetail | null> {
    const mdPath = join(dir, 'gezel.md');
    const aboutPath = join(dir, 'about.md');
    const iconPath = join(dir, 'icon.svg');
    const toolsPath = join(dir, 'tools.md');
    try {
      const [source, s] = await Promise.all([readFile(mdPath, 'utf8'), stat(mdPath)]);
      let parsed = parseGezelMarkdown(source);
      if (opts.storageScope === 'machine-shared' || opts.inSharedTree) {
        // Any local account can write a shared gezel.md; see machine-shared-trust.ts.
        const trusted = withoutSharedGezelAuthority(parsed);
        this.noteIgnoredSharedAuthority(`crew member ${id}`, trusted.ignored);
        parsed = trusted.parsed;
      }
      // about.md is read lazily; if it's missing (older agent) we fall back
      // to an empty string so older agents don't break. The canonical
      // `@project` gezel passes its prompt in via `aboutOverride` (read
      // live from AGENTS.md/CLAUDE.md) and never writes an about.md.
      let about = opts.aboutOverride ?? '';
      if (opts.aboutOverride === undefined) {
        try {
          about = await readFile(aboutPath, 'utf8');
        } catch {
          /* older agent without about.md */
        }
      }
      let icon: string | undefined;
      try {
        icon = sanitizeSvg(await readFile(iconPath, 'utf8')) || undefined;
      } catch {
        /* agent has no icon yet */
      }
      // Optional power-user override file. Absent for the default
      // case (auto-injected `## Tools available this turn` block
      // takes over). Present when the user wants to fully replace
      // the auto listing — see `gezelToolsPath` in core/paths.
      let toolsMd: string | null = null;
      try {
        toolsMd = await readFile(toolsPath, 'utf8');
      } catch {
        /* default — no override file */
      }
      const name = parsed.frontmatter.name;
      // Resolve the poppetje for this gezel — self-heals on first read
      // (generates deterministically from the id, persists, returns).
      // Pass `gender` so the first generation can gate beard/mustache
      // for female gezels. Errors here are non-fatal: the UI falls back
      // to the letter avatar so the gezel still lists.
      let poppetje: import('@bendyline/gezel').Poppetje | undefined;
      try {
        poppetje = await this.poppetjes.get(id, name, parsed.frontmatter.gender);
      } catch (err) {
        log.warn(
          `[store] poppetje resolution failed for ${id}:`,
          err instanceof Error ? err.message : err,
        );
      }
      // Inline the lightweight growth summary (level + pending flag) so
      // roster badges render without N+1 follow-up requests. growth.json
      // is keyed by the (possibly encoded) gezel id under app data, like
      // the poppetje.
      const growth = await this.readGrowthSummary(id);
      return {
        id,
        name,
        description: parsed.frontmatter.description,
        role: parsed.frontmatter.role,
        roleBasedName: parsed.frontmatter.roleBasedName,
        gender: parsed.frontmatter.gender,
        model: parsed.frontmatter.model,
        provider: parsed.frontmatter.provider,
        reasoningEffort: parsed.frontmatter.reasoningEffort,
        factualWriting: parsed.frontmatter.factualWriting,
        writesFactually: resolveFactualWriting({
          ...(parsed.frontmatter.factualWriting !== undefined
            ? { override: parsed.frontmatter.factualWriting }
            : {}),
          ...(parsed.frontmatter.role ? { role: parsed.frontmatter.role } : {}),
          ...(parsed.frontmatter.roleBasedName
            ? { roleBasedName: parsed.frontmatter.roleBasedName }
            : {}),
        }).on,
        numCtx: parsed.frontmatter.numCtx,
        autoRecall: parsed.frontmatter.autoRecall,
        retrieval: parsed.frontmatter.retrieval,
        font: parsed.frontmatter.font,
        voice: parsed.frontmatter.voice,
        ...(parsed.frontmatter.character ? { character: parsed.frontmatter.character } : {}),
        templateId: parsed.frontmatter.templateId,
        templateVersion: parsed.frontmatter.templateVersion,
        sandboxCopilot: parsed.frontmatter.sandboxCopilot,
        claudePermissionMode: parsed.frontmatter.claudePermissionMode,
        codexPermissionMode: parsed.frontmatter.codexPermissionMode,
        fixedFunction: parsed.frontmatter.fixedFunction,
        icon,
        poppetje,
        iconOverride: parsed.frontmatter.iconOverride,
        recognition: parsed.frontmatter.recognition,
        traits: parsed.frontmatter.traits,
        ...(growth ? { growth } : {}),
        ...(opts.scope ? { scope: opts.scope } : {}),
        ...(opts.storageScope ? { storageScope: opts.storageScope } : {}),
        updatedAt: s.mtime.toISOString(),
        parsed,
        about,
        toolsMd,
      };
    } catch (err) {
      if (!isMissingError(err)) this.reportUnreadableGezel(mdPath, err);
      return null;
    }
  }

  /** The last complaint about each unreadable gezel.md. */
  private readonly unreadableGezels = new Map<string, string>();

  /** Logged once per problem: every crew listing reads the file again. */
  private reportUnreadableGezel(path: string, err: unknown): void {
    const reason = err instanceof Error ? err.message : String(err);
    if (this.unreadableGezels.get(path) === reason) return;
    this.unreadableGezels.set(path, reason);
    log.warn(`[store] left out a gezel whose file cannot be read (${path}): ${reason}`);
  }

  /* ─── Project-local gezels (workspace `.gezel/`) ────────────────────── */

  /**
   * Resolve a project-local gezel from its project's workspace `.gezel/`
   * folder. The canonical `@project` gezel (localId `project`) gets its
   * `about` from the live workspace instruction file; other project-local
   * gezels use their own `about.md`.
   */
  private async tryGetProjectGezel(
    projectId: string,
    localId: string,
  ): Promise<GezelDetail | null> {
    let ws: string;
    try {
      ws = await this.projectWorkspaceDir(projectId);
    } catch {
      return null;
    }
    const encodedId = encodeProjectGezelId(projectId, localId);
    const dir = projectLocalGezelDir(ws, localId);
    // A shared project's workspace is in the machine-shared tree too.
    const inSharedTree = projectStorageScope(this.home, projectId) === 'machine-shared';
    if (localId === PROJECT_GEZEL_LOCAL_ID) {
      const about = await this.readProjectInstructionAbout(ws);
      return this.hydrateGezelDetail(encodedId, dir, {
        aboutOverride: about ?? '',
        scope: 'project',
        inSharedTree,
      });
    }
    return this.hydrateGezelDetail(encodedId, dir, { scope: 'project', inSharedTree });
  }

  /** Read the `.gezel/project.json` about-source mapping, if present. */
  private async readProjectLocalConfig(ws: string): Promise<ProjectLocalConfig | null> {
    try {
      const raw = await readFile(projectLocalConfigFile(ws), 'utf8');
      return ProjectLocalConfigSchema.parse(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  /**
   * Resolve the live `@project` prompt from the workspace-root instruction
   * files, honoring the `.gezel/project.json` merge mode. Precedence:
   * AGENTS.md > CLAUDE.md > .github/copilot-instructions.md. Returns null
   * when none are present.
   */
  private async readProjectInstructionAbout(ws: string): Promise<string | null> {
    const order = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md'] as const;
    const present: Array<{ file: string; content: string }> = [];
    for (const file of order) {
      try {
        const content = await readFile(join(ws, file), 'utf8');
        present.push({ file, content });
      } catch {
        /* absent */
      }
    }
    if (present.length === 0) return null;
    const config = await this.readProjectLocalConfig(ws);
    if ((config?.mergeMode ?? 'primary') === 'concat') {
      return present.map((p) => `## Source: ${p.file}\n\n${p.content.trim()}`).join('\n\n---\n\n');
    }
    const chosen = config?.sourceFile
      ? (present.find((p) => p.file === config.sourceFile) ?? present[0]!)
      : present[0]!;
    return chosen.content;
  }

  /** Persist the `.gezel/project.json` about-source mapping. Gated like any workspace write. */
  async writeProjectLocalConfig(projectId: string, config: ProjectLocalConfig): Promise<void> {
    const gate = await this.assertWorkspaceWritable(projectId);
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    await mkdir(projectLocalRoot(gate.workspaceDir), { recursive: true });
    await writeFileAtomic(
      projectLocalConfigFile(gate.workspaceDir),
      `${JSON.stringify(ProjectLocalConfigSchema.parse(config), null, 2)}\n`,
    );
  }

  /**
   * Read `.gezel/imports.json` provenance; returns an empty ledger when
   * absent. Throws when it is there and cannot be read: with no ledger every
   * skill counts as new, and is imported again over the craftbook the person
   * may have edited since.
   */
  async readImportProvenance(projectId: string): Promise<ImportProvenance> {
    const stored = await this.readWorkspaceLedger(projectId, projectLocalImportsFile, (value) =>
      ImportProvenanceSchema.parse(value),
    );
    return stored ?? { version: 1, craftbooks: {} };
  }

  /**
   * One of the `.gezel/*.json` ledgers, or null when there is none. A damaged
   * one is not set aside the way {@link readJsonToUpdate} does: it lies in the
   * person's own folder, often under git, where a merge can leave both
   * versions in it for them to settle.
   */
  private async readWorkspaceLedger<T>(
    projectId: string,
    fileIn: (workspaceDir: string) => string,
    parse: (value: unknown) => T,
  ): Promise<T | null> {
    const ws = await this.projectWorkspaceDir(projectId).catch(() => null);
    if (!ws) return null;
    const file = fileIn(ws);
    const raw = await readFileIfPresent(file);
    if (raw === null) return null;
    try {
      return parse(JSON.parse(raw));
    } catch {
      throw new HttpStatusError(
        `"${relative(ws, file).replaceAll('\\', '/')}" is damaged, so nothing was imported. Fix the file, or delete it to start over.`,
        409,
      );
    }
  }

  /** Persist `.gezel/imports.json` provenance. Gated. */
  async writeImportProvenance(projectId: string, prov: ImportProvenance): Promise<void> {
    const gate = await this.assertWorkspaceWritable(projectId);
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    await mkdir(projectLocalRoot(gate.workspaceDir), { recursive: true });
    await writeFileAtomic(
      projectLocalImportsFile(gate.workspaceDir),
      `${JSON.stringify(ImportProvenanceSchema.parse(prov), null, 2)}\n`,
    );
  }

  /** Read `.gezel/pending-imports.json` review queue; empty when absent, and throws when unreadable. */
  async readPendingImports(projectId: string): Promise<PendingImports> {
    const stored = await this.readWorkspaceLedger(
      projectId,
      projectLocalPendingImportsFile,
      (value) => PendingImportsSchema.parse(value),
    );
    return stored ?? { version: 1, items: [] };
  }

  /** Persist `.gezel/pending-imports.json` review queue. Gated. */
  async writePendingImports(projectId: string, pending: PendingImports): Promise<void> {
    const gate = await this.assertWorkspaceWritable(projectId);
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    await mkdir(projectLocalRoot(gate.workspaceDir), { recursive: true });
    await writeFileAtomic(
      projectLocalPendingImportsFile(gate.workspaceDir),
      `${JSON.stringify(PendingImportsSchema.parse(pending), null, 2)}\n`,
    );
  }

  /**
   * Read the project-type overlay manifest (which seed files the applied
   * type deployed, and their app-owned content hashes). Per-machine state in
   * the private sidecar — deliberately NOT workspace-gated, so drift can be
   * reported even on a read-only workspace. Null when never applied here;
   * throws when it is there and cannot be read, because it says which files
   * the person has edited and every apply writes it anew.
   */
  async readProjectTypeOverlay(projectId: string): Promise<ProjectTypeOverlay | null> {
    return readJsonToUpdate(
      projectTypeOverlayFile(this.home, projectId),
      (value): ProjectTypeOverlay => ProjectTypeOverlaySchema.parse(value),
    );
  }

  async writeProjectTypeOverlay(projectId: string, overlay: ProjectTypeOverlay): Promise<void> {
    await mkdir(projectPrivateDir(this.home, projectId), { recursive: true });
    await writeFileAtomic(
      projectTypeOverlayFile(this.home, projectId),
      `${JSON.stringify(ProjectTypeOverlaySchema.parse(overlay), null, 2)}\n`,
    );
  }

  /**
   * Create a project-local gezel in the workspace `.gezel/gezels/` folder.
   * Mirrors {@link createGezel} (same identity helpers + poppetje
   * generation) but targets the repo-travelling store. For the canonical
   * `@project` gezel (`canonical: true`) the localId is fixed to `project`
   * and no `about.md` is written — the prompt is read live from the
   * workspace instruction file.
   */
  async createProjectGezel(
    projectId: string,
    rawInput: {
      name: string;
      localId?: string;
      canonical?: boolean;
      description?: string;
      role?: string;
      gender?: GezelGender;
      model?: string;
      provider?: ProviderName;
      about?: string;
      frontmatter?: Partial<GezelFrontmatter>;
    },
  ): Promise<GezelDetail> {
    const input = {
      ...rawInput,
      ...(rawInput.role ? { role: plainRoleTitle(rawInput.role) } : {}),
      ...(rawInput.about ? { about: plainRoleProse(rawInput.about, rawInput.role) } : {}),
    };
    const gate = await this.assertWorkspaceWritable(projectId);
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const ws = gate.workspaceDir;
    const localId = input.canonical
      ? PROJECT_GEZEL_LOCAL_ID
      : input.localId || (await freeProjectGezelId(ws, input.name));
    // Two people named the same, or a second copy of one, used to land in one
    // folder, and the newcomer's prompt replaced the first one's.
    if (!input.canonical && (await isPresent(projectLocalGezelDir(ws, localId)))) {
      throw new HttpStatusError(`This project already has a gezel with the id "${localId}".`, 409);
    }
    const encodedId = encodeProjectGezelId(projectId, localId);
    const dir = projectLocalGezelDir(ws, localId);
    await mkdir(dir, { recursive: true });
    const roleBasedName = await this.computeRoleBasedName(input.role);
    const gender = input.gender ?? inferGenderForName(input.name);
    const callerVoice = input.frontmatter?.voice;
    const voice =
      callerVoice && isValidKokoroVoice(callerVoice)
        ? callerVoice
        : pickKokoroVoiceForGender(gender, { seed: stringSeed(encodedId) });
    const source = defaultAgentMarkdown({
      id: encodedId,
      name: input.name,
      description: input.description,
      role: input.role,
      roleBasedName,
      gender,
      voice,
      character: input.frontmatter?.character ?? seedCharacter(encodedId),
      model: input.model,
      extraFrontmatter: {
        ...(input.provider ? { provider: input.provider } : {}),
        ...input.frontmatter,
      },
    });
    await writeFileAtomic(join(dir, 'gezel.md'), source);
    if (!input.canonical) {
      await writeFileAtomic(join(dir, 'about.md'), input.about ?? defaultAboutMarkdown(input.role));
    }
    // Poppetje lands in app-data keyed by the encoded id (not the repo).
    await this.poppetjes.get(encodedId, input.name, gender);
    const detail = await this.tryGetProjectGezel(projectId, localId);
    if (!detail) throw new Error(`failed to create project gezel ${encodedId}`);
    await this.history?.log({
      kind: 'gezel.created',
      gezelId: encodedId,
      summary: `Created ${detail.name}${detail.role ? ` · ${detail.role}` : ''} for this project`,
      details: { projectId, localId, canonical: input.canonical === true },
    });
    return detail;
  }

  /** Overwrite a project-local gezel's raw `gezel.md` (identity edits). */
  async updateProjectGezelMarkdown(
    projectId: string,
    localId: string,
    source: string,
  ): Promise<GezelDetail> {
    const gate = await this.assertWorkspaceWritable(projectId);
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const dir = projectLocalGezelDir(gate.workspaceDir, localId);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(join(dir, 'gezel.md'), source);
    const detail = await this.tryGetProjectGezel(projectId, localId);
    if (!detail) throw new Error(`project gezel ${projectId}/${localId} not found after update`);
    return detail;
  }

  /** Overwrite a (non-canonical) project-local gezel's `about.md`. */
  async updateProjectGezelAbout(
    projectId: string,
    localId: string,
    about: string,
  ): Promise<GezelDetail> {
    if (localId === PROJECT_GEZEL_LOCAL_ID) {
      throw new Error(
        'the @project prompt is the workspace instruction file (AGENTS.md/CLAUDE.md); edit that file instead',
      );
    }
    const gate = await this.assertWorkspaceWritable(projectId);
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const dir = projectLocalGezelDir(gate.workspaceDir, localId);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(join(dir, 'about.md'), about);
    const detail = await this.tryGetProjectGezel(projectId, localId);
    if (!detail)
      throw new Error(`project gezel ${projectId}/${localId} not found after about update`);
    return detail;
  }

  /** Remove a project-local gezel's workspace definition. App-data (poppetje/sessions) is left as-is. */
  async deleteProjectGezel(projectId: string, localId: string): Promise<void> {
    const gate = await this.assertWorkspaceWritable(projectId);
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const dir = projectLocalGezelDir(gate.workspaceDir, localId);
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      /* already absent */
    }
  }

  // ---------- gezel icons ----------

  async readGezelIcon(id: string): Promise<string | null> {
    const iconPath = join(gezelDir(this.home, id, this.external), 'icon.svg');
    try {
      return sanitizeSvg(await readFile(iconPath, 'utf8')) || null;
    } catch {
      return null;
    }
  }

  async writeGezelIcon(id: string, svg: string): Promise<GezelDetail> {
    const sanitizedSvg = sanitizeSvg(svg);
    if (!sanitizedSvg) throw new Error('invalid SVG icon');
    const dir = gezelDir(this.home, id, this.external);
    const iconPath = join(dir, 'icon.svg');
    const historyDir = join(dir, 'icons');
    await mkdir(historyDir, { recursive: true });
    // Archive the existing icon (if any) into history.
    try {
      const existing = sanitizeSvg(await readFile(iconPath, 'utf8'));
      if (existing) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await writeFileAtomic(join(historyDir, `${stamp}.svg`), existing);
      }
    } catch {
      /* no existing icon */
    }
    // Prune history to last 5.
    const entries = await safeReaddir(historyDir);
    const svgs = entries.filter((e) => e.endsWith('.svg')).sort();
    const excess = svgs.length - 5;
    if (excess > 0) {
      for (let i = 0; i < excess; i++) {
        const name = svgs[i];
        if (name) {
          try {
            await writeFile(join(historyDir, name), ''); // clear first for safety
          } catch {
            /* ignore */
          }
          try {
            const { unlink } = await import('node:fs/promises');
            await unlink(join(historyDir, name));
          } catch {
            /* ignore */
          }
        }
      }
    }
    await writeFileAtomic(iconPath, sanitizedSvg);
    const detail = await this.getGezel(id);
    if (!detail) throw new Error(`agent ${id} not found after icon update`);
    await this.history?.log({
      kind: 'icon.generated',
      gezelId: detail.id,
      summary: `Updated ${detail.name}'s icon`,
      details: { bytes: sanitizedSvg.length },
    });
    return detail;
  }

  async listGezelIconHistory(
    id: string,
  ): Promise<{ current: string | null; history: Array<{ timestamp: string; svg: string }> }> {
    const dir = gezelDir(this.home, id, this.external);
    const historyDir = join(dir, 'icons');
    const current = await this.readGezelIcon(id);
    const entries = await safeReaddir(historyDir);
    const history: Array<{ timestamp: string; svg: string }> = [];
    for (const name of entries) {
      if (!name.endsWith('.svg')) continue;
      const timestamp = name.slice(0, -4);
      try {
        const svg = sanitizeSvg(await readFile(join(historyDir, name), 'utf8'));
        if (svg) history.push({ timestamp, svg });
      } catch {
        /* skip unreadable */
      }
    }
    // Newest-first.
    history.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
    return { current, history };
  }

  async revertGezelIcon(id: string, timestamp: string): Promise<GezelDetail> {
    const dir = gezelDir(this.home, id, this.external);
    const historyDir = join(dir, 'icons');
    // Basic path safety: strip any separators.
    const safeStamp = timestamp.replace(/[/\\]/g, '');
    const historicalPath = join(historyDir, `${safeStamp}.svg`);
    let svg: string;
    try {
      svg = await readFile(historicalPath, 'utf8');
    } catch {
      throw new Error(`icon variant ${timestamp} not found for agent ${id}`);
    }
    const detail = await this.writeGezelIcon(id, svg);
    await this.history?.log({
      kind: 'icon.reverted',
      gezelId: detail.id,
      summary: `Reverted ${detail.name}'s icon to ${timestamp}`,
      details: { timestamp },
    });
    return detail;
  }

  // ---------- projects ----------

  async listProjects(): Promise<Project[]> {
    const p = gezelPaths(this.home);
    const shared = activeMachineSharedHome();
    const [userDirs, sharedDirs] = await Promise.all([
      safeReaddir(p.projects),
      shared ? safeReaddir(join(shared, 'projects')) : Promise.resolve([]),
    ]);
    const localDefinitions = new Set<string>();
    for (const id of userDirs) {
      try {
        await stat(join(p.projects, id, 'project.json'));
        localDefinitions.add(id);
      } catch {
        // A definition-less leftover must not hide a migrated project.
      }
    }
    const dirs = Array.from(
      new Set([...localDefinitions, ...sharedDirs.filter((id) => !localDefinitions.has(id))]),
    ).filter(isSafeEntityId);
    const metas = await Promise.all(dirs.map((id) => this.tryGetProjectMeta(id)));
    const projects = metas.filter((m): m is Project => m !== null);
    projects.sort((a, b) => a.name.localeCompare(b.name));
    return projects;
  }

  /**
   * Resolve the live, direct project links for a source project. Stale ids are
   * ignored defensively and the shared library never appears here because it
   * is an implicit search source with its own document-tool boundary.
   */
  async linkedProjectIds(id: string): Promise<string[]> {
    const source = await this.tryGetProjectMeta(id);
    if (!source || isSharedLibraryProject(source)) return [];
    const resolved: string[] = [];
    for (const linkedId of source.linkedProjectIds ?? []) {
      if (linkedId === id || resolved.includes(linkedId)) continue;
      const target = await this.tryGetProjectMeta(linkedId);
      if (!target || isSharedLibraryProject(target)) continue;
      resolved.push(linkedId);
    }
    return resolved;
  }

  /** Server-side authorization backstop for linked-workspace requests. */
  async projectLinksTo(sourceProjectId: string, targetProjectId: string): Promise<boolean> {
    if (sourceProjectId === targetProjectId) return false;
    return (await this.linkedProjectIds(sourceProjectId)).includes(targetProjectId);
  }

  async createProject(
    input: {
      name: string;
      description?: string;
      /** Explicit maker's-mark override; missing inherits from the project type. */
      icon?: ProjectIconId;
      /** Written to documents/about.md at creation. */
      about?: string;
      /** Written to documents/missionObjectives.md at creation. */
      missionObjectives?: string;
      workingDir?: string;
      /** `crew` (default) or `solo`. Persisted to `project.json`. */
      mode?: 'crew' | 'solo';
      /** Missing/true indexes the workspace; false opts the project out. */
      indexingEnabled?: boolean;
      /** Optional GitHub link. Just `{ url }` at creation; `branch` /
       *  `checkoutDir` / `lastSyncedAt` are populated later by the
       *  GitHub manager once a clone runs. */
      github?: { url: string };
    },
    opts?: {
      /** Internal transaction hook: preselect an already-collision-checked id. */
      id?: string;
    },
  ): Promise<ProjectDetail> {
    const release = await this.acquireProjectCreationLock();
    try {
      if (input.workingDir) this.assertSafeWorkingDir(input.workingDir);
      const id =
        opts?.id ?? (await this.uniqueProjectId(slugify(input.name) || randomUUID().slice(0, 8)));
      if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
        throw new Error(`invalid project id "${id}"`);
      }
      const localDir = projectStorageDir(this.home, id);
      const externalDir = projectDir(this.home, id, this.external);
      await mkdir(localDir, { recursive: true });
      await mkdir(externalDir, { recursive: true });
      await mkdir(projectArtifactsDir(this.home, id, this.external), { recursive: true });
      await mkdir(join(localDir, 'workspace'), { recursive: true });
      await mkdir(join(localDir, 'workdir'), { recursive: true });
      await writeFileAtomic(
        join(localDir, 'package.json'),
        `${JSON.stringify({ name: `gezel-project-${id}`, private: true, version: '0.0.0' }, null, 2)}\n`,
      );
      // No Node + TypeScript template here: an invoice or a trip plan has no
      // use for package.json. Code projects get it once their type is known
      // (project-type/create.ts), and every other workspace gets it just
      // before its first Node tool runs (`ensureWorkspaceTemplate`).
      let github: ProjectGitHub | undefined = input.github?.url
        ? { url: input.github.url }
        : undefined;
      if (input.workingDir) {
        github = (await autoDetectGitHubLink(input.workingDir, github)) ?? github;
      }
      const project: Project = {
        id,
        name: input.name,
        description: input.description,
        ...(input.icon ? { icon: input.icon } : {}),
        ...(input.workingDir ? { workingDir: input.workingDir } : {}),
        // Opening an existing folder is an intake action, not a declaration
        // that its objectives are ready for active supervision. Keep the
        // Meester quiet until the user explicitly opts this project back in.
        ...(input.workingDir ? { nudgeConfig: { enabled: false } } : {}),
        ...(input.mode && input.mode !== 'crew' ? { mode: input.mode } : {}),
        ...(input.indexingEnabled !== undefined ? { indexingEnabled: input.indexingEnabled } : {}),
        ...(github ? { github } : {}),
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      await this.writeProjectMeta(project);
      // Required metadata per the new schema — any caller going through
      // `CreateProjectRequestSchema` supplies both. Keep them as *optional*
      // at the Store boundary so internal callers (e.g. `ensureDefaultProject`)
      // that don't need a full about can still create a blank project.
      if (input.about) {
        await this.writeProjectDoc(id, 'about.md', input.about);
      }
      if (input.missionObjectives) {
        await this.writeProjectDoc(id, 'missionObjectives.md', input.missionObjectives);
      }
      await this.history?.log({
        kind: 'project.created',
        projectId: id,
        summary: `Created project "${project.name}"`,
        details: {
          name: project.name,
          description: project.description,
          icon: project.icon,
          workingDir: project.workingDir,
          ...(project.indexingEnabled !== undefined
            ? { indexingEnabled: project.indexingEnabled }
            : {}),
          ...(project.github?.url ? { githubUrl: project.github.url } : {}),
        },
      });
      return {
        ...project,
        packages: [],
        ...(input.about ? { about: input.about } : {}),
        ...(input.missionObjectives ? { missionObjectives: input.missionObjectives } : {}),
      };
    } finally {
      release();
    }
  }

  private async uniqueProjectId(base: string): Promise<string> {
    // Guard on the project *directory*, not just `project.json`: a safe-deleted
    // project leaves its workspace/artifacts behind under the old id, so a
    // later same-named project must claim a fresh id rather than mkdir over
    // (and re-adopt) those orphaned files. See {@link deleteProject}.
    if (!(await pathExists(projectStorageDir(this.home, base)))) return base;
    for (let i = 2; i < 10000; i++) {
      const candidate = `${base}-${i}`;
      if (!(await pathExists(projectStorageDir(this.home, candidate)))) return candidate;
    }
    throw new Error(`project id collision overflow for "${base}"`);
  }

  async getProject(id: string): Promise<ProjectDetail | null> {
    const meta = await this.tryGetProjectMeta(id);
    if (!meta) return null;
    const packages = await this.readInstalledPackages(id);
    const [about, missionObjectives] = await Promise.all([
      this.readProjectDoc(id, 'about.md'),
      this.readProjectDoc(id, 'missionObjectives.md'),
    ]);
    return {
      ...meta,
      packages,
      ...(about !== null ? { about } : {}),
      ...(missionObjectives !== null ? { missionObjectives } : {}),
    };
  }

  /**
   * Cheap metadata-only read for workspace-index admission gates. Avoids the
   * package/about/mission reads performed by `getProject` on hot status and
   * background-refresh paths.
   */
  async projectIndexingEnabled(id: string): Promise<boolean> {
    const meta = await this.tryGetProjectMeta(id);
    return meta?.indexingEnabled !== false;
  }

  /**
   * Read durable lifecycle state for indexed findings in one project. Throws
   * when the file is there but cannot be read.
   */
  async readProjectFindingLifecycle(id: string): Promise<ProjectFindingLifecycle> {
    return (await this.readFindingLifecycleFile(id)).findings;
  }

  private async readFindingLifecycleFile(id: string): Promise<StoredFindingLifecycle> {
    const file = projectFindingLifecycleFile(this.home, id);
    return (await readJsonToUpdate(file, storedFindingLifecycle)) ?? { findings: {}, unread: {} };
  }

  private async writeProjectFindingLifecycle(
    id: string,
    { findings, unread }: StoredFindingLifecycle,
  ): Promise<void> {
    const body: ProjectFindingLifecycleFile = {
      version: 1,
      findings: { ...unread, ...findings },
    };
    await writeFileAtomic(
      projectFindingLifecycleFile(this.home, id),
      `${JSON.stringify(body, null, 2)}\n`,
    );
  }

  async setProjectFindingStatus(
    id: string,
    fingerprint: string,
    status: ProjectFindingStatus,
    taskRef?: string,
  ): Promise<void> {
    await this.withFindingLifecycleLock(id, async () => {
      const stored = await this.readFindingLifecycleFile(id);
      stored.findings[fingerprint] = {
        status,
        ...(taskRef ? { taskRef } : {}),
        ...(status === 'resolved' ? { resolvedAt: nowIso() } : {}),
      };
      await this.writeProjectFindingLifecycle(id, stored);
    });
  }

  async settleProjectFindingsForTask(
    id: string,
    taskRef: string,
    outcome: 'complete' | 'canceled',
  ): Promise<number> {
    return this.withFindingLifecycleLock(id, async () => {
      const stored = await this.readFindingLifecycleFile(id);
      const { findings } = stored;
      let changed = 0;
      for (const [fingerprint, row] of Object.entries(findings)) {
        if (row.taskRef !== taskRef || row.status !== 'in_progress') continue;
        findings[fingerprint] =
          outcome === 'complete'
            ? { status: 'resolved', taskRef, resolvedAt: nowIso() }
            : { status: 'open' };
        changed++;
      }
      if (changed > 0) await this.writeProjectFindingLifecycle(id, stored);
      return changed;
    });
  }

  /** Remove lifecycle rows after a completed scan proves a finding is gone. */
  async reconcileProjectFindingLifecycle(id: string, liveFingerprints: Set<string>): Promise<void> {
    await this.withFindingLifecycleLock(id, async () => {
      const stored = await this.readFindingLifecycleFile(id);
      const { findings } = stored;
      let changed = false;
      for (const fingerprint of Object.keys(findings)) {
        if (liveFingerprints.has(fingerprint)) continue;
        delete findings[fingerprint];
        changed = true;
      }
      if (changed) await this.writeProjectFindingLifecycle(id, stored);
    });
  }

  observeProjectBoekwachterReviews(
    id: string,
    observations: readonly BoekwachterReviewObservation[],
  ): Promise<void> {
    return this.boekwachterIssues.observeProjectBoekwachterReviews(id, observations);
  }

  listProjectBoekwachterIssues(id: string): Promise<ProjectBoekwachterIssueRecord[]> {
    return this.boekwachterIssues.listProjectBoekwachterIssues(id);
  }

  getProjectBoekwachterIssue(
    id: string,
    ref: string,
  ): Promise<ProjectBoekwachterIssueRecord | null> {
    return this.boekwachterIssues.getProjectBoekwachterIssue(id, ref);
  }

  updateProjectBoekwachterIssue(
    ...args: Parameters<BoekwachterIssueStore['updateProjectBoekwachterIssue']>
  ): Promise<ProjectBoekwachterIssueRecord | null> {
    return this.boekwachterIssues.updateProjectBoekwachterIssue(...args);
  }

  settleProjectBoekwachterIssuesForTask(
    ...args: Parameters<BoekwachterIssueStore['settleProjectBoekwachterIssuesForTask']>
  ): Promise<number> {
    return this.boekwachterIssues.settleProjectBoekwachterIssuesForTask(...args);
  }

  settleProjectBoekwachterIssuesForProposal(
    ...args: Parameters<BoekwachterIssueStore['settleProjectBoekwachterIssuesForProposal']>
  ): Promise<{ resolved: number; reopened: number }> {
    return this.boekwachterIssues.settleProjectBoekwachterIssuesForProposal(...args);
  }

  private async withFindingLifecycleLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return this.findingLifecycleLocks.run(id, fn);
  }

  /**
   * Persist project metadata through one compatibility boundary. Any write to
   * a legacy project transparently replaces `allowGezelWrites` with the named
   * managed-write policy, so old input remains readable without letting the
   * deprecated field spread through newly written project files.
   */
  private async writeProjectMeta(project: Project): Promise<void> {
    const { allowGezelWrites, ...current } = project;
    const normalized: Project = {
      ...current,
      ...(current.managedWorkspaceWritePolicy
        ? {}
        : allowGezelWrites === true
          ? { managedWorkspaceWritePolicy: 'allow' }
          : allowGezelWrites === false
            ? { managedWorkspaceWritePolicy: 'deny' }
            : {}),
    };
    // Every project.json write passes here, so this is where a shared project
    // refuses a folder, a credential grant or an agent permission, whichever
    // method tried to set it. Reads never return them, so only a new value
    // can trip this.
    if (projectStorageScope(this.home, normalized.id) === 'machine-shared') {
      assertNoSharedProjectAuthority(normalized);
    }
    await writeFileAtomic(
      projectMetaFile(this.home, normalized.id),
      `${JSON.stringify(normalized, null, 2)}\n`,
    );
  }

  /**
   * Per-project lock shared by every project.json read-modify-write path.
   * Settings, classification, roster bookkeeping, scheduler nudge state, and
   * Git sync metadata can all land concurrently. Atomic file replacement
   * prevents torn JSON, but only this full-cycle lock prevents a later writer
   * from silently restoring the stale fields it read before another write.
   */
  private readonly projectUpdateLocks = new KeyedLock();

  async touchProject(id: string): Promise<void> {
    // Serialized per project AND best-effort. Every workspace write ends in
    // this updatedAt bump, so a burst of writes (an agent or the eval corpus
    // seeder creating hundreds of files) raced read-modify-write renames of
    // the same project.json — EPERM on Windows (rename over a path another
    // rename holds), silently-lost bumps elsewhere. And the caller's actual
    // write already succeeded by the time we run: a failed TIMESTAMP bump
    // must never convert that success into a 500.
    await this.projectUpdateLocks.run(id, async () => {
      try {
        const meta = await this.tryGetProjectMeta(id);
        if (!meta) return;
        const updated: Project = { ...meta, updatedAt: nowIso() };
        await this.writeProjectMeta(updated);
      } catch (err) {
        log.warn(
          `touchProject(${id}) failed (updatedAt bump only — the triggering write succeeded):`,
          err instanceof Error ? err.message : err,
        );
      }
    });
  }

  /**
   * A project `workingDir` is settable by the model (via `update_project`)
   * and flows into spawn cwds, git operations, and the OS "reveal in file
   * manager" launcher. Reject values that are never a legitimate path:
   * control characters (NUL / newline / CR are classic argument- and
   * log-injection vectors) and non-absolute paths. The reveal launcher
   * also uses execFile + argv, so this is defense-in-depth, not the sole
   * guard against the original `exec("open \"${dir}\"")` injection.
   */
  private assertSafeWorkingDir(workingDir: string): void {
    if (workingDir === '') return;
    for (let i = 0; i < workingDir.length; i++) {
      if (workingDir.charCodeAt(i) < 0x20) {
        throw new Error('workingDir must not contain control characters');
      }
    }
    if (!isAbsolute(workingDir)) {
      throw new Error('workingDir must be an absolute path');
    }
  }

  async updateProjectWorkingDir(id: string, workingDir?: string): Promise<ProjectDetail> {
    if (typeof workingDir === 'string') this.assertSafeWorkingDir(workingDir);
    return this.projectUpdateLocks.run(id, async () => {
      const meta = await this.tryGetProjectMeta(id);
      if (!meta) throw new Error(`project ${id} not found`);
      // Same auto-link as updateProject — pointing workingDir at an
      // existing github clone wires up the github link without an extra
      // round-trip from the UI.
      let nextGitHub = meta.github;
      if (workingDir && workingDir.length > 0) {
        const detected = await autoDetectGitHubLink(workingDir, nextGitHub);
        if (detected) nextGitHub = detected;
      }
      const updated: Project = {
        ...meta,
        workingDir: workingDir || undefined,
        ...(nextGitHub !== meta.github ? { github: nextGitHub } : {}),
        updatedAt: nowIso(),
      };
      // A write grant was given for the old folder; a new one starts read-only.
      if ((workingDir || undefined) !== meta.workingDir) {
        delete updated.managedWorkspaceWritePolicy;
        delete updated.allowGezelWrites;
      }
      await this.writeProjectMeta(updated);
      const detail = await this.getProject(id);
      if (!detail) throw new Error(`project ${id} not found after update`);
      return detail;
    });
  }

  /**
   * Patch any subset of project metadata. `workingDir: null` clears the
   * external path (falls back to internal); omit the key to leave it alone.
   * `github: null` unlinks the repo entirely; passing `{ url, branch? }`
   * links/relinks (the link is a user-supplied claim — actual cloning is
   * driven separately by the GitManager).
   */
  /**
   * The project's own icon art: a mark a model drew (SVG text, sanitized by
   * the caller) or a picture the person uploaded (bytes whose format the
   * caller sniffed). One file beside `project.json`; a new one replaces the
   * old, whatever its format.
   */
  async writeProjectIconArt(
    id: string,
    art:
      | { kind: 'drawn'; svg: string }
      | { kind: 'image'; format: ProjectIconImageFormat; bytes: Uint8Array },
  ): Promise<ProjectDetail> {
    if (!(await this.getProject(id))) throw new Error(`project ${id} not found`);
    const format = art.kind === 'drawn' ? 'svg' : art.format;
    const file = projectIconArtFile(this.home, id, format);
    await this.removeProjectIconArtFiles(id);
    await writeFileAtomic(file, art.kind === 'drawn' ? art.svg : Buffer.from(art.bytes));
    return this.updateProject(id, {
      customIcon: { kind: art.kind, format, updatedAt: nowIso() },
    });
  }

  /** The stored art and its format, or null when the project has none. */
  async readProjectIconArt(
    id: string,
  ): Promise<{ format: ProjectCustomIconFormat; bytes: Buffer } | null> {
    const project = await this.getProject(id);
    const format = project?.customIcon?.format;
    if (!format) return null;
    try {
      return { format, bytes: await readFile(projectIconArtFile(this.home, id, format)) };
    } catch {
      return null;
    }
  }

  /** Drop the project's own art; its mark shows again. */
  async clearProjectIconArt(id: string): Promise<ProjectDetail> {
    return this.updateProject(id, { customIcon: null });
  }

  private async removeProjectIconArtFiles(id: string): Promise<void> {
    await Promise.all(
      ProjectCustomIconFormatSchema.options.map((format) =>
        rm(projectIconArtFile(this.home, id, format), { force: true }),
      ),
    );
  }

  async updateProject(
    id: string,
    patch: {
      name?: string;
      description?: string;
      /** Explicit maker's-mark override; null resumes type inheritance. */
      icon?: ProjectIconId | null;
      /**
       * The record of the project's own icon art; null drops it. Internal:
       * only the icon-art methods below pass it, after the file is in place.
       * Choosing a mark (`icon`, including null) drops the art as well.
       */
      customIcon?: ProjectCustomIcon | null;
      workingDir?: string | null;
      voormanGezelId?: string | null;
      /** Replaces this project's one-way linked-project set. */
      linkedProjectIds?: string[];
      voormanAutoAssignedAt?: string;
      about?: string;
      missionObjectives?: string;
      github?: { url?: string; branch?: string } | null;
      /** External-data connector bindings — `null` clears them. */
      connectors?: import('@bendyline/gezel').ProjectConnectorBinding[] | null;
      managedWorkspaceWritePolicy?: ProjectManagedWorkspaceWritePolicy;
      /** @deprecated Compatibility input; translated into the named policy. */
      allowGezelWrites?: boolean;
      codexPermissionMode?: import('@bendyline/gezel').CodexPermissionMode;
      claudePermissionMode?: import('@bendyline/gezel').ClaudePermissionMode;
      /** Replaces the stored per-project ambient nudge override. */
      nudgeConfig?: ProjectNudgeConfig;
      /** Which of the user's knowledge catalogs are in scope here. */
      knowledgeCatalogs?: import('@bendyline/gezel').ProjectKnowledgeCatalogs;
      /** Replaces the optional project-tab visibility overrides. */
      tabVisibility?: ProjectTabVisibility;
      /**
       * Output-pane visibility for this project; `null` returns it to the
       * capability-driven default. Deliberately absent from `metaChanged` —
       * it is a view toggle, and logging every click would bury the history
       * view in noise.
       */
      outputPaneVisible?: boolean | null;
      /** Output-page expansion; `null` resets it. Also view state, without history. */
      outputPaneMaximized?: boolean | null;
      /** The project chat's threads bar; missing = hidden. View state, without history. */
      threadsBarVisible?: boolean;
      /** The Views tab's view; `null` resets it. View state, like the above. */
      selectedView?: string | null;
      /** Project shape — `solo` (a single-gezel job/game) vs `crew`. */
      mode?: 'crew' | 'solo';
      /** Custom project-lead label (e.g. checkers → "Opponent"); `null` clears it. */
      leadLabel?: string | null;
      /** Lean-agent profile — minimal tools + prompt for focused single-purpose gezels. */
      leanProfile?: boolean;
      /** Missing/true indexes the workspace; false opts the project out. */
      indexingEnabled?: boolean;
      /** Missing/true allows overnight bug fixing; false opts the project out. */
      nightlyFixesEnabled?: boolean;
      workspaceScriptTimeoutMs?: number;
      status?: 'active' | 'readonly' | 'inactive' | 'stable';
      /** Buried in project navigation. Archiving always forces inactive. */
      archived?: boolean;
      grantedCredentials?: string[];
      credentialAllowedOrigins?: Record<string, string[]>;
      /** `null` clears the user override (back to auto-detection). */
      projectTypeId?: string | null;
      /** `null` clears a detection. */
      detectedProjectType?: { id: string; score: number; scannedAt: string } | null;
      /** Custom project-type provenance stamped on adoption; `null` clears it. */
      projectType?: import('@bendyline/gezel').ProjectTypeProvenance | null;
      /**
       * Merge into the project's shared configuration bag (see core
       * `project-properties.ts`). Empty-string values delete the key;
       * unmentioned keys are untouched.
       */
      properties?: Record<string, string>;
    },
    opts?: {
      /**
       * Keep `updatedAt` as it was. For writes the system makes on its own,
       * such as moving a project to a newer version of its app: `updatedAt`
       * reads as "the person worked here".
       */
      preserveUpdatedAt?: boolean;
    },
  ): Promise<ProjectDetail> {
    return this.projectUpdateLocks.run(id, () => this.updateProjectUnlocked(id, patch, opts));
  }

  private async updateProjectUnlocked(
    id: string,
    patch: Parameters<Store['updateProject']>[1],
    opts?: Parameters<Store['updateProject']>[2],
  ): Promise<ProjectDetail> {
    const meta = await this.tryGetProjectMeta(id);
    if (!meta) throw new Error(`project ${id} not found`);
    if (isSharedLibraryProject(meta)) {
      // Its workingDir is derived from the documents root on every boot, so
      // a direct edit here silently reverts; the library moves through
      // Settings -> Folders. Archiving would strand the Documents area, and
      // a git link makes no sense for a document library.
      if (patch.workingDir !== undefined) {
        throw new Error(
          'the shared library location is managed in Settings → Folders, not on the project',
        );
      }
      if (patch.archived === true) {
        throw new Error('the shared library project cannot be archived');
      }
      if (patch.github) {
        throw new Error('the shared library project cannot be linked to a git repository');
      }
    }
    if (typeof patch.workingDir === 'string') this.assertSafeWorkingDir(patch.workingDir);
    let nextLinkedProjectIds: string[] | undefined;
    if (patch.linkedProjectIds !== undefined) {
      if (isSharedLibraryProject(meta)) {
        throw new Error(
          'the shared library is already available to every project and cannot link projects',
        );
      }
      if (patch.linkedProjectIds.length > 32) {
        throw new Error('a project may link at most 32 other projects');
      }
      if (new Set(patch.linkedProjectIds).size !== patch.linkedProjectIds.length) {
        throw new Error('linkedProjectIds must not contain duplicates');
      }
      for (const linkedId of patch.linkedProjectIds) {
        if (linkedId === id) throw new Error('a project cannot link to itself');
        const target = await this.tryGetProjectMeta(linkedId);
        if (!target) throw new Error(`linked project ${linkedId} not found`);
        if (isSharedLibraryProject(target)) {
          throw new Error('the shared document library is already linked implicitly');
        }
      }
      nextLinkedProjectIds =
        patch.linkedProjectIds.length > 0 ? [...patch.linkedProjectIds] : undefined;
    }
    let nextGitHub = mergeGitHubPatch(meta.github, patch.github);
    // Auto-link: if the user is pointing workingDir at an existing
    // github clone, populate the github link silently (origin URL +
    // checkoutDir). Skip if the user explicitly passed a different
    // github URL in the same patch.
    if (
      typeof patch.workingDir === 'string' &&
      patch.workingDir.length > 0 &&
      patch.github !== null
    ) {
      const detected = await autoDetectGitHubLink(patch.workingDir, nextGitHub);
      if (detected) nextGitHub = detected;
    }
    const nextArchived = patch.archived ?? meta.archived ?? false;
    const nextStatus = nextArchived ? 'inactive' : patch.status;
    const nextManagedWorkspaceWritePolicy =
      patch.managedWorkspaceWritePolicy ??
      (patch.allowGezelWrites === true
        ? 'allow'
        : patch.allowGezelWrites === false
          ? 'deny'
          : undefined);
    const updated: Project = {
      ...meta,
      updatedAt: opts?.preserveUpdatedAt || isViewStateOnlyPatch(patch) ? meta.updatedAt : nowIso(),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.icon === null
        ? { icon: undefined }
        : patch.icon !== undefined
          ? { icon: patch.icon }
          : {}),
      // A mark chosen again (or Automatic) replaces the project's own art.
      ...(patch.customIcon === null || (patch.customIcon === undefined && patch.icon !== undefined)
        ? { customIcon: undefined }
        : patch.customIcon !== undefined
          ? { customIcon: patch.customIcon }
          : {}),
      ...(patch.workingDir === null
        ? { workingDir: undefined }
        : patch.workingDir !== undefined
          ? { workingDir: patch.workingDir }
          : {}),
      ...(patch.voormanGezelId === null
        ? { voormanGezelId: undefined }
        : patch.voormanGezelId !== undefined
          ? { voormanGezelId: patch.voormanGezelId }
          : {}),
      ...(patch.voormanAutoAssignedAt !== undefined
        ? { voormanAutoAssignedAt: patch.voormanAutoAssignedAt }
        : {}),
      ...(patch.linkedProjectIds !== undefined ? { linkedProjectIds: nextLinkedProjectIds } : {}),
      ...(patch.github !== undefined ? { github: nextGitHub } : {}),
      ...(patch.connectors === null
        ? { connectors: undefined }
        : patch.connectors !== undefined
          ? { connectors: patch.connectors }
          : {}),
      ...(nextManagedWorkspaceWritePolicy !== undefined
        ? {
            managedWorkspaceWritePolicy: nextManagedWorkspaceWritePolicy,
            allowGezelWrites: undefined,
          }
        : {}),
      ...(patch.codexPermissionMode !== undefined
        ? { codexPermissionMode: patch.codexPermissionMode }
        : {}),
      ...(patch.claudePermissionMode !== undefined
        ? { claudePermissionMode: patch.claudePermissionMode }
        : {}),
      ...(patch.nudgeConfig !== undefined ? { nudgeConfig: patch.nudgeConfig } : {}),
      ...(patch.knowledgeCatalogs !== undefined
        ? { knowledgeCatalogs: patch.knowledgeCatalogs }
        : {}),
      ...(patch.tabVisibility !== undefined ? { tabVisibility: patch.tabVisibility } : {}),
      ...(patch.outputPaneVisible === null
        ? { outputPaneVisible: undefined }
        : patch.outputPaneVisible !== undefined
          ? { outputPaneVisible: patch.outputPaneVisible }
          : {}),
      ...(patch.outputPaneMaximized !== undefined
        ? { outputPaneMaximized: patch.outputPaneMaximized ?? undefined }
        : {}),
      ...(patch.threadsBarVisible !== undefined
        ? { threadsBarVisible: patch.threadsBarVisible }
        : {}),
      ...(patch.selectedView !== undefined
        ? { selectedView: patch.selectedView ?? undefined }
        : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.leadLabel === null
        ? { leadLabel: undefined }
        : patch.leadLabel !== undefined
          ? { leadLabel: patch.leadLabel }
          : {}),
      ...(patch.leanProfile !== undefined ? { leanProfile: patch.leanProfile } : {}),
      ...(patch.indexingEnabled !== undefined ? { indexingEnabled: patch.indexingEnabled } : {}),
      ...(patch.nightlyFixesEnabled !== undefined
        ? { nightlyFixesEnabled: patch.nightlyFixesEnabled }
        : {}),
      ...(patch.workspaceScriptTimeoutMs !== undefined
        ? { workspaceScriptTimeoutMs: patch.workspaceScriptTimeoutMs }
        : {}),
      ...(nextStatus !== undefined ? { status: nextStatus } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived ? true : undefined } : {}),
      ...(patch.grantedCredentials !== undefined
        ? { grantedCredentials: patch.grantedCredentials }
        : {}),
      ...(patch.credentialAllowedOrigins !== undefined
        ? { credentialAllowedOrigins: patch.credentialAllowedOrigins }
        : {}),
      ...(patch.projectTypeId === null
        ? { projectTypeId: undefined }
        : patch.projectTypeId !== undefined
          ? { projectTypeId: patch.projectTypeId }
          : {}),
      ...(patch.detectedProjectType === null
        ? { detectedProjectType: undefined }
        : patch.detectedProjectType !== undefined
          ? { detectedProjectType: patch.detectedProjectType }
          : {}),
      ...(patch.projectType === null
        ? { projectType: undefined }
        : patch.projectType !== undefined
          ? { projectType: patch.projectType }
          : {}),
      ...(patch.properties !== undefined
        ? { properties: mergeProjectProperties(meta.properties, patch.properties) }
        : {}),
    };
    if (updated.properties && Object.keys(updated.properties).length === 0) {
      delete (updated as Partial<Project>).properties;
    }
    // A write grant was given for the old folder; a new one starts read-only,
    // as it does through updateProjectWorkingDir. Only a grant in this same
    // patch carries over to the new folder.
    if (
      patch.workingDir !== undefined &&
      (patch.workingDir || undefined) !== meta.workingDir &&
      nextManagedWorkspaceWritePolicy === undefined
    ) {
      delete updated.managedWorkspaceWritePolicy;
      delete updated.allowGezelWrites;
    }
    // The marker is how the library is recognized and what keeps its folder
    // fixed; like the phone runtime, an update can neither add nor remove it.
    if (isSharedLibraryProject(meta) !== isSharedLibraryProject(updated)) {
      throw new Error('the shared library identity is managed by Gezel');
    }
    await this.writeProjectMeta(updated);
    if (meta.customIcon && !updated.customIcon) await this.removeProjectIconArtFiles(id);
    if (patch.properties !== undefined) {
      await this.history?.log({
        kind: 'project.properties.updated',
        projectId: id,
        summary: `Project properties updated on "${meta.name}" (${Object.keys(patch.properties).join(', ')})`,
        details: { values: patch.properties },
      });
    }
    if (patch.about !== undefined) {
      await this.writeProjectDoc(id, 'about.md', patch.about);
    }
    if (patch.missionObjectives !== undefined) {
      await this.writeProjectDoc(id, 'missionObjectives.md', patch.missionObjectives);
    }
    const detail = await this.getProject(id);
    if (!detail) throw new Error(`project ${id} not found after update`);
    // Fan out into specific events so the UI and MCP filters can target them.
    const metaChanged: string[] = [];
    if (patch.name !== undefined && patch.name !== meta.name) metaChanged.push('name');
    if (patch.description !== undefined && patch.description !== meta.description)
      metaChanged.push('description');
    if (patch.icon !== undefined && patch.icon !== meta.icon) metaChanged.push('icon');
    if (patch.customIcon !== undefined) metaChanged.push('customIcon');
    if (patch.workingDir !== undefined) metaChanged.push('workingDir');
    if (
      patch.linkedProjectIds !== undefined &&
      !isDeepStrictEqual(nextLinkedProjectIds ?? [], meta.linkedProjectIds ?? [])
    ) {
      metaChanged.push('linkedProjectIds');
    }
    if (
      patch.nudgeConfig !== undefined &&
      !isDeepStrictEqual(patch.nudgeConfig, meta.nudgeConfig)
    ) {
      metaChanged.push('nudgeConfig');
    }
    if (
      patch.tabVisibility !== undefined &&
      !isDeepStrictEqual(patch.tabVisibility, meta.tabVisibility)
    ) {
      metaChanged.push('tabVisibility');
    }
    if (
      patch.indexingEnabled !== undefined &&
      patch.indexingEnabled !== (meta.indexingEnabled !== false)
    ) {
      metaChanged.push('indexingEnabled');
    }
    if (
      patch.nightlyFixesEnabled !== undefined &&
      patch.nightlyFixesEnabled !== (meta.nightlyFixesEnabled !== false)
    ) {
      metaChanged.push('nightlyFixesEnabled');
    }
    if (patch.archived !== undefined && patch.archived !== (meta.archived ?? false)) {
      metaChanged.push('archived');
    }
    if (metaChanged.length > 0) {
      await this.history?.log({
        kind: 'project.updated',
        projectId: id,
        summary: `Updated project "${detail.name}" (${metaChanged.join(', ')})`,
        details: { changed: metaChanged, patch },
      });
    }
    if ((detail.status ?? 'active') !== (meta.status ?? 'active')) {
      const previous = meta.status ?? 'active';
      await this.history?.log({
        kind: 'project.status.changed',
        projectId: id,
        summary: `Project "${detail.name}" status: ${previous} → ${detail.status ?? 'active'}`,
        details: { previousStatus: previous, status: detail.status ?? 'active' },
      });
    }
    if (patch.voormanGezelId !== undefined) {
      // The summary names the gezel — their id is a slug that reads as
      // plumbing in the History view; ids stay in `details`.
      const voormanName = patch.voormanGezelId
        ? ((await this.getGezel(patch.voormanGezelId).catch(() => null))?.name ??
          patch.voormanGezelId)
        : null;
      await this.history?.log({
        kind: 'project.voorman.changed',
        projectId: id,
        summary: voormanName
          ? `Set crew lead of "${detail.name}" to ${voormanName}`
          : `Cleared crew lead of "${detail.name}"`,
        details: {
          previousVoormanGezelId: meta.voormanGezelId,
          voormanGezelId: patch.voormanGezelId,
        },
      });
      // Promoting a gezel to voorman implies project membership. The
      // roster is advisory, so we do this even for solo projects (the
      // Builder is the only member). Idempotent — no-op when the
      // gezel was already on the roster from a prior interaction.
      if (patch.voormanGezelId) {
        await this.addGezelToProjectUnlocked(id, patch.voormanGezelId, {
          source: 'voorman',
        }).catch((err) => {
          log.warn(
            `[store] roster auto-add (voorman) failed for ${id}/${patch.voormanGezelId}:`,
            err,
          );
        });
      }
    }
    if (patch.about !== undefined) {
      await this.history?.log({
        kind: 'project.about.updated',
        projectId: id,
        summary: `Updated about for project "${detail.name}"`,
        details: { bytes: patch.about.length },
      });
    }
    if (patch.missionObjectives !== undefined) {
      await this.history?.log({
        kind: 'project.mission.updated',
        projectId: id,
        summary: `Updated mission objectives for project "${detail.name}"`,
        details: { bytes: patch.missionObjectives.length },
      });
    }
    if (patch.github !== undefined) {
      const previousUrl = meta.github?.url;
      const nextUrl = nextGitHub?.url;
      if (patch.github === null || !nextUrl) {
        if (previousUrl) {
          await this.history?.log({
            kind: 'project.github.unlinked',
            projectId: id,
            summary: `Unlinked GitHub repo from "${detail.name}"`,
            details: { previousUrl },
          });
        }
      } else if (previousUrl !== nextUrl) {
        await this.history?.log({
          kind: 'project.github.linked',
          projectId: id,
          summary: `Linked "${detail.name}" to ${nextUrl}`,
          details: { previousUrl, url: nextUrl, branch: nextGitHub?.branch },
        });
      }
    }
    if (
      nextManagedWorkspaceWritePolicy !== undefined &&
      nextManagedWorkspaceWritePolicy !== projectManagedWorkspaceWritePolicy(meta)
    ) {
      await this.history?.log({
        kind: 'workspace.allow-writes.changed',
        projectId: id,
        summary:
          nextManagedWorkspaceWritePolicy === 'allow'
            ? `Enabled managed workspace writes on "${detail.name}"`
            : nextManagedWorkspaceWritePolicy === 'deny'
              ? `Disabled managed workspace writes on "${detail.name}"`
              : `Reset managed workspace writes to automatic on "${detail.name}"`,
        details: {
          previousPolicy: projectManagedWorkspaceWritePolicy(meta),
          policy: nextManagedWorkspaceWritePolicy,
          workingDir: detail.workingDir,
        },
      });
    }
    if (
      patch.codexPermissionMode !== undefined &&
      patch.codexPermissionMode !== meta.codexPermissionMode
    ) {
      await this.history?.log({
        kind: 'project.updated',
        projectId: id,
        summary: `Set Codex to ${patch.codexPermissionMode} on "${detail.name}"`,
        details: {
          field: 'codexPermissionMode',
          previousValue: meta.codexPermissionMode,
          value: patch.codexPermissionMode,
        },
      });
    }
    if (
      patch.claudePermissionMode !== undefined &&
      patch.claudePermissionMode !== meta.claudePermissionMode
    ) {
      await this.history?.log({
        kind: 'project.updated',
        projectId: id,
        summary: `Set Claude to ${patch.claudePermissionMode} on "${detail.name}"`,
        details: {
          field: 'claudePermissionMode',
          previousValue: meta.claudePermissionMode,
          value: patch.claudePermissionMode,
        },
      });
    }
    return detail;
  }

  /**
   * Delete a project. Two tiers, because the user's own files must never be
   * destroyed silently:
   *
   *   - **Always:** the project record disappears from every listing. When
   *     `removeWorkspace` is falsy we only drop `project.json` — the internal
   *     workspace + artifacts survive on disk (recoverable), and an external
   *     `workingDir` is of course never touched.
   *   - **Opt-in (`removeWorkspace: true`):** the internal workspace +
   *     artifacts + all gezel bookkeeping are permanently removed. This is
   *     honored ONLY when the workspace is gezel-internal. A project pointing
   *     at an external `workingDir` (or a github checkout) never has that
   *     directory removed regardless of the flag — the server is the backstop
   *     for the UI's guess.
   *
   * The surviving directory (safe-delete case) keeps its slot occupied so
   * {@link uniqueProjectId} never re-adopts orphaned files under a later
   * same-named project. The `default` project can't be deleted — the app
   * always needs one.
   */
  async deleteProject(
    id: string,
    opts?: { removeWorkspace?: boolean },
  ): Promise<{
    name: string;
    removedWorkspace: boolean;
    workspaceSource: 'workingDir' | 'githubCheckout' | 'internal';
  }> {
    try {
      return await this.projectUpdateLocks.run(id, () => this.deleteProjectUnlocked(id, opts));
    } finally {
      this.taskFiles.invalidateTaskListing();
    }
  }

  /** The task folders changed outside the task store (a restore, a move): list them again. */
  invalidateTaskListing(): void {
    this.taskFiles.invalidateTaskListing();
  }

  private async deleteProjectUnlocked(
    id: string,
    opts?: { removeWorkspace?: boolean },
  ): Promise<{
    name: string;
    removedWorkspace: boolean;
    workspaceSource: 'workingDir' | 'githubCheckout' | 'internal';
  }> {
    if (id === 'default') {
      throw new ProjectDeleteError('The default project cannot be deleted.', 'default_project');
    }
    const meta = await this.tryGetProjectMeta(id);
    if (!meta) {
      throw new ProjectDeleteError(`project ${id} not found`, 'not_found');
    }
    // Deleting this project would take the Documents area's backing store
    // with it. The library is managed from Settings -> Folders instead.
    if (isSharedLibraryProject(meta)) {
      throw new ProjectDeleteError(
        'The shared library project cannot be deleted — it is the Documents library.',
        'shared_project',
      );
    }
    if (meta.storageScope === 'machine-shared') {
      throw new ProjectDeleteError(
        'Machine-shared projects cannot be removed from an individual account. Shared removal is not available yet.',
        'machine_shared',
      );
    }
    const { source } = this.resolveWorkspaceDir(id, meta);
    const removeWorkspace = !!opts?.removeWorkspace && source === 'internal';

    const localDir = projectStorageDir(this.home, id);
    const externalDir = projectDir(this.home, id, this.external);

    if (removeWorkspace) {
      await rm(externalDir, { recursive: true, force: true });
      if (externalDir !== localDir) {
        await rm(localDir, { recursive: true, force: true });
      }
    } else {
      // Drop only the metadata so the project vanishes from listings while
      // the workspace + artifacts stay on disk for the user to recover.
      await rm(projectMetaFile(this.home, id), { force: true });
    }

    await this.history?.log({
      kind: 'project.deleted',
      projectId: id,
      summary: `Deleted project "${meta.name}"${removeWorkspace ? ' and its workspace' : ''}`,
      details: { name: meta.name, removedWorkspace: removeWorkspace, workspaceSource: source },
    });

    // Links are one-way capabilities. Once the target no longer exists,
    // remove its id from every source project so settings and prompts do not
    // retain a dead capability. Cleanup failure never makes an already-safe
    // deletion look reversible; unresolved ids are ignored by linkedProjectIds.
    const remaining = await this.listProjects().catch(() => []);
    await Promise.all(
      remaining.map(async (project) => {
        if (!(project.linkedProjectIds ?? []).includes(id)) return;
        await this.projectUpdateLocks
          .run(project.id, async () => {
            const current = await this.tryGetProjectMeta(project.id);
            if (!current || !(current.linkedProjectIds ?? []).includes(id)) return;
            const linkedProjectIds = current.linkedProjectIds!.filter(
              (linkedId) => linkedId !== id,
            );
            await this.writeProjectMeta({
              ...current,
              linkedProjectIds: linkedProjectIds.length > 0 ? linkedProjectIds : undefined,
              updatedAt: nowIso(),
            });
          })
          .catch((err) => {
            log.warn(
              `[store] failed to remove deleted project ${id} from links on ${project.id}:`,
              err,
            );
          });
      }),
    );

    return { name: meta.name, removedWorkspace: removeWorkspace, workspaceSource: source };
  }

  /**
   * Update the service-managed fields of `project.github`. When `patch.url`
   * is supplied, this may also create the link after an explicit clone path
   * such as `fetch_repo`, which intentionally creates the project before
   * linking it to avoid the background auto-clone race.
   */
  /**
   * Add a gezel to a project's `gezelIds` roster. Idempotent — calling
   * twice for the same (project, gezel) pair is a no-op on the second
   * call and returns `{ added: false }`. Logs a `project.gezel.joined`
   * history event on the first add only, with `details.source`
   * carrying the trigger (`'voorman' | 'session' | 'message' | 'task'
   * | 'project-type' | 'manual'`) so the audit trail captures *why* the
   * gezel showed up in the roster.
   *
   * Permissive: missing project → no-op (matches `writeProjectNudgeState`);
   * missing gezel → still adds the id and logs with the id as the
   * display name. Existence checks belong at the MCP/HTTP boundary so
   * a "Reassigned to a now-deleted gezel" auto-add path doesn't throw
   * across the chat hot path. Does NOT touch `updatedAt` — roster
   * joins are bookkeeping, not "project had activity" in the sense the
   * nudge scheduler cares about.
   */
  async addGezelToProject(
    projectId: string,
    gezelId: string,
    opts?: {
      source?: 'voorman' | 'session' | 'message' | 'task' | 'project-type' | 'manual';
    },
  ): Promise<{ added: boolean }> {
    return this.projectUpdateLocks.run(projectId, () =>
      this.addGezelToProjectUnlocked(projectId, gezelId, opts),
    );
  }

  private async addGezelToProjectUnlocked(
    projectId: string,
    gezelId: string,
    opts?: {
      source?: 'voorman' | 'session' | 'message' | 'task' | 'project-type' | 'manual';
    },
  ): Promise<{ added: boolean }> {
    const meta = await this.tryGetProjectMeta(projectId);
    if (!meta) return { added: false };
    const current = meta.gezelIds ?? [];
    if (current.includes(gezelId)) return { added: false };
    const updated: Project = {
      ...meta,
      gezelIds: [...current, gezelId],
    };
    await this.writeProjectMeta(updated);
    const gezel = await this.getGezel(gezelId).catch(() => null);
    await this.history?.log({
      kind: 'project.gezel.joined',
      projectId,
      gezelId,
      summary: `${gezel?.name ?? gezelId} joined "${meta.name}"`,
      details: { source: opts?.source ?? 'manual' },
    });
    return { added: true };
  }

  /**
   * Remove a gezel from a project's `gezelIds` roster. Idempotent —
   * returns `{ removed: false }` when the gezel wasn't a member. Does
   * NOT cascade: existing chat sessions, task assignments, or the
   * `voormanGezelId` pointer are left intact. The roster is advisory;
   * dropping someone from it just stops surfacing them as part of the
   * project's "team" — it doesn't revoke any access.
   */
  async removeGezelFromProject(
    projectId: string,
    gezelId: string,
    opts?: {
      source?: 'manual';
    },
  ): Promise<{ removed: boolean }> {
    return this.projectUpdateLocks.run(projectId, async () => {
      const meta = await this.tryGetProjectMeta(projectId);
      if (!meta) return { removed: false };
      const current = meta.gezelIds ?? [];
      if (!current.includes(gezelId)) return { removed: false };
      const updated: Project = {
        ...meta,
        gezelIds: current.filter((id) => id !== gezelId),
      };
      await this.writeProjectMeta(updated);
      const gezel = await this.getGezel(gezelId).catch(() => null);
      await this.history?.log({
        kind: 'project.gezel.left',
        projectId,
        gezelId,
        summary: `${gezel?.name ?? gezelId} left "${meta.name}"`,
        details: { source: opts?.source ?? 'manual' },
      });
      return { removed: true };
    });
  }

  /**
   * Add or remove a suggested-work key on the project's dismissal list
   * ("don't offer this again here"). Advisory UI state, same spirit as
   * the roster: idempotent, missing project → no-op, does NOT touch
   * `updatedAt`.
   */
  async setSuggestedWorkDismissed(
    projectId: string,
    key: string,
    dismissed: boolean,
  ): Promise<{ changed: boolean }> {
    return this.projectUpdateLocks.run(projectId, async () => {
      const meta = await this.tryGetProjectMeta(projectId);
      if (!meta) return { changed: false };
      const current = meta.suggestedWorkDismissed ?? [];
      if (dismissed === current.includes(key)) return { changed: false };
      const next = dismissed ? [...current, key] : current.filter((k) => k !== key);
      const updated: Project = {
        ...meta,
        ...(next.length > 0 ? { suggestedWorkDismissed: next } : {}),
      };
      if (next.length === 0) delete (updated as Partial<Project>).suggestedWorkDismissed;
      await this.writeProjectMeta(updated);
      return { changed: true };
    });
  }

  /**
   * Patch the project's `nudgeState` without touching `updatedAt`. The
   * ambient-nudge scheduler uses this after every nudge decision —
   * bumping `updatedAt` here would be a false positive for "project had
   * activity", fooling its own rapid-vs-slow logic on the next sweep.
   */
  async writeProjectNudgeState(
    id: string,
    nudgeState: NonNullable<Project['nudgeState']>,
  ): Promise<void> {
    await this.projectUpdateLocks.run(id, async () => {
      const meta = await this.tryGetProjectMeta(id);
      if (!meta) return;
      const updated: Project = { ...meta, nudgeState };
      await this.writeProjectMeta(updated);
    });
  }

  /**
   * Per-project last-activity stamp (`activity.json`), maintained by the
   * ActivityTracker. Same discipline as `writeProjectNudgeState`: an
   * ambient write that must never bump `project.updatedAt`.
   */
  async readProjectActivity(id: string): Promise<ProjectActivity | null> {
    try {
      const raw = JSON.parse(await readFile(projectActivityFile(this.home, id), 'utf8'));
      const parsed = ProjectActivitySchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async writeProjectActivity(id: string, activity: ProjectActivity): Promise<void> {
    await mkdir(dirname(projectActivityFile(this.home, id)), { recursive: true });
    await writeFileAtomic(
      projectActivityFile(this.home, id),
      `${JSON.stringify(activity, null, 2)}\n`,
    );
  }

  // ---------- meester status report ----------

  async readMeesterStatus(): Promise<MeesterStatusReport | null> {
    try {
      const raw = JSON.parse(await readFile(meesterStatusFile(this.home), 'utf8'));
      const parsed = MeesterStatusReportSchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async writeMeesterStatus(report: MeesterStatusReport): Promise<void> {
    await mkdir(meesterStatusDir(this.home), { recursive: true });
    await writeFileAtomic(meesterStatusFile(this.home), `${JSON.stringify(report, null, 2)}\n`);
    if (!this.engineOnly) await this.startupHome.cacheStatus(report).catch(() => {});
  }

  async readMeesterStatusState(): Promise<MeesterStatusState> {
    try {
      const raw = JSON.parse(await readFile(meesterStatusStateFile(this.home), 'utf8'));
      const parsed = MeesterStatusStateSchema.safeParse(raw);
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }

  async writeMeesterStatusState(state: MeesterStatusState): Promise<void> {
    await mkdir(meesterStatusDir(this.home), { recursive: true });
    await writeFileAtomic(meesterStatusStateFile(this.home), `${JSON.stringify(state, null, 2)}\n`);
  }

  async updateProjectGitHub(id: string, patch: Partial<ProjectGitHub>): Promise<void> {
    await this.projectUpdateLocks.run(id, async () => {
      const meta = await this.tryGetProjectMeta(id);
      if (!meta) return;
      const url = patch.url ?? meta.github?.url;
      if (!url) return;
      const nextGitHub: ProjectGitHub = { ...(meta.github ?? { url }), ...patch, url };
      const updated: Project = {
        ...meta,
        updatedAt: nowIso(),
        github: nextGitHub,
      };
      await this.writeProjectMeta(updated);
      if (patch.lastSyncedAt) {
        await this.history?.log({
          kind: 'project.github.synced',
          projectId: id,
          summary: `Synced GitHub repo for "${meta.name}"`,
          details: {
            url: nextGitHub.url,
            branch: nextGitHub.branch,
            checkoutDir: nextGitHub.checkoutDir,
          },
        });
      }
    });
  }

  // ---------- project documents (per-project prose) ----------

  /**
   * Per-project document folder — used for well-known docs like about.md and
   * missionObjectives.md. Distinct from the global ~/.gezel/documents library.
   */
  projectDocsDir(id: string): string {
    return projectDocsDir(this.home, id, this.external);
  }

  async readProjectDoc(id: string, name: string): Promise<string | null> {
    const dir = this.projectDocsDir(id);
    const full = safeJoin(dir, name);
    if (!full) return null;
    try {
      return await readFile(full, 'utf8');
    } catch {
      return null;
    }
  }

  /**
   * A project document that will be changed and written back. Null means there
   * is none; unlike {@link readProjectDoc}, a file that cannot be read throws.
   */
  async readProjectDocToUpdate(id: string, name: string): Promise<string | null> {
    const full = safeJoin(this.projectDocsDir(id), name);
    if (!full) throw new Error('path traversal blocked');
    return readFileIfPresent(full);
  }

  async writeProjectDoc(id: string, name: string, content: string): Promise<void> {
    const dir = this.projectDocsDir(id);
    const full = safeJoin(dir, name);
    if (!full) throw new Error('path traversal blocked');
    await mkdir(dirname(full), { recursive: true });
    await writeFileAtomic(full, content);
  }

  private async tryGetProjectMeta(id: string): Promise<Project | null> {
    const path = projectMetaFile(this.home, id);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (err) {
      // ENOENT is the normal "no such project" path — this is a `try` getter
      // and callers rely on null for not-found, so stay quiet. Any OTHER fs
      // error (EMFILE / EIO / EACCES under load) is a TRANSIENT failure that
      // silently degrades a real project to null — the class of blip that
      // used to strip a live session's project-type script tools on rebuild.
      // Log those so the next regression leaves a breadcrumb.
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT') {
        log.warn(
          `[store] project.json read for ${id} failed (${code ?? 'unknown'}): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.recoverProjectMeta(id, path);
    }
    return this.acceptProjectMeta(id, path, parsed);
  }

  private async acceptProjectMeta(
    id: string,
    path: string,
    parsed: unknown,
  ): Promise<Project | null> {
    const result = ProjectSchema.safeParse(parsed);
    if (!result.success) {
      this.reportUnreadableProjectMeta(
        path,
        await projectMetaFileState(path),
        `[store] project.json for ${id} failed schema validation: ${result.error.message}`,
      );
      return null;
    }
    this.unreadableProjectMeta.delete(path);
    if (projectStorageScope(this.home, id) !== 'machine-shared') return result.data;
    // Any local account can write a shared project.json; see machine-shared-trust.ts.
    const { project, ignored } = withoutSharedProjectAuthority(result.data);
    this.noteIgnoredSharedAuthority(`project ${id}`, ignored);
    return { ...project, storageScope: 'machine-shared' };
  }

  /** Logged once per entity and field set, not on every read. */
  private readonly loggedSharedAuthority = new Set<string>();

  private noteIgnoredSharedAuthority(entity: string, ignored: string[]): void {
    if (ignored.length === 0) return;
    const key = `${entity}:${ignored.join(',')}`;
    if (this.loggedSharedAuthority.has(key)) return;
    this.loggedSharedAuthority.add(key);
    log.warn(
      `[store] ${entity} is machine-shared; ignoring ${ignored.join(', ')}, which any local account can write`,
    );
  }

  /**
   * File state of each project.json already reported as unreadable. Listings
   * and pollers read every project every few seconds, so a bad file is
   * reported once, and again only after it changes.
   */
  private readonly unreadableProjectMeta = new Map<string, string>();

  /** One repair per file, however many readers hit it at once. */
  private readonly projectMetaRecoveries = new Map<string, Promise<Project | null>>();

  private reportUnreadableProjectMeta(path: string, state: string, message: string): void {
    if (this.unreadableProjectMeta.get(path) === state) return;
    this.unreadableProjectMeta.set(path, state);
    log.warn(message);
  }

  private recoverProjectMeta(id: string, path: string): Promise<Project | null> {
    const pending = this.projectMetaRecoveries.get(path);
    if (pending) return pending;
    const run = this.recoverProjectMetaNow(id, path).finally(() =>
      this.projectMetaRecoveries.delete(path),
    );
    this.projectMetaRecoveries.set(path, run);
    return run;
  }

  /**
   * Repair a project.json that does not parse (see project-meta-recovery.ts):
   * what an interrupted write left is salvaged or rebuilt from the project's
   * history, and a malformed hand edit is reported and left for the person.
   *
   * The file is re-read rather than taken from the caller, so a reader holding
   * bytes from before an earlier repair cannot rebuild over a record written
   * since. It is rewritten in place, never renamed away: `projectStorageScope`
   * finds a machine-shared project by its project.json, and without one the
   * write would land in the user home.
   */
  private async recoverProjectMetaNow(id: string, path: string): Promise<Project | null> {
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return null;
    }
    const damage = inspectProjectJson(raw);
    if (damage.kind === 'valid') return this.acceptProjectMeta(id, path, damage.value);
    const info = await stat(path).catch(() => null);
    const state = projectMetaStateOf(info);
    if (this.unreadableProjectMeta.get(path) === state) return null;
    if (damage.kind === 'malformed') {
      this.reportUnreadableProjectMeta(
        path,
        state,
        `[store] project.json for ${id} is not valid JSON; leaving it as is until it is fixed`,
      );
      return null;
    }
    if (damage.kind === 'salvaged') {
      const result = ProjectSchema.safeParse(damage.value);
      if (!result.success) {
        this.reportUnreadableProjectMeta(
          path,
          state,
          `[store] project.json for ${id} failed schema validation: ${result.error.message}`,
        );
        return null;
      }
      return this.persistRecoveredProjectMeta(
        id,
        path,
        state,
        result.data,
        `[store] project.json for ${id} had stray NULs or a byte-order mark; rewrote it clean`,
      );
    }
    const config = await this.readConfig().catch(() => null);
    if (id === resolveSharedProjectId(config ?? undefined)) {
      // History never records the library's identity marker, and boot's
      // ensureSharedProject already recreates a missing library in place.
      this.reportUnreadableProjectMeta(
        path,
        state,
        `[store] project.json for the shared library (${id}) was emptied by an interrupted write; it is recreated at the next start`,
      );
      return null;
    }
    const events = await this.readProjectHistoryForRecovery(id, path);
    const rebuilt = rebuildProjectFromHistory(
      id,
      events,
      (info?.mtime ?? new Date()).toISOString(),
    );
    if (raw.replaceAll('\u0000', '').trim()) {
      await copyFile(path, `${path}.corrupt-${Date.now()}`).catch(() => {});
    }
    return this.persistRecoveredProjectMeta(
      id,
      path,
      state,
      rebuilt,
      `[store] project.json for ${id} was emptied by an interrupted write; rebuilt "${rebuilt.name}" from ${events.length} history events (write access and credential grants are back to their defaults)`,
    );
  }

  private async persistRecoveredProjectMeta(
    id: string,
    path: string,
    state: string,
    project: Project,
    message: string,
  ): Promise<Project | null> {
    try {
      await this.writeProjectMeta(project);
    } catch (err) {
      this.reportUnreadableProjectMeta(
        path,
        state,
        `[store] project.json for ${id} is damaged and could not be repaired: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
    log.warn(message);
    return this.acceptProjectMeta(id, path, project);
  }

  /**
   * The project's history events, read directly: HistoryManager reads only the
   * account-private file, while a project migrated to the machine-shared root
   * keeps its pre-split history beside project.json.
   */
  private async readProjectHistoryForRecovery(id: string, path: string): Promise<HistoryEvent[]> {
    const files = new Set([
      projectHistoryFile(this.home, id),
      join(dirname(path), 'history.jsonl'),
    ]);
    const byId = new Map<string, HistoryEvent>();
    for (const file of files) {
      const raw = await readFile(file, 'utf8').catch(() => '');
      for (const event of parseProjectHistory(raw)) byId.set(event.id, event);
    }
    return [...byId.values()];
  }

  // ---------- project artifacts ----------

  projectArtifactsDir(id: string): string {
    return this.artifacts.projectArtifactsDir(id);
  }

  /**
   * Where connector content the safety scanner refused is kept: gezel's own
   * per-project folder, never the workspace, so a connector sync never writes
   * into a person's folder. Not indexed and not reachable through any tool.
   */
  projectQuarantineDir(id: string): string {
    return join(projectPrivateDir(this.home, id), 'quarantine');
  }

  async listProjectArtifacts(
    id: string,
    subpath = '',
    opts?: { includeHidden?: boolean },
  ): Promise<ProjectFileEntry[]> {
    return this.artifacts.listProjectArtifacts(id, subpath, opts);
  }

  async listProjectArtifactsRecursive(
    id: string,
    opts?: { withStats?: boolean; includeHidden?: boolean; subpath?: string },
  ): Promise<ProjectFileEntry[]> {
    return this.artifacts.listProjectArtifactsRecursive(id, opts);
  }

  async listProjectArtifactsRecursiveDetailed(
    id: string,
    opts?: { withStats?: boolean; includeHidden?: boolean; subpath?: string },
  ): Promise<WalkDirResult> {
    return this.artifacts.listProjectArtifactsRecursiveDetailed(id, opts);
  }

  async readProjectArtifact(id: string, filePath: string): Promise<string | null> {
    return this.artifacts.readProjectArtifact(id, filePath);
  }

  async projectArtifactSize(id: string, filePath: string): Promise<number | null> {
    return this.artifacts.projectArtifactSize(id, filePath);
  }

  async statProjectArtifactPath(
    id: string,
    filePath: string,
  ): Promise<{ kind: 'file' | 'dir' | 'missing'; size?: number; mtime?: string }> {
    return this.artifacts.statProjectArtifactPath(id, filePath);
  }

  /**
   * Read an artifact as raw bytes plus a MIME type guess (from the file
   * extension). Used by binary consumers — e.g. the image-layer resolver
   * in the render pipeline — that need to embed an artifact as a data
   * URL without UTF-8 round-tripping.
   */
  async readProjectArtifactBinary(
    id: string,
    filePath: string,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    return this.artifacts.readProjectArtifactBinary(id, filePath);
  }

  /** The file {@link readProjectArtifactBinary} would open, or null when it would refuse. */
  async resolveProjectArtifactReadPath(id: string, filePath: string): Promise<string | null> {
    return this.artifacts.resolveProjectArtifactReadPath(id, filePath);
  }

  /**
   * Flexible artifact lookup for agent tools. Exact path first; if that
   * misses, walk the tree and match by basename case-insensitively. One
   * match returns content + the canonical path (so the caller knows where
   * it came from). Multiple matches surface as `ambiguous` with the
   * candidates so the agent can disambiguate on the next call.
   *
   * Rescues pathological states like `artifacts/artifacts/foo.md` left
   * behind by older code paths — the agent can still read the file by
   * basename without needing a migration.
   */
  async resolveProjectArtifact(
    id: string,
    filePath: string,
  ): Promise<ProjectArtifactResolveResult> {
    return this.artifacts.resolveProjectArtifact(id, filePath);
  }

  /**
   * Read an artifact with optional line-based slicing. Used by the
   * `read_artifact` MCP tool to support partial reads on large
   * outboard-storage artifacts (the model gets a summary + path from
   * a wrapper, then drills into specific ranges instead of pulling the
   * whole file back into context).
   *
   * Slice options are mutually exclusive: at most one of `lines` /
   * `head` / `tail`. Omitting all returns the full content (the
   * existing v1 behavior).
   *
   * Path resolution mirrors `resolveProjectArtifact` — exact match
   * first, then fuzzy basename. The `fuzzy` flag in the result tells
   * the caller which path matched.
   *
   * Result fields:
   *   - `content`: the requested slice (or full content)
   *   - `linesReturned`: lines in `content`
   *   - `totalLines`: total lines in the file
   *   - `bytesReturned`: byte length of `content`
   *   - `totalBytes`: byte length of the full file
   *   - `hasMore`: true when the slice covers less than the full file
   *     (the model should call again to see the rest)
   */
  async readProjectArtifactSlice(
    id: string,
    filePath: string,
    opts?: {
      lines?: { start: number; count: number };
      head?: number;
      tail?: number;
    },
  ): Promise<ProjectArtifactSliceResult> {
    return this.artifacts.readProjectArtifactSlice(id, filePath, opts);
  }

  /**
   * Regex-grep a single artifact, returning matched lines (1-indexed)
   * with optional surrounding context. Caps at `maxMatches` so a
   * pathological `.*` pattern can't dump the whole file back through
   * the MCP boundary. Used by the `grep_artifact` MCP tool.
   *
   * Pattern is JS RegExp source (the caller passes a string; we
   * compile here so we can return a structured "invalid pattern"
   * error rather than throwing). Default flags: `i` (case-insensitive)
   * unless caller passes `caseInsensitive: false`.
   *
   * Result includes `totalMatches` even when capped, so the model
   * knows whether the result is the full picture.
   */
  async grepProjectArtifact(
    id: string,
    filePath: string,
    opts: {
      pattern: string;
      caseInsensitive?: boolean;
      contextLines?: number;
      maxMatches?: number;
    },
  ): Promise<ProjectArtifactGrepResult> {
    return this.artifacts.grepProjectArtifact(id, filePath, opts);
  }

  async writeProjectArtifact(
    id: string,
    filePath: string,
    content: string,
    opts?: ArtifactWriteOptions,
  ): Promise<void> {
    await this.artifacts.writeProjectArtifact(id, filePath, content, opts);
  }

  /**
   * Write a binary artifact (image, PDF, etc.) under
   * `projects/{id}/artifacts/{relPath}`. Mirrors `writeProjectArtifact`
   * but takes a Buffer instead of a string. The caller supplies the full
   * relative path including extension.
   */
  async writeProjectArtifactBinary(
    id: string,
    filePath: string,
    data: Buffer,
    options?: ArtifactWriteOptions & { createOnly?: boolean },
  ): Promise<string> {
    return this.artifacts.writeProjectArtifactBinary(id, filePath, data, options);
  }

  async deleteProjectArtifact(
    id: string,
    filePath: string,
    opts?: { initiatedByGezel?: boolean },
  ): Promise<void> {
    await this.artifacts.deleteProjectArtifact(id, filePath, opts);
  }

  async createProjectArtifactFolder(
    id: string,
    folderPath: string,
    opts?: { initiatedByGezel?: boolean },
  ): Promise<string> {
    return this.artifacts.createProjectArtifactFolder(id, folderPath, opts);
  }

  async renameProjectArtifactPath(
    id: string,
    fromPath: string,
    toPath: string,
    opts?: { initiatedByGezel?: boolean },
  ): Promise<{ fromPath: string; toPath: string }> {
    return this.artifacts.renameProjectArtifactPath(id, fromPath, toPath, opts);
  }

  // ---------- session images (pasted / uploaded in a chat) ----------
  //
  // Images attached to a chat message live under the project's artifacts
  // tree so the existing MCP artifact tools can read them back —
  // `projects/{id}/artifacts/sessions/{sid}/images/{uuid}.{ext}`. This
  // mirrors the "artifacts are project-level" invariant without adding a
  // new storage area.

  private sessionImagesDir(projectId: string, sessionId: string): string {
    return join(this.projectArtifactsDir(projectId), 'sessions', sessionId, 'images');
  }

  /** Relative path used inside chat-message markdown, e.g. "images/abc.png". */
  private sessionImageRelPath(filename: string): string {
    return `images/${filename}`;
  }

  async writeSessionImage(
    projectId: string,
    sessionId: string,
    data: Buffer,
    mimeType: string,
  ): Promise<{ relativePath: string; filename: string }> {
    const ext = extForMimeType(mimeType);
    const filename = `${randomUUID()}${ext}`;
    const dir = this.sessionImagesDir(projectId, sessionId);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(join(dir, filename), data);
    await this.touchProject(projectId);
    return { relativePath: this.sessionImageRelPath(filename), filename };
  }

  async readSessionImage(
    projectId: string,
    sessionId: string,
    filename: string,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    const safe = safeBasename(filename);
    if (!safe) return null;
    const full = join(this.sessionImagesDir(projectId, sessionId), safe);
    try {
      const data = await readFile(full);
      return { data, mimeType: mimeTypeForFilename(safe) };
    } catch {
      return null;
    }
  }

  async listSessionImages(
    projectId: string,
    sessionId: string,
  ): Promise<Array<{ filename: string; size: number; mimeType: string }>> {
    const dir = this.sessionImagesDir(projectId, sessionId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const out: Array<{ filename: string; size: number; mimeType: string }> = [];
    for (const name of names) {
      try {
        const s = await stat(join(dir, name));
        if (s.isFile()) {
          out.push({ filename: name, size: s.size, mimeType: mimeTypeForFilename(name) });
        }
      } catch {
        /* skip */
      }
    }
    return out;
  }

  async removeSessionImage(projectId: string, sessionId: string, filename: string): Promise<void> {
    const safe = safeBasename(filename);
    if (!safe) return;
    const full = join(this.sessionImagesDir(projectId, sessionId), safe);
    const { rm } = await import('node:fs/promises');
    await rm(full, { force: true });
    await this.touchProject(projectId);
  }

  // ---------- project attachments (legacy; project-scoped chat uploads) ----------
  //
  // DEPRECATED for new uploads. The composer now writes into the draft that
  // owns them — `artifacts/prompts/<draftId>/message_files/` — so a file and
  // the message it belongs to live and die together. Everything here stays:
  // every chat written before that still references `attachments/<file>`, and
  // those must keep resolving.
  //
  // Unlike session-scoped images (legacy; see above), attachments live
  // once per project under `artifacts/attachments/<filename>`. A user
  // pastes an image in any session and every chat in the same project
  // can reference the same file — it also shows up in the Artifacts
  // tab like any other project file. Markdown refs use the relative
  // form `attachments/<filename>` so the existing image-extraction
  // regex matches and resolves the bytes via `readProjectAttachment`.

  private projectAttachmentsDir(projectId: string): string {
    return join(this.projectArtifactsDir(projectId), 'attachments');
  }

  async writeProjectAttachment(
    projectId: string,
    data: Buffer,
    mimeType: string,
    originalName?: string,
  ): Promise<{ relativePath: string; filename: string }> {
    const safeOriginalName = originalName ? safeBasename(originalName) : null;
    const originalExt = safeOriginalName?.match(/\.[a-z0-9]{1,16}$/i)?.[0].toLowerCase();
    const canonicalExt = extForMimeType(mimeType);
    // Image consumers trust the MIME and send the bytes to a vision backend,
    // so keep their extension canonical. Known generic MIME types do the same;
    // only an unknown/octet-stream upload falls back to the user's safe
    // extension so artifact reads can still recover Markdown/text/Office MIME.
    const ext = mimeType.toLowerCase().startsWith('image/')
      ? canonicalExt
      : canonicalExt === '.bin'
        ? (originalExt ?? canonicalExt)
        : canonicalExt;
    const filename = `${randomUUID()}${ext}`;
    const dir = this.projectAttachmentsDir(projectId);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(join(dir, filename), data);
    await this.touchProject(projectId);
    return { relativePath: `attachments/${filename}`, filename };
  }

  async readProjectAttachment(
    projectId: string,
    filename: string,
  ): Promise<{ data: Buffer; mimeType: string } | null> {
    const safe = safeBasename(filename);
    if (!safe) return null;
    const full = join(this.projectAttachmentsDir(projectId), safe);
    try {
      const data = await readFile(full);
      return { data, mimeType: mimeTypeForFilename(safe) };
    } catch {
      return null;
    }
  }

  async listProjectAttachments(
    projectId: string,
  ): Promise<Array<{ filename: string; size: number; mimeType: string }>> {
    const dir = this.projectAttachmentsDir(projectId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const out: Array<{ filename: string; size: number; mimeType: string }> = [];
    for (const name of names) {
      try {
        const s = await stat(join(dir, name));
        if (s.isFile()) {
          out.push({ filename: name, size: s.size, mimeType: mimeTypeForFilename(name) });
        }
      } catch {
        /* skip */
      }
    }
    return out;
  }

  async removeProjectAttachment(projectId: string, filename: string): Promise<void> {
    const safe = safeBasename(filename);
    if (!safe) return;
    const full = join(this.projectAttachmentsDir(projectId), safe);
    const { rm } = await import('node:fs/promises');
    await rm(full, { force: true });
    await this.touchProject(projectId);
  }

  // ---------- project workspace (external or internal, gated writes) ----------

  /**
   * Single source of truth for "where does this project's workspace live
   * on disk?" Both the read path (`projectWorkspaceDir` + every list /
   * read / stat helper) and the write path (`assertWorkspaceWritable` +
   * every mutation helper) consume this resolver, so reads and writes
   * always land in the same directory. Earlier the two paths diverged
   * when `github.checkoutDir` was set but `workingDir` wasn't — reads
   * went to the clone, writes to an empty internal directory, and the
   * model saw `write_file` succeed while `stat`/`list_dir` reported the
   * file missing. Wild-caught squisq-review.
   *
   * Priority hierarchy (highest first):
   *   1. `workingDir` — user explicitly pointed at an external folder.
   *      This is the workspace whether or not it's also a git repo.
   *   2. `github.checkoutDir` — github-linked project, no external
   *      workingDir. The clone IS the workspace.
   *   3. Internal fallback — neither set; use the per-project scratch
   *      dir at `~/.gezel/projects/{id}/workspace/`.
   *
   * The returned `source` tag tells `assertWorkspaceWritable` which
   * writability rule to apply without it having to re-derive the
   * priority. No I/O — pure metadata resolution; callers pass in the
   * already-fetched `meta` to avoid double-reads.
   */
  private resolveWorkspaceDir(
    id: string,
    meta: Project | null,
  ): { dir: string; source: 'workingDir' | 'githubCheckout' | 'internal' } {
    if (meta?.workingDir) return { dir: meta.workingDir, source: 'workingDir' };
    if (meta?.github?.checkoutDir) {
      return { dir: meta.github.checkoutDir, source: 'githubCheckout' };
    }
    return { dir: join(projectStorageDir(this.home, id), 'workspace'), source: 'internal' };
  }

  async projectWorkspaceDir(id: string): Promise<string> {
    const meta = await this.tryGetProjectMeta(id);
    return this.resolveWorkspaceDir(id, meta).dir;
  }

  /**
   * Give an internal workspace the Node + TypeScript template once. Code
   * projects get it at creation; any other project gets it just before its
   * first Node tool runs, so an invoice project never grows a package.json it
   * has no use for. Without one, `pnpm add` and Node's module-type lookup
   * walk up to the project's private package.json beside the workspace. A
   * folder the person added and a GitHub checkout are never touched, and a
   * workspace that already has a package.json is left alone, so a file
   * removed on purpose stays removed.
   */
  async ensureWorkspaceTemplate(id: string): Promise<string[]> {
    const meta = await this.tryGetProjectMeta(id);
    if (!meta || meta.github?.url) return [];
    const { dir, source } = this.resolveWorkspaceDir(id, meta);
    if (source !== 'internal') return [];
    if (await pathExists(join(dir, 'package.json'))) return [];
    return bootstrapWorkspace({ workspaceDir: dir, projectId: id, projectName: meta.name });
  }

  /** Only a first-party permission answer may call this; bind consent under the project lock. */
  async grantProjectWorkspaceWrites(
    id: string,
    expectedDir: string,
    expectedRealDir: string,
  ): Promise<void> {
    await this.projectUpdateLocks.run(id, async () => {
      const meta = await this.tryGetProjectMeta(id);
      if (!meta) throw new Error('The project no longer exists.');
      const { dir } = this.resolveWorkspaceDir(id, meta);
      if (dir !== expectedDir || (await realpathNearest(dir)) !== expectedRealDir) {
        throw new Error(
          'The project folder changed. Request permission again to review the new folder.',
        );
      }
      await this.updateProjectUnlocked(id, { managedWorkspaceWritePolicy: 'allow' });
    });
  }

  /**
   * `root`, on the workspace readers below, reads another tree in the
   * workspace's place: a pull request checked out for one task
   * (http/workspace-read-root.ts). Same containment, a different base.
   */
  async listProjectWorkspace(
    id: string,
    subpath = '',
    opts?: { includeHidden?: boolean; root?: string },
  ): Promise<ProjectFileEntry[]> {
    const base = opts?.root ?? (await this.projectWorkspaceDir(id));
    return listDirEntries(base, intoWorkspaceRelative(base, subpath), {
      includeHidden: opts?.includeHidden === true,
    });
  }

  async listProjectWorkspaceRecursive(
    id: string,
    opts?: { withStats?: boolean; includeHidden?: boolean; subpath?: string },
  ): Promise<ProjectFileEntry[]> {
    return (await this.listProjectWorkspaceRecursiveDetailed(id, opts)).entries;
  }

  /**
   * Recursive listing plus the truncation flag, for surfaces that must tell
   * the user/model when the walker's entry cap dropped files.
   *
   * `subpath` roots the walk instead of post-filtering it, so a caller asking
   * for one folder is not competing with the whole workspace for the entry
   * budget — the same contract as the artifacts twin. Entry paths stay
   * workspace-root-relative, so results remain directly readable.
   */
  async listProjectWorkspaceRecursiveDetailed(
    id: string,
    opts?: { withStats?: boolean; includeHidden?: boolean; subpath?: string; root?: string },
  ): Promise<WalkDirResult> {
    const root = opts?.root ?? (await this.projectWorkspaceDir(id));
    const subpath = (opts?.subpath ?? '')
      .replace(/\\/g, '/')
      .replace(/^\.?\/+/, '')
      .replace(/\/+$/, '');
    const base = subpath === '' ? root : safeJoin(root, subpath);
    if (base === null) return { entries: [], truncated: false };
    const walked = await walkDirDetailed(base, opts);
    if (subpath === '') return walked;
    return {
      ...walked,
      entries: walked.entries.map((entry) => ({ ...entry, path: `${subpath}/${entry.path}` })),
    };
  }

  async listProjectWorkspaceHtmlPages(id: string): Promise<ProjectFileEntry[]> {
    const base = await this.projectWorkspaceDir(id);
    return findHtmlPages(base, { resolveIgnoredPaths: createGitIgnoreResolver(base) });
  }

  async readProjectWorkspaceFile(
    id: string,
    filePath: string,
    opts?: { root?: string },
  ): Promise<string | null> {
    const base = opts?.root ?? (await this.projectWorkspaceDir(id));
    return safeReadTextFile(base, intoWorkspaceRelative(base, filePath));
  }

  /**
   * Byte-exact workspace read, same containment fence as the text path.
   * Needed by image-signature gate checks (`fileCount.verifyImageBytes`):
   * decoding a PNG through UTF-8 destroys the magic bytes it must inspect.
   */
  async readProjectWorkspaceBinary(id: string, filePath: string): Promise<Uint8Array | null> {
    const base = await this.projectWorkspaceDir(id);
    return safeReadBinaryFile(base, intoWorkspaceRelative(base, filePath));
  }

  /**
   * Gate mutations. Uses the same {@link resolveWorkspaceDir} as the
   * read path, then applies the per-project writability contract
   * (`projectManagedWorkspaceWritable` in core):
   *
   *   - `internal` / `githubCheckout`: writable unless the project
   *     explicitly set the managed-write policy to `deny` (the per-project
   *     "edits off" switch — gezel-initiated writes only; app-internal
   *     `.gezel` bookkeeping and user-initiated writes stay exempt).
   *   - `workingDir`: writable iff the managed-write policy is `allow`. The
   *     user has to explicitly opt gezels into mutating their own folder.
   *
   * The global security policy deliberately does not factor in — the
   * per-project contract is the single write gate (super-lockdown keeps
   * internal projects functional; external dirs are deny-by-default at
   * every level).
   *
   * Returns `ok: true` with the workspace dir on success, or an
   * actionable denial that callers translate to HTTP 403 + MCP tool
   * errors. `external: boolean` is kept on the success shape so callers
   * can distinguish "this is the user's own folder" from "this is a
   * managed dir" (e.g. for UX messaging).
   */
  async assertWorkspaceWritable(
    id: string,
    opts?: { initiatedByGezel?: boolean; userInitiated?: boolean; path?: string | string[] },
  ): Promise<
    | { ok: true; workspaceDir: string; external: boolean }
    | {
        ok: false;
        reason: 'external-consent-required' | 'disabled-by-project';
        workingDir: string;
      }
  > {
    const meta = await this.tryGetProjectMeta(id);
    const resolved = this.resolveWorkspaceDir(id, meta);
    const managedWritePolicy = projectManagedWorkspaceWritePolicy(meta);
    // `userInitiated` waives ONLY the external-consent branch, and only for
    // callers that can prove the write is the user's own act — today the
    // diffpack apply route, where a gezel drafted a proposal it could not
    // write and the user clicked Apply. The consent this branch protects is
    // "gezels may edit my folder", which such a write does not claim. Path
    // containment, journaling, and history are unaffected. Never pass it from
    // an MCP tool or any other model-reachable surface.
    if (
      resolved.source === 'workingDir' &&
      managedWritePolicy !== 'allow' &&
      opts?.userInitiated !== true
    ) {
      return { ok: false, reason: 'external-consent-required', workingDir: resolved.dir };
    }
    if (opts?.initiatedByGezel && managedWritePolicy === 'deny') {
      return { ok: false, reason: 'disabled-by-project', workingDir: resolved.dir };
    }
    // Every workspace-mutating sink already hands its target path here, which
    // makes this the one place a model-initiated write can be checked for an
    // unresolved `{{param}}` token before it becomes a directory on disk. It
    // THROWS rather than returning a denial on purpose: the denial shape is
    // for policy failures ("the path was fine, the project says no"), and the
    // next line of every caller can already surface a `PathSafetyError` from
    // `resolveInside`. Gezel-initiated only — a user scaffolding a
    // cookiecutter tree by hand means those braces literally.
    if (opts?.initiatedByGezel) {
      for (const p of Array.isArray(opts.path) ? opts.path : [opts.path ?? '']) {
        assertNoTemplatePlaceholderPath(p);
      }
    }
    // `.git` is git's own configuration, and settings there run commands the
    // next time git runs, from Gezel or from the person's editor. No caller
    // writes it, the person's own edits and applied proposals included: a
    // proposal is a gezel's text. Like the placeholder check, this throws.
    for (const p of Array.isArray(opts?.path) ? opts.path : opts?.path ? [opts.path] : []) {
      if (p) await assertNotGitControlPath(resolved.dir, p);
    }
    // An agent CLI's project settings can name hooks it runs as the person.
    // The person may edit their own; a gezel may not.
    if (opts?.initiatedByGezel) {
      for (const p of Array.isArray(opts.path) ? opts.path : opts.path ? [opts.path] : []) {
        if (p) await assertNotAgentCliSettingsPath(resolved.dir, p);
      }
    }
    return {
      ok: true,
      workspaceDir: resolved.dir,
      external: resolved.source === 'workingDir',
    };
  }

  async statProjectWorkspacePath(
    id: string,
    filePath: string,
    opts?: { root?: string },
  ): Promise<{ kind: 'file' | 'dir' | 'missing'; size?: number; mtime?: string }> {
    const base = opts?.root ?? (await this.projectWorkspaceDir(id));
    const full = await safeResolveRead(base, intoWorkspaceRelative(base, filePath));
    if (!full) return { kind: 'missing' };
    try {
      const s = await stat(full);
      if (s.isDirectory()) return { kind: 'dir', mtime: s.mtime.toISOString() };
      if (s.isFile()) return { kind: 'file', size: s.size, mtime: s.mtime.toISOString() };
      return { kind: 'missing' };
    } catch {
      return { kind: 'missing' };
    }
  }

  async writeProjectWorkspaceFile(
    id: string,
    filePath: string,
    content: string,
    ctx?: JournalContext,
    opts?: WorkspaceMutationOptions & { createOnly?: boolean; expectedContent?: string },
  ): Promise<void> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: actsForGezel(ctx, opts),
      ...(opts?.userInitiated ? { userInitiated: true } : {}),
      path: filePath,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, filePath, { allowRoot: false });
    await this.workspaceTextWriteLocks.run(
      process.platform === 'win32' ? full.toLowerCase() : full,
      async () => {
        await this.guardPackageScriptEdit(filePath, full, content, ctx, opts);
        await mkdir(dirname(full), { recursive: true });
        if (
          opts?.expectedContent !== undefined &&
          (await readFileForEditOrThrow(full, filePath)) !== opts.expectedContent
        ) {
          throw new Error(
            `Workspace file changed since review: ${filePath}. Reread the current text before applying the edit.`,
          );
        }
        await writeFileAtomic(full, content, { noReplace: opts?.createOnly });
      },
    );
    await appendJournalEntry(this.home, id, 'write', filePath, { content, ctx });
    await this.history?.log({
      kind: 'workspace.write',
      projectId: id,
      ...(ctx?.gezelId ? { gezelId: ctx.gezelId } : {}),
      summary: `Wrote ${filePath}`,
      details: { path: filePath, bytes: Buffer.byteLength(content) },
    });
    await this.touchProject(id);
  }

  /**
   * Surgical edit: replace a literal substring in an existing
   * workspace file. The find/replace pair is matched verbatim — no
   * regex — to keep the surface predictable for tiny-tier models.
   *
   * `occurrence` defaults to "exactly one match required"; multi-match
   * paths require an explicit numeric (1-based) index or `'all'`. This
   * is deliberately strict — silently editing a different match than
   * the model intended is the failure mode we're avoiding.
   */
  async replaceInProjectWorkspaceFile(
    id: string,
    args: {
      path: string;
      find: string;
      replace: string;
      occurrence?: number | 'all';
    },
    ctx?: JournalContext,
  ): Promise<WorkspaceEditResult> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: !!ctx?.gezelId,
      path: args.path,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, args.path, { allowRoot: false });
    const oldContent = await readFileForEditOrThrow(full, args.path);

    const newContent = computeReplaceInFile(oldContent, args);
    await this.guardPackageScriptEdit(args.path, full, newContent, ctx, { before: oldContent });

    await writeFileAtomic(full, newContent);
    await appendJournalEntry(this.home, id, 'write', args.path, { content: newContent, ctx });
    const result = buildWorkspaceEditResult(args.path, oldContent, newContent);
    await this.logWorkspaceEditHistory(id, 'replace_in_file', result, ctx);
    await this.touchProject(id);
    return result;
  }

  /**
   * Surgical edit: replace an inclusive 1-based line range with new
   * content. The model copies the line numbers straight out of a
   * numbered `read_file` (or a located parse error) — no exact-substring
   * reproduction, no diff-coordinate arithmetic. The friendliest edit
   * shape for tiny-tier models; pairs with the `N→` readFile gutter.
   * `endLine` is clamped to the file's length; `content` may be empty
   * (deletes the range) or multi-line.
   */
  async replaceLinesInProjectWorkspaceFile(
    id: string,
    args: {
      path: string;
      startLine: number;
      endLine: number;
      content: string;
    },
    ctx?: JournalContext,
  ): Promise<WorkspaceEditResult> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: !!ctx?.gezelId,
      path: args.path,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, args.path, { allowRoot: false });
    const oldContent = await readFileForEditOrThrow(full, args.path);

    const newContent = computeReplaceLines(oldContent, args);
    await this.guardPackageScriptEdit(args.path, full, newContent, ctx, { before: oldContent });

    await writeFileAtomic(full, newContent);
    await appendJournalEntry(this.home, id, 'write', args.path, { content: newContent, ctx });
    const result = buildWorkspaceEditResult(args.path, oldContent, newContent);
    await this.logWorkspaceEditHistory(id, 'replace_lines', result, ctx);
    await this.touchProject(id);
    return result;
  }

  /**
   * Surgical edit: apply a unified diff to an existing workspace file.
   * Single-file only — multi-file patches reject with a guidance error
   * so models learn the one-call-per-file shape. Fuzz factor 1
   * tolerates ±1 line of whitespace drift in surrounding context; if
   * the model's context is more stale than that, the patch rejects
   * and the model gets a clear "re-read the file" prompt back.
   */
  async applyPatchToProjectWorkspaceFile(
    id: string,
    args: { path: string; diff: string },
    ctx?: JournalContext,
  ): Promise<WorkspaceEditResult> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: !!ctx?.gezelId,
      path: args.path,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, args.path, { allowRoot: false });
    const oldContent = await readFileForEditOrThrow(full, args.path);

    let parsed: ReturnType<typeof parsePatch>;
    try {
      parsed = parsePatch(args.diff);
    } catch (err) {
      throw new WorkspaceEditError(
        `unified diff did not parse: ${err instanceof Error ? err.message : String(err)} — make sure each hunk has @@ -L,N +L,N @@ headers and -/+/space line prefixes.`,
        'patch-parse-failed',
      );
    }
    if (parsed.length === 0) {
      throw new WorkspaceEditError(
        'unified diff contained no hunks — at least one @@ -L,N +L,N @@ block is required.',
        'patch-parse-failed',
      );
    }
    if (parsed.length > 1) {
      throw new WorkspaceEditError(
        `apply_patch is one-file-per-call but the diff describes ${parsed.length} files; split into ${parsed.length} separate calls.`,
        'patch-multi-file',
      );
    }
    const onlyPatch = parsed[0]!;
    const applied = applyPatch(oldContent, onlyPatch, { fuzzFactor: 1 });
    if (applied === false) {
      const failing = onlyPatch.hunks
        .map((h) => `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`)
        .join(', ');
      throw new WorkspaceEditError(
        `hunk(s) did not apply cleanly to ${args.path} (${failing}). The surrounding context may have shifted — re-read the file and emit a fresh diff.`,
        'patch-rejected',
      );
    }
    if (applied === oldContent) {
      throw new WorkspaceEditError(
        `apply_patch is a no-op on ${args.path} — the diff would not change file content.`,
        'identity-edit',
      );
    }
    await this.guardPackageScriptEdit(args.path, full, applied, ctx, { before: oldContent });
    await writeFileAtomic(full, applied);
    await appendJournalEntry(this.home, id, 'write', args.path, { content: applied, ctx });
    const result = buildWorkspaceEditResult(args.path, oldContent, applied);
    await this.logWorkspaceEditHistory(id, 'apply_patch', result, ctx);
    await this.touchProject(id);
    return result;
  }

  /**
   * Apply a PACK of single-file unified diffs with validate-all-first
   * semantics: phase A dry-runs every patch in memory (`applyPatch`
   * returns `false` on rejection — no new machinery) and, on ANY failure,
   * returns per-file errors having written NOTHING. Phase B then writes
   * each file atomically with the same journaling/history as
   * `applyPatchToProjectWorkspaceFile`.
   *
   * Identity no-op diffs pass as `{ ok: true, error: 'no-op' }` rather
   * than failing the pack — a recommendation already applied by hand
   * shouldn't block its siblings.
   *
   * v1 limitation, deliberate: phase B is not transactional across a
   * crash mid-pack. Each write is individually journaled and
   * recoverable; validate-first keeps the window small. No rollback.
   */
  async applyEditPackToProjectWorkspace(
    id: string,
    edits: Array<{ path: string; diff: string }>,
    ctx?: JournalContext,
    opts?: { userInitiated?: boolean },
  ): Promise<{ ok: boolean; results: Array<{ path: string; ok: boolean; error?: string }> }> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: !!ctx?.gezelId,
      ...(opts?.userInitiated ? { userInitiated: true } : {}),
      path: edits.map((e) => e.path),
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);

    interface PlannedWrite {
      path: string;
      full: string;
      oldContent: string;
      newContent: string | null;
    }
    const planned: PlannedWrite[] = [];
    const results: Array<{ path: string; ok: boolean; error?: string }> = [];
    let failed = false;

    for (const edit of edits) {
      try {
        const full = await resolveInside(gate.workspaceDir, edit.path, { allowRoot: false });
        const oldContent = await readFileForEditOrThrow(full, edit.path);
        let parsed: ReturnType<typeof parsePatch>;
        try {
          parsed = parsePatch(edit.diff);
        } catch (err) {
          throw new WorkspaceEditError(
            `unified diff did not parse: ${err instanceof Error ? err.message : String(err)}`,
            'patch-parse-failed',
          );
        }
        if (parsed.length === 0) {
          throw new WorkspaceEditError('unified diff contained no hunks', 'patch-parse-failed');
        }
        if (parsed.length > 1) {
          throw new WorkspaceEditError(
            `diff describes ${parsed.length} files; each pack entry must be a single-file diff`,
            'patch-multi-file',
          );
        }
        const applied = applyPatch(oldContent, parsed[0]!, { fuzzFactor: 1 });
        if (applied === false) {
          throw new WorkspaceEditError(
            `hunk(s) did not apply cleanly to ${edit.path} — the file may have changed since the diff was written`,
            'patch-rejected',
          );
        }
        if (applied === oldContent) {
          planned.push({ path: edit.path, full, oldContent, newContent: null });
          results.push({ path: edit.path, ok: true, error: 'no-op' });
          continue;
        }
        await this.guardPackageScriptEdit(edit.path, full, applied, ctx, {
          ...opts,
          before: oldContent,
        });
        planned.push({ path: edit.path, full, oldContent, newContent: applied });
        results.push({ path: edit.path, ok: true });
      } catch (err) {
        failed = true;
        results.push({
          path: edit.path,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (failed) return { ok: false, results };

    for (const write of planned) {
      if (write.newContent === null) continue;
      await writeFileAtomic(write.full, write.newContent);
      await appendJournalEntry(this.home, id, 'write', write.path, {
        content: write.newContent,
        ctx,
      });
      const result = buildWorkspaceEditResult(write.path, write.oldContent, write.newContent);
      await this.logWorkspaceEditHistory(id, 'apply_patch', result, ctx);
    }
    await this.touchProject(id);
    return { ok: true, results };
  }

  /**
   * Surgical edit sugar: insert content before/after a unique marker
   * substring. Implemented as a single replace under the hood; the
   * model gets a tool specifically shaped for the "add a new export
   * inside the // EXPORTS block" use case where finding the right
   * `find` string for `replace_in_file` (and rewriting it correctly)
   * isn't worth the cognitive overhead.
   */
  async insertAtMarkerInProjectWorkspaceFile(
    id: string,
    args: {
      path: string;
      marker: string;
      content: string;
      where?: 'before' | 'after';
    },
    ctx?: JournalContext,
  ): Promise<WorkspaceEditResult> {
    const where = args.where ?? 'after';
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: !!ctx?.gezelId,
      path: args.path,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, args.path, { allowRoot: false });
    const oldContent = await readFileForEditOrThrow(full, args.path);
    const newContent = computeInsertAtMarker(oldContent, { ...args, where });
    await this.guardPackageScriptEdit(args.path, full, newContent, ctx, { before: oldContent });
    await writeFileAtomic(full, newContent);
    await appendJournalEntry(this.home, id, 'write', args.path, { content: newContent, ctx });
    const result = buildWorkspaceEditResult(args.path, oldContent, newContent);
    await this.logWorkspaceEditHistory(id, 'insert_at_marker', result, ctx);
    await this.touchProject(id);
    return result;
  }

  /**
   * Refuse a gezel's write that adds or changes a package manifest's
   * `scripts` while `allowPackageScriptEdits` is off. The person's own
   * writes and applied proposals (`userInitiated`) are never checked.
   */
  private async guardPackageScriptEdit(
    relPath: string,
    full: string,
    after: string | Buffer,
    ctx?: JournalContext,
    opts?: WorkspaceMutationOptions & { before?: string | null },
  ): Promise<void> {
    if (!actsForGezel(ctx, opts) || opts?.userInitiated) return;
    const manifest = await packageManifestName(relPath, full);
    if (!manifest) return;
    const before =
      opts?.before !== undefined ? opts.before : await readFile(full, 'utf8').catch(() => null);
    const edit = packageScriptsEdit(
      manifest,
      before,
      typeof after === 'string' ? after : after.toString('utf8'),
    );
    if (edit.kind === 'unchanged') return;
    if (resolveSecurityPolicy(await this.readConfig()).allowPackageScriptEdits) return;
    throw new PackageScriptEditDeniedError(relPath, edit);
  }

  /**
   * The rename/copy form: a file moved onto a manifest path brings its
   * content's scripts with it. A directory move keeps every manifest inside
   * it as it was, so only a file landing on a manifest name is compared.
   */
  private async guardPackageScriptMove(
    toPath: string,
    fromFull: string,
    toFull: string,
    ctx?: JournalContext,
    opts?: WorkspaceMutationOptions,
  ): Promise<void> {
    if (!actsForGezel(ctx, opts) || opts?.userInitiated) return;
    if (!(await packageManifestName(toPath, toFull))) return;
    const source = await stat(fromFull).catch(() => null);
    if (!source?.isFile()) return;
    await this.guardPackageScriptEdit(toPath, toFull, await readFile(fromFull), ctx, opts);
  }

  private async logWorkspaceEditHistory(
    id: string,
    tool: 'replace_in_file' | 'apply_patch' | 'insert_at_marker' | 'replace_lines',
    result: WorkspaceEditResult,
    ctx?: JournalContext,
  ): Promise<void> {
    await this.history?.log({
      kind: 'workspace.write',
      projectId: id,
      ...(ctx?.gezelId ? { gezelId: ctx.gezelId } : {}),
      summary: `${tool} ${result.path} (+${result.addedLines} −${result.removedLines})`,
      details: {
        path: result.path,
        tool,
        addedLines: result.addedLines,
        removedLines: result.removedLines,
        diff: result.diff,
        ...(result.diffTruncated ? { diffTruncated: true } : {}),
      },
    });
  }

  /**
   * Binary variant of `writeProjectWorkspaceFile`. Used by image
   * generation and any other tool that needs to drop a non-text asset
   * directly into the workspace where the developer's HTML/CSS can
   * reference it via a normal relative path. Skips the workspace
   * journal (which is text-shaped) but still emits a history event so
   * postmortems can see what was written and when.
   */
  /** Publish a host-owned staged upload. Never accepts a page-supplied source path. */
  async importProjectWorkspaceFile(
    id: string,
    filePath: string,
    stagedPath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const gate = await this.assertWorkspaceWritable(id, { initiatedByGezel: true, path: filePath });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, filePath, { allowRoot: false });
    await mkdir(dirname(full), { recursive: true });
    signal?.throwIfAborted();
    await copyFileAtomic(stagedPath, full, { noReplace: true, signal });
    await this.history?.log({
      kind: 'workspace.write',
      projectId: id,
      summary: `Imported ${filePath}`,
      details: { path: filePath, binary: true, origin: 'page' },
    });
    await this.touchProject(id);
  }

  async writeProjectWorkspaceBinary(
    id: string,
    filePath: string,
    data: Buffer,
    ctx?: JournalContext,
    options?: { createOnly?: boolean },
  ): Promise<void> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: !!ctx?.gezelId,
      path: filePath,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, filePath, { allowRoot: false });
    await this.guardPackageScriptEdit(filePath, full, data, ctx);
    await mkdir(dirname(full), { recursive: true });
    await writeFileAtomic(full, data, { noReplace: options?.createOnly });
    await this.history?.log({
      kind: 'workspace.write',
      projectId: id,
      ...(ctx?.gezelId ? { gezelId: ctx.gezelId } : {}),
      summary: `Wrote ${filePath} (${data.length} bytes binary)`,
      details: { path: filePath, bytes: data.length, binary: true },
    });
    await this.touchProject(id);
  }

  /**
   * Copy a file from the project's artifacts drawer to its workspace,
   * preserving bytes exactly (no UTF-8 round-trip). This is the path
   * the model uses to relocate binaries that `generate_image` or any
   * other artifact-writing tool produced — the naive `read_artifact +
   * writeFile` flow corrupts non-text content because the read returns
   * a JSON string. Composed of the existing binary read + binary write
   * primitives so workspace-gate, history, and project-touch all fire
   * the same way they would for any other workspace mutation.
   */
  async copyProjectArtifactToWorkspace(
    id: string,
    source: string,
    dest: string,
    ctx?: JournalContext,
  ): Promise<{ source: string; dest: string; bytes: number }> {
    const binary = await this.readProjectArtifactBinary(id, source);
    if (!binary) {
      throw new Error(`artifact not found at "${source}"`);
    }
    await this.writeProjectWorkspaceBinary(id, dest, binary.data, ctx);
    return { source, dest, bytes: binary.data.length };
  }

  async rmProjectWorkspacePath(
    id: string,
    filePath: string,
    opts: WorkspaceMutationOptions & { recursive?: boolean } = {},
    ctx?: JournalContext,
  ): Promise<void> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: actsForGezel(ctx, opts),
      ...(opts.userInitiated ? { userInitiated: true } : {}),
      path: filePath,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, filePath, { allowRoot: false });
    // `force: true` so removing a missing path is a no-op (matches the
    // model's mental model of "make sure this is gone"). `recursive` is
    // caller-opt-in — models can't accidentally wipe a directory tree.
    await rm(full, { force: true, recursive: opts.recursive === true });
    await appendJournalEntry(this.home, id, 'delete', filePath, { ctx });
    await this.history?.log({
      kind: 'workspace.delete',
      projectId: id,
      ...(ctx?.gezelId ? { gezelId: ctx.gezelId } : {}),
      summary: `Deleted ${filePath}`,
      details: { path: filePath, recursive: opts.recursive === true },
    });
    await this.touchProject(id);
  }

  async mkdirProjectWorkspace(
    id: string,
    dirPath: string,
    ctx?: JournalContext,
    opts: WorkspaceMutationOptions = {},
  ): Promise<void> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: actsForGezel(ctx, opts),
      ...(opts.userInitiated ? { userInitiated: true } : {}),
      path: dirPath,
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    const full = await resolveInside(gate.workspaceDir, dirPath, { allowRoot: false });
    await mkdir(full, { recursive: true });
    await appendJournalEntry(this.home, id, 'mkdir', dirPath, { ctx });
    await this.history?.log({
      kind: 'workspace.mkdir',
      projectId: id,
      ...(ctx?.gezelId ? { gezelId: ctx.gezelId } : {}),
      summary: `Created directory ${dirPath}`,
      details: { path: dirPath },
    });
    await this.touchProject(id);
  }

  /**
   * `noReplace` refuses a destination that already exists: `fs.rename`
   * replaces a file silently, which neither the person's own rename nor a
   * proposal they approved may do to a file they did not name.
   */
  async renameProjectWorkspacePath(
    id: string,
    fromPath: string,
    toPath: string,
    ctx?: JournalContext,
    opts: WorkspaceMutationOptions & { noReplace?: boolean } = {},
  ): Promise<void> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: actsForGezel(ctx, opts),
      ...(opts.userInitiated ? { userInitiated: true } : {}),
      path: [fromPath, toPath],
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    // A folder moved to `.claude` brings any `settings.json` it holds.
    if (actsForGezel(ctx, opts)) {
      await assertNotAgentCliSettingsDestination(gate.workspaceDir, toPath);
    }
    const fromFull = await resolveInside(gate.workspaceDir, fromPath, { allowRoot: false });
    const toFull = await resolveInside(gate.workspaceDir, toPath, { allowRoot: false });
    if (
      opts.noReplace &&
      (await pathExists(toFull)) &&
      !(await isSameFileInOtherCase(fromFull, toFull))
    ) {
      throw new WorkspacePathExistsError(toPath);
    }
    await this.guardPackageScriptMove(toPath, fromFull, toFull, ctx, opts);
    await mkdir(dirname(toFull), { recursive: true });
    await rename(fromFull, toFull);
    await appendJournalEntry(this.home, id, 'rename', toPath, { fromPath, ctx });
    await this.history?.log({
      kind: 'workspace.move',
      projectId: id,
      ...(ctx?.gezelId ? { gezelId: ctx.gezelId } : {}),
      summary: `Renamed ${fromPath} → ${toPath}`,
      details: { fromPath, toPath },
    });
    await this.touchProject(id);
  }

  /**
   * Copy a file or folder inside the workspace. Never replaces anything at
   * the destination. Only a user-initiated apply calls this today.
   */
  async copyProjectWorkspacePath(
    id: string,
    fromPath: string,
    toPath: string,
    ctx?: JournalContext,
    opts: { userInitiated?: boolean } = {},
  ): Promise<void> {
    const gate = await this.assertWorkspaceWritable(id, {
      initiatedByGezel: !!ctx?.gezelId,
      ...(opts.userInitiated ? { userInitiated: true } : {}),
      path: [fromPath, toPath],
    });
    if (!gate.ok) throw new WorkspaceWriteDeniedError(gate);
    // A folder moved to `.claude` brings any `settings.json` it holds.
    if (ctx?.gezelId) await assertNotAgentCliSettingsDestination(gate.workspaceDir, toPath);
    const fromFull = await resolveInside(gate.workspaceDir, fromPath, { allowRoot: false });
    const toFull = await resolveInside(gate.workspaceDir, toPath, { allowRoot: false });
    if (await pathExists(toFull)) throw new Error(`${toPath} already exists`);
    await this.guardPackageScriptMove(toPath, fromFull, toFull, ctx, opts);
    await mkdir(dirname(toFull), { recursive: true });
    await cp(fromFull, toFull, { recursive: true, errorOnExist: true, force: false });
    await appendJournalEntry(this.home, id, 'copy', toPath, { fromPath, ctx });
    await this.history?.log({
      kind: 'workspace.copy',
      projectId: id,
      ...(ctx?.gezelId ? { gezelId: ctx.gezelId } : {}),
      summary: `Copied ${fromPath} → ${toPath}`,
      details: { fromPath, toPath },
    });
    await this.touchProject(id);
  }

  // ---------- shared documents library ----------

  documentsDir(): string {
    return this.documents.documentsDir();
  }

  async listDocuments(subpath = ''): Promise<ProjectFileEntry[]> {
    return this.documents.listDocuments(subpath);
  }

  async listDocumentsRecursive(): Promise<ProjectFileEntry[]> {
    return this.documents.listDocumentsRecursive();
  }

  /** Close any in-flight document-edit audit windows (service shutdown). */
  async flushDocumentAudit(): Promise<void> {
    await this.documents.flushAudit();
  }

  async readDocumentAsMarkdown(
    filePath: string,
  ): Promise<{ content: string; converted: boolean } | null> {
    return this.documents.readDocumentAsMarkdown(filePath);
  }

  async listDocumentsRecursiveDetailed(
    opts: { withStats?: boolean; includeHidden?: boolean; subpath?: string } = {},
  ): Promise<WalkDirResult> {
    return this.documents.listDocumentsRecursiveDetailed(opts);
  }

  async readDocument(filePath: string): Promise<string | null> {
    return this.documents.readDocument(filePath);
  }

  async documentSize(filePath: string): Promise<number | null> {
    return this.documents.documentSize(filePath);
  }

  /**
   * Read a shared-library document sidecar as raw bytes. Native document
   * media export uses this for images, narration, and embedded clips while
   * keeping all user-state access behind Store.
   */
  async readDocumentBinary(filePath: string): Promise<{ data: Buffer; mimeType: string } | null> {
    return this.documents.readDocumentBinary(filePath);
  }

  async writeDocument(
    filePath: string,
    content: string,
    actor?: import('./documents-store.js').DocumentWriteActor,
    options?: { createOnly?: boolean },
  ): Promise<void> {
    await this.documents.writeDocument(filePath, content, actor, options);
  }

  /**
   * Binary sibling of `writeDocument` — same dir, same path-traversal
   * guard, but writes raw bytes. Powers the squisq editor's Files panel
   * (image uploads + media-sidecar writes) that lives next to a markdown
   * document.
   */
  async writeDocumentBinary(filePath: string, data: Uint8Array): Promise<void> {
    await this.documents.writeDocumentBinary(filePath, data);
  }

  async deleteDocument(
    filePath: string,
    actor?: import('./documents-store.js').DocumentWriteActor,
  ): Promise<void> {
    await this.documents.deleteDocument(filePath, actor);
  }

  async createDocumentFolder(folderPath: string): Promise<void> {
    await this.documents.createDocumentFolder(folderPath);
  }

  async renameDocument(fromPath: string, toPath: string): Promise<void> {
    await this.documents.renameDocument(fromPath, toPath);
  }

  // ---------- chat sessions ----------

  async writeSession(session: ChatSession): Promise<void> {
    const dir = gezelSessionsDir(this.home, session.gezelId, this.external);
    await mkdir(dir, { recursive: true });
    const path = gezelSessionFile(this.home, session.gezelId, session.id, this.external);
    // Atomic write via tmp + rename. A plain `writeFile` truncates the
    // target to zero, extends it to the new length, then writes the
    // bytes — three independent steps the OS commits separately. A
    // crash / force-kill / power loss between the size extension and
    // the data flush leaves NTFS (and ext4) with a file whose metadata
    // claims N bytes but whose contents are all-NUL, which then fails
    // `JSON.parse` with `Unexpected token '' is not valid JSON` on
    // next read. Writing to a sibling tmp and renaming is atomic from
    // the application's perspective: either the old session or the
    // new one is at the target path, never an in-between zeroed file.
    await writeFileAtomic(path, `${JSON.stringify(session, null, 2)}\n`);
    this.taskSessions.note(session.gezelId, session.id, session.taskRef);
    this.sessionOwners.set(session.id, session.gezelId);
    this.notifySessionChange({ type: 'write', gezelId: session.gezelId, sessionId: session.id });
    if (!this.engineOnly) await this.startupHome.cacheSession(session).catch(() => {});
  }

  /**
   * Per-session lock serializing {@link mutateSession}'s read-modify-writes
   * with each other and with {@link deleteSession}.
   */
  private readonly sessionMutationChains = new KeyedLock();
  private readonly keptLocalWrites = new KeyedLock();

  /**
   * Serialized read-modify-write on one session file.
   *
   * A bare `getSession` → mutate → `writeSession` is not safe against a
   * concurrent one: both callers write a full replacement of the record,
   * and whichever rename lands last silently drops the other's edit.
   * Re-reading right before the write does NOT close this — it only
   * protects against writes that landed *before* the read. Wild-caught as
   * a full-suite-only flake in `questions.test.ts`: background memory
   * extraction read the record, the question route stamped
   * `pendingQuestionId` and wrote, then extraction's `extractedUpTo`
   * write clobbered the stamp.
   *
   * Callers hold the lock for the whole cycle. `mutate` edits the record
   * in place; returning exactly `false` skips the write (nothing to
   * change, or the record moved out from under the caller). The return
   * value reports whether anything was persisted. Note this serializes
   * only mutations that go through here — a caller writing a long-lived
   * in-memory record (ChatManager's live turn state) still overwrites
   * wholesale.
   */
  async mutateSession(
    gezelId: string,
    sessionId: string,
    mutate: (session: ChatSession) => unknown,
  ): Promise<boolean> {
    const key = `${gezelId}/${sessionId}`;
    return this.sessionMutationChains.run(key, async () => {
      const session = await this.getSession(gezelId, sessionId);
      if (!session) return false;
      if ((await mutate(session)) === false) return false;
      await this.writeSession(session);
      return true;
    });
  }

  /**
   * {@link writeSession} for work that finishes after its turn did, when the
   * person may have deleted the conversation: a bare write would bring the
   * file back. Returns whether the session was still there to write.
   */
  async writeSessionIfPresent(session: ChatSession): Promise<boolean> {
    return this.sessionMutationChains.run(`${session.gezelId}/${session.id}`, async () => {
      const path = gezelSessionFile(this.home, session.gezelId, session.id, this.external);
      if (!(await pathExists(path))) return false;
      await this.writeSession(session);
      return true;
    });
  }

  /**
   * Read + JSON-parse + Zod-validate a session file. Returns null if the
   * file is missing (silent), and logs a warn before returning null when
   * the JSON or schema is malformed — corrupt sessions stay invisible to
   * the chat layer instead of cascading type errors deeper.
   *
   * A genuinely-unparseable file is *quarantined* (renamed to
   * `<name>.json.corrupt-<ts>`), not just skipped: `listSessions`,
   * `listTimeline`, and the task scheduler's re-drive all rescan these
   * directories continuously, so a file left in place re-logs the same
   * warning on every pass forever. The classic culprit is an all-NUL file
   * left by a pre-`writeFileAtomic` crash — its bytes are already
   * unrecoverable, so we move it aside (preserving it for inspection)
   * rather than delete, and scans skip it because it no longer ends in
   * `.json`. Same quarantine convention as `readGezelGrowth`. Valid JSON
   * that merely fails schema validation is NOT quarantined below — that
   * can be benign version skew worth keeping.
   */
  private async readSessionFile(path: string, label: string): Promise<ChatSession | null> {
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      log.warn(
        `[store] session ${label} is not valid JSON — quarantining:`,
        err instanceof Error ? err.message : err,
      );
      await rename(path, `${path}.corrupt-${Date.now()}`).catch(() => {});
      return null;
    }
    const result = ChatSessionSchema.safeParse(parsed);
    if (!result.success) {
      log.warn(
        `[store] session ${label} failed schema validation; skipping:`,
        result.error.message,
      );
      return null;
    }
    return result.data;
  }

  /**
   * A session file's summary, from {@link sessionScanCache} when the file is
   * unchanged. `session` is set only when this call had to parse the file, so
   * a caller that needs the transcript does not read it twice.
   */
  private async scanSessionFile(
    path: string,
    label: string,
  ): Promise<{ summary: ChatSessionSummary; session: ChatSession | null } | null> {
    let identity: { mtimeMs: number; ctimeMs: number; size: number; ino: number };
    try {
      const st = await stat(path);
      identity = { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino };
    } catch {
      this.sessionScanCache.delete(path);
      return null;
    }
    const hit = this.sessionScanCache.get(path);
    if (
      hit &&
      hit.mtimeMs === identity.mtimeMs &&
      hit.ctimeMs === identity.ctimeMs &&
      hit.size === identity.size &&
      hit.ino === identity.ino
    ) {
      return { summary: hit.summary, session: null };
    }
    const session = await this.timelineSessionCache.read(path, () =>
      this.readSessionFile(path, label),
    );
    if (!session) {
      this.sessionScanCache.delete(path);
      return null;
    }
    const summary = sessionSummary(session);
    this.sessionScanCache.set(path, { ...identity, summary });
    return { summary, session };
  }

  async getSession(gezelId: string, sessionId: string): Promise<ChatSession | null> {
    const session = await this.readSessionFile(
      gezelSessionFile(this.home, gezelId, sessionId, this.external),
      `${gezelId}/${sessionId}`,
    );
    if (!session) return null;
    // Legacy-intent migration: earlier Copilot turns shipped phase
    // announcements as inline italic markdown (`\n_...label..._\n\n`)
    // baked into `content`. Upgrade those to structured `intents[]`
    // in place so the UI renders them as HR dividers the same way
    // live turns do now. Idempotent — once a message has `intents`,
    // we skip it on future reads.
    if (migrateLegacyIntents(session)) {
      try {
        await this.writeSession(session);
      } catch (err) {
        log.warn(
          `[store] legacy-intent migration write-back failed for ${gezelId}/${sessionId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
    return session;
  }

  /**
   * Locate a session by id without knowing which gezel owns it: the owner
   * remembered for that id when its file is still there, else a look in
   * every gezel's `sessions/` folder.
   */
  async findSessionById(sessionId: string): Promise<ChatSession | null> {
    const owner = await this.sessionOwner(sessionId);
    return owner ? this.getSession(owner, sessionId) : null;
  }

  /**
   * A session for reading only. An unchanged file is not read or parsed
   * again, which matters because Activity and the request tracker look up
   * every thread they show on each poll (docs/footprint.md). The record is
   * shared with other readers: never change it; use {@link getSession} for a
   * copy to edit and write back.
   */
  async readSessionSnapshot(sessionId: string): Promise<ChatSession | null> {
    const owner = await this.sessionOwner(sessionId);
    if (!owner) return null;
    const path = gezelSessionFile(this.home, owner, sessionId, this.external);
    return this.timelineSessionCache.read(path, () =>
      this.readSessionFile(path, `${owner}/${sessionId}`),
    );
  }

  /** Which gezel's folder holds each session id seen; a hint, checked before use. */
  private readonly sessionOwners = new Map<string, string>();

  private async sessionOwner(sessionId: string): Promise<string | null> {
    const exists = (gezelId: string) =>
      stat(gezelSessionFile(this.home, gezelId, sessionId, this.external)).then(
        (info) => info.isFile(),
        () => false,
      );
    const known = this.sessionOwners.get(sessionId);
    if (known && (await exists(known))) return known;
    if (known) this.sessionOwners.delete(sessionId);
    for (const gezelId of await safeReaddir(gezelPaths(this.home, this.external).gezels)) {
      if (!(await exists(gezelId))) continue;
      this.sessionOwners.set(sessionId, gezelId);
      return gezelId;
    }
    return null;
  }

  async deleteSession(gezelId: string, sessionId: string): Promise<void> {
    const { unlink } = await import('node:fs/promises');
    // Under the lock, so an edit that already read the file cannot write it back.
    await this.sessionMutationChains.run(`${gezelId}/${sessionId}`, async () => {
      try {
        await unlink(gezelSessionFile(this.home, gezelId, sessionId, this.external));
      } catch {
        /* already gone */
      }
    });
    await this.deleteSessionWireTranscript(gezelId, sessionId);
    await this.deleteSessionTrajectory(gezelId, sessionId);
    this.taskSessions.forget(gezelId, sessionId);
    if (this.sessionOwners.get(sessionId) === gezelId) this.sessionOwners.delete(sessionId);
    this.notifySessionChange({ type: 'delete', gezelId, sessionId });
  }

  // ---------- stateless-session wire transcripts ----------
  //
  // The exact transcript a local-engine session last sent, so a restart can
  // reseed it with the prompt the engine cached (see
  // `SessionWireTranscriptSchema`). Derived state: losing one only costs a
  // re-prefill, so reads treat anything unreadable as absent.

  async writeSessionWireTranscript(
    gezelId: string,
    checkpoint: SessionWireTranscript,
  ): Promise<void> {
    const path = gezelSessionWireTranscriptFile(
      this.home,
      gezelId,
      checkpoint.sessionId,
      this.external,
    );
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, JSON.stringify(checkpoint));
  }

  async readSessionWireTranscript(
    gezelId: string,
    sessionId: string,
  ): Promise<SessionWireTranscript | null> {
    try {
      const raw = await readFile(
        gezelSessionWireTranscriptFile(this.home, gezelId, sessionId, this.external),
        'utf8',
      );
      const parsed = SessionWireTranscriptSchema.safeParse(JSON.parse(raw));
      return parsed.success && parsed.data.sessionId === sessionId ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async deleteSessionWireTranscript(gezelId: string, sessionId: string): Promise<void> {
    try {
      await rm(gezelSessionWireTranscriptFile(this.home, gezelId, sessionId, this.external), {
        force: true,
      });
    } catch {
      /* best-effort: an orphaned checkpoint is never read without its session */
    }
  }

  // ---------- recorded trajectories ----------
  //
  // A session's turn trace (`ChatSession.recordTrajectory`), appended as JSON
  // Lines while the turn runs. A line cut off by a crash is skipped on read.

  async appendSessionTrajectory(
    gezelId: string,
    sessionId: string,
    events: readonly TrajectoryEvent[],
  ): Promise<void> {
    if (events.length === 0) return;
    const path = gezelSessionTrajectoryFile(this.home, gezelId, sessionId, this.external);
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, events.map((event) => `${JSON.stringify(event)}\n`).join(''), 'utf8');
  }

  async readSessionTrajectory(gezelId: string, sessionId: string): Promise<TrajectoryEvent[]> {
    let raw: string;
    try {
      raw = await readFile(
        gezelSessionTrajectoryFile(this.home, gezelId, sessionId, this.external),
        'utf8',
      );
    } catch {
      return [];
    }
    const events: TrajectoryEvent[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line) as TrajectoryEvent);
      } catch {
        // The last line of a run that was killed can be cut off.
      }
    }
    return events;
  }

  async deleteSessionTrajectory(gezelId: string, sessionId: string): Promise<void> {
    await rm(gezelSessionTrajectoryFile(this.home, gezelId, sessionId, this.external), {
      force: true,
    }).catch(() => {});
  }

  /**
   * Whether any chat session was ever saved. Reads directory names only, so
   * the start screen can ask it on every boot of a home nobody has used yet.
   */
  async hasAnySession(): Promise<boolean> {
    for (const gezelId of await safeReaddir(gezelPaths(this.home, this.external).gezels)) {
      const files = await readdirIfReadable(gezelSessionsDir(this.home, gezelId, this.external));
      if (files?.some((file) => file.endsWith('.json'))) return true;
    }
    return false;
  }

  async listSessions(opts?: {
    gezelId?: string;
    projectId?: string;
  }): Promise<ChatSessionSummary[]> {
    const gezelIds = opts?.gezelId
      ? [opts.gezelId]
      : await safeReaddir(gezelPaths(this.home, this.external).gezels);
    const summaries: ChatSessionSummary[] = [];
    for (const gezelId of gezelIds) {
      const dir = gezelSessionsDir(this.home, gezelId, this.external);
      const files = await readdirIfReadable(dir);
      for (const file of files ?? []) {
        if (!file.endsWith('.json')) continue;
        const scanned = await this.scanSessionFile(join(dir, file), `${gezelId}/${file}`);
        if (!scanned) continue;
        this.taskSessions.note(gezelId, scanned.summary.id, scanned.summary.taskRef);
        if (opts?.projectId && scanned.summary.projectId !== opts.projectId) continue;
        summaries.push({ ...scanned.summary });
      }
      // A listing that failed (a busy or locked folder) leaves the gezel to be
      // listed in full again, rather than its task sessions looking absent.
      if (files) this.taskSessions.markComplete(gezelId);
    }
    return sortSessionSummaries(summaries);
  }

  /**
   * Summaries of the sessions bound to `taskRef`, newest activity first,
   * optionally narrowed to one gezel or project: what {@link listSessions}
   * filtered by `taskRef` returns, from the task-session index rather than a
   * walk of every session file. A gezel not yet listed in full by this process
   * is listed once first.
   */
  async listTaskSessions(
    taskRef: string,
    opts: { gezelId?: string; projectId?: string } = {},
  ): Promise<ChatSessionSummary[]> {
    const gezelIds = opts.gezelId
      ? [opts.gezelId]
      : await safeReaddir(gezelPaths(this.home, this.external).gezels);
    await this.taskSessions.completeGezels(gezelIds, (gezelId) => this.listSessions({ gezelId }));
    const wanted = new Set(gezelIds);
    const summaries: ChatSessionSummary[] = [];
    for (const { gezelId, sessionId } of this.taskSessions.sessionsFor(taskRef)) {
      if (!wanted.has(gezelId)) continue;
      const path = gezelSessionFile(this.home, gezelId, sessionId, this.external);
      const scanned = await this.scanSessionFile(path, `${gezelId}/${sessionId}.json`);
      if (!scanned) {
        // Only a session that is gone leaves the index. One that could not be
        // read right now would otherwise be replaced by a new empty thread.
        if (await isMissingFile(path)) this.taskSessions.forget(gezelId, sessionId);
        continue;
      }
      this.taskSessions.note(gezelId, sessionId, scanned.summary.taskRef);
      if (scanned.summary.taskRef !== taskRef) continue;
      if (opts.projectId && scanned.summary.projectId !== opts.projectId) continue;
      summaries.push({ ...scanned.summary });
    }
    return sortSessionSummaries(summaries);
  }

  /**
   * Build an interleaved, chronologically-sorted slice of messages across
   * every session in scope. Used by the project + global timeline UI.
   *
   * Each row carries its parent session's identity (gezelId, sessionId,
   * title, taskRef, ...) so the UI can group rows by session and label
   * each bubble with its author.
   *
   * `before` is exclusive (return messages strictly older than the cursor).
   * Result is the trailing `limit` messages — i.e. the most-recent slice
   * before the cursor — sorted ascending by `at`. `hasMore` is true when
   * older messages remain that weren't returned.
   *
   * Task workflow sessions all use the task-launching session as their
   * visual parent. `handoffFrom` separately identifies the immediately
   * preceding workflow step so the UI can say who passed the work along
   * without turning peer steps into an ever-deeper thread chain.
   *
   * `taskRef` narrows the scope to one task's sessions — what the Task
   * detail's Chat tab uses so its history matches the task in its header
   * instead of showing every conversation in the project.
   */
  async listTimeline(opts: {
    projectId?: string;
    gezelId?: string;
    taskRef?: string;
    /**
     * Narrows the scope to threads about these app items
     * (`ChatSession.subject.key`) — the Office pane's focused chat.
     */
    subjectKeys?: readonly string[];
    /** Narrows the scope to the threads editing this craftbook (its AI assist). */
    craftbookRef?: string;
    limit: number;
    before?: string;
    includeArchived?: boolean;
    /** Include internal prompts for the debug transcript. */
    includeHidden?: boolean;
    /**
     * Leave out scheduled runs' sessions (`isScheduledRunSession`) and every
     * session opened beneath one. Home's conversation passes this.
     */
    excludeScheduledRuns?: boolean;
    /**
     * Indexed workspace paths for a project, used to recognize workspace
     * files an assistant reply named in prose. Supplied by the caller
     * because the listing's owner (`WorkspaceIndexManager`) is built on top
     * of this Store. Omit it and the backfill sees artifacts only.
     */
    workspaceFiles?: (projectId: string) => Promise<readonly string[]>;
  }): Promise<{
    messages: TimelineMessage[];
    hasMore: boolean;
    terminalEntries?: TerminalTimelineEntry[];
  }> {
    const limit = Math.max(1, Math.min(500, opts.limit));
    const includeArchived = opts.includeArchived === true;
    const before = opts.before;
    const subjectKeys = opts.subjectKeys?.length ? new Set(opts.subjectKeys) : null;
    const aboutSubject = (subject: { key: string } | undefined) =>
      !subjectKeys || (subject !== undefined && subjectKeys.has(subject.key));

    const gezelIds = opts.gezelId
      ? [opts.gezelId]
      : await safeReaddir(gezelPaths(this.home, this.external).gezels);

    // Collect every in-scope session up front so we can both flatten
    // messages and resolve handoff lineage from the same data.
    const sessions: ChatSession[] = [];
    for (const gezelId of gezelIds) {
      const dir = gezelSessionsDir(this.home, gezelId, this.external);
      const files = await safeReaddir(dir);
      for (const file of files) {
        if (!file.endsWith('.json')) continue;
        const path = join(dir, file);
        const label = `${gezelId}/${file}`;
        // Scope on the cached summary first so another project's transcripts
        // are never parsed; re-checked below against the full session.
        const scanned = await this.scanSessionFile(path, label);
        if (!scanned) continue;
        if (opts.projectId && scanned.summary.projectId !== opts.projectId) continue;
        if (opts.taskRef && scanned.summary.taskRef !== opts.taskRef) continue;
        if (!aboutSubject(scanned.summary.subject)) continue;
        if (opts.craftbookRef && scanned.summary.craftbookRef !== opts.craftbookRef) continue;
        if (!includeArchived && scanned.summary.archived) continue;
        const session =
          scanned.session ??
          (await this.timelineSessionCache.read(path, () => this.readSessionFile(path, label)));
        if (!session) continue;
        if (opts.projectId && session.projectId !== opts.projectId) continue;
        // Task scoping is exact-match on the session's pinned `taskRef`,
        // which keeps handoff sessions (spawned by `advance_task_step`
        // under the same ref but a different gezel) in view while
        // dropping every unrelated conversation in the project.
        if (opts.taskRef && session.taskRef !== opts.taskRef) continue;
        if (!aboutSubject(session.subject)) continue;
        if (opts.craftbookRef && session.craftbookRef !== opts.craftbookRef) continue;
        if (!includeArchived && session.archived) continue;
        sessions.push(session);
      }
    }
    if (opts.excludeScheduledRuns) dropScheduledRunSessions(sessions);

    // Older task entry sessions predate `task.launchSessionId`, but their
    // launcher often still carries the durable `craftbook-start` tool card.
    // Index those receipts by task ref before resolving each child. Prefer
    // the original invocation over a later idempotent "reused" receipt, then
    // the earliest card when malformed history contains more than one start.
    const legacyTaskLaunchers = new Map<
      string,
      { session: ChatSession; at: string; reused: boolean }
    >();
    for (const candidate of sessions) {
      for (const message of candidate.messages) {
        for (const call of message.toolCalls ?? []) {
          if (call.card?.kind !== 'craftbook-start') continue;
          const taskRef = call.card.taskRef;
          const next = {
            session: candidate,
            at: message.at,
            reused: call.card.reused === true,
          };
          const current = legacyTaskLaunchers.get(taskRef);
          if (
            !current ||
            (current.reused && !next.reused) ||
            (current.reused === next.reused && next.at < current.at)
          ) {
            legacyTaskLaunchers.set(taskRef, next);
          }
        }
      }
    }

    // Resolve containment and handoff lineage separately. Task workflow
    // sessions are siblings beneath the launch session; their immediate
    // predecessor is retained in `handoffOf` only for attribution. Older
    // records used the predecessor as parent, so walk those chains back to
    // the root (or use a persisted craftbook-start receipt) at read time.
    const sessionsById = new Map(sessions.map((session) => [session.id, session]));
    const parentOf = new Map<string, SessionParent>();
    const handoffOf = new Map<string, SessionLink>();
    const isTaskParent = (parent: SessionParent | undefined): parent is SessionParent =>
      parent?.kind === 'task-entry' || parent?.kind === 'task-handoff';
    const taskRoot = (session: ChatSession, initial: SessionParent): SessionParent => {
      let root = initial;
      const seen = new Set<string>([session.id]);
      while (!seen.has(root.sessionId)) {
        seen.add(root.sessionId);
        const linked = sessionsById.get(root.sessionId);
        if (!linked || linked.taskRef !== session.taskRef || !isTaskParent(linked.parentSession)) {
          break;
        }
        root = linked.parentSession;
      }
      return root;
    };
    for (const s of sessions) {
      if (s.parentSession && !isTaskParent(s.parentSession)) {
        parentOf.set(s.id, s.parentSession);
        continue;
      }
      if (!s.taskRef) {
        if (s.parentSession) parentOf.set(s.id, s.parentSession);
        continue;
      }
      let best: ChatSession | null = null;
      for (const other of sessions) {
        if (other.id === s.id) continue;
        if (other.taskRef !== s.taskRef) continue;
        if (other.projectId !== s.projectId) continue;
        if (other.gezelId === s.gezelId) continue;
        if (other.createdAt >= s.createdAt) continue;
        if (!best || other.createdAt > best.createdAt) best = other;
      }

      const immediate =
        s.handoffFrom ??
        (s.parentSession?.kind === 'task-handoff'
          ? { gezelId: s.parentSession.gezelId, sessionId: s.parentSession.sessionId }
          : best
            ? { gezelId: best.gezelId, sessionId: best.id }
            : undefined);
      if (immediate) handoffOf.set(s.id, immediate);

      const launcher = legacyTaskLaunchers.get(s.taskRef)?.session;
      if (launcher && launcher.id !== s.id) {
        parentOf.set(s.id, {
          gezelId: launcher.gezelId,
          sessionId: launcher.id,
          kind: immediate ? 'task-handoff' : 'task-entry',
        });
        continue;
      }
      if (s.parentSession) {
        const root = taskRoot(s, s.parentSession);
        parentOf.set(s.id, {
          gezelId: root.gezelId,
          sessionId: root.sessionId,
          kind: immediate ? 'task-handoff' : 'task-entry',
        });
        continue;
      }
      if (best) {
        const inherited = isTaskParent(best.parentSession)
          ? taskRoot(best, best.parentSession)
          : undefined;
        parentOf.set(
          s.id,
          inherited
            ? {
                gezelId: inherited.gezelId,
                sessionId: inherited.sessionId,
                kind: 'task-handoff',
              }
            : {
                gezelId: best.gezelId,
                sessionId: best.id,
                kind: 'task-handoff',
              },
        );
      }
    }

    // Select the page before doing per-message enrichment. The API's limit
    // must bound reference matching and row construction as well as its JSON.
    const eligible = sessions.flatMap((session) =>
      session.messages.filter(
        (message) =>
          (message.role === 'user' || message.role === 'assistant') &&
          (!message.hidden || opts.includeHidden) &&
          (!before || message.at < before),
      ),
    );
    eligible.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const hasMore = eligible.length > limit;
    const pageMessages = new Set(eligible.slice(-limit));

    // Gather one file inventory per in-scope project so we can backfill
    // `referencedFiles` on assistant messages that predate the server-side
    // parser. One recursive artifact walk plus one read of the indexer's
    // persisted workspace listing per project, reused across every message
    // in that project's sessions — the lookup tables are built once here
    // rather than per message, which is what keeps a 20k-file workspace
    // affordable on a timeline page.
    const projectFileIndex = new Map<string, FileInventoryIndex>();
    const uniqueProjects = new Set(sessions.map((s) => s.projectId));
    for (const pid of uniqueProjects) {
      const needsReferenceResolution = sessions.some(
        (s) =>
          s.projectId === pid &&
          s.messages.some(
            (m) =>
              pageMessages.has(m) &&
              m.role === 'assistant' &&
              (!m.referencedFiles || hasQualifiedReferenceMismatch(m.content, m.referencedFiles)),
          ),
      );
      if (!needsReferenceResolution) continue;
      const [artifacts, workspace] = await Promise.all([
        this.listProjectArtifactsRecursive(pid)
          .then((files) => files.filter((f) => !f.isDirectory).map((f) => f.path))
          .catch(() => [] as string[]),
        opts.workspaceFiles?.(pid).catch(() => [] as readonly string[]) ?? [],
      ]);
      projectFileIndex.set(pid, buildFileInventoryIndex({ artifacts, workspace }));
    }

    // Backfill task-refs on assistant messages that predate the
    // task-ref parser. Only walk the task index when a legacy message
    // exists; the global list is cheap (one readdir per project) and
    // reused across every backfilled message.
    let taskRefs: string[] | null = null;
    const hasLegacyTaskRefAssistant = sessions.some((s) =>
      s.messages.some((m) => pageMessages.has(m) && m.role === 'assistant' && !m.referencedTasks),
    );
    if (hasLegacyTaskRefAssistant) {
      try {
        const all = await this.listAllTasks();
        taskRefs = all.map((t) => t.ref);
      } catch {
        taskRefs = [];
      }
    }

    // Flatten into rows tagged with parent session metadata.
    const rows: TimelineMessage[] = [];
    for (const s of sessions) {
      const parentSession = parentOf.get(s.id);
      const handoffFrom = handoffOf.get(s.id);
      // Sessions written before `ChatMessage.origin` existed carry no marker
      // on their dispatch seed, so a task thread would still open with the
      // machinery's words labelled "You". `startHandoffSession` always
      // creates the session with a taskRef and *then* sends the seed, which
      // makes "first user message of a task-scoped session" an exact
      // structural stand-in — no matching on seed wording, which drifts.
      const legacySeedAt =
        s.taskRef && !s.messages.some((m) => m.origin)
          ? s.messages.find((m) => m.role === 'user')?.at
          : undefined;
      for (const m of s.messages) {
        if (!pageMessages.has(m)) continue;
        if (m.role !== 'user' && m.role !== 'assistant') continue;
        if (m.hidden && !opts.includeHidden) continue;
        if (before && m.at >= before) continue;
        // Assistant-only: either forward the persisted list or compute one
        // on the fly from the project's current file inventory. A message
        // carrying only the legacy artifact-only field is recomputed rather
        // than widened, so existing history gains workspace references too.
        let refs = m.referencedFiles;
        const mismatchedQualifiedReference =
          m.role === 'assistant' && !!refs && hasQualifiedReferenceMismatch(m.content, refs);
        if (m.role === 'assistant' && (!refs || mismatchedQualifiedReference)) {
          const index = projectFileIndex.get(s.projectId);
          const computed = index ? matchReferencedFilesWithIndex(m.content, index) : [];
          if (computed.length > 0 || mismatchedQualifiedReference) refs = computed;
          else if (m.referencedArtifacts?.length) {
            refs = referencedFilesFromArtifactPaths(m.referencedArtifacts);
          }
        }
        const legacyArtifactRefs = refs ? artifactPathsOf(refs) : [];
        let tRefs = m.referencedTasks;
        if (m.role === 'assistant' && !tRefs && taskRefs && taskRefs.length > 0) {
          const computed = matchReferencedTasksInContent(m.content, taskRefs);
          if (computed.length > 0) tRefs = computed;
        }
        rows.push({
          sessionId: s.id,
          gezelId: s.gezelId,
          projectId: s.projectId,
          sessionTitle: s.title,
          sessionCreatedAt: s.createdAt,
          sessionLastActivityAt: s.lastActivityAt,
          sessionProviderName: s.providerName,
          ...(s.source ? { sessionSource: s.source } : {}),
          ...(s.model ? { sessionModel: s.model } : {}),
          ...((s.contextWindow ?? s.numCtx)
            ? { sessionContextWindow: s.contextWindow ?? s.numCtx }
            : {}),
          ...(s.contextAutoCompactRatio !== undefined
            ? { sessionContextAutoCompactRatio: s.contextAutoCompactRatio }
            : {}),
          ...(s.compactionCount !== undefined ? { sessionCompactionCount: s.compactionCount } : {}),
          ...(s.lastCompactedAt ? { sessionLastCompactedAt: s.lastCompactedAt } : {}),
          ...(s.archived ? { sessionArchived: true } : {}),
          ...(s.lastTurnError ? { sessionLastTurnError: s.lastTurnError } : {}),
          ...(s.lastTurnErrorDetail ? { sessionLastTurnErrorDetail: s.lastTurnErrorDetail } : {}),
          ...(s.taskRef ? { taskRef: s.taskRef } : {}),
          ...(s.stepId ? { stepId: s.stepId } : {}),
          ...(parentSession ? { parentSession } : {}),
          ...(handoffFrom ? { handoffFrom } : {}),
          ...(m.id ? { id: m.id } : {}),
          role: m.role,
          content: m.content,
          at: m.at,
          ...(m.from ? { from: m.from } : {}),
          ...(m.relayedImages ? { relayedImages: m.relayedImages } : {}),
          ...(m.nudge ? { nudge: true } : {}),
          ...(m.draftId ? { draftId: m.draftId } : {}),
          ...(m.hidden ? { hidden: true } : {}),
          ...(m.origin === 'system' || (legacySeedAt !== undefined && m.at === legacySeedAt)
            ? { origin: 'system' as const }
            : {}),
          ...(refs && refs.length > 0 ? { referencedFiles: refs } : {}),
          ...(m.deliverable ? { deliverable: m.deliverable } : {}),
          ...(m.retrieval && m.retrieval.hits.length > 0 ? { retrieval: m.retrieval } : {}),
          ...(m.inclusions && m.inclusions.length > 0 ? { inclusions: m.inclusions } : {}),
          ...(m.grounding ? { grounding: m.grounding } : {}),
          ...(legacyArtifactRefs.length > 0 ? { referencedArtifacts: legacyArtifactRefs } : {}),
          ...(tRefs && tRefs.length > 0 ? { referencedTasks: tRefs } : {}),
          ...(m.toolCalls && m.toolCalls.length > 0 ? { toolCalls: m.toolCalls } : {}),
          ...(m.intents && m.intents.length > 0 ? { intents: m.intents } : {}),
          ...(m.pendingQuestionId ? { pendingQuestionId: m.pendingQuestionId } : {}),
          ...(m.warnings && m.warnings.length > 0 ? { warnings: m.warnings } : {}),
          ...(m.reasoning ? { reasoning: m.reasoning } : {}),
          ...(m.reasoningDurationMs !== undefined
            ? { reasoningDurationMs: m.reasoningDurationMs }
            : {}),
          ...(m.costUsd !== undefined ? { costUsd: m.costUsd } : {}),
          ...(m.attemptedToolCalls && m.attemptedToolCalls.length > 0
            ? { attemptedToolCalls: m.attemptedToolCalls }
            : {}),
          ...(m.synthetic ? { synthetic: m.synthetic } : {}),
          ...(m.contextCompaction ? { contextCompaction: m.contextCompaction } : {}),
          ...(m.crewIntroduction ? { crewIntroduction: m.crewIntroduction } : {}),
          ...(m.makerGezelId ? { makerGezelId: m.makerGezelId } : {}),
        });
      }
    }

    rows.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

    // Callers may annotate rows; never expose nested arrays from the cached
    // transcript. Only the bounded page needs cloning.
    const trimmed = structuredClone(rows);
    await this.linkUnindexedWorkspaceFiles(trimmed);

    // Unfiltered per-project queries also pull terminal entries from the
    // project's terminal threads. Returned as a sibling array; the UI
    // interleaves by `at`. Gezel- and task-scoped project queries are chat
    // surfaces too, so project-wide shell activity must stay out of them.
    // Global + gezel-only queries likewise keep their chat-only shape.
    let terminalEntries: TerminalTimelineEntry[] | undefined;
    if (opts.projectId && !opts.gezelId && !opts.taskRef) {
      const collected = await this.collectProjectTerminalEntries(
        opts.projectId,
        includeArchived,
        before,
      );
      if (collected.length > 0) {
        collected.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
        terminalEntries = collected;
      }
    }

    return { messages: trimmed, hasMore, ...(terminalEntries ? { terminalEntries } : {}) };
  }

  /**
   * Link workspace files a stored reply names but its `referencedFiles` lack.
   * That list was built against the indexer's persisted listing when the
   * reply was saved, and a file written during the turn is routinely missing
   * from it — so the deck a task just published stayed plain text in the
   * reply announcing it, and would forever, since stored lists are forwarded
   * as-is. Runs over the returned page only, newest first, with one stat
   * budget for the whole page and one answer cache per project.
   */
  private async linkUnindexedWorkspaceFiles(rows: TimelineMessage[]): Promise<void> {
    const budget: DiskProbeBudget = { remaining: TIMELINE_DISK_PROBE_BUDGET };
    const probes = new Map<string, ReturnType<typeof createWorkspaceFileProbe>>();
    for (let i = rows.length - 1; i >= 0 && budget.remaining > 0; i -= 1) {
      const row = rows[i]!;
      if (row.role !== 'assistant' || !row.content) continue;
      const known = row.referencedFiles ?? [];
      const missing = unresolvedQualifiedPaths(row.content, known);
      if (missing.length === 0) continue;
      let probe = probes.get(row.projectId);
      if (!probe) {
        probe = createWorkspaceFileProbe(this, row.projectId);
        probes.set(row.projectId, probe);
      }
      const found = await probe(missing, budget);
      if (found.length === 0) continue;
      const merged = mergeReferencedFiles(known, found);
      rows[i] = { ...row, referencedFiles: merged };
    }
  }

  // ---------- terminal threads (per-project) ----------

  /**
   * Slug a workingDir (relative to project root) into a stable threadId.
   * Empty string → `_root`. Path separators and unsafe chars collapse to
   * underscores; the result is filesystem-safe and unique across siblings
   * because the FULL relative path is encoded (not just the leaf).
   *
   * Slug ambiguity for non-ASCII paths is not reversible — callers store
   * the raw workingDir on the thread to reconstruct it.
   */
  terminalThreadId(workingDir: string): string {
    const trimmed = workingDir.replace(/^\/+|\/+$/g, '');
    if (trimmed === '') return '_root';
    const sanitized = trimmed
      .replace(/[^A-Za-z0-9._\-/]/g, '_')
      .replace(/\//g, '__')
      .replace(/_+/g, '_');
    return sanitized || '_root';
  }

  async writeTerminalThread(thread: TerminalThread): Promise<void> {
    const dir = projectTerminalsDir(this.home, thread.projectId);
    await mkdir(dir, { recursive: true });
    const path = projectTerminalFile(this.home, thread.projectId, thread.id);
    await writeFileAtomic(path, `${JSON.stringify(thread, null, 2)}\n`);
  }

  private async readTerminalThreadFile(
    path: string,
    label: string,
  ): Promise<TerminalThread | null> {
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      log.warn(
        `[store] terminal thread ${label} is not valid JSON:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
    const result = TerminalThreadSchema.safeParse(parsed);
    if (!result.success) {
      log.warn(
        `[store] terminal thread ${label} failed schema validation; skipping:`,
        result.error.message,
      );
      return null;
    }
    return result.data;
  }

  async getTerminalThread(projectId: string, threadId: string): Promise<TerminalThread | null> {
    return this.readTerminalThreadFile(
      projectTerminalFile(this.home, projectId, threadId),
      `${projectId}/${threadId}`,
    );
  }

  async listTerminalThreads(projectId: string): Promise<TerminalThreadSummary[]> {
    const dir = projectTerminalsDir(this.home, projectId);
    const files = await safeReaddir(dir);
    const out: TerminalThreadSummary[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const thread = await this.readTerminalThreadFile(join(dir, file), `${projectId}/${file}`);
      if (!thread) continue;
      let lastCommand: string | undefined;
      for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
        const message = thread.messages[index];
        if (message?.kind !== 'command') continue;
        lastCommand = message.content;
        break;
      }
      out.push({
        id: thread.id,
        projectId: thread.projectId,
        workingDir: thread.workingDir,
        createdAt: thread.createdAt,
        lastActivityAt: thread.lastActivityAt,
        ...(thread.archived ? { archived: true } : {}),
        ...(lastCommand !== undefined ? { lastCommand } : {}),
      });
    }
    out.sort((a, b) =>
      a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0,
    );
    return out;
  }

  async deleteTerminalThread(projectId: string, threadId: string): Promise<void> {
    const { unlink } = await import('node:fs/promises');
    try {
      await unlink(projectTerminalFile(this.home, projectId, threadId));
    } catch {
      /* already gone */
    }
  }

  /**
   * Append a TerminalMessage to a thread, updating `lastActivityAt`.
   * Creates the thread if it doesn't exist. Returns the persisted thread.
   * Concurrent callers must serialize externally — the TerminalManager
   * runs a per-thread queue for that.
   */
  async appendTerminalMessage(
    projectId: string,
    threadId: string,
    workingDir: string,
    message: TerminalMessage,
  ): Promise<TerminalThread> {
    const existing = await this.getTerminalThread(projectId, threadId);
    const now = nowIso();
    const thread: TerminalThread = existing
      ? { ...existing, messages: [...existing.messages, message], lastActivityAt: now }
      : {
          version: 1,
          id: threadId,
          projectId,
          workingDir,
          createdAt: now,
          lastActivityAt: now,
          messages: [message],
        };
    await this.writeTerminalThread(thread);
    return thread;
  }

  /** Flatten every terminal thread for `projectId` into timeline entries. */
  private async collectProjectTerminalEntries(
    projectId: string,
    includeArchived: boolean,
    before: string | undefined,
  ): Promise<TerminalTimelineEntry[]> {
    const dir = projectTerminalsDir(this.home, projectId);
    const files = await safeReaddir(dir);
    const entries: TerminalTimelineEntry[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const thread = await this.readTerminalThreadFile(join(dir, file), `${projectId}/${file}`);
      if (!thread) continue;
      if (!includeArchived && thread.archived) continue;
      for (const m of thread.messages) {
        if (before && m.at >= before) continue;
        entries.push({
          threadId: thread.id,
          projectId: thread.projectId,
          workingDir: thread.workingDir,
          threadCreatedAt: thread.createdAt,
          threadLastActivityAt: thread.lastActivityAt,
          ...(thread.archived ? { threadArchived: true } : {}),
          messageId: m.id,
          msgKind: m.kind,
          content: m.content,
          at: m.at,
          ...(m.resolvedFrom ? { resolvedFrom: m.resolvedFrom } : {}),
          ...(m.stdout !== undefined ? { stdout: m.stdout } : {}),
          ...(m.stderr !== undefined ? { stderr: m.stderr } : {}),
          ...(m.exitCode !== undefined ? { exitCode: m.exitCode } : {}),
          ...(m.durationMs !== undefined ? { durationMs: m.durationMs } : {}),
          ...(m.truncated ? { truncated: true } : {}),
          ...(m.errorMessage ? { errorMessage: m.errorMessage } : {}),
          ...(m.fileReferences ? { fileReferences: m.fileReferences } : {}),
          ...(m.cwd !== undefined ? { cwd: m.cwd } : {}),
        });
      }
    }
    return entries;
  }

  private async readInstalledPackages(id: string): Promise<InstalledPackage[]> {
    const pkgPath = join(projectPrivateDir(this.home, id), 'package.json');
    try {
      const raw = await readFile(pkgPath, 'utf8');
      const parsed = JSON.parse(raw) as {
        dependencies?: Record<string, string>;
      };
      const deps = parsed.dependencies ?? {};
      return Object.entries(deps).map(([name, version]) => ({ name, version }));
    } catch {
      return [];
    }
  }

  /**
   * Read `package.json#scripts` from the project's workspace directory
   * — the actual cwd that `pnpm run`, `npx`, and user edits operate on.
   * Returns an empty map (never throws) when there's no package.json or
   * the file is malformed.
   */
  async readPackageJsonScripts(
    id: string,
  ): Promise<{ scripts: Record<string, string>; packageManager?: string }> {
    const workspaceDir = await this.projectWorkspaceDir(id);
    const pkgPath = join(workspaceDir, 'package.json');
    try {
      const raw = await readFile(pkgPath, 'utf8');
      const parsed = JSON.parse(raw) as {
        scripts?: Record<string, string>;
        packageManager?: string;
      };
      const scripts: Record<string, string> = {};
      for (const [name, body] of Object.entries(parsed.scripts ?? {})) {
        if (typeof name === 'string' && typeof body === 'string') scripts[name] = body;
      }
      return {
        scripts,
        ...(typeof parsed.packageManager === 'string'
          ? { packageManager: parsed.packageManager }
          : {}),
      };
    } catch {
      return { scripts: {} };
    }
  }

  // ---------- memories (gezel, project, and the person's own) ----------

  async appendMemory(
    scope: MemoryScope,
    id: string,
    text: string,
    kind?: MemoryKind,
    source?: MemorySource,
  ): Promise<void> {
    await this.memories.appendMemory(scope, id, text, kind, source);
  }

  async listMemoryDays(scope: MemoryScope, id: string): Promise<string[]> {
    return this.memories.listMemoryDays(scope, id);
  }

  async readMemoryDay(scope: MemoryScope, id: string, day: string): Promise<string> {
    return this.memories.readMemoryDay(scope, id, day);
  }

  async readRecentMemories(scope: MemoryScope, id: string, days = 7): Promise<string> {
    return this.memories.readRecentMemories(scope, id, days);
  }

  /** Replace one daily memory file wholesale (compaction output). */
  async writeMemoryDay(
    scope: MemoryScope,
    id: string,
    day: string,
    content: string,
  ): Promise<void> {
    await this.memories.writeMemoryDay(scope, id, day, content);
  }

  async deleteMemoryDay(scope: MemoryScope, id: string, day: string): Promise<void> {
    await this.memories.deleteMemoryDay(scope, id, day);
  }

  /**
   * Copy daily memory files into `memories/archive/<runId>/` before a
   * compaction rewrites them. Pure copy — originals untouched. The
   * archive dir is invisible to `listMemoryDays` (which reads `daily/`
   * only). Returns the archive directory path.
   */
  async archiveMemoryDays(
    scope: MemoryScope,
    id: string,
    days: string[],
    runId: string,
  ): Promise<string> {
    return this.memories.archiveMemoryDays(scope, id, days, runId);
  }

  memorySummaryPath(scope: MemoryScope, id: string): string {
    return this.memories.memorySummaryPath(scope, id);
  }

  /**
   * Curated "lessons from past work" document — gezel scope only by
   * design: lessons are the transferable knowledge layer, distilled
   * periodically from gezel-scope memories and injected into the stable
   * system-prompt prefix. Project scope keeps similarity recall only.
   */
  memoryLessonsPath(gezelId: string): string {
    return this.memories.memoryLessonsPath(gezelId);
  }

  async readMemoryLessons(gezelId: string): Promise<string> {
    return this.memories.readMemoryLessons(gezelId);
  }

  async writeMemoryLessons(gezelId: string, content: string): Promise<void> {
    await this.memories.writeMemoryLessons(gezelId, content);
  }

  /* ─── Reminders (one per project, set by its scripts) ───────────────── */

  async getProjectReminder(projectId: string): Promise<ProjectReminder | null> {
    let raw: string;
    try {
      raw = await readFile(projectReminderFile(this.home, projectId), 'utf8');
    } catch {
      return null;
    }
    const parsed = ProjectReminderSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      log.warn(`[reminders] ignoring an unreadable reminder for ${projectId}`);
      return null;
    }
    return parsed.data;
  }

  /** Set (replacing any earlier one) or clear a project's reminder. */
  async setProjectReminder(projectId: string, reminder: ProjectReminder | null): Promise<void> {
    if (!(await this.getProject(projectId))) throw new Error(`project not found: ${projectId}`);
    const path = projectReminderFile(this.home, projectId);
    if (!reminder) {
      await rm(path, { force: true });
      return;
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(
      path,
      `${JSON.stringify(ProjectReminderSchema.parse(reminder), null, 2)}\n`,
    );
  }

  async listReminders(): Promise<Array<ProjectReminder & { projectName?: string }>> {
    const out: Array<ProjectReminder & { projectName?: string }> = [];
    for (const project of await this.listProjects()) {
      const reminder = await this.getProjectReminder(project.id).catch(() => null);
      if (reminder) out.push({ ...reminder, projectName: project.name });
    }
    return out;
  }

  /* ─── Lookouts (the person's standing instructions to a project) ────── */

  /**
   * A project's lookouts, without any that no longer parse (a hand edit, or a
   * newer build's field this one rejects); a save keeps those as they are.
   * Throws when the file is there but cannot be read. Never touches the
   * project's `updatedAt`.
   */
  async listLookouts(projectId: string): Promise<Lookout[]> {
    return (await this.readStoredLookouts(projectId)).rows;
  }

  private async readStoredLookouts(projectId: string): Promise<StoredRows<Lookout>> {
    const stored = await readJsonToUpdate(projectLookoutsFile(this.home, projectId), (value) =>
      splitStoredRows((value as { lookouts?: unknown } | null)?.lookouts, LookoutSchema),
    );
    if (!stored) return { rows: [], unread: [] };
    if (stored.unread.length > 0) {
      log.warn(`[lookouts] ${stored.unread.length} unreadable lookout(s) in ${projectId}`);
    }
    return stored;
  }

  /** Never expose page-private records to workspace, artifact or session readers.
   * Keep the read and mutation together. Never hold this lock across a provider call. */
  async participation<T>(
    projectId: string,
    update: (state: ParticipationState, project: Project) => T,
  ): Promise<T> {
    return this.participationLocks.run(projectId, async () => {
      const project = await this.getProject(projectId);
      if (
        !project ||
        project.id !== projectId ||
        project.storageScope === 'machine-shared' ||
        project.projectType?.source !== 'bundled' ||
        project.projectType?.id !== 'social-participation'
      )
        throw new Error('Participation unavailable');
      const dir = projectPrivateDir(this.home, project.id);
      const file = join(dir, 'participation.json');
      const raw = await readFileIfPresent(file);
      const state = ParticipationStateSchema.parse(
        raw === null ? { version: 1, projectId } : JSON.parse(raw),
      );
      if (state.projectId !== projectId) throw new Error('Wrong participation project');
      const before = JSON.stringify(state);
      const result = update(state, project);
      if (JSON.stringify(state) !== before) {
        state.revision++;
        await mkdir(dir, { recursive: true });
        await writeFileAtomic(
          file,
          `${JSON.stringify(ParticipationStateSchema.parse(state), null, 2)}\n`,
        );
      }
      return result;
    });
  }

  /** Conservative discovery reservations survive rule deletion, failures and
   * restarts. Keys are opaque hashes. No provider text or credentials here. */
  async reserveDiscovery(keys: string[], now: Date, daily: number, monthly: number) {
    return this.participationLocks.run('discovery:budget', async () => {
      const file = join(this.home, 'discovery-budget.json');
      const raw = await readFileIfPresent(file);
      const day = now.toISOString().slice(0, 10);
      const month = day.slice(0, 7);
      const entries: Record<string, { day: string; used: number; total: number }> =
        raw === null ? {} : JSON.parse(raw);
      for (const [key, row] of Object.entries(entries)) {
        if (
          !Number.isSafeInteger(row.total) ||
          !Number.isSafeInteger(row.used) ||
          row.used < 0 ||
          row.total < row.used ||
          row.day > day ||
          !/^\d{4}-\d\d-\d\d$/.test(row.day)
        )
          throw Error('Invalid discovery budget');
        if (!row.day.startsWith(month)) delete entries[key];
      }
      const rows = keys.map((key) => {
        const old = entries[key];
        return { day, used: old?.day === day ? old.used : 0, total: old?.total ?? 0 };
      });
      const limit = Math.min(
        25,
        ...rows.map((row, i) =>
          Math.min((i === 0 ? 100 : daily) - row.used, (i === 0 ? 3000 : monthly) - row.total),
        ),
      );
      if (limit < 10) return null;
      for (const [i, row] of rows.entries()) {
        row.used += limit;
        row.total += limit;
        entries[keys[i]!] = row;
      }
      await writeFileAtomic(file, `${JSON.stringify(entries, null, 2)}\n`, { durable: true });
      return { limit, day, month, reserved: rows[1]!.used, monthlyReserved: rows[1]!.total };
    });
  }

  /** The project's kept-local ledger: artifacts that hold kept-local data. */
  async readKeptLocal(projectId: string): Promise<KeptLocalEntry[]> {
    const path = projectKeptLocalFile(this.home, projectId);
    try {
      let raw: string;
      try {
        raw = await readFile(path, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        // A dangling ledger link or a missing ledger that previously existed
        // is indeterminate. Only a project with neither entry is new.
        const names: string[] = await readdir(dirname(path)).catch(
          (dirErr: NodeJS.ErrnoException): string[] => {
            if (dirErr.code === 'ENOENT') return [];
            throw dirErr;
          },
        );
        if (!names.includes(basename(path)) && !names.includes(`${basename(path)}.required`)) {
          return [];
        }
        throw err;
      }
      // Once observed, even a damaged legacy ledger must never look like first use.
      await this.markKeptLocalLedgerRequired(path);
      const { entries } = KeptLocalLedgerSchema.parse(JSON.parse(raw));
      const root = this.projectArtifactsDir(projectId);
      for (const entry of entries) {
        const full = safeJoin(root, entry.path.replaceAll('\\', '/'));
        if (!full || full === root) throw new Error('Invalid kept-local artifact path');
      }
      return entries;
    } catch {
      log.warn(`[kept-local] cannot verify the project ledger for ${projectId}`);
      throw new HttpStatusError('Gezel cannot verify this project’s local-only protections.', 503);
    }
  }

  private async markKeptLocalLedgerRequired(path: string): Promise<void> {
    const marker = `${path}.required`;
    try {
      if (!(await lstat(marker)).isFile()) throw new Error('Invalid ledger marker');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      await writeFileAtomic(marker, '1\n', { mode: 0o600, durable: true });
    }
  }

  /** Change the ledger; returning the same array writes nothing. */
  async updateKeptLocal(
    projectId: string,
    update: (entries: KeptLocalEntry[]) => KeptLocalEntry[],
  ): Promise<void> {
    await this.keptLocalWrites.run(projectId, async () => {
      const entries = await this.readKeptLocal(projectId);
      const next = update(entries);
      if (next === entries) return;
      const path = projectKeptLocalFile(this.home, projectId);
      await mkdir(dirname(path), { recursive: true });
      const file: KeptLocalLedger = { version: 1, entries: next };
      await writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`, {
        mode: 0o600,
        durable: true,
      });
      await this.markKeptLocalLedgerRequired(path);
    });
  }

  async writeLookouts(projectId: string, lookouts: Lookout[]): Promise<void> {
    const path = projectLookoutsFile(this.home, projectId);
    const { unread } = await this.readStoredLookouts(projectId);
    await mkdir(dirname(path), { recursive: true });
    const file = {
      version: 1,
      lookouts: [...lookouts.map((l) => LookoutSchema.parse(l)), ...unread],
    };
    await writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`);
  }

  /**
   * The page-library versions this project settled on, by library and form
   * (docs/page-libraries.md). A sidecar, never `project.json`: it changes when
   * a page first uses a library, and `updatedAt` reads as activity.
   */
  async readPageLibraryPins(projectId: string): Promise<PageLibraryPins> {
    const file = projectPageLibrariesFile(this.home, projectId);
    const stored = await readJsonToUpdate(file, (value) => {
      const parsed = value as { pins?: unknown };
      const pins: PageLibraryPins = {};
      if (!parsed.pins || typeof parsed.pins !== 'object') return pins;
      for (const [library, forms] of Object.entries(parsed.pins as Record<string, unknown>)) {
        if (!forms || typeof forms !== 'object') continue;
        const kept: PageLibraryPins[string] = {};
        for (const form of ['module', 'classic', 'style'] as const) {
          const version = (forms as Record<string, unknown>)[form];
          if (typeof version === 'string' && version.length <= 64) kept[form] = version;
        }
        pins[library] = kept;
      }
      return pins;
    });
    return stored ?? {};
  }

  async writePageLibraryPins(projectId: string, pins: PageLibraryPins): Promise<void> {
    const path = projectPageLibrariesFile(this.home, projectId);
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, `${JSON.stringify({ version: 1, pins }, null, 2)}\n`);
  }

  /**
   * What each lookout has done: today's counts, the commit a repo lookout last
   * acted on, and the last firings. Throws when the file is there but cannot
   * be read, because every caller writes back what it was given.
   */
  async readLookoutState(projectId: string): Promise<LookoutStateFile> {
    const stored = await readJsonToUpdate(
      projectLookoutStateFile(this.home, projectId),
      (value): LookoutStateFile => LookoutStateFileSchema.parse(value),
    );
    return stored ?? { version: 1, counters: {}, firings: [] };
  }

  async writeLookoutState(projectId: string, state: LookoutStateFile): Promise<void> {
    const path = projectLookoutStateFile(this.home, projectId);
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(
      path,
      `${JSON.stringify(LookoutStateFileSchema.parse(state), null, 2)}\n`,
    );
  }

  /* ─── Growth (per-gezel leveling state) ─────────────────────────────── */

  /**
   * Read a gezel's growth.json. Missing file → level-1 defaults. A
   * corrupt file (bad JSON or schema) is quarantined to
   * `growth.json.corrupt-<ts>` and the state recovered: level from the
   * highest resolved level-up in history, active traits survive in the
   * frontmatter (which is authoritative), and the XP ratchet recomputes
   * on the next refresh. A file that cannot be read throws: every refresh
   * writes back what it read, and level 1 would replace the real level.
   */
  async readGezelGrowth(gezelId: string): Promise<GezelGrowthState> {
    const path = gezelGrowthPath(this.home, gezelId, this.external);
    const raw = await readFileIfPresent(path);
    if (raw === null) return GezelGrowthStateSchema.parse({});
    try {
      return GezelGrowthStateSchema.parse(JSON.parse(raw));
    } catch (err) {
      await setAsideDamagedFile(path, err);
      return GezelGrowthStateSchema.parse({ level: await this.recoverGrowthLevel(gezelId) });
    }
  }

  /** Highest level recorded by resolution history events, else 1. */
  private async recoverGrowthLevel(gezelId: string): Promise<number> {
    try {
      const events = await this.history?.listEvents({
        gezelId,
        kinds: ['gezel.trait.adopted', 'gezel.tuning.adjusted', 'gezel.level.up'],
      });
      let level = 1;
      for (const e of events ?? []) {
        const toLevel = (e.details as { toLevel?: number; level?: number } | undefined) ?? {};
        const n = toLevel.toLevel ?? toLevel.level;
        if (typeof n === 'number' && n > level) level = n;
      }
      return level;
    } catch {
      return 1;
    }
  }

  async writeGezelGrowth(gezelId: string, state: GezelGrowthState): Promise<void> {
    const path = gezelGrowthPath(this.home, gezelId, this.external);
    await mkdir(dirname(path), { recursive: true });
    await writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`);
  }

  /** Lightweight `{level, pending}` for inlining on summaries; undefined when no growth.json. */
  private async readGrowthSummary(
    gezelId: string,
  ): Promise<{ level: number; pending?: boolean } | undefined> {
    const path = gezelGrowthPath(this.home, gezelId, this.external);
    try {
      const raw = JSON.parse(await readFile(path, 'utf8')) as {
        level?: number;
        pendingLevelUp?: unknown;
      };
      const level = typeof raw.level === 'number' && raw.level >= 1 ? raw.level : 1;
      return { level, ...(raw.pendingLevelUp ? { pending: true } : {}) };
    } catch {
      return undefined;
    }
  }

  /**
   * @deprecated Legacy summary.md viewer — nothing writes summary.md
   * anymore (compaction rewrites the daily corpus in place instead).
   * Kept so existing files on disk remain viewable.
   */
  async readMemorySummary(scope: MemoryScope, id: string): Promise<string> {
    return this.memories.readMemorySummary(scope, id);
  }

  memoryIndexDir(scope: MemoryScope, id: string): string {
    return this.memories.memoryIndexDir(scope, id);
  }

  // ---------- tasks (per-project, stable numeric IDs) ----------

  /**
   * Allocate the next monotonic task number for a project. Uses a plain-text
   * `.next-id` file under `tasks/` and an in-memory per-project mutex so
   * concurrent creates don't collide.
   */
  async nextProjectTaskNum(projectId: string): Promise<number> {
    return this.taskFiles.nextProjectTaskNum(projectId);
  }

  async writeTask(task: Task): Promise<void> {
    await this.taskFiles.writeTask(task);
  }

  async createTask(task: Task): Promise<void> {
    await this.taskFiles.createTask(task);
  }

  async readTask(projectId: string, num: number, opts?: ReadTaskOptions): Promise<Task | null> {
    return this.taskFiles.readTask(projectId, num, opts);
  }

  /**
   * Read just the `about.md` body for a task. Returns `''` when the
   * file is absent — callers that want to distinguish "no body" from
   * "empty body" should treat any empty result as "no body".
   */
  async readTaskAbout(projectId: string, num: number): Promise<string> {
    return this.taskFiles.readTaskAbout(projectId, num);
  }

  /**
   * Write the `about.md` body for a task. Mkdir's the task folder if
   * the task itself hasn't been written yet (rare but cheap to support
   * — keeps callers from having to interleave `writeTask` first).
   */
  async writeTaskAbout(projectId: string, num: number, body: string): Promise<void> {
    await this.taskFiles.writeTaskAbout(projectId, num, body);
  }

  async deleteTaskAbout(projectId: string, num: number): Promise<void> {
    await this.taskFiles.deleteTaskAbout(projectId, num);
  }

  iterateProjectTasks(projectId: string): AsyncIterable<Task> {
    return this.taskFiles.iterateProjectTasks(projectId);
  }

  /** Tasks with this own status, newest first, from the status index (see `TaskFilesStore`). */
  iterateProjectTasksWithStatus(projectId: string, status: LiveTaskStatus): AsyncIterable<Task> {
    return this.taskFiles.iterateProjectTasksWithStatus(projectId, status);
  }

  /** The same, limited to the task `rootRef` and its descendants. */
  iterateTaskTreeWithStatus(
    projectId: string,
    rootRef: string,
    status: LiveTaskStatus,
  ): AsyncIterable<Task> {
    return this.taskFiles.iterateTaskTreeWithStatus(projectId, rootRef, status);
  }

  iterateAllTasksWithStatus(status: LiveTaskStatus): AsyncIterable<Task> {
    return this.taskFiles.iterateAllTasksWithStatus(status);
  }

  /** A gezel's completed task work across the home, from the task-work index. */
  async taskWorkFor(gezelId: string): Promise<TaskWorkCredit> {
    return this.taskFiles.taskWorkFor(gezelId);
  }

  /** A project's task count and newest `updatedAt`, without reading its tasks. */
  async projectTaskSummary(projectId: string): Promise<ProjectTaskSummary> {
    return this.taskFiles.projectTaskSummary(projectId);
  }

  /** Child task numbers of `parentRef` in `projectId` (see `TaskFilesStore.listChildTaskNums`). */
  async listChildTaskNums(projectId: string, parentRef: string): Promise<number[]> {
    return this.taskFiles.listChildTaskNums(projectId, parentRef);
  }

  async listProjectTasks(projectId: string, opts?: ReadTaskOptions): Promise<Task[]> {
    return this.taskFiles.listProjectTasks(projectId, opts);
  }

  iterateAllTasks(): AsyncIterable<Task> {
    return this.taskFiles.iterateAllTasks();
  }

  async listAllTasks(): Promise<Task[]> {
    return this.taskFiles.listAllTasks();
  }

  // ---------- structured questions (per-project, single-file) ----------

  /**
   * Upsert a `Question` record. Read-merge-write keyed by `id`. Single
   * file per project (`questions.json`) — the panels always want the full
   * list, so the per-id task layout would be needless overhead here.
   */
  async writeQuestion(question: Question): Promise<void> {
    await this.updateProjectQuestions(question.projectId, (questions) => {
      const idx = questions.findIndex((q) => q.id === question.id);
      if (idx >= 0) questions[idx] = question;
      else questions.push(question);
      return true;
    });
  }

  /**
   * Edit a project's questions in one read-modify-write. `change` edits the
   * array in place and says whether it changed anything. Writes for one
   * project are serialized: unlocked, two cards filed at once each rewrote
   * the list they had read, and one was lost. One media collection reached
   * 4,600 cards (2.8 MB), so a batch of edits shares a single rewrite.
   */
  async updateProjectQuestions(
    projectId: string,
    change: (questions: Question[]) => boolean,
  ): Promise<void> {
    const file = projectQuestionsFile(this.home, projectId);
    await this.questionWriteLocks.run(projectId, async () => {
      // A copy: `change` may edit questions in place, and the listing's are
      // shared with its cache even when the change is abandoned.
      const existing = structuredClone(await this.readProjectQuestions(projectId));
      if (!change(existing)) return;
      await mkdir(dirname(file), { recursive: true });
      await writeFileAtomic(file, `${JSON.stringify(existing, null, 2)}\n`);
    });
  }

  async getQuestion(projectId: string, id: string): Promise<Question | null> {
    const all = await this.listProjectQuestions(projectId);
    return all.find((q) => q.id === id) ?? null;
  }

  /** A project's questions, newest first, or `[]` when the file is missing or unreadable. */
  async listProjectQuestions(projectId: string): Promise<Question[]> {
    return this.readProjectQuestions(projectId).catch(() => []);
  }

  /**
   * Throws when the file is there but cannot be read, so that a card filed at
   * that moment does not replace every other one. The parse is reused while the
   * file is unchanged: hooks on every task create, step and status change read it, and
   * re-parsing a 3.4 MB file each time took 13% of a bulk run's main thread
   * (2026-10-27). The array is fresh; the questions are shared, so read only.
   */
  private async readProjectQuestions(projectId: string): Promise<Question[]> {
    const file = projectQuestionsFile(this.home, projectId);
    // A stat that fails is no answer; the read below tells missing from unreadable.
    const info = await stat(file).catch(() => null);
    const identity = info && `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
    const cached = this.questionsCache.get(projectId);
    if (identity && cached?.identity === identity) return [...cached.questions];
    const parsed = await readJsonToUpdate(file, (value) => {
      if (!Array.isArray(value)) throw new Error('expected a list of questions');
      return value as Question[];
    });
    if (!parsed) return [];
    const questions = sortQuestionsNewestFirst(parsed);
    if (identity) this.questionsCache.set(projectId, { identity, questions });
    return [...questions];
  }

  /**
   * Every pending (unanswered, not declined) question across every
   * project. Drives the Home "Needs your input" panel + the Home tab
   * badge.
   */
  async listAllPendingQuestions(): Promise<Question[]> {
    const p = gezelPaths(this.home);
    // Same guard `listProjects` applies: the projects root holds OS
    // detritus (`.DS_Store`) alongside real project dirs, and an id that
    // fails `assertSafeEntityId` throws out of `projectQuestionsFile`.
    // Unguarded, one stray dotfile 500s the whole endpoint for every
    // project, so no pending question reaches the UI and any task parked
    // on `ask_user_question` waits on an answer the user cannot give.
    const projectIds = (await safeReaddir(p.projects)).filter(isSafeEntityId);
    const all: Question[] = [];
    for (const id of projectIds) {
      all.push(...pendingQuestions(await this.listProjectQuestions(id)));
    }
    return sortQuestionsNewestFirst(all);
  }

  /**
   * Look up an existing session and stamp `pendingQuestionId` onto its
   * most recent assistant message. Called from the questions route
   * after a question is created so the chat UI can correlate the card
   * with the bubble that asked it. No-ops if the session or assistant
   * message can't be found — the panel + badge surfaces still work
   * without the in-chat correlation.
   */
  async stampPendingQuestionOnLastAssistant(
    gezelId: string,
    sessionId: string,
    questionId: string,
  ): Promise<void> {
    await this.mutateSession(gezelId, sessionId, (session) => {
      for (let i = session.messages.length - 1; i >= 0; i--) {
        const m = session.messages[i];
        if (!m || m.role !== 'assistant') continue;
        m.pendingQuestionId = questionId;
        return true;
      }
      return false;
    });
  }

  async listTaskNotes(projectId: string, num: number, stepId?: string): Promise<TaskNote[]> {
    const file = projectTaskNotesFile(this.home, projectId, num, this.external);
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      return [];
    }
    const notes: TaskNote[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = TaskNoteSchema.parse(JSON.parse(trimmed));
        if (stepId !== undefined && parsed.stepId !== stepId) continue;
        notes.push(parsed);
      } catch {
        // Drop malformed lines silently — readers should not crash on
        // a single bad entry; the rest of the feed remains usable.
      }
    }
    notes.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return notes;
  }

  async appendTaskNote(projectId: string, num: number, note: TaskNote): Promise<void> {
    const file = projectTaskNotesFile(this.home, projectId, num, this.external);
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, `${JSON.stringify(note)}\n`, 'utf8');
  }

  async deleteTaskNote(projectId: string, num: number, noteId: string): Promise<TaskNote | null> {
    const file = projectTaskNotesFile(this.home, projectId, num, this.external);
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      return null;
    }
    let removed: TaskNote | null = null;
    const kept: string[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = TaskNoteSchema.parse(JSON.parse(trimmed));
        if (parsed.id === noteId && !removed) {
          removed = parsed;
          continue;
        }
        kept.push(JSON.stringify(parsed));
      } catch {
        kept.push(trimmed);
      }
    }
    if (!removed) return null;
    await writeFileAtomic(file, kept.length ? `${kept.join('\n')}\n` : '');
    return removed;
  }

  /**
   * Update an existing note's text in place, preserving id, author,
   * `at`, and `stepId`. Returns the updated note, or null when no
   * matching id exists. Rewrites the JSONL file atomically — same
   * pattern as `deleteTaskNote`.
   */
  async updateTaskNote(
    projectId: string,
    num: number,
    noteId: string,
    text: string,
  ): Promise<TaskNote | null> {
    const file = projectTaskNotesFile(this.home, projectId, num, this.external);
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch {
      return null;
    }
    let updated: TaskNote | null = null;
    const lines: string[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = TaskNoteSchema.parse(JSON.parse(trimmed));
        if (parsed.id === noteId && !updated) {
          updated = { ...parsed, text };
          lines.push(JSON.stringify(updated));
          continue;
        }
        lines.push(JSON.stringify(parsed));
      } catch {
        lines.push(trimmed);
      }
    }
    if (!updated) return null;
    await writeFileAtomic(file, lines.length ? `${lines.join('\n')}\n` : '');
    return updated;
  }

  // ── Installed toolsets ──

  isBundledToolset(id: string): boolean {
    return this.bundledToolsets.some((entry) => entry.toolsetId === id);
  }

  /**
   * Whether the copy this build ships replaces `version` of `id` installed
   * anywhere else: same toolset, at the shipped version or older. Before
   * DocBlocks shipped with Gezel, launching a document craftbook installed it
   * into the project, and from 1.26300 the same launch still downloaded an
   * older copy beside the shipped one. That copy joined every session in the
   * project, so one PowerPoint request put ~17k tokens of tool schemas back
   * into each Meester turn (1.26300.100 audit). A version that does not parse
   * is never replaced.
   */
  bundledToolsetSupersedes(id: string, version: string): boolean {
    const bundled = this.bundledToolsets.find((entry) => entry.toolsetId === id);
    if (!bundled) return false;
    try {
      return compareSemver(version, bundled.version) <= 0;
    } catch {
      return false;
    }
  }

  /**
   * The toolsets installed for a scope. Pass `forUpdate` when the list will be
   * changed and written back: a file that cannot be read then throws, where a
   * chat that only wants its tools goes on without them.
   */
  async listInstalledToolsets(
    scope: ToolsetsScope,
    opts?: { forUpdate?: boolean },
  ): Promise<InstalledToolset[]> {
    const stored = await this.readStoredToolsets(scope).then(
      ({ rows }) => rows,
      (err: unknown) => {
        if (opts?.forUpdate) throw err;
        return [];
      },
    );
    if (scope.kind !== 'system') return stored;
    const bundledIds = new Set(this.bundledToolsets.map((entry) => entry.toolsetId));
    return [...stored.filter((entry) => !bundledIds.has(entry.toolsetId)), ...this.bundledToolsets];
  }

  private async readStoredToolsets(scope: ToolsetsScope): Promise<StoredRows<InstalledToolset>> {
    const stored = await readJsonToUpdate(this.toolsetsFile(scope), (value) =>
      splitStoredRows(value, InstalledToolsetSchema),
    );
    if (stored) return stored;
    // One-time migration for system-scope only. The legacy path is
    // `system-toolsets.json`, which was shared with the bootstrap's
    // tracking record. When both subsystems wrote to it the file
    // contents oscillated — last write wins. If the legacy file
    // happens to currently be a valid `InstalledToolset[]` array,
    // recover the data rather than telling the user "not installed"
    // on everything. `writeInstalledToolsets` always lands at the
    // new path from here on out.
    if (scope.kind === 'system') {
      try {
        const legacyRaw = await readFile(systemToolsetsFile(this.home), 'utf8');
        const legacyParsed = InstalledToolsetSchema.array().safeParse(JSON.parse(legacyRaw));
        if (legacyParsed.success) return { rows: legacyParsed.data, unread: [] };
      } catch {
        /* legacy file missing or not a JSON array — give up */
      }
    }
    return { rows: [], unread: [] };
  }

  async writeInstalledToolsets(scope: ToolsetsScope, toolsets: InstalledToolset[]): Promise<void> {
    // Shipped paths belong to this process's installation, never to user state.
    const stored =
      scope.kind === 'system'
        ? toolsets.filter((entry) => !this.isBundledToolset(entry.toolsetId))
        : toolsets;
    const written = new Set<unknown>(stored.map((entry) => entry.toolsetId));
    const { unread } = await this.readStoredToolsets(scope);
    const kept = unread.filter(
      (row) => !written.has((row as { toolsetId?: unknown } | null)?.toolsetId),
    );
    const file = this.toolsetsFile(scope);
    await mkdir(dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify([...stored, ...kept], null, 2)}\n`);
  }

  /** Directory a toolset install pipeline can extract into for this scope. */
  toolsetInstallRoot(scope: ToolsetsScope): string {
    if (scope.kind === 'gezel') return gezelToolsetsInstallDir(this.home, scope.gezelId);
    if (scope.kind === 'project') return projectToolsetsInstallDir(this.home, scope.projectId);
    if (scope.kind === 'system') return systemToolsetsInstallDir(this.home);
    return sharedToolsetsInstallDir(this.home);
  }

  // ── Global toolset config ──
  //
  // One config per toolsetId, globally. Non-secret values only; secret
  // fields live in the SecretStore. Callers merge the two at spawn time.

  /**
   * A toolset's saved settings, or null when it has none. Throws when they
   * are there and would not open: a change writes them all back.
   */
  async readToolsetConfig(toolsetId: string): Promise<ToolsetConfig | null> {
    return readJsonToUpdate(toolsetConfigFile(this.home, toolsetId), (value) => {
      if (!value || typeof value !== 'object') throw new Error('expected toolset settings');
      return value as ToolsetConfig;
    });
  }

  async writeToolsetConfigValues(toolsetId: string, values: Record<string, string>): Promise<void> {
    const file = toolsetConfigFile(this.home, toolsetId);
    await mkdir(dirname(file), { recursive: true });
    const config: ToolsetConfig = {
      toolsetId,
      values,
      updatedAt: nowIso(),
    };
    await writeFileAtomic(file, `${JSON.stringify(config, null, 2)}\n`);
    await tryChmod600(file);
  }

  private toolsetsFile(scope: ToolsetsScope): string {
    if (scope.kind === 'gezel') return gezelToolsetsFile(this.home, scope.gezelId);
    if (scope.kind === 'project') return projectToolsetsFile(this.home, scope.projectId);
    // Previously this returned systemToolsetsFile(home), which
    // collided with the bootstrap's SystemTrackingRecord at the same
    // path — each subsystem silently overwrote the other. Now on its
    // own file. On first read of the new path, if it's missing but
    // the legacy path happens to still hold a valid `InstalledToolset[]`
    // array, we migrate — see `listInstalledToolsets`.
    if (scope.kind === 'system') return systemInstalledToolsetsFile(this.home);
    return sharedToolsetsFile(this.home);
  }

  /* ─── Local craftbook templates ─────────────────────────────────────── */

  async listLocalCraftbookTemplates(): Promise<CraftbookSummary[]> {
    return this.craftbooks.listLocalCraftbookTemplates();
  }

  async getLocalCraftbookTemplate(
    id: string,
    version?: string,
    options?: { forUpdate?: boolean },
  ): Promise<Craftbook | null> {
    return this.craftbooks.getLocalCraftbookTemplate(id, version, options);
  }

  async writeLocalCraftbookTemplate(book: Craftbook): Promise<void> {
    await this.craftbooks.writeLocalCraftbookTemplate(book);
  }

  async createCraftbook(
    book: Craftbook,
    options?: CreateCraftbookOptions,
  ): Promise<Craftbook | null> {
    return this.craftbooks.createCraftbook(book, options);
  }

  async deleteLocalCraftbookTemplate(id: string): Promise<void> {
    await this.craftbooks.deleteLocalCraftbookTemplate(id);
  }

  /* ─── Project-local craftbooks (workspace `.gezel/craftbooks/`) ──────── */

  async listProjectCraftbooks(projectId: string): Promise<CraftbookSummary[]> {
    return this.craftbooks.listProjectCraftbooks(projectId);
  }

  async getProjectCraftbook(
    projectId: string,
    id: string,
    version?: string,
    options: { throwOnInvalid?: boolean; forUpdate?: boolean } = {},
  ): Promise<Craftbook | null> {
    return this.craftbooks.getProjectCraftbook(projectId, id, version, options);
  }

  /**
   * `userInitiated` waives only the external-folder consent, for a write the
   * person approved with a click (an app update). Never from a model surface.
   */
  async writeProjectCraftbook(
    projectId: string,
    book: Craftbook,
    opts?: { userInitiated?: boolean },
  ): Promise<void> {
    await this.craftbooks.writeProjectCraftbook(projectId, book, opts);
  }

  async deleteProjectCraftbook(projectId: string, id: string): Promise<void> {
    await this.craftbooks.deleteProjectCraftbook(projectId, id);
  }

  async readProjectCraftbookProvenance(
    projectId: string,
    id: string,
  ): Promise<ProjectCraftbookProvenance | null> {
    return this.craftbooks.readProjectCraftbookProvenance(projectId, id);
  }

  /** Whether the project has this book, even one that does not load. */
  async hasProjectCraftbook(projectId: string, id: string): Promise<boolean> {
    return this.craftbooks.hasProjectCraftbook(projectId, id);
  }

  async writeProjectCraftbookProvenance(
    projectId: string,
    id: string,
    prov: ProjectCraftbookProvenance,
    opts?: { userInitiated?: boolean },
  ): Promise<void> {
    await this.craftbooks.writeProjectCraftbookProvenance(projectId, id, prov, opts);
  }
}

/** The first of `mila`, `mila-2`, … that no gezel of this project uses. */
async function freeProjectGezelId(workspaceDir: string, name: string): Promise<string> {
  const base = slugify(name) || randomUUID().slice(0, 8);
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (id === PROJECT_GEZEL_LOCAL_ID) continue;
    if (!(await isPresent(projectLocalGezelDir(workspaceDir, id)))) return id;
  }
}

async function tryChmod600(path: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    await chmod(path, 0o600);
  } catch {
    // best-effort; some filesystems don't support chmod
  }
}

async function safeReaddir(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory() || e.name.endsWith('.json')).map((e) => e.name);
  } catch {
    return [];
  }
}

/** A directory's entries: [] when it does not exist, null when it could not be read. */
async function readdirIfReadable(dir: string): Promise<string[] | null> {
  try {
    return await readdir(dir);
  } catch (err) {
    return isMissingError(err) ? [] : null;
  }
}

async function isMissingFile(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (err) {
    return isMissingError(err);
  }
}

function storedFindingLifecycle(value: unknown): StoredFindingLifecycle {
  const raw = (value as { findings?: unknown } | null)?.findings;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('expected a map of findings');
  }
  const stored: StoredFindingLifecycle = { findings: {}, unread: {} };
  for (const [fingerprint, entry] of Object.entries(raw)) {
    const row = (entry ?? {}) as Record<string, unknown>;
    if (row.status !== 'open' && row.status !== 'in_progress' && row.status !== 'resolved') {
      stored.unread[fingerprint] = entry;
      continue;
    }
    stored.findings[fingerprint] = {
      status: row.status,
      ...(typeof row.taskRef === 'string' ? { taskRef: row.taskRef } : {}),
      ...(typeof row.resolvedAt === 'string' ? { resolvedAt: row.resolvedAt } : {}),
    };
  }
  return stored;
}

/**
 * One-shot upgrade for assistant messages whose content still carries
 * the legacy inline italic phase-announcement format
 * (`\n_...label..._\n\n`). Extracts each match into a structured
 * `{ label, afterChars }` entry on `intents[]` and strips the marker
 * from `content` so the UI renders it as an HR divider instead of
 * italicized prose. Returns true if the session was mutated. Pure —
 * callers decide whether to write back.
 *
 * Safety gate: any assistant message that already has `intents` is
 * skipped (idempotent). Only matches the exact emission shape
 * (single-line label wrapped in leading + trailing newlines). A caption in
 * italics on a line of its own has that shape too, so only the messages that
 * can hold a marker are read: Copilot's, from before 2026-07-23, when every
 * build already kept intents apart.
 */
const LEGACY_INTENTS_BEFORE = Date.parse('2026-07-23T00:00:00Z');

function migrateLegacyIntents(session: ChatSession): boolean {
  if (session.providerName !== 'copilot') return false;
  let mutated = false;
  for (const msg of session.messages) {
    if (msg.role !== 'assistant') continue;
    if (!(Date.parse(msg.at) < LEGACY_INTENTS_BEFORE)) continue;
    if (msg.intents && msg.intents.length > 0) continue;
    if (!msg.content || !msg.content.includes('_')) continue;
    // Non-greedy `[^\n]+?` so labels containing underscores survive
    // (e.g. "Running test_foo.ts"). The `_\n\n` terminator is
    // distinctive enough that false positives on legitimate inline
    // italics (`Use _foo_ here.`) don't fire — those lack the two
    // trailing newlines.
    const pattern = /\n_([^\n]+?)_\n\n/g;
    const extracted: Array<{ label: string; afterChars: number }> = [];
    let rebuilt = '';
    let cursor = 0;
    pattern.lastIndex = 0;
    let match = pattern.exec(msg.content);
    while (match !== null) {
      const label = match[1]?.trim();
      if (label) {
        rebuilt += msg.content.slice(cursor, match.index);
        extracted.push({ label, afterChars: rebuilt.length });
        cursor = match.index + match[0].length;
      }
      match = pattern.exec(msg.content);
    }
    if (extracted.length === 0) continue;
    rebuilt += msg.content.slice(cursor);
    msg.content = rebuilt;
    msg.intents = extracted;
    mutated = true;
  }
  return mutated;
}

/**
 * If `workingDir` is itself an existing git checkout of a github.com
 * repo, return a `ProjectGitHub` that populates `url` (from origin) and
 * `checkoutDir = workingDir` so the GitHub features (status bar,
 * branch picker, etc.) light up without the user having to type the
 * URL. Returns `undefined` when the dir isn't a git repo, the origin
 * isn't github.com, or the existing link already points at a
 * different URL (we don't silently clobber a user-supplied link).
 */
async function autoDetectGitHubLink(
  workingDir: string,
  existing: ProjectGitHub | undefined,
): Promise<ProjectGitHub | undefined> {
  const inspected = await inspectGitWorkdir(workingDir);
  if (!inspected.isRepo || !inspected.originUrl) return undefined;
  const parsed = parseGitHubUrl(inspected.originUrl);
  if (!parsed) return undefined;
  // Honor an existing link only if it points at the same repo; refuse
  // to overwrite a different one (the user explicitly set it).
  if (existing?.url && !sameGitHubRepo(existing.url, parsed.canonical)) return undefined;
  return {
    ...(existing ?? {}),
    url: parsed.canonical,
    checkoutDir: workingDir,
    lastSyncedAt: new Date().toISOString(),
  };
}

/** Merge a properties patch onto the stored bag; empty string deletes. */
function mergeProjectProperties(
  existing: Record<string, string> | undefined,
  patch: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = { ...(existing ?? {}) };
  for (const [id, value] of Object.entries(patch)) {
    if (value === '') delete next[id];
    else next[id] = value;
  }
  return next;
}

function mergeGitHubPatch(
  existing: ProjectGitHub | undefined,
  patch: { url?: string; branch?: string } | null | undefined,
): ProjectGitHub | undefined {
  if (patch === undefined) return existing;
  if (patch === null) return undefined;
  // url is required to keep a link alive — clearing it via "" also unlinks.
  if (patch.url === '') return undefined;
  const url = patch.url ?? existing?.url;
  if (!url) return undefined;
  // Switching url drops service-managed fields so a re-clone happens fresh.
  if (existing && existing.url !== url) {
    return {
      url,
      ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
    };
  }
  return {
    ...(existing ?? { url }),
    url,
    ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
  };
}

/** Who a workspace change is for, when the journal context does not say. */
interface WorkspaceMutationOptions {
  /** The person approved this exact change. Never set it from anything a model can reach. */
  userInitiated?: boolean;
  /** A script is running for a gezel, so the gezel's own refusals apply. */
  initiatedByGezel?: boolean;
}

function actsForGezel(ctx?: JournalContext, opts?: WorkspaceMutationOptions): boolean {
  return Boolean(ctx?.gezelId || opts?.initiatedByGezel);
}

/** True when `Readme.md` and `README.md` are one file, on a disk that ignores case. */
async function isSameFileInOtherCase(from: string, to: string): Promise<boolean> {
  if (from.toLowerCase() !== to.toLowerCase()) return false;
  const [a, b] = await Promise.all([stat(from, { bigint: true }), stat(to, { bigint: true })]);
  return a.ino === b.ino && a.dev === b.dev;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The name to judge `relPath` by as a package manifest, or null when it is
 * not one: its own name, else the name the filesystem resolves it to. On a
 * volume that keeps 8.3 short names `PACKAG~1.JSO` opens `package.json`, and
 * a link opens its target, so the name a gezel typed proves nothing.
 */
async function packageManifestName(relPath: string, full: string): Promise<string | null> {
  if (isPackageManifestPath(relPath)) return relPath;
  const real = await realpathNearest(full);
  return real !== null && isPackageManifestPath(real) ? basename(real) : null;
}

function projectMetaStateOf(info: { size: number; mtimeMs: number } | null): string {
  return info ? `${info.size}:${info.mtimeMs}` : 'missing';
}

async function projectMetaFileState(path: string): Promise<string> {
  return projectMetaStateOf(await stat(path).catch(() => null));
}

/**
 * Remove scheduled runs' sessions, and sessions opened beneath them, in place.
 * A parent chain can be loaded in any order, so walk it rather than trusting
 * that a parent was seen first.
 */
function dropScheduledRunSessions(sessions: ChatSession[]): void {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const hidden = new Map<string, boolean>();
  const isHidden = (session: ChatSession, seen: Set<string>): boolean => {
    const known = hidden.get(session.id);
    if (known !== undefined) return known;
    let result = isScheduledRunSession(session);
    const parentId = session.parentSession?.sessionId;
    if (!result && parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = byId.get(parentId);
      result = parent ? isHidden(parent, seen) : false;
    }
    hidden.set(session.id, result);
    return result;
  };
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (isHidden(sessions[i]!, new Set([sessions[i]!.id]))) sessions.splice(i, 1);
  }
}

/** Newest activity first: the order every session listing returns. */
function sortSessionSummaries(summaries: ChatSessionSummary[]): ChatSessionSummary[] {
  return summaries.sort((a, b) =>
    a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0,
  );
}
