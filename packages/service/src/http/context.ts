import type { ProviderName } from '@bendyline/gezel';
import type { PageLibraryManager } from '@bendyline/gezel-inference/internal/page-libraries/manager';
import type { RelevanceModelManager as InferenceRelevanceModelManager } from '@bendyline/gezel-inference/internal/relevance/manager';
import type { AppToolRelayRegistry } from '../app-tools/relay-registry.js';
import type { ModelServerRegistry } from '../providers/openai-compatible/registry.js';
import type { OpenRouterAccount } from '../providers/openrouter/account.js';

import type { AmbientDashboardGenerator } from '../ambient/dashboard-generator.js';
import type { AppServeController } from '../app-serve/controller.js';
import type { ChannelManager } from '../channels/manager.js';
import type { ChatEventBus } from '../chat/events.js';
import type { ChatManager } from '../chat/manager.js';
import type { CodexSetupManager } from '../codex-setup/manager.js';
import type { ConnectorActionManager } from '../connectors/actions.js';
import type { CameraService } from '../connectors/live/camera/service.js';
import type { LiveConnectorHost } from '../connectors/live/host.js';
import type { ConnectorManager } from '../connectors/manager.js';
import type { WebsiteActing } from '../connectors/natives/website-acting.js';
import type { WebsiteService } from '../connectors/natives/website-service.js';
import type { HarnessToolsManager } from '../harness-tools/manager.js';
import type { LookoutManager } from '../lookouts/manager.js';

import type { DiffpackManager } from '../diffpack/manager.js';

import type { JobManager } from '../folders/job-manager.js';
import type { Store } from '../fs/store.js';
import type { GildeUpdateManager } from '../gilde-updates/manager.js';
import type { GitManager } from '../git/manager.js';
import type { CodeReviewManager } from '../git/reviews.js';
import type { GitHubPrs } from '../github/prs.js';

import type { KnowledgeManager } from '@bendyline/gezel-inference/internal/knowledge/manager';
import type { GrowthEngine } from '../growth/engine.js';
import type { HandboekEngine } from '../handboek/engine.js';
import type { HistoryManager } from '../history/manager.js';
import type { ContentIndex } from '../index-store/content-index.js';
import type { IndexEnrichmentManager } from '../index-store/enrichment-manager.js';
import type { GlobalIndex } from '../index-store/global-index.js';
import type { IndexingJobControl } from '../index-store/indexing-job.js';
import type { MeesterStatusGenerator } from '../meester/status-generator.js';
import type { MemoryManager } from '../memory/manager.js';

import type { DuckRunner } from '../observations/duck.js';
import type { OpenCodeSetupManager } from '../opencode-setup/manager.js';
import type { PiSetupManager } from '../pi-setup/manager.js';
import type { PreviewLogBuffer } from '../preview-log/buffer.js';
import type { PromptConnectorService } from '../prompt-connectors/index.js';
import type { PromptDraftManager } from '../prompt-drafts/manager.js';
import type { InputStagingManager } from '../tasks/inputs/staging.js';

import type { LanBrowser } from '../remotes/lan-discovery.js';
import type { RemoteReachability } from '../remotes/reachability.js';
import type { RemotesRegistry } from '../remotes/registry.js';

import type { OwnedSecretStore } from '@bendyline/gezel-inference/internal/secrets/types';
import type { ImageRenderer } from '../rendering/image-renderer.js';
import type { ReportActionManager } from '../report-actions/report-action-manager.js';
import type { ScriptRunner } from '../scripts/runner.js';
import type { SearchService } from '../search/search-service.js';
import type { StorageJobManager } from '../storage/job-manager.js';
import type { SystemToolsetInstallRegistry } from '../system-toolsets/install-registry.js';
import type { SystemStatusBus } from '../system-toolsets/status-bus.js';
import type { SystemIdleState } from '../system/idle-state.js';

import type { ProjectTypeUpgrader } from '../project-type/upgrader.js';
import type { TaskLauncher } from '../tasks/launcher.js';
import type { TaskManager } from '../tasks/manager.js';
import type { NightShiftManager } from '../tasks/night-shift-manager.js';
import type { TaskRunner } from '../tasks/runner.js';
import type { TaskScheduler } from '../tasks/scheduler.js';
import type { TerminalEventBus } from '../terminal/events.js';
import type { TerminalManager } from '../terminal/manager.js';
import type { VSCodeSetupManager } from '../vscode-setup/manager.js';
import type { WorkspaceIndexManager } from '../workspace/index-manager.js';
import type { OllamaEmulationController } from './ollama-emulation.js';

import type { AccountManager } from '../accounts/manager.js';
import type { EvalService } from '../eval/service.js';
import type { LibreOfficeSetupManager } from '../libreoffice-setup/manager.js';
import type { OfficeSetupManager } from '../office-setup/manager.js';
import type { EngineContext } from './engine-context.js';

export interface ServiceContext extends EngineContext {
  store: Store;
  chatEvents: ChatEventBus;
  /**
   * Tools connected apps register at runtime and answer themselves. Lives in
   * memory only: a registration is a claim the app is standing by, which no
   * restart can carry across.
   */
  appToolRelays: AppToolRelayRegistry;
  chat: ChatManager;
  /**
   * App updates: plans and applies moving a project to a newer version of
   * its app, and runs the ones that need no one after boot and on catalog
   * content changes. Absent on the machine-engine role.
   */
  projectTypeUpgrader?: ProjectTypeUpgrader;
  /** Iframe-shim runtime errors, looped back into chat preludes. */
  previewLog: PreviewLogBuffer;
  channels: ChannelManager;
  memory: MemoryManager;
  history: HistoryManager;
  /**
   * Accounts that sign in on network-facing surfaces (ADR 0029). Absent on
   * the machine-engine role.
   */
  accounts?: AccountManager;
  /**
   * Whether a network listener here admits only signed-in accounts: the
   * container listener, or `gezel start --web --accounts`. Drives the
   * sign-in screen; the listeners enforce it themselves.
   */
  accountsRequired?: boolean;
  /**
   * Mint a fresh setup code and print the setup link, while no account
   * exists. Returns the code and the link, or null once an account exists.
   */
  announceSetupLink?: () => { code: string; url: string } | null;
  growth: GrowthEngine;
  tasks: TaskManager;
  /** Create-and-dispatch with invocation-key dedupe; every HTTP launch goes through it. */
  taskLauncher: TaskLauncher;
  taskRunner: TaskRunner;
  taskScheduler: TaskScheduler;
  nightShift: NightShiftManager;
  indexEnrichment: IndexEnrichmentManager;
  /**
   * The meester's occasional status report (Home greeting headline +
   * dashboard). In context so `POST /api/meester-status/run` can kick a
   * manual run.
   */
  meesterStatus: MeesterStatusGenerator;
  /**
   * The meester's ambient dashboard (PNG workshop snapshots under
   * `~/.gezel/ambient/`). In context so `/api/ambient-dashboard` can
   * report status and kick manual runs.
   */
  ambientDashboard: AmbientDashboardGenerator;
  scriptRunner: ScriptRunner;
  /**
   * Opt-in live gilde content updates: owns `~/.gezel/gilde/`, the effective
   * catalog content root, and the daily registry check. Backs
   * `/api/gilde-updates` and the config toggle dispatcher.
   */
  gildeUpdates: GildeUpdateManager;
  /**
   * The page-library shelf and its downloads (docs/page-libraries.md). The
   * preview serves from its store; page checks and `needs` ask it to fetch.
   */
  pageLibraries?: PageLibraryManager;
  /**
   * Installed `.gezk` knowledge catalogs: registry, mounts, install jobs,
   * and the SearchService knowledge arm. Absent on the machine-engine role.
   */
  knowledge?: KnowledgeManager;
  /** The on-device relevance model (cross-encoder): lifecycle, status, scoring. */
  relevance: InferenceRelevanceModelManager;
  /** Searching photos, video and audio by meaning: setting, model install, status. */
  mediaSearch: import('../media-search/manager.js').MediaSearchManager;
  /**
   * App-serve sites: per-site visitor listeners serving an applied AI App
   * as a shareable mini-site. Absent on the machine-engine role.
   */
  appServe?: AppServeController;
  /**
   * The built-in documentation engine (TOC + articles, personalized per
   * render mode). Backs `/api/handboek` and the `how_do_i` MCP tool.
   */
  handboek: HandboekEngine;
  secrets: OwnedSecretStore;
  git: GitManager;
  gitHubPrs: GitHubPrs;
  /** Snapshot-driven code reviews (the GitHub tab's Review panel). */
  codeReviews: CodeReviewManager;
  /** Lifecycle of report-embedded action requests (```gezel-action blocks). */
  reportActions: ReportActionManager;
  /** Proposed change sets a gezel drafted for the user to review and apply. */
  diffpacks: DiffpackManager;
  /** Chat prompt drafts the user is writing (artifacts/prompts/). */
  promptDrafts: PromptDraftManager;
  /** Upload staging for craftbook inputs picked from the user's computer. */
  inputStaging: InputStagingManager;
  connectors: ConnectorManager;
  connectorActions: ConnectorActionManager;
  /** Saved web pages: listing, saving one page, gezel requests, signing in (docs/website-connector.md). */
  websites: WebsiteService;
  /** Gezels acting on signed-in sites; held requests wait here (ADR 0037). */
  websiteActing?: WebsiteActing;
  /** Connections a draft calls for: composer offers and what a turn is given (docs/prompt-connectors.md). */
  promptConnectors: PromptConnectorService;
  /** Keeps device bindings (cameras) running; see docs/device-connectors.md. */
  liveConnectors: LiveConnectorHost;
  /** Camera discovery, test pictures, the live preview, and saved pictures. */
  cameras: CameraService;
  /** The person's lookouts ("keep a lookout for X, then do Y"). */
  lookouts: LookoutManager;
  /**
   * The bundled DuckDB CLI, used to read observation corpora (the tabular
   * connector shape). Stateless — one short-lived child per statement — so it
   * needs no lifecycle beyond construction, and it stays usable even when no
   * binary is installed: `available()` is false and the query routes return an
   * actionable 409 rather than the daemon failing to boot.
   */
  duck: DuckRunner;
  renderer: ImageRenderer;
  /**
   * Installs `onDemand` system toolsets (today only the GitHub Copilot SDK)
   * when the user asks, with the same background-job + SSE lifecycle as
   * {@link engineBinaries}. Distinct from {@link systemStatus}, which tracks
   * the eager boot install and must not move for a user-triggered one. See
   * [system-toolsets/install-registry.ts](../system-toolsets/install-registry.ts).
   */
  systemToolsetInstalls: SystemToolsetInstallRegistry;
  systemStatus: SystemStatusBus;
  /**
   * Servers this device has paired with (its view as a CLIENT). Empty until
   * the user pairs. See [remotes/registry.ts](../remotes/registry.ts).
   */
  remotes: RemotesRegistry;
  /** OpenAI-compatible model servers the person added (Settings → Model servers). */
  modelServers: ModelServerRegistry;
  /** The person's OpenRouter key and what OpenRouter reports about it (Settings → OpenRouter). */
  openRouterAccount: OpenRouterAccount;
  /** Whether each paired server is reachable now. See [remotes/reachability.ts](../remotes/reachability.ts). */
  remoteReachability?: RemoteReachability;
  /** Finds gezel servers on the local network (mDNS); null when discovery is off. */
  lanBrowser?: LanBrowser | null;
  /**
   * Live owner of the opt-in, unauthenticated Ollama-compatible
   * loopback listener (port 11434). See http/ollama-emulation.ts.
   */
  ollamaEmulation: OllamaEmulationController;
  /** Gezel-owned Codex profile, credential, and loopback bridge lifecycle. */
  codexSetup: CodexSetupManager;
  /** Gezel's tools in other AI apps: each app's `gezel` MCP entry, the launcher, and the person's choices. */
  harnessTools: HarnessToolsManager;
  /** Gezel-owned OpenCode config, credential, and loopback bridge lifecycle. */
  opencodeSetup: OpenCodeSetupManager;
  /** Gezel-owned pi extension, model list, credential, and loopback bridge lifecycle. */
  piSetup: PiSetupManager;
  /** VS Code custom endpoint, scoped credential, profile merge, and bridge lifecycle. */
  vscodeSetup: VSCodeSetupManager;
  /** Word / Excel / PowerPoint: per-user CA, stable HTTPS listener, add-in manifests. */
  officeSetup: OfficeSetupManager;
  /** LibreOffice: the shipped `.oxt` and the desktop app's install report. */
  libreofficeSetup: LibreOfficeSetupManager;
  uiDir?: string;
  /** Office task-pane pages (`dist/office`), served at `/office/*` when present. */
  officeDir?: string;
  /** In-memory job tracker for folder externalization moves. Lives only
   *  for the current service process — moves don't survive a restart
   *  (the worker writes a sentinel file so the next boot can detect a
   *  crashed mid-move). */
  folderJobs: JobManager;
  /** In-memory tracker for the one storage cleanup/backup/restore job that
   *  may run at a time. Same lifetime as `folderJobs`, and mutually
   *  exclusive with it — both rewrite the same directories. */
  storageJobs: StorageJobManager;
  /** In-app evals: harness catalog, runnable targets, queued jobs, trial index. */
  evals: EvalService;
  /** Drop the cached model inventory after cleanup deletes model files, so
   *  listings stop advertising models that are no longer on disk. */
  invalidateModelsCache?: (provider?: ProviderName) => void;
  /** Background workspace indexer: commands + files + token index. */
  workspaceIndex: WorkspaceIndexManager;
  /** Content index (code/doc intelligence) backing the code-intel MCP tools. */
  contentIndex: ContentIndex;
  /** Global index (`~/.gezel/index/global.db`): session transcripts, history mirror, documents. */
  globalIndex: GlobalIndex;
  /** The boekwachter job's pause switch — consulted by the on-demand enrich route. */
  indexingJob: IndexingJobControl;
  /** Cross-project unified search (titlebar quick-open + content fan-out). */
  search: SearchService;
  /** Latest OS-idle reading from the Electron shell; gates background enrichment. */
  systemIdle: SystemIdleState;
  /** In-chat terminal: per-(project, workingDir) thread manager. */
  terminals: TerminalManager;
  /** Pub/sub for terminal command + output events; one SSE stream per project. */
  terminalEvents: TerminalEventBus;
  /** Optional callback that asks the supervisor to restart the service.
   *  Wired by the Electron supervisor for embedded + spawned modes;
   *  no-op when the service is run standalone (CLI / dev daemon). The
   *  folders move worker triggers it after a successful config swap so
   *  the renderer can offer "Restart now" to the user. */
  requestRestart?: (reason: string) => void;
}
