/**
 * Typed product API client shared by desktop, CLI and integrations. Transport,
 * authentication and JSON error handling are centralized here; individual
 * buffered GET responses retry transient connection failures at most three
 * times with the original caller signal. Mutations and streams never retry.
 */
import { GezelApiError, describeTransportError } from './api-error.js';
import { withReadTransportRetry } from './read-retry.js';
export { GezelApiError, apiErrorMessage } from './api-error.js';
import type {
  ModelServerFlavor,
  ModelServerModelSettings,
  ModelServerModelSettingsPatch,
  ModelServerProbe,
  ModelServerProbeStage,
  ResultReport,
  SaveResultReportRequest,
} from '@bendyline/gezel';
import type {
  AppToolCallResultRequest,
  AppleFoundationModelsStatus,
  AudioEngineStatusResponse,
  AudioModelPullEvent,
  AudioSynthesizeChunk,
  AudioSynthesizeEvent,
  AudioSynthesizeProgress,
  AudioSynthesizeRequest,
  AudioSynthesizeResponse,
  AudioTranscribeRequest,
  AudioTranscribeResponse,
  CommandRunStatus,
  ImageEngineStatusResponse,
  ImageGenerationRequest,
  ImageGenerationResponse,
  ImageModelPullEvent,
  IncompleteKnowledgeDownload,
  KnowledgeActiveInstall,
  KnowledgeAssetInfo as KnowledgeAssetInfoWire,
  KnowledgeAvailableCatalog,
  KnowledgeCatalogRef,
  KnowledgeCatalogStatus,
  KnowledgeCountsRequest,
  KnowledgeCountsResponse,
  KnowledgeDocumentInitial as KnowledgeDocumentInitialWire,
  KnowledgeDocumentRead as KnowledgeDocumentReadWire,
  KnowledgeDocumentSummary as KnowledgeDocumentSummaryWire,
  KnowledgeFieldFilter,
  KnowledgeFieldsRequest,
  KnowledgeFieldsResponse,
  KnowledgeInstallEvent,
  KnowledgeInstallRequest,
  KnowledgeNearbyRequest,
  KnowledgeNearbyResponse,
  KnowledgeNotSearched,
  KnowledgePassageRead as KnowledgePassageReadWire,
  KnowledgeRadius,
  KnowledgeSearchRequest,
  KnowledgeTopicNode as KnowledgeTopicNodeWire,
  KnowledgeUpdatesResponse,
  ListActiveImagePullsResponse,
  ListActiveVideoPullsResponse,
  ListAppToolRelaysResponse,
  ListAudioCatalogResponse,
  ListAudioVoicesResponse,
  ListInstalledAudioModelsResponse,
  ListInstalledImageLorasResponse,
  ListInstalledImageModelsResponse,
  ListInstalledVideoModelsResponse,
  LlamaCppBackendHealthResponse,
  LlamaCppContextSizing,
  LlamaCppContextSizingResponse,
  LlamaCppQuarantineResponse,
  MediaModelFitResponse,
  ModelContextOverridesResponse,
  ModelsFitNowResponse,
  OpenAppToolRelayRequest,
  OpenAppToolRelayResponse,
  RegisterAppToolsRequest,
  RegisterAppToolsResponse,
  SessionModelFit,
  VideoEngineStatusResponse,
  VideoGenerationRequest,
  VideoGenerationResponse,
  VideoModelPullEvent,
} from '@bendyline/gezel';
import type {
  AiAppDetail,
  AmbientDashboardDisplayTarget,
  AmbientDashboardStatusResponse,
  AnswerQuestionRequest,
  AppServeRotateKeyRequest,
  AppServeSiteStatus,
  AppServeStartRequest,
  AppServeStartResponse,
  AppendTaskNoteRequest,
  AppendTaskNoteResponse,
  AppliedProjectType,
  ApplyDiffpackRequest,
  ApplyDiffpackResponse,
  ApplyPatchToProjectWorkspaceFileRequest,
  ApplyProjectTypeRequest,
  ArchiveExtractRequest,
  ArchiveExtractResponse,
  ArchiveListRequest,
  ArchiveListResponse,
  AskQuestionRequest,
  AskQuestionResponse,
  BackupPlan,
  BackupRequest,
  CancelCodeReviewResponse,
  CancelSessionTurnRequest,
  CatalogItemDetail,
  CatalogItemSummary,
  CatalogItemVersionInfo,
  CatalogKind,
  ChannelStatus,
  ChatHistoryResponse,
  ChatSession,
  ChatSessionSummary,
  CleanupRequest,
  ClientPerfReport,
  CodeReviewResponse,
  CodebaseMapResponse,
  CodexSetupStatusResponse,
  CompleteStepRequest,
  CompleteStepResponse,
  ConfigureCodexRequest,
  ConfigureOpenCodeRequest,
  ConfigurePiRequest,
  ConfigureVSCodeRequest,
  CopilotAvailability,
  CopyArtifactToWorkspaceRequest,
  CopyArtifactToWorkspaceResponse,
  CopyCraftbookRequest,
  Craftbook,
  CraftbookResponse,
  CraftbookToolsetNeed,
  CreateChatSessionRequest,
  CreateCraftbookRequest,
  CreateGezelRequest,
  CreatePreviewCapabilityRequest,
  CreatePreviewCapabilityResponse,
  CreateProjectRequest,
  CreatePromptDraftRequest,
  CreateScriptRequest,
  CreateScriptResponse,
  CreateTaskRequest,
  CreateTypedProjectRequest,
  CreateTypedProjectResponse,
  DelegateSecurityFindingRequest,
  DelegateSecurityFindingResponse,
  DeletePromptDraftResponse,
  DescribeFolderRequest,
  DescribeFolderResponse,
  DescribeTableRequest,
  DescribeTableResponse,
  DiffFilesRequest,
  DiffFilesResponse,
  DiffpackDraftOperation,
  DiffpackResponse,
  DismissDiffpackResponse,
  DismissReportActionRequest,
  DocumentMediaExportRequest,
  DraftScriptRequest,
  DraftScriptResponse,
  DrawProjectIconRequest,
  DrawProjectIconResponse,
  DriveIndexEnrichmentRequest,
  DriveIndexEnrichmentResponse,
  DuplicatePromptDraftRequest,
  EnableSuggestedWorkRequest,
  EnsureGezelRequest,
  EnsureGezelResponse,
  FetchDiffRequest,
  FetchDiffResponse,
  FetchRepoRequest,
  FetchRepoResponse,
  FetchUrlRequest,
  FetchUrlResponse,
  FileContextRequest,
  FileContextResponse,
  FileGraphRequest,
  FileGraphResponse,
  FileInsightResponse,
  FileMapRequest,
  FileMapResponse,
  FileReviewRequest,
  FileReviewResponse,
  FindEntityRequest,
  FindEntityResponse,
  FindFilesRequest,
  FindFilesResponse,
  FindReferencesRequest,
  FindReferencesResponse,
  FindSimilarImagesRequest,
  FindSimilarImagesResponse,
  FindSymbolRequest,
  FindSymbolResponse,
  FireReportActionRequest,
  FireReportActionResponse,
  FixBoekwachterIssueRequest,
  FixBoekwachterIssueResponse,
  GalleryRequest,
  GalleryResponse,
  GalleryShelfRequest,
  GalleryShelfResponse,
  GenerateGezelAboutRequest,
  GenerateGezelIconRequest,
  GenerateProjectReportResponse,
  GetBoekwachterIssueRequest,
  GetBoekwachterIssueResponse,
  GetScriptSourceResponse,
  GezappManifest,
  GezappRegistryEntry,
  GezelGender,
  GezelGrowthResponse,
  GezelIconHistoryResponse,
  GezelResponse,
  GezmodelEngine,
  GezmodelImportProgress,
  GezmodelImportReview,
  GildeUpdateStatusResponse,
  GitAbandonMergeResponse,
  GitAiMergeResponse,
  GitBranchesResponse,
  GitChangesResponse,
  GitCloneResponse,
  GitCommitDetailResponse,
  GitCommitResponse,
  GitCompleteMergeResponse,
  GitConflictVersionsResponse,
  GitDiscardResponse,
  GitFetchResponse,
  GitFileDiffResponse,
  GitHubCheckStatusResponse,
  GitHubCreateCommentResponse,
  GitHubCreatePullRequest,
  GitHubCreatePullResponse,
  GitHubIdentityResponse,
  GitHubLoginPollResponse,
  GitHubLoginStartResponse,
  GitHubPullDetail,
  GitHubPullDiffResponse,
  GitHubRepoPreviewResponse,
  GitHubReposResponse,
  GitLogResponse,
  GitMergeStateResponse,
  GitPushResponse,
  GitResolveConflictResponse,
  GitStatusResponse,
  GitSuggestMessageResponse,
  GitSyncResponse,
  GrepArtifactRequest,
  GrepArtifactResponse,
  HandboekArticle,
  HandboekHowDoIResponse,
  HandboekNarrationResponse,
  HandboekRenderMode,
  HandboekToc,
  HarnessBlock,
  HarnessClientId,
  HarnessLaunchSpec,
  HarnessToolsClientStatus,
  HarnessToolsConfigUpdate,
  HarnessToolsSetupRequest,
  HarnessToolsStatusResponse,
  HealthResponse,
  ImageQuality,
  ImportAiAppResult,
  ImportCustomMcpConfigRequest,
  ImportCustomMcpConfigResponse,
  InferProjectForPathRequest,
  InferProjectForPathResponse,
  InsertAtMarkerInProjectWorkspaceFileRequest,
  InstallOpenCodePluginRequest,
  InstallPackageRequest,
  InstallPackageResponse,
  InstallPiExtensionRequest,
  InstalledToolset,
  IntroduceCrewRequest,
  IntroduceCrewResponse,
  InvokePageToolRequest,
  InvokePageToolResponse,
  InvokeSessionToolResponse,
  LaunchTaskFromSessionRequest,
  LaunchTaskFromSessionResponse,
  ListAiAppsResponse,
  ListAppServeSitesResponse,
  ListChatSessionsResponse,
  ListCodeReviewsResponse,
  ListCraftbooksResponse,
  ListDependenciesResponse,
  ListDiffpacksResponse,
  ListEntityMentionsRequest,
  ListEntityMentionsResponse,
  ListFileIssuesRequest,
  ListFileIssuesResponse,
  ListGezelsResponse,
  ListGitHubPullCommentsResponse,
  ListGitHubPullFilesResponse,
  ListGitHubPullsResponse,
  ListGitHubWorkflowRunsResponse,
  ListHistoryResponse,
  ListMentionCandidatesResponse,
  ListModelsResponse,
  ListPeopleResponse,
  ListPhotosRequest,
  ListPhotosResponse,
  ListProjectsForGezelResponse,
  ListProjectsResponse,
  ListPromptDraftsResponse,
  ListQuestionsResponse,
  ListRemindersResponse,
  ListRequestsResponse,
  ListScriptsResponse,
  ListSessionQueueResponse,
  ListSessionToolsResponse,
  ListTablesResponse,
  ListTaskNotesResponse,
  ListTasksResponse,
  ListTerminalThreadsResponse,
  ListTimelineResponse,
  LocalModelImportStatus,
  MachineMemoryUsage,
  MapAttackSurfaceResponse,
  MapRepoRequest,
  MapRepoResponse,
  MeesterStatusResponse,
  MessageGezelRequest,
  MessageGezelResponse,
  MlxRuntimeStatus,
  ModelDownloadPreflightRequest,
  ModelDownloadPreflightResponse,
  ModelImportConfirmRequest,
  ModelImportConfirmResponse,
  ModelImportReview,
  ModelImportReviewRequest,
  MolenCheckRequest,
  MolenCheckResponse,
  NativeEngineName,
  NativeEngineResolveEvent,
  NativeEngineStatusResponse,
  NewCraftbookStep,
  NightShiftQuotaHoldReason,
  NightShiftReviewResponse,
  NightShiftStatusResponse,
  NightShiftTallyResponse,
  NightShiftTasksResponse,
  OnThisDayResponse,
  OpenCodeSetupStatusResponse,
  OpenRouterAudioModelsResponse,
  OpenRouterSignInCompleteRequest,
  OpenRouterSignInStartRequest,
  OpenRouterSignInStartResponse,
  OpenRouterStart,
  OpenRouterStatus,
  OutlineFileRequest,
  OutlineFileResponse,
  PageCheckRequest,
  PageCheckResponse,
  PageReadRequest,
  PageReadResponse,
  PageTableRequest,
  PageTableResponse,
  PatchPromptDraftRequest,
  PendingImports,
  PerfSnapshot,
  PhotoAlbum,
  PhotoAlbumSummary,
  PhotoGroupsRequest,
  PhotoGroupsResponse,
  PiSetupStatusResponse,
  Poppetje,
  PreviewLogEntry,
  ProjectAboutPreviewRequest,
  ProjectAboutPreviewResponse,
  ProjectApprovalsResponse,
  ProjectCompletionRequest,
  ProjectCompletionResponse,
  ProjectFolderPreviewResponse,
  ProjectIndexOverview,
  ProjectReportsResponse,
  ProjectResponse,
  ProjectSearchRequest,
  ProjectSearchResponse,
  ProjectTypeApplyPlan,
  ProjectTypeStatusResponse,
  ProjectTypeUpgradeRequest,
  ProjectTypeUpgradeResponse,
  PromptAssistRequest,
  PromptAssistResponse,
  PromptDraft,
  PromptDraftStatus,
  PromptDraftSummary,
  ProviderName,
  QueryTableRequest,
  QueryTableResponse,
  Question,
  ReadArtifactSliceOpts,
  ReadArtifactSliceResponse,
  ReadDocAsMarkdownRequest,
  ReadDocAsMarkdownResponse,
  ReadImageBase64Request,
  ReadImageBase64Response,
  ReadSymbolRequest,
  ReadSymbolResponse,
  ReadWorkspaceFilesRequest,
  ReadWorkspaceFilesResponse,
  ReferenceFileLocationRequest,
  ReferenceFileLocationResponse,
  ReferencePreviewRequest,
  ReferencePreviewResponse,
  RemoveAiAppResponse,
  RenameGezelRequest,
  RenderImageRequest,
  RenderImageResponse,
  ReplaceInProjectWorkspaceFileRequest,
  ReplaceLinesInProjectWorkspaceFileRequest,
  ReportActionRecord,
  ReportActionsResponse,
  ReportPreviewLogRequest,
  RequestAskRequest,
  RequestAskResponse,
  RerollGezelPoppetjeRequest,
  ResolveArtifactResponse,
  ResolveSecurityFindingRequest,
  ResolveSecurityFindingResponse,
  RestoreConfirm,
  RestoreReview,
  RestoreScanRequest,
  RevertGezelIconRequest,
  RewriteTextRequest,
  RewriteTextResponse,
  RunGitRequest,
  RunGitResponse,
  RunScriptRequest,
  RunScriptResponse,
  RunTerminalCommandRequest,
  RunTerminalCommandResponse,
  SaveScriptSourceRequest,
  SaveScriptSourceResponse,
  ScanFindingsRequest,
  ScanFindingsResponse,
  ScriptRun,
  SdkTypesResponse,
  SearchCodeRequest,
  SearchCodeResponse,
  SearchDocsRequest,
  SearchDocsResponse,
  SearchDocumentsRequest,
  SearchDocumentsResponse,
  SearchFilesRequest,
  SearchFilesResponse,
  SearchImagesRequest,
  SearchImagesResponse,
  SearchSessionsRequest,
  SearchSessionsResponse,
  SecurityOverviewResponse,
  SecurityScanRequest,
  SecurityScanResponse,
  SendChatRequest,
  SendChatResponse,
  SendToSessionRequest,
  SessionDebugSnapshot,
  SessionTelemetry,
  SessionTelemetryListResponse,
  SetProjectIconSvgRequest,
  SharedModelMigrationCandidatesResponse,
  SharedModelMigrationRequest,
  SharedModelMigrationResult,
  SpawnTaskInstancesRequest,
  StartCodeReviewRequest,
  StartCodeReviewResponse,
  StepPosition,
  StorageJob,
  StorageSummary,
  SuggestCraftbooksResponse,
  SuggestWorkRequest,
  SuggestWorkResult,
  SuggestedWorkItem,
  SuggestedWorkResponse,
  SystemBootstrapStatus,
  SystemDiagnostics,
  SystemHomeInfo,
  SystemToolsetInstallEvent,
  SystemToolsetInstallSnapshot,
  Task,
  TaskAssignee,
  TaskOpenQuestionsResponse,
  TaskOutputsResponse,
  TaskStatus,
  TaskTeammateRequest,
  TerminalThread,
  TimelineBucketRequest,
  TimelineBucketResponse,
  TimelineRequest,
  TimelineResponse,
  ToolsetsScope,
  TraceTaintRequest,
  TraceTaintResponse,
  TransformStreamEvent,
  TransformTextRequest,
  TurnIntentPlan,
  TurnIntentPreviewRequest,
  UnifiedSearchResponse,
  UnifiedSearchResult,
  UpdateBoekwachterIssueRequest,
  UpdateBoekwachterIssueResponse,
  UpdateConfigRequest,
  UpdateCraftbookRequest,
  UpdateGezelAboutRequest,
  UpdateGezelFixedFunctionDefaultsRequest,
  UpdateGezelIconRequest,
  UpdateGezelMarkdownRequest,
  UpdateGezelPoppetjeRequest,
  UpdateGezelSettingsRequest,
  UpdateProjectRequest,
  UpdateQueuedMessageResponse,
  UpdateTaskCraftbookRequest,
  UpdateTaskNoteRequest,
  UpdateTaskNoteResponse,
  UpdateTaskRequest,
  UpdateTaskStepRequest,
  UpdateTaskStepResponse,
  VSCodeSetupStatusResponse,
  WebSearchRequest,
  WebSearchResponse,
  WellKnownFoldersResponse,
  WikimediaImageSearchRequest,
  WikimediaImageSearchResponse,
  WikipediaReadRequest,
  WikipediaReadResponse,
  WikipediaSearchRequest,
  WipeFaceDataResponse,
  WorkspaceCommandIndex,
  WorkspaceEditResponse,
  WorkspaceIndexFilesDetailResponse,
  WorkspaceIndexStatus,
  WorkspaceSkillIndex,
  WritableReportKind,
  WritePromptDraftContentResponse,
} from '@bendyline/gezel';
import type { AtifTrajectory, ChatEvent } from '@bendyline/gezel';
import { parseTaskRef } from '@bendyline/gezel/base';
import type {
  EvalCatalog,
  EvalJob,
  EvalJobListResponse,
  EvalJobSpec,
  EvalJobStreamEvent,
  EvalTargetsResponse,
  EvalTrialDetail,
  EvalTrialListResponse,
} from '@bendyline/gezel/eval';
import type { PageLibrariesResponse, PageLibraryNeedsResponse } from '@bendyline/gezel/pages';
import type {
  ClaudeCliPoolView,
  ProviderCacheStatsResponse,
  ProviderQueueState,
  QueueStatusResponse,
  SessionQueueState,
  TaskHandoffBucket,
  TaskRunnerState,
} from '@bendyline/gezel/queue-status';
import type {
  ImageRecognition,
  ImageStaticMeta,
  ListInstalledRecognitionModelsResponse,
  ListRecognitionCatalogResponse,
  RecognitionHealth,
  RecognitionPullEvent,
  RecognitionRequest,
} from '@bendyline/gezel/schemas';
import { AccountsClient } from './accounts.js';
import {
  EvalJobStreamWireSchema,
  type EvalScenarioManifest,
  type LlamaCppInstallEvent,
  LlamaCppInstallEventSchema,
  MODEL_DOWNLOAD_SSE_POLICY,
  MlxInstallEventSchema,
  type OllamaPullEvent,
  OllamaPullEventSchema,
  type RunEvalEvent,
  RunEvalEventSchema,
  TransformStreamEventSchema,
  type TrialOutcome,
  consumeApiSseJson,
} from './api-streams.js';
import type { ConfigResponse } from './config-response.js';
import type {
  FolderMovePlan,
  FolderMovePolicy,
  FolderMoveStatus,
  FolderScope,
  FoldersStatusResponse,
} from './folders.js';
import { IssueTriageClient } from './issue-triage.js';
import { wireSchema } from './lazy-schemas.js';
import type { LlamaCppInstalledModel } from './llama-cpp-model.js';
import type {
  Ds4ContextPlan,
  EngineStatusResponse,
  IncompleteModelDownload,
  LocalActiveInstall,
  ModelFitnessEntry,
  ReconcileEnginePoolRequest,
  UnloadIdleEngineRequest,
  UnrecognizedLocalModel,
} from './local-engines.js';
import type { MlxInstallEvent, MlxInstalledModel, MlxRuntimeInfo } from './mlx-model.js';
import { OfficeIntegrationsClient } from './office-integrations.js';
import { exportPortableBackup, scanPortableRestore } from './portable-backup.js';
import type {
  DiscoverRemotesResponse,
  LanAddressInfo,
  MachineServingConfig,
  MachineServingDevice,
  MachineServingGrant,
  MachineServingState,
  PairedRemoteInfo,
  PairingCodeState,
  RemoteServerModel,
  RemoteServerModelsResponse,
  RemoteServerStatus,
} from './remote-serving.js';
import { RetrievalClient } from './retrieval.js';
import { streamChatEvents } from './sse.js';
import { TaskInputsClient } from './task-inputs.js';

export type {
  EvalScenarioManifest,
  LlamaCppInstallEvent,
  OllamaPullChunk,
  OllamaPullEvent,
  RunEvalEvent,
  TrialOutcome,
} from './api-streams.js';
export type { ConfigResponse } from './config-response.js';
export type {
  FolderBackupSnapshot,
  FolderMovePlan,
  FolderMovePlanValidation,
  FolderMovePolicy,
  FolderMoveStatus,
  FolderScope,
  FoldersStatusResponse,
} from './folders.js';
export type { LlamaCppInstalledModel } from './llama-cpp-model.js';
export type {
  Ds4ContextPlan,
  EngineStatusEntry,
  EngineStatusResponse,
  IncompleteModelDownload,
  LocalActiveInstall,
  ModelFitnessEntry,
  ReconcileEnginePoolRequest,
  UnloadIdleEngineRequest,
  UnrecognizedLocalModel,
} from './local-engines.js';
export type { MlxInstallEvent, MlxInstalledModel, MlxRuntimeInfo } from './mlx-model.js';
export type {
  DiscoveredRemoteServer,
  DiscoverRemotesResponse,
  LanAddressInfo,
  MachineServingConfig,
  MachineServingDevice,
  MachineServingGrant,
  MachineServingState,
  PairedRemoteInfo,
  PairingCodeState,
  RemoteServerModel,
  RemoteServerModelsResponse,
  RemoteServerStatus,
} from './remote-serving.js';

/** What an acting command on a signed-in site answers (ADR 0037). */
export interface LivePageResult {
  ok: boolean;
  /** Why the command failed, or a note about it (a popup the site opened). */
  message?: string;
  /** The connection's host the page is on. */
  site: string;
  url: string;
  title: string;
  /** The page as an accessibility snapshot; elements carry `[ref=…]` for click, type and choose. */
  snapshot: string;
  /** Requests the person was asked about during the command, and whether they allowed each. */
  held: { method: string; url: string; allowed: boolean }[];
  /** Changing requests stopped without asking: nothing of the gezel's had caused them. */
  blocked: number;
  /** The page shows a password field; the site may have signed out. */
  signedOut?: boolean;
}

export interface ScanModelBundleOptions {
  scanId?: string;
  totalBytes?: number;
  signal?: AbortSignal;
  onProgress?: (progress: GezmodelImportProgress) => void;
}

export interface SpeechSynthesisStreamCallbacks {
  onProgress: (progress: AudioSynthesizeProgress) => void;
  onChunk?: (chunk: AudioSynthesizeChunk) => void | Promise<void>;
}

class ModelBundleScanError extends Error {}

/** Success payload of the craftbook document write routes. */
export interface CraftbookDocumentWriteResponse {
  craftbook: Craftbook;
  format: 'json' | 'markdown';
  stepCount: number;
  gatedSteps: number;
  /**
   * On a create: the plan already saved under the id this one would have had.
   * It was left as it is, and the new plan has an id of its own.
   */
  existingId?: string;
}

export interface CraftbookExportResponse extends CraftbookResponse {
  /** Inputs left out, because the task's answers are written into its steps. */
  droppedInputs?: string[];
  /** Toolsets that ask the person again, because a gezel made the export. */
  clearedApprovals?: string[];
}

export interface GezelClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
}

export type MemoryKind = 'fact' | 'decision' | 'pref' | 'status' | 'correction' | 'example';

/** Whose memory: one gezel's, one project's, or the person's own ("About you"). */
export type MemoryScope = 'gezel' | 'project' | 'user';

/** How a memory extraction went, and every line it yielded. */
export interface MemoryExtractionResult {
  /**
   * `extracted`: lines were saved or already known. `nothing`: no unread
   * message, or nothing worth keeping. `failed`: the model call failed and
   * the messages are still unread.
   */
  outcome: 'extracted' | 'nothing' | 'failed';
  memories: Array<{ scope: MemoryScope; kind: MemoryKind; text: string }>;
  saved: number;
  duplicates: number;
  error?: string;
}

export interface MemoryStatus {
  /** When memory last read one of this gezel's conversations. */
  lastReadAt?: string;
  /** Conversations with at least one unread exchange. */
  waitingSessions: number;
  waitingMessages: number;
  /** The `at` of the newest note folded into the gezel's lessons. */
  lessonsDistilledThrough?: string;
}

export interface MemoryLessonsDistillResult {
  updated: boolean;
  /** The lessons document: as saved, or as drafted on a dry run. */
  content: string;
  /** Why nothing was written or drafted. */
  reason?: 'disabled' | 'too-few-notes' | 'no-lessons' | 'failed';
}

/** The id that names the person's own memories in every scoped call. */
export const USER_MEMORY_ID = 'user';

export interface QuotaBucket {
  name: string;
  isUnlimited: boolean;
  limit: number;
  used: number;
  remaining: number;
  remainingPercent: number;
  overage: number;
  resetDate?: string;
  /** The amounts are US dollars. Absent: a count of requests. */
  unit?: 'usd';
}

export interface ProviderUsage {
  quotaBuckets: QuotaBucket[];
  todayTurns: number;
  todayTokensIn: number;
  /**
   * Portion of `todayTokensIn` the provider reported as prompt-cache reads.
   * Zero when nothing was cached OR when the provider reports no breakdown,
   * so render 0 as "no cache info", never "0% hit rate". Optional so an
   * older daemon that predates the field still typechecks.
   */
  todayTokensCached?: number;
  todayTokensOut: number;
  todayCost: number;
  totalTurns: number;
  totalTokensIn: number;
  totalTokensCached?: number;
  totalTokensOut: number;
  totalCost: number;
  /**
   * Median engine-reported decode rate (tokens/sec) across turns that
   * reported one; `null` when none did. Populated by local engines
   * (llama.cpp, MLX); cloud providers don't report throughput, so `null`
   * there is expected and should render as "n/a", never as zero.
   *
   * Optional so an older daemon that predates the field still typechecks.
   */
  medianOutputTokensPerSec?: number | null;
  /**
   * Per-model split of the same median decode rate, fastest first. Spans the
   * daemon's whole life, so it stays populated across page reloads where a
   * client-side rolling window starts empty. Optional so an older daemon that
   * predates the field still typechecks.
   */
  modelSpeeds?: ModelSpeed[];
  /** Most recently completed turn; optional for rolling upgrades from older daemons. */
  lastTurn?: UsageTurnSummary | null;
  lastUpdated: string | null;
}

/** Durable last-turn snapshot returned by the daemon usage tracker. */
export interface UsageTurnSummary {
  model: string;
  inputTokens: number;
  cachedInputTokens?: number;
  outputTokens: number;
  cost: number;
  durationMs: number;
  outputTokensPerSec?: number;
  at: string;
}

/** Per-model decode-rate rollup inside {@link ProviderUsage}. */
export interface ModelSpeed {
  model: string;
  medianOutputTokensPerSec: number;
  /** Turns that contributed a rate — not the model's total turn count. */
  turns: number;
}

/** A model server as Settings shows it. Never the key. */
export interface ModelServerView {
  id: string;
  name: string;
  baseUrl: string;
  flavor: ModelServerFlavor;
  concurrency?: number;
  models?: Record<string, ModelServerModelSettings>;
  probe?: ModelServerProbe;
  certificate?: { fingerprint256: string; confirmedAt: string };
  hasKey: boolean;
  /** "Restrict personal or cloud data from being sent to this server", resolved. */
  restrictsPersonalData: boolean;
  /** Whether the person chose it, rather than it following the address. */
  restrictPersonalDataChosen: boolean;
  onThisComputer: boolean;
  /** The strictest security level allows only servers on this computer. */
  allowedBySecurityLevel: boolean;
  /** Whether Test may find a model's context size (the server refuses an oversized prompt). */
  canFindContextSize: boolean;
  /**
   * For each model, the catalog entry whose settings (sampling, reply length,
   * reasoning) its chats run with, or null when Gezel has none for it and the
   * server's own defaults decide. Absent from older daemons.
   */
  modelSettingsFrom?: Record<string, { catalogId: string; name: string } | null>;
}

/** What one of Test's pressed stages found. */
export interface ModelServerPressedResult {
  stage: ModelServerProbeStage;
  firstTokenSeconds?: number;
  suggestedFlavor?: ModelServerFlavor;
  /** Tokens, when finding the context size succeeded. */
  contextWindow?: number;
}

export interface ModelServersResponse {
  servers: ModelServerView[];
  flavors: Array<{ id: ModelServerFlavor; label: string }>;
}

export interface ModelServerWriteRequest {
  name: string;
  baseUrl: string;
  flavor?: ModelServerFlavor;
  /** A new key; `null` clears it; absent leaves it. */
  apiKey?: string | null;
  concurrency?: number | null;
  /** `null` returns the choice to following the address. */
  restrictPersonalData?: boolean | null;
  /** SHA-256 fingerprint of a self-signed certificate the person confirmed. */
  confirmCertificate?: string | null;
  /** Merged by model id and field: `null` for a model removes its settings, for a field clears it. */
  models?: Record<string, ModelServerModelSettingsPatch | null>;
}

export interface ModelServerTestResult {
  probe: ModelServerProbe;
  certificate?: {
    trusted: boolean;
    untrustedReason?: string;
    fingerprint256: string;
    subject?: string;
    issuer?: string;
    validFrom?: string;
    validTo?: string;
  };
  needsCertificateConfirmation?: boolean;
  suggestedBaseUrl?: string;
  models: Array<{ id: string; contextWindow?: number }>;
}

export interface UsageResponse {
  providers: {
    copilot?: ProviderUsage;
    openai?: ProviderUsage;
    anthropic?: ProviderUsage;
    'anthropic-cli'?: ProviderUsage;
    'codex-cli'?: ProviderUsage;
    ollama?: ProviderUsage;
    'llama-cpp'?: ProviderUsage;
    'apple-foundation-models'?: ProviderUsage;
    'android-mlkit'?: ProviderUsage;
    mlx?: ProviderUsage;
    ds4?: ProviderUsage;
    remote?: ProviderUsage;
    'openai-compatible'?: ProviderUsage;
    openrouter?: ProviderUsage;
  };
  lastUpdated: string | null;
}

/**
 * Night Shift status + its quota-hold reasons live in core's schema module
 * with the rest of the night-shift wire types; re-exported here so the
 * long-standing `@bendyline/gezel-client` import path keeps working.
 */
export type { NightShiftQuotaHoldReason, NightShiftStatusResponse };

/**
 * Queue status wire types live in `@bendyline/gezel/queue-status`, which
 * the daemon, the phone runtime and the provider queue share; re-exported
 * here so the long-standing `@bendyline/gezel-client` import path keeps
 * working.
 */
export type {
  ClaudeCliPoolView,
  ProviderCacheStatsResponse,
  ProviderQueueState,
  QueueStatusResponse,
  SessionQueueState,
  TaskHandoffBucket,
  TaskRunnerState,
};

/**
 * Outcome of `retryTask`. `dispatched: false` still means the task was
 * flipped back to active — `reason` says why no turn was queued (except
 * `not-paused`, where nothing was touched at all).
 */
export interface TaskRetryResult {
  task: Task;
  dispatched: boolean;
  gezelId?: string;
  assigneeName?: string;
  reason?: 'not-paused' | 'no-active-step' | 'spawn-host' | 'no-assignee' | 'project-inactive';
}

export interface ProjectContinuationResponse {
  projectId: string;
  projectStatus: 'active' | 'stable' | 'readonly' | 'inactive';
  /** Due schedule hosts whose tick metadata was advanced. */
  scheduledTaskRefs: string[];
  /** Due schedule hosts held by the current engagement mode. */
  heldScheduledTaskRefs: string[];
  /** Fresh instances created from those schedule hosts. */
  spawnedTaskRefs: string[];
  /** Existing active gezel-owned tasks reconciled with the runner. */
  activeTaskRefs: string[];
  /** Active Night Shift work left parked because the shift is currently off. */
  deferredNightShiftTaskRefs: string[];
  holdReason?: 'engagement-off' | 'engagement-paused' | 'provider-busy';
}

export type SendChannelResult =
  | { ok: true; id?: string; channel?: 'webhook' }
  | { ok: false; error: string; channel?: 'webhook' };

/** Result envelope shared by `runPackageScript` + `runNpx`. */
export interface RunWorkspaceCommandResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  error?: string;
  /** Set when the project hasn't approved this script/bin yet. */
  approvalPending?: boolean;
  questionId?: string;
  /** Populated when the user previously declined this script/bin. */
  declined?: string;
}

export type {
  IncompleteKnowledgeDownload,
  KnowledgeActiveInstall,
  KnowledgeAvailableCatalog,
  KnowledgeCatalogRef,
  KnowledgeCatalogStatus,
  KnowledgeInstallEvent,
};

export interface KnowledgeInstallJobSnapshot {
  id: string;
  startedAt: string;
  finished: boolean;
  error?: string;
  events: Array<Record<string, unknown> & { type: string }>;
}

export type KnowledgeTopicNode = KnowledgeTopicNodeWire;
export type KnowledgeDocumentSummary = KnowledgeDocumentSummaryWire;
/** What a browse request over one catalog keeps to. */
export interface KnowledgeListing {
  topicId?: string;
  /** False lists only what is filed directly under the topic. */
  descendants?: boolean;
  filter?: KnowledgeFieldFilter;
  spatial?: KnowledgeRadius;
}
export type KnowledgeDocumentInitial = KnowledgeDocumentInitialWire;
export type KnowledgeDocumentRead = KnowledgeDocumentReadWire;
export type KnowledgePassageRead = KnowledgePassageReadWire;
export type KnowledgeAssetInfo = KnowledgeAssetInfoWire;
/**
 * @deprecated The listing row is `KnowledgeDocumentSummary`; the format's
 * per-document metadata record now owns the name `KnowledgeDocumentMeta`.
 */
export type KnowledgeDocumentMeta = KnowledgeDocumentSummary;

export class GezelClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  readonly taskInputs: TaskInputsClient;
  readonly officeIntegrations: OfficeIntegrationsClient;
  readonly retrieval: RetrievalClient;
  readonly issueTriage: IssueTriageClient;
  readonly accounts: AccountsClient;

  constructor(opts: GezelClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.token = opts.token;
    // Browser `fetch` is a native method bound to `window`; calling it as
    // `this.fetchImpl(...)` strips that binding and Chromium throws
    // "Illegal invocation". Rebind to the global so it works from any call
    // site (browser, Electron renderer, Node 22+).
    const baseFetch = opts.fetch ?? fetch;
    this.fetchImpl = baseFetch.bind(globalThis);
    this.taskInputs = new TaskInputsClient(this.baseUrl, this.token, this.fetchImpl);
    const json = <T>(m: string, p: string, b?: unknown) => this.request<T>(m, p, b);
    this.officeIntegrations = new OfficeIntegrationsClient(json);
    this.retrieval = new RetrievalClient(json);
    this.issueTriage = new IssueTriageClient(json);
    this.accounts = new AccountsClient(json);
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    const read = () => this.requestOnce<T>(method, path, body, extraHeaders, signal);
    return method === 'GET' ? withReadTransportRetry(read, path, signal) : read();
  }

  private async requestOnce<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(extraHeaders ?? {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      const message = describeTransportError(error);
      throw new GezelApiError(
        `Gezel API transport unavailable on ${method} ${path}: ${message}`,
        0,
        {
          kind: 'transport',
          cause: message,
          causeName: error instanceof Error ? error.name : undefined,
        },
      );
    }
    if (!res.ok) {
      // Read the body exactly once — fetch Response bodies are
      // one-shot streams, so calling `.json()` consumes them even on
      // parse failure. A chained `.text()` fallback would throw "Body
      // is unusable: Body has already been read", which then becomes
      // the primary error and masks the real HTTP status. Take the
      // raw text and attempt JSON locally so either shape surfaces
      // cleanly.
      let details: unknown;
      try {
        const text = await res.text();
        if (text.length === 0) {
          details = undefined;
        } else {
          try {
            details = JSON.parse(text);
          } catch {
            details = text;
          }
        }
      } catch (readErr) {
        details = readErr instanceof Error ? readErr.message : String(readErr);
      }
      throw new GezelApiError(
        `Gezel API error ${res.status} on ${method} ${path}`,
        res.status,
        details,
      );
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  private readBlob(path: string, failureLabel: string, signal?: AbortSignal): Promise<Blob> {
    return withReadTransportRetry(
      async () => {
        const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          headers: { Authorization: `Bearer ${this.token}` },
          ...(signal ? { signal } : {}),
        });
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          throw new GezelApiError(`${failureLabel}: ${res.status}`, res.status);
        }
        return res.blob();
      },
      path,
      signal,
    );
  }

  health(signal?: AbortSignal): Promise<HealthResponse> {
    return this.request('GET', '/api/health', undefined, undefined, signal);
  }

  getUsage(): Promise<UsageResponse> {
    return this.request('GET', '/api/usage');
  }

  getQueueStatus(): Promise<QueueStatusResponse> {
    return this.request('GET', '/api/queues');
  }

  /** One product-level view of work and questions across every project. */
  getActivityStatus(): Promise<import('@bendyline/gezel').ActivityStatusResponse> {
    return this.request('GET', '/api/activity');
  }

  /**
   * Cancel a pending provider-queue entry by its id. The id comes from
   * `ProviderQueueState.pending[i].id` in the same `getQueueStatus`
   * payload the QueueMeter is rendering. Returns `{cancelled: true}`
   * when the entry was found and removed, false when the id was
   * unknown (already running, already cancelled, or different queue).
   */
  cancelProviderQueueItem(provider: string, id: number): Promise<{ cancelled: boolean }> {
    return this.request('DELETE', `/api/queues/${encodeURIComponent(provider)}/${id}`);
  }

  /**
   * Reorder a pending provider-queue entry within its lane. `'up'`
   * makes the entry sort before its predecessor, `'down'` makes it
   * sort after its successor. The dispatcher is affinity-aware (not
   * strict FIFO) so this nudges priority rather than guaranteeing a
   * specific dispatch order.
   */
  moveProviderQueueItem(
    provider: string,
    id: number,
    direction: 'up' | 'down',
  ): Promise<{ moved: boolean }> {
    return this.request('POST', `/api/queues/${encodeURIComponent(provider)}/${id}/move`, {
      direction,
    });
  }

  /**
   * Snapshot of every local provider's prompt-cache state. Same data
   * the EngineStatusPill consumes via `/api/queues` (where it's
   * embedded as a `cache` field) — this dedicated endpoint is for
   * Settings UI workflows ("show me everything that's warm right
   * now") and operator scripts.
   */
  getCacheStats(): Promise<{ providers: ProviderCacheStatsResponse[] }> {
    return this.request('GET', '/api/cache/stats');
  }

  /** Drop a single session's cache from whichever engine holds it. */
  evictSessionCache(sessionId: string): Promise<{ ok: boolean; sessionId: string }> {
    return this.request('POST', '/api/cache/evict', { sessionId });
  }

  /** Drop all chat and shared-prefix cache entries for a provider. */
  clearProviderCache(provider: string): Promise<{ ok: boolean; provider: string }> {
    return this.request('POST', '/api/cache/clear', { provider });
  }

  /**
   * Phase 4: ask the daemon to pre-warm a session's prompt cache.
   * Returns 202 immediately; warming runs in the background. UI calls
   * this on session open so the first turn returns near-instantly.
   */
  warmSessionCache(sessionId: string): Promise<{ ok: boolean; sessionId: string }> {
    return this.request('POST', '/api/cache/warm', { sessionId });
  }

  /** The person's saved result reports (Settings → Result reports). */
  async listResultReports(): Promise<ResultReport[]> {
    const { reports } = await this.request<{ reports: ResultReport[] }>(
      'GET',
      '/api/system/result-reports',
    );
    return reports;
  }
  /**
   * Save one report, new or edited. The host redacts the note and stamps
   * `savedAt`; a 409 means the person already keeps the most reports allowed.
   */
  saveResultReport(report: SaveResultReportRequest): Promise<ResultReport> {
    const { id, ...rest } = report;
    return this.request('PUT', `/api/system/result-reports/${encodeURIComponent(id)}`, rest);
  }
  deleteResultReport(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/system/result-reports/${encodeURIComponent(id)}`);
  }

  getConfig(): Promise<ConfigResponse> {
    return this.request('GET', '/api/config');
  }

  updateConfig(body: UpdateConfigRequest): Promise<ConfigResponse> {
    return this.request('PUT', '/api/config', body);
  }

  // ---------- Codex local-model setup ----------

  getCodexSetupStatus(): Promise<CodexSetupStatusResponse> {
    return this.request('GET', '/api/codex-setup');
  }

  configureCodex(body: ConfigureCodexRequest): Promise<CodexSetupStatusResponse> {
    return this.request('PUT', '/api/codex-setup', body);
  }

  removeCodexSetup(): Promise<CodexSetupStatusResponse> {
    return this.request('DELETE', '/api/codex-setup');
  }

  // ---------- Gezel's tools in other AI apps ----------

  /** Each app's setup, the person's choices, live connections, and stopped folders. */
  getHarnessTools(): Promise<HarnessToolsStatusResponse> {
    return this.request('GET', '/api/harness-tools');
  }

  updateHarnessToolsConfig(body: HarnessToolsConfigUpdate): Promise<HarnessToolsStatusResponse> {
    return this.request('PUT', '/api/harness-tools/config', body);
  }

  /** Add (or repair) Gezel's `gezel` MCP entry in one app. */
  configureHarnessTools(
    client: HarnessClientId,
    body: HarnessToolsSetupRequest = {},
  ): Promise<HarnessToolsClientStatus> {
    return this.request('PUT', `/api/harness-tools/clients/${encodeURIComponent(client)}`, body);
  }

  removeHarnessTools(client: HarnessClientId): Promise<HarnessToolsClientStatus> {
    return this.request('DELETE', `/api/harness-tools/clients/${encodeURIComponent(client)}`);
  }

  /** "Stop for this folder": block that app in that project and sign it out. */
  stopHarnessConnection(appId: string): Promise<HarnessToolsStatusResponse> {
    return this.request('POST', `/api/harness-tools/connections/${encodeURIComponent(appId)}/stop`);
  }

  unblockHarness(block: HarnessBlock): Promise<HarnessToolsStatusResponse> {
    return this.request('POST', '/api/harness-tools/blocked/remove', block);
  }

  /** The command an app's MCP config runs to reach Gezel's tools. */
  getHarnessLaunchSpec(client: HarnessClientId, projectId?: string): Promise<HarnessLaunchSpec> {
    const params = new URLSearchParams({ client });
    if (projectId) params.set('projectId', projectId);
    return this.request('GET', `/api/harness-tools/launcher?${params.toString()}`);
  }

  // ---------- OpenCode local-model setup ----------

  getOpenCodeSetupStatus(): Promise<OpenCodeSetupStatusResponse> {
    return this.request('GET', '/api/opencode-setup');
  }

  configureOpenCode(body: ConfigureOpenCodeRequest): Promise<OpenCodeSetupStatusResponse> {
    return this.request('PUT', '/api/opencode-setup', body);
  }

  removeOpenCodeSetup(): Promise<OpenCodeSetupStatusResponse> {
    return this.request('DELETE', '/api/opencode-setup');
  }

  /** Add the Gezel-owned plugin to OpenCode's own config directory. */
  installOpenCodePlugin(
    body: InstallOpenCodePluginRequest = {},
  ): Promise<OpenCodeSetupStatusResponse> {
    return this.request('PUT', '/api/opencode-setup/plugin', body);
  }

  removeOpenCodePlugin(): Promise<OpenCodeSetupStatusResponse> {
    return this.request('DELETE', '/api/opencode-setup/plugin');
  }

  // ---------- pi local-model setup ----------

  getPiSetupStatus(): Promise<PiSetupStatusResponse> {
    return this.request('GET', '/api/pi-setup');
  }

  configurePi(body: ConfigurePiRequest): Promise<PiSetupStatusResponse> {
    return this.request('PUT', '/api/pi-setup', body);
  }

  removePiSetup(): Promise<PiSetupStatusResponse> {
    return this.request('DELETE', '/api/pi-setup');
  }

  /** Copy the Gezel-owned extension into pi's own agent directory. */
  installPiExtension(body: InstallPiExtensionRequest = {}): Promise<PiSetupStatusResponse> {
    return this.request('PUT', '/api/pi-setup/extension', body);
  }

  removePiExtension(): Promise<PiSetupStatusResponse> {
    return this.request('DELETE', '/api/pi-setup/extension');
  }

  // ---------- VS Code built-in custom-endpoint setup ----------

  getVSCodeSetupStatus(): Promise<VSCodeSetupStatusResponse> {
    return this.request('GET', '/api/vscode-setup');
  }

  configureVSCode(body: ConfigureVSCodeRequest): Promise<VSCodeSetupStatusResponse> {
    return this.request('PUT', '/api/vscode-setup', body);
  }

  removeVSCodeSetup(): Promise<VSCodeSetupStatusResponse> {
    return this.request('DELETE', '/api/vscode-setup');
  }

  // ---------- live gilde content updates ----------

  getGildeUpdateStatus(): Promise<GildeUpdateStatusResponse> {
    return this.request('GET', '/api/gilde-updates');
  }

  /** Kick a manual check. 202-style: resolves as soon as the run is
   * started (or attached); poll `getGildeUpdateStatus` for the outcome. */
  checkGildeUpdates(): Promise<{ started: boolean }> {
    return this.request('POST', '/api/gilde-updates/check');
  }

  // ---------- page libraries (docs/page-libraries.md) ----------

  /** What the catalog offers, what is installed, and whether downloads may run. */
  getPageLibraries(): Promise<PageLibrariesResponse> {
    return this.request('GET', '/api/page-libraries');
  }

  /** Download one line now. First-party only; resolves when it is installed. */
  installPageLibrary(library: string, version: string): Promise<{ ok: boolean; ready: boolean }> {
    return this.request('POST', '/api/page-libraries/install', { library, version });
  }

  /** Remove a downloaded line. First-party only. */
  removePageLibrary(library: string, version: string): Promise<{ ok: boolean }> {
    return this.request(
      'DELETE',
      `/api/page-libraries/${encodeURIComponent(library)}/${encodeURIComponent(version)}`,
    );
  }

  /**
   * What a workspace page needs from the shelf. Downloads what is missing
   * when allowed and waits up to `waitMs` for it; `installed` lists what
   * arrived during the call, so a preview showing the page can reload.
   */
  getPageLibraryNeeds(
    projectId: string,
    relativePath: string,
    opts: { waitMs?: number } = {},
  ): Promise<PageLibraryNeedsResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/page-libraries/needs`,
      { path: relativePath, ...(opts.waitMs !== undefined ? { waitMs: opts.waitMs } : {}) },
    );
  }

  /**
   * A workspace page with its libraries: a zip of its folder, or one HTML
   * file. `notes` says, in plain words, what the copy leaves out.
   */
  async exportProjectPage(
    projectId: string,
    relativePath: string,
    format: 'folder' | 'single',
  ): Promise<{ blob: Blob; filename: string; notes: string[] }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/pages/export`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ path: relativePath, format }),
      },
    );
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new GezelApiError(body.error ?? `page export failed: ${res.status}`, res.status, body);
    }
    const disposition = res.headers.get('content-disposition') ?? '';
    const filename =
      /filename="([^"]+)"/.exec(disposition)?.[1] ??
      (format === 'single' ? 'page.html' : 'page.zip');
    const notes = decodeURIComponent(res.headers.get('x-gezel-export-notes') ?? '')
      .split('\n')
      .filter(Boolean);
    return { blob: await res.blob(), filename, notes };
  }

  // ---------- night shift ----------

  getNightShiftStatus(): Promise<NightShiftStatusResponse> {
    return this.request('GET', '/api/night-shift/status');
  }

  setNightShiftManual(action: 'start' | 'stop'): Promise<NightShiftStatusResponse> {
    return this.request('POST', '/api/night-shift/manual', { action });
  }

  /** What the shift is working on now (background + active tasks), plus tasks
   *  genuinely present in the runner queue (upcoming). */
  getNightShiftTasks(): Promise<NightShiftTasksResponse> {
    return this.request('GET', '/api/night-shift/tasks');
  }

  /** The morning review: what the most recent night window accomplished. */
  getNightShiftReview(): Promise<NightShiftReviewResponse> {
    return this.request('GET', '/api/night-shift/review');
  }

  /** Counted work for the running shift, else the last window that ran. */
  getNightShiftTally(): Promise<NightShiftTallyResponse> {
    return this.request('GET', '/api/night-shift/tally');
  }

  // ---------- suggested night work ----------

  /** The project's suggested-work toggle list (role + project-type sources). */
  listSuggestedWork(projectId: string): Promise<SuggestedWorkResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/suggested-work`);
  }

  /** Enable a suggestion — materializes (or resurrects) its host task. */
  enableSuggestedWork(
    projectId: string,
    body: EnableSuggestedWorkRequest,
  ): Promise<{ item: SuggestedWorkItem; task: Task }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/suggested-work/enable`,
      body,
    );
  }

  /** Disable a suggestion — pauses its host task (re-enable resurrects it). */
  disableSuggestedWork(projectId: string, key: string): Promise<{ item: SuggestedWorkItem }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/suggested-work/disable`,
      { key },
    );
  }

  /** Hide (or un-hide) a suggestion from the project's toggle list. */
  dismissSuggestedWork(
    projectId: string,
    key: string,
    dismissed: boolean,
  ): Promise<{ ok: boolean }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/suggested-work/dismiss`,
      { key, dismissed },
    );
  }

  // ---------- report actions ----------

  /** Parse a report artifact's ```gezel-action blocks + lifecycle overlay. */
  getReportActions(projectId: string, path: string): Promise<ReportActionsResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/report-actions?path=${encodeURIComponent(path)}`,
    );
  }

  /** Fire one report action (create+dispatch a task, or apply an edit pack). */
  fireReportAction(
    projectId: string,
    body: FireReportActionRequest,
  ): Promise<FireReportActionResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/report-actions/fire`,
      body,
    );
  }

  /** Dismiss a report action ("don't offer this recommendation again"). */
  dismissReportAction(
    projectId: string,
    body: DismissReportActionRequest,
  ): Promise<{ record: ReportActionRecord }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/report-actions/dismiss`,
      body,
    );
  }

  // ---------- diffpacks ----------

  /** Change proposals a gezel drafted for this project, newest first. */
  listDiffpacks(projectId: string): Promise<ListDiffpacksResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/diffpacks`);
  }

  /** One proposal plus its notes markdown, in a single round trip. */
  getDiffpack(projectId: string, packId: string): Promise<DiffpackResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/diffpacks/${encodeURIComponent(packId)}`,
    );
  }

  /**
   * Apply a proposal to the workspace — all of it, or the `paths` subset.
   *
   * This is a USER-initiated write: the drafting gezel never touched the
   * workspace, so this succeeds on a folder gezels hold no write grant for.
   * 409 `drifted` means a target changed since the proposal was drafted;
   * re-request with `allowDrifted` only after showing the user which files.
   */
  applyDiffpack(
    projectId: string,
    packId: string,
    body: ApplyDiffpackRequest = {},
  ): Promise<ApplyDiffpackResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/diffpacks/${encodeURIComponent(packId)}/apply`,
      body,
    );
  }

  dismissDiffpack(projectId: string, packId: string): Promise<DismissDiffpackResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/diffpacks/${encodeURIComponent(packId)}/dismiss`,
    );
  }

  /** Download the proposal as a zip of patches + notes + `git apply` instructions. */
  async exportDiffpack(projectId: string, packId: string): Promise<Blob> {
    return this.readBlob(
      `/api/projects/${encodeURIComponent(projectId)}/diffpacks/${encodeURIComponent(packId)}/export`,
      'diffpack export failed',
    );
  }

  /* ── diffpack drafting ──────────────────────────────────────────────
   *
   * The re-rooted twin of the `/workspace/*` edit surface, used by a session
   * that is drafting a change proposal. Same request and response shapes: the
   * MCP tools calling these are the same tools with the same names, and only
   * the sink moves.
   */

  readDiffpackDraftFile(
    projectId: string,
    packId: string,
    filePath: string,
  ): Promise<{ path: string; content: string; size?: number }> {
    return this.request(
      'GET',
      `${this.draftBase(projectId, packId)}/read?path=${encodeURIComponent(filePath)}`,
    );
  }

  statDiffpackDraftPath(
    projectId: string,
    packId: string,
    filePath: string,
  ): Promise<{ kind: 'file' | 'dir' | 'missing'; size?: number; mtime?: string }> {
    return this.request(
      'GET',
      `${this.draftBase(projectId, packId)}/stat?path=${encodeURIComponent(filePath)}`,
    );
  }

  writeDiffpackDraftFile(
    projectId: string,
    packId: string,
    body: { path: string; content: string },
  ): Promise<WorkspaceEditResponse> {
    return this.request('PUT', `${this.draftBase(projectId, packId)}/file`, body);
  }

  replaceInDiffpackDraftFile(
    projectId: string,
    packId: string,
    body: { path: string; find: string; replace: string; occurrence?: number | 'all' },
  ): Promise<WorkspaceEditResponse> {
    return this.request('POST', `${this.draftBase(projectId, packId)}/replace`, body);
  }

  replaceLinesInDiffpackDraftFile(
    projectId: string,
    packId: string,
    body: { path: string; startLine: number; endLine: number; content: string },
  ): Promise<WorkspaceEditResponse> {
    return this.request('POST', `${this.draftBase(projectId, packId)}/replace-lines`, body);
  }

  insertAtMarkerInDiffpackDraftFile(
    projectId: string,
    packId: string,
    body: { path: string; marker: string; content: string; where?: 'before' | 'after' },
  ): Promise<WorkspaceEditResponse> {
    return this.request('POST', `${this.draftBase(projectId, packId)}/insert-at-marker`, body);
  }

  deleteDiffpackDraftPath(
    projectId: string,
    packId: string,
    filePath: string,
  ): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `${this.draftBase(projectId, packId)}/path?path=${encodeURIComponent(filePath)}`,
    );
  }

  /** Propose a move, copy or new folder in a change proposal; nothing moves until applied. */
  proposeDiffpackDraftOperation(
    projectId: string,
    packId: string,
    body: DiffpackDraftOperation,
  ): Promise<{ op: DiffpackDraftOperation; message: string }> {
    return this.request('POST', `${this.draftBase(projectId, packId)}/operation`, body);
  }

  private draftBase(projectId: string, packId: string): string {
    return `/api/projects/${encodeURIComponent(projectId)}/diffpacks/${encodeURIComponent(packId)}/draft`;
  }

  // ---------- meester status report ----------

  getMeesterStatus(): Promise<MeesterStatusResponse> {
    return this.request('GET', '/api/meester-status');
  }

  /** Kick a user-requested status run. Returns immediately; completion
   *  arrives on the global SSE stream as a `meester_status` event. */
  runMeesterStatus(): Promise<{ started: boolean }> {
    return this.request('POST', '/api/meester-status/run');
  }

  // ---------- ambient dashboard ----------

  getAmbientDashboard(): Promise<AmbientDashboardStatusResponse> {
    return this.request('GET', '/api/ambient-dashboard');
  }

  /** Authed URL of the newest dashboard PNG (404s before the first run). */
  ambientDashboardLatestUrl(): string {
    return `${this.baseUrl}/api/ambient-dashboard/latest.png`;
  }

  /** Kick a user-requested dashboard run. Returns immediately; completion
   *  arrives on the global SSE stream as an `ambient_dashboard` event. */
  runAmbientDashboard(): Promise<{ started: boolean }> {
    return this.request('POST', '/api/ambient-dashboard/run');
  }

  /**
   * Persist the Electron shell's primary-display canvas + safe content area.
   * The daemon keeps this target for scheduled renders that run while the app
   * is closed.
   */
  setAmbientDashboardDisplayTarget(
    displayTarget: AmbientDashboardDisplayTarget,
  ): Promise<{ displayTarget: AmbientDashboardDisplayTarget }> {
    return this.request('PUT', '/api/ambient-dashboard/display-target', displayTarget);
  }

  // ── knowledge catalogs ──

  /** Installed catalogs: refs, enabled state, health, counts, sizes. */
  listKnowledgeCatalogs(): Promise<{ catalogs: KnowledgeCatalogStatus[] }> {
    return this.request('GET', '/api/knowledge/catalogs');
  }

  /** Every gilde knowledge catalog joined with this user's state (installed, downloading, partial, shared). */
  listAvailableKnowledgeCatalogs(): Promise<{ catalogs: KnowledgeAvailableCatalog[] }> {
    return this.request('GET', '/api/knowledge/available');
  }

  /** Installed catalogs with a strictly newer version in the shipped catalog content. */
  knowledgeUpdates(): Promise<KnowledgeUpdatesResponse> {
    return this.request('GET', '/api/knowledge/updates');
  }

  /**
   * Kick off a catalog install (file path, URL, or a gilde catalog id); poll
   * the job or subscribe to its events.
   */
  installKnowledgeCatalog(
    body: KnowledgeInstallRequest,
  ): Promise<{ jobId: string; alreadyRunning: boolean }> {
    return this.request('POST', '/api/knowledge/install', body);
  }

  /**
   * Install a gilde knowledge catalog and stream its events. The install is a
   * background job on the service — disconnecting never cancels it, and a
   * second call for a running id attaches to the same job. Cancel with
   * {@link cancelKnowledgeCatalogInstall}.
   */
  async installKnowledgeCatalogFromCatalog(
    catalogId: string,
    onEvent: (event: KnowledgeInstallEvent) => void,
    signal?: AbortSignal,
    options?: { version?: string; placement?: 'auto' | 'user' },
  ): Promise<void> {
    const params = new URLSearchParams();
    if (options?.version) params.set('version', options.version);
    if (options?.placement) params.set('placement', options.placement);
    const query = params.toString();
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url: `${this.baseUrl}/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/install${query ? `?${query}` : ''}`,
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.KnowledgeInstallEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: `Knowledge install stream for "${catalogId}"`,
    });
  }

  /** Attach to a running (or just finished) install job's event stream. */
  async subscribeKnowledgeInstall(
    jobId: string,
    onEvent: (event: KnowledgeInstallEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url: `${this.baseUrl}/api/knowledge/jobs/${encodeURIComponent(jobId)}/events`,
      headers: { Authorization: `Bearer ${this.token}` },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.KnowledgeInstallEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: `Knowledge install stream for job "${jobId}"`,
    });
  }

  /** Cancel a running catalog install. Disconnecting the stream never cancels; this does. */
  cancelKnowledgeCatalogInstall(catalogId: string): Promise<{ aborted: boolean }> {
    return this.request(
      'DELETE',
      `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/install`,
    );
  }

  /** Running installs with their latest progress — the polled twin of the SSE. */
  listKnowledgeActiveInstalls(): Promise<{ installs: KnowledgeActiveInstall[] }> {
    return this.request('GET', '/api/knowledge/active-installs');
  }

  /** Partial downloads no job is writing; resumable ones re-install from where they stopped. */
  listIncompleteKnowledgeDownloads(): Promise<{ incomplete: IncompleteKnowledgeDownload[] }> {
    return this.request('GET', '/api/knowledge/incomplete');
  }

  deleteIncompleteKnowledgeDownload(key: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/knowledge/incomplete/${encodeURIComponent(key)}`);
  }

  getKnowledgeJob(jobId: string): Promise<KnowledgeInstallJobSnapshot> {
    return this.request('GET', `/api/knowledge/jobs/${encodeURIComponent(jobId)}`);
  }

  cancelKnowledgeJob(jobId: string): Promise<{ cancelled: boolean }> {
    return this.request('DELETE', `/api/knowledge/jobs/${encodeURIComponent(jobId)}`);
  }

  updateKnowledgeCatalog(
    catalogId: string,
    body: { enabled?: boolean; autoUpdate?: boolean },
  ): Promise<{ ok: boolean }> {
    return this.request('PATCH', `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}`, body);
  }

  removeKnowledgeCatalog(catalogId: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}`);
  }

  /**
   * A Gezel older than field filters ignores one and answers as if nobody had
   * asked, so an answer to a filter that does not say which catalogs it left
   * out (`notSearched`) is refused.
   */
  private async filtered<T extends { notSearched?: KnowledgeNotSearched[] }>(
    filter: KnowledgeFieldFilter | undefined,
    answer: Promise<T>,
  ): Promise<T> {
    const result = await answer;
    if (filter?.length && !result.notSearched) {
      throw new Error('This Gezel cannot filter knowledge by fields. Update Gezel and try again.');
    }
    return result;
  }

  nearbyKnowledge(body: KnowledgeNearbyRequest): Promise<KnowledgeNearbyResponse> {
    return this.filtered(body.filter, this.request('POST', '/api/knowledge/nearby', body));
  }

  /** With a `filter`, `notSearched` names the catalogs that lack a field it asks for. */
  searchKnowledge(
    body: KnowledgeSearchRequest,
  ): Promise<{ results: UnifiedSearchResult[]; notSearched?: KnowledgeNotSearched[] }> {
    return this.filtered(body.filter, this.request('POST', '/api/knowledge/search', body));
  }

  /** The typed fields the enabled catalogs declare: what a `filter` can ask for. */
  knowledgeFields(body: KnowledgeFieldsRequest = {}): Promise<KnowledgeFieldsResponse> {
    const params = new URLSearchParams();
    for (const catalog of body.catalogs ?? []) params.append('catalog', catalog);
    const query = params.toString();
    return this.request('GET', `/api/knowledge/fields${query ? `?${query}` : ''}`);
  }

  /** How many documents have each value of a field, exactly. */
  countKnowledge(body: KnowledgeCountsRequest): Promise<KnowledgeCountsResponse> {
    return this.request('POST', '/api/knowledge/counts', body);
  }

  /** The topic tree. With a filter or a place, its counts are of what passes. */
  knowledgeCatalogTopics(
    catalogId: string,
    opts: Pick<KnowledgeListing, 'filter' | 'spatial'> = {},
  ): Promise<{ topics: KnowledgeTopicNode[]; notSearched?: KnowledgeNotSearched[] }> {
    return this.filtered(
      opts.filter,
      this.request(
        'GET',
        `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/topics${listingQuery(opts)}`,
      ),
    );
  }

  /**
   * A page of a catalog's document listing. `around` names a document to
   * open the page on (it lands near the middle; `offset` is then ignored),
   * and the response's `offset` says where the page starts.
   */
  knowledgeCatalogDocuments(
    catalogId: string,
    opts: KnowledgeListing & { offset?: number; limit?: number; around?: string } = {},
  ): Promise<{
    documents: KnowledgeDocumentSummary[];
    total: number;
    offset?: number;
    notSearched?: KnowledgeNotSearched[];
  }> {
    return this.filtered(
      opts.filter,
      this.request(
        'GET',
        `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/documents${listingQuery(opts)}`,
      ),
    );
  }

  /** Where each slug initial first appears in the same listing, for an A–Z index. */
  knowledgeCatalogDocumentInitials(
    catalogId: string,
    opts: KnowledgeListing = {},
  ): Promise<{ initials: KnowledgeDocumentInitial[]; notSearched?: KnowledgeNotSearched[] }> {
    return this.filtered(
      opts.filter,
      this.request(
        'GET',
        `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/documents/initials${listingQuery(opts)}`,
      ),
    );
  }

  /** Metadata + normalized Markdown body for one catalog document. */
  readKnowledgeDocument(catalogId: string, documentId: string): Promise<KnowledgeDocumentRead> {
    return this.request(
      'GET',
      `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/document?id=${encodeURIComponent(documentId)}`,
    );
  }

  /** The passage a `knowledge://…#chunk=<uid>` citation names. */
  readKnowledgePassage(
    catalogId: string,
    documentId: string,
    chunkUid: string,
  ): Promise<KnowledgePassageRead> {
    return this.request(
      'GET',
      `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/passage?id=${encodeURIComponent(documentId)}&chunk=${encodeURIComponent(chunkUid)}`,
    );
  }

  /** The image assets a mounted catalog declares. */
  knowledgeCatalogAssets(catalogId: string): Promise<{ assets: KnowledgeAssetInfo[] }> {
    return this.request('GET', `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/assets`);
  }

  /**
   * One catalog asset by its archive path (`assets/…`), as a Blob the caller
   * turns into an object URL. `version` binds the URL to the mounted catalog
   * version so the response may be cached as immutable.
   */
  async fetchKnowledgeAsset(
    catalogId: string,
    assetPath: string,
    opts?: { version?: string },
  ): Promise<Blob> {
    const relative = assetPath.startsWith('assets/')
      ? assetPath.slice('assets/'.length)
      : assetPath;
    const encoded = relative.split('/').map(encodeURIComponent).join('/');
    const query = opts?.version ? `?v=${encodeURIComponent(opts.version)}` : '';
    return this.readBlob(
      `/api/knowledge/catalogs/${encodeURIComponent(catalogId)}/assets/${encoded}${query}`,
      'knowledge asset fetch failed',
    );
  }

  // ── storage accounting, cleanup & backup ──

  /**
   * Per-category disk usage for the Gezel home directory, split into content
   * that can be downloaded again and content that cannot. Sizes are memoized
   * for a minute; pass `refresh` after anything that changes them.
   */
  storageSummary(opts?: { refresh?: boolean }): Promise<StorageSummary> {
    return this.request('GET', `/api/storage/summary${opts?.refresh ? '?refresh=1' : ''}`);
  }

  /**
   * Start a cleanup. Returns immediately with a job to poll — deleting tens
   * of gigabytes outlives any sensible request timeout. Deleting user content
   * additionally requires `confirmUserContent`.
   */
  startCleanup(body: CleanupRequest): Promise<{ jobId: string }> {
    return this.request('POST', '/api/storage/cleanup', body);
  }

  getStorageJob(jobId: string): Promise<StorageJob> {
    return this.request('GET', `/api/storage/cleanup/${encodeURIComponent(jobId)}`);
  }

  /** Stop at the next item. Already-deleted files are not restored. */
  cancelStorageJob(jobId: string): Promise<{ cancelled: boolean }> {
    return this.request('POST', `/api/storage/cleanup/${encodeURIComponent(jobId)}/cancel`);
  }

  /** What a content backup would contain, with sizes, before writing one. */
  planBackup(opts?: { destPath?: string; excludeWorkspaces?: boolean }): Promise<BackupPlan> {
    const params = new URLSearchParams();
    if (opts?.destPath) params.set('dest', opts.destPath);
    if (opts?.excludeWorkspaces) params.set('excludeWorkspaces', '1');
    const query = params.toString();
    return this.request('GET', `/api/storage/backup/plan${query ? `?${query}` : ''}`);
  }

  /** Portable hosts return a bounded archive for the OS save/share picker. */
  exportPortableBackup(
    options: Pick<BackupRequest, 'include' | 'excludeWorkspaces'> = {},
  ): Promise<Uint8Array> {
    return exportPortableBackup(this.fetchImpl, this.baseUrl, this.token, options);
  }

  /** Uploads content for inspection only; confirmation remains a separate call. */
  scanPortableRestore(bytes: Uint8Array): Promise<RestoreReview> {
    return scanPortableRestore(this.fetchImpl, this.baseUrl, this.token, bytes);
  }

  confirmPortableRestore(restoreId: string, body: RestoreConfirm): Promise<{ restored: number }> {
    return this.request(
      'POST',
      `/api/storage/restore/${encodeURIComponent(restoreId)}/confirm`,
      body,
    );
  }

  /**
   * Write a content backup. The daemon writes the archive to `outPath`
   * itself — a multi-gigabyte download through the renderer is the fragile
   * way to do this, and the CLI and desktop app both have a real path.
   */
  startBackup(body: BackupRequest): Promise<{ jobId: string }> {
    return this.request('POST', '/api/storage/backup', body);
  }

  /** Inspect a backup and report what restoring it would do. Read-only. */
  scanRestore(body: RestoreScanRequest): Promise<RestoreReview> {
    return this.request('POST', '/api/storage/restore/scan', body);
  }

  /** Apply a reviewed restore. Items that exist need an explicit `replace`. */
  confirmRestore(restoreId: string, body: RestoreConfirm): Promise<{ jobId: string }> {
    return this.request(
      'POST',
      `/api/storage/restore/${encodeURIComponent(restoreId)}/confirm`,
      body,
    );
  }

  cancelRestore(restoreId: string): Promise<{ cancelled: boolean }> {
    return this.request('POST', `/api/storage/restore/${encodeURIComponent(restoreId)}/cancel`);
  }

  // ---------- folders externalization ----------

  getFolders(): Promise<FoldersStatusResponse> {
    return this.request('GET', '/api/folders');
  }

  planFolderMove(body: { scope: FolderScope; destPath: string }): Promise<FolderMovePlan> {
    return this.request('POST', '/api/folders/plan', body);
  }

  startFolderMove(body: {
    scope: FolderScope;
    destPath: string;
    conflictPolicy: FolderMovePolicy;
  }): Promise<{ jobId: string }> {
    return this.request('POST', '/api/folders/move', body);
  }

  getFolderMoveStatus(jobId: string): Promise<FolderMoveStatus> {
    return this.request('GET', `/api/folders/move/${encodeURIComponent(jobId)}`);
  }

  cancelFolderMove(jobId: string): Promise<{ ok: true }> {
    return this.request('POST', `/api/folders/move/${encodeURIComponent(jobId)}/cancel`);
  }

  resetFolder(scope: FolderScope): Promise<{ jobId: string }> {
    return this.request('POST', '/api/folders/reset', { scope });
  }

  /**
   * Create a brand-new Meester gezel (with the curated Meester about.md)
   * and make them the active meester. Optionally pass a custom name.
   */
  createNewMeester(body: { name?: string } = {}): Promise<{
    gezel: GezelResponse;
    config: ConfigResponse;
  }> {
    return this.request('POST', '/api/config/meester', body);
  }

  /**
   * Create a brand-new Klerk gezel (with the curated Klerk about.md) and
   * make them the active klerk. Optionally pass a custom name.
   */
  createNewKlerk(body: { name?: string } = {}): Promise<{
    gezel: GezelResponse;
    config: ConfigResponse;
  }> {
    return this.request('POST', '/api/config/klerk', body);
  }

  /**
   * Create a brand-new canonical Boekwachter gezel and make them the
   * install-wide index-keeper. Project memberships transfer from the
   * previous designation.
   */
  createNewBoekwachter(body: { name?: string } = {}): Promise<{
    gezel: GezelResponse;
    config: ConfigResponse;
  }> {
    return this.request('POST', '/api/config/boekwachter', body);
  }

  /**
   * Create a brand-new Keurmeester gezel (with the curated inspector
   * about.md) and make them the active keurmeester. Optionally pass a
   * custom name.
   */
  createNewKeurmeester(body: { name?: string } = {}): Promise<{
    gezel: GezelResponse;
    config: ConfigResponse;
  }> {
    return this.request('POST', '/api/config/keurmeester', body);
  }

  appleFoundationModelsStatus(): Promise<AppleFoundationModelsStatus> {
    return this.request('GET', '/api/models/apple/status');
  }

  testProvider(
    provider: ProviderName,
  ): Promise<
    | { ok: true; provider: ProviderName; modelCount: number }
    | { ok: false; provider: ProviderName; error: string }
  > {
    return this.request('GET', `/api/models/test?provider=${encodeURIComponent(provider)}`);
  }

  /** The lighter model Efficiency mode would use on its own for a provider, or null. */
  getEfficientModelPreview(
    provider: ProviderName,
  ): Promise<{ provider: ProviderName; model: string | null; reason?: string }> {
    return this.request('GET', `/api/models/efficient?provider=${encodeURIComponent(provider)}`);
  }

  listProviderModels(
    provider: ProviderName,
    opts?: { refresh?: boolean },
  ): Promise<ListModelsResponse> {
    const refresh = opts?.refresh ? '&refresh=1' : '';
    return this.request('GET', `/api/models?provider=${encodeURIComponent(provider)}${refresh}`);
  }

  // ── Communication channels ──

  listChannels(): Promise<{ channels: ChannelStatus[] }> {
    return this.request('GET', '/api/channels');
  }

  sendChannelMessage(body: {
    channel?: 'webhook';
    message: string;
    metadata?: Record<string, unknown>;
  }): Promise<SendChannelResult> {
    return this.request('POST', '/api/channels/send', body);
  }

  testChannel(name: 'webhook'): Promise<SendChannelResult> {
    return this.request('POST', `/api/channels/${encodeURIComponent(name)}/test`);
  }

  /**
   * Bring-your-own OAuth apps (Settings → Connections). Keys are the
   * connector manifest's `clientIdEnv` name; the secret is write-only —
   * listings carry only `hasSecret`. `source` says whether the daemon's
   * environment supplies the client (it then wins over a saved one); daemons
   * that predate it list saved apps only and omit the field.
   */
  listOAuthClients(): Promise<{
    clients: Array<{
      key: string;
      clientId: string;
      hasSecret: boolean;
      source?: 'settings' | 'environment';
    }>;
  }> {
    return this.request('GET', '/api/oauth-clients');
  }

  putOAuthClient(
    key: string,
    body: { clientId: string; clientSecret?: string | null },
  ): Promise<{ ok: boolean }> {
    return this.request('PUT', `/api/oauth-clients/${encodeURIComponent(key)}`, body);
  }

  deleteOAuthClient(key: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/oauth-clients/${encodeURIComponent(key)}`);
  }

  /** Mint a scoped artifacts-preview lease for a first-party client. */
  createProjectPreviewUrl(
    projectId: string,
    relativePath: string,
  ): Promise<CreatePreviewCapabilityResponse> {
    return this.createPreviewUrl('artifacts', projectId, relativePath);
  }

  /**
   * Same shape as `createProjectPreviewUrl` but scoped to the project's
   * workspace tree (either the external `workingDir` or the internal
   * fallback). Uses `/preview/:capability/:source/*`; both capability and
   * source live in the path — these segments must live in the path (not
   * a query string) so relative subresource URLs like `<link
   * href="style.css">` inherit it during browser resolution.
   */
  createProjectWorkspacePreviewUrl(
    projectId: string,
    relativePath: string,
  ): Promise<CreatePreviewCapabilityResponse> {
    return this.createPreviewUrl('workspace', projectId, relativePath);
  }

  /**
   * Preview URL for a page shipped by the project's applied custom project
   * type (the read-only `pages/` tree in the type's catalog entry). Same
   * sandboxed-iframe shape as the other preview sources. See
   * docs/project-types.md.
   */
  createProjectTypePreviewUrl(
    projectId: string,
    relativePath: string,
  ): Promise<CreatePreviewCapabilityResponse> {
    return this.createPreviewUrl('type', projectId, relativePath);
  }

  private async createPreviewUrl(
    source: CreatePreviewCapabilityRequest['source'],
    projectId: string,
    relativePath: string,
  ): Promise<CreatePreviewCapabilityResponse> {
    const lease = await this.request<CreatePreviewCapabilityResponse>(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/preview-capability`,
      { source, path: relativePath },
    );
    return { ...lease, url: new URL(lease.url, this.baseUrl).toString() };
  }

  /**
   * Headless runtime smoke check of a workspace HTML page. `ran: false`
   * means "no browser available / no verdict" — treat as no signal, not
   * as a pass. Used by the MCP write tools after landing `*.html`.
   */
  checkProjectPage(projectId: string, relativePath: string): Promise<PageCheckResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/page-check`, {
      path: relativePath,
    } satisfies PageCheckRequest);
  }

  /**
   * Check a Molen document (film, game or data-only scene): whether it plays,
   * what it is, and Molen's own issues when it does not. Pass the parsed
   * document, or its text exactly as written so a broken file is reported.
   */
  checkMolenDocument(projectId: string, document: unknown): Promise<MolenCheckResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/molen/check`, {
      document,
    } satisfies MolenCheckRequest);
  }

  /**
   * Report runtime errors the preview iframe's log shim captured, so the
   * service can surface them to the project's gezels on the next turn.
   */
  reportProjectPreviewLog(
    projectId: string,
    entries: PreviewLogEntry[],
  ): Promise<{ ok: boolean; pending: number }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/preview-log`, {
      entries,
    } satisfies ReportPreviewLogRequest);
  }

  // ── Per-session image attachments ──
  //
  // Project-scoped attachments — images and files pasted
  // or uploaded in a chat. Saved once per project under
  // `artifacts/attachments/` so every session in the project can
  // reference them, and the Artifacts tab browses them. The
  // `relativePath` returned here is the form embedded in the chat
  // markdown (`attachments/<filename>`), which `extractImageAttachments`
  // resolves server-side.

  async uploadProjectAttachment(
    projectId: string,
    data: Blob | ArrayBuffer | Uint8Array,
    mimeType: string,
    filename?: string,
  ): Promise<{ relativePath: string; filename: string; url: string }> {
    const filenameQuery = filename ? `?filename=${encodeURIComponent(filename)}` : '';
    const url = `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/attachments${filenameQuery}`;
    const body =
      data instanceof Blob
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data as ArrayBuffer);
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': mimeType,
        Authorization: `Bearer ${this.token}`,
      },
      body,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`upload failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<{ relativePath: string; filename: string; url: string }>;
  }

  listProjectAttachments(
    projectId: string,
  ): Promise<{ attachments: Array<{ filename: string; size: number; mimeType: string }> }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/attachments`);
  }

  deleteProjectAttachment(projectId: string, filename: string): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(filename)}`,
    );
  }

  async fetchProjectAttachment(projectId: string, filename: string): Promise<Blob> {
    return this.readBlob(
      `/api/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(filename)}`,
      'attachment fetch failed',
    );
  }

  // ── Legacy session-scoped images ─────────────────────────────
  // Kept so archived chats that pre-date the project-scoped
  // `attachments/` rework still render. New uploads should use
  // `uploadProjectAttachment` instead.
  async uploadSessionImage(
    projectId: string,
    sessionId: string,
    data: Blob | ArrayBuffer | Uint8Array,
    mimeType: string,
  ): Promise<{ relativePath: string; filename: string; url: string }> {
    const url = `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/images`;
    const body =
      data instanceof Blob
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data as ArrayBuffer);
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': mimeType,
        Authorization: `Bearer ${this.token}`,
      },
      body,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`upload failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<{ relativePath: string; filename: string; url: string }>;
  }

  listSessionImages(
    projectId: string,
    sessionId: string,
  ): Promise<{ images: Array<{ filename: string; size: number; mimeType: string }> }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/images`,
    );
  }

  deleteSessionImage(
    projectId: string,
    sessionId: string,
    filename: string,
  ): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(filename)}`,
    );
  }

  /**
   * Fetch a project artifact (any file under `projects/{id}/artifacts/`)
   * as a Blob. Used by the chat UI to load tool-call screenshots that
   * the MCP bridge wrote into `artifacts/sessions/<friendly>/…`. Same
   * "bypass `<img src>` because it can't carry a bearer token" pattern
   * as `fetchSessionImage`.
   */
  async fetchProjectArtifactBlob(projectId: string, filePath: string): Promise<Blob> {
    return this.readBlob(
      `/api/projects/${encodeURIComponent(projectId)}/artifacts/read?path=${encodeURIComponent(filePath)}&raw=1`,
      'artifact fetch failed',
    );
  }

  /**
   * Sibling of `fetchProjectArtifactBlob` for the workspace tree.
   * Used by the Artifacts/Workspace file-viewer's image preview,
   * which also can't put a bearer token into an `<img src>`.
   */
  async fetchProjectWorkspaceBlob(projectId: string, filePath: string): Promise<Blob> {
    return this.readBlob(
      `/api/projects/${encodeURIComponent(projectId)}/workspace/read?path=${encodeURIComponent(filePath)}&raw=1`,
      'workspace fetch failed',
    );
  }

  /**
   * Fetch an image as a Blob (for rendering via `URL.createObjectURL`).
   * `<img src>` can't carry a bearer token so we do the fetch by hand.
   */
  async fetchSessionImage(projectId: string, sessionId: string, filename: string): Promise<Blob> {
    return this.readBlob(
      `/api/projects/${encodeURIComponent(projectId)}/sessions/${encodeURIComponent(sessionId)}/images/${encodeURIComponent(filename)}`,
      'image fetch failed',
    );
  }

  /**
   * Who is currently signed in to GitHub Copilot. Works for both the
   * CLI-based (`npx @github/copilot login`) flow and PAT auth — the SDK
   * returns a uniform status either way. Always resolves with an envelope;
   * auth failures come back as `{ ok: false, error }` rather than HTTP 500.
   */
  getCopilotUser(): Promise<
    | {
        ok: true;
        status: {
          isAuthenticated: boolean;
          authType?: 'user' | 'env' | 'gh-cli' | 'hmac' | 'api-key' | 'token';
          host?: string;
          login?: string;
          statusMessage?: string;
        };
      }
    | { ok: false; error: string }
  > {
    return this.request('GET', '/api/system/copilot-user');
  }

  // ── GitHub OAuth (device flow + identity + repo preview) ──

  /**
   * Begin a device-flow sign-in. The UI displays the returned `userCode`
   * and opens `verificationUri` in a browser, then polls
   * `pollGitHubLogin(deviceCode)` every `interval` seconds until the
   * user completes the auth or it expires.
   */
  startGitHubLogin(): Promise<GitHubLoginStartResponse> {
    return this.request('POST', '/api/system/github-login/start', {});
  }

  pollGitHubLogin(deviceCode: string): Promise<GitHubLoginPollResponse> {
    return this.request('POST', '/api/system/github-login/poll', { deviceCode });
  }

  gitHubLogout(): Promise<{ ok: true }> {
    return this.request('POST', '/api/system/github-logout', {});
  }

  /** Fetch the signed-in user's identity. `signedIn: false` if no token. */
  getGitHubIdentity(): Promise<GitHubIdentityResponse> {
    return this.request('GET', '/api/system/github-identity');
  }

  /**
   * List the authenticated user's accessible GitHub repos (sorted by
   * pushedAt desc). Returns an empty list when the user isn't signed
   * in — the dialog just renders no suggestions.
   */
  listGitHubRepos(): Promise<GitHubReposResponse> {
    return this.request('GET', '/api/system/github-repos');
  }

  /**
   * Fetch metadata + README for a GitHub repo URL. Used by the New
   * Project dialog to seed the project-about preview.
   */
  previewGitHubRepo(url: string, signal?: AbortSignal): Promise<GitHubRepoPreviewResponse> {
    return this.request('POST', '/api/system/github-repo-preview', { url }, undefined, signal);
  }

  /**
   * Run the project-about LLM generator against repo metadata + README.
   * Returns drafted `about` and `missionObjectives` strings the dialog
   * pre-fills.
   */
  previewProjectAbout(
    body: ProjectAboutPreviewRequest,
    signal?: AbortSignal,
  ): Promise<ProjectAboutPreviewResponse> {
    return this.request('POST', '/api/projects/preview-about', body, undefined, signal);
  }

  /**
   * Peek at a local folder for the New Project dialog's "from folder" flow.
   * Returns the folder's basename (suggested project name) and, when the
   * folder holds an AGENTS.md / CLAUDE.md / agent.md at its root, its contents
   * as a draft About.
   */
  previewFolder(path: string): Promise<ProjectFolderPreviewResponse> {
    return this.request('POST', '/api/projects/preview-folder', { path });
  }

  // ── Catalog (bundled + remote items) ──

  /**
   * `community: false` leaves out the public MCP registry's unreviewed
   * entries (nearly all of the 19 MB toolset list); `ids` returns only the
   * named items. A daemon older than these filters ignores them and returns
   * everything, so callers must still tolerate the full list.
   */
  listCatalogItems(
    kind: CatalogKind,
    opts: { community?: boolean; ids?: readonly string[] } = {},
  ): Promise<{ items: CatalogItemSummary[] }> {
    const query = new URLSearchParams();
    if (opts.community === false) query.set('community', '0');
    if (opts.ids) query.set('ids', opts.ids.join(','));
    const qs = query.toString();
    return this.request('GET', `/api/catalog/${kind}${qs ? `?${qs}` : ''}`);
  }

  /**
   * Craftbook templates applicable to a project — the catalog craftbooks
   * whose `requirements` the project's GitHub/branch state satisfies, with
   * blank-workspace project starters omitted for established codebases. The
   * command-launcher rail uses this instead of the project-agnostic
   * `listCatalogItems('craftbook-template')` so non-applicable craftbooks
   * aren't offered.
   */
  listProjectCraftbooks(projectId: string): Promise<{
    items: CatalogItemSummary[];
    /** Craftbook id → required toolsets it declares that aren't installed. */
    missingToolsets: Record<string, CraftbookToolsetNeed[]>;
    /** Resolved project type (override → detected → none), for the rail header. */
    projectType?: { id: string; label: string } | null;
    /** Ids of craftbooks suggested for the project type (tag intersection). */
    suggestedIds?: string[];
    /** Curated starters after project eligibility, with legacy catalog fallback. */
    starterIds?: string[];
    /** Median completed immediate-run durations on this install, in milliseconds. */
    durationEstimatesMs?: Record<string, number>;
    /** True when the workspace already has codebase markers or source files. */
    establishedCodebase: boolean;
  }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/craftbooks`);
  }

  getCatalogItem(
    kind: CatalogKind,
    id: string,
    opts?: { source?: string; version?: string },
  ): Promise<CatalogItemDetail> {
    const qs = new URLSearchParams();
    if (opts?.source) qs.set('source', opts.source);
    if (opts?.version) qs.set('version', opts.version);
    const tail = qs.toString() ? `?${qs.toString()}` : '';
    return this.request('GET', `/api/catalog/${kind}/${encodeURIComponent(id)}${tail}`);
  }

  listCatalogItemVersions(
    kind: CatalogKind,
    id: string,
    source?: string,
  ): Promise<{ versions: CatalogItemVersionInfo[] }> {
    const qs = source ? `?source=${encodeURIComponent(source)}` : '';
    return this.request('GET', `/api/catalog/${kind}/${encodeURIComponent(id)}/versions${qs}`);
  }

  /**
   * Fetch a catalog item's bundled file (logo, README, about.md) as a Blob,
   * given the server-composed path from `CatalogItemSummary.logoUrl`.
   *
   * Takes the whole path rather than (kind, id, rel, source) because the
   * service already built it — reassembling it here would duplicate
   * `logoUrlFor`'s escaping and drift from it.
   *
   * Exists because `/api/*` is bearer-gated and `<img src>` cannot send an
   * Authorization header: consumers fetch here and wrap the Blob in an
   * object URL. Do NOT "fix" this by admitting `?token=` on the catalog
   * file route — that would stamp the root credential across every logo
   * URL in the DOM. The SSE query-token exemption is one URL by design.
   */
  async fetchCatalogFile(path: string): Promise<Blob> {
    return this.readBlob(path, 'catalog file fetch failed');
  }

  createGezelFromTemplate(
    id: string,
    body: { name: string; version?: string; gender?: GezelGender },
  ): Promise<GezelResponse> {
    return this.request(
      'POST',
      `/api/catalog/gezel-template/${encodeURIComponent(id)}/install`,
      body,
    );
  }

  installToolset(
    id: string,
    body: {
      scope: ToolsetsScope;
      values?: Record<string, string>;
      secrets?: Record<string, string>;
      /** Pin to a specific catalog version. Omit for "install latest." */
      version?: string;
      /** Pin to an exact catalog source when provenance is security-relevant. */
      sourceId?: string;
    },
  ): Promise<{ ok: true; installed: InstalledToolset }> {
    return this.request('POST', `/api/catalog/toolset/${encodeURIComponent(id)}/install`, body);
  }

  importCustomMcpConfig(
    body: ImportCustomMcpConfigRequest,
  ): Promise<ImportCustomMcpConfigResponse> {
    return this.request('POST', '/api/catalog/custom-toolsets/import', body);
  }

  getToolsetConfig(id: string): Promise<{
    values: Record<string, string>;
    secretsPresent: Record<string, boolean>;
    secretMasks: Record<string, string>;
    missingRequired: string[];
    orphaned: { values: string[]; secrets: string[] };
  }> {
    return this.request('GET', `/api/toolset/${encodeURIComponent(id)}/config`);
  }

  updateToolsetConfig(
    id: string,
    patch: {
      values?: Record<string, string>;
      secrets?: Record<string, string | null>;
    },
  ): Promise<{ ok: true }> {
    return this.request('PUT', `/api/toolset/${encodeURIComponent(id)}/config`, patch);
  }

  uninstallToolset(id: string, scope: ToolsetsScope): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/catalog/toolset/${encodeURIComponent(id)}/install?${toolsetsQueryString(scope)}`,
    );
  }

  listInstalledToolsets(scope: ToolsetsScope): Promise<{
    toolsets: InstalledToolset[];
    roleDefault?: { role: string | null; groupIds: string[]; groupNames: string[] };
    discoveryWarnings?: Array<{ serverName?: string; message: string }>;
  }> {
    return this.request('GET', `/api/catalog/installed-toolsets?${toolsetsQueryString(scope)}`);
  }

  // ── Ollama-specific endpoints ──

  /** Settings → Model servers: OpenAI-compatible servers added by address. */
  listModelServers(): Promise<ModelServersResponse> {
    return this.request('GET', '/api/model-servers');
  }

  addModelServer(body: ModelServerWriteRequest): Promise<ModelServerView> {
    return this.request('POST', '/api/model-servers', body);
  }

  updateModelServer(id: string, body: Partial<ModelServerWriteRequest>): Promise<ModelServerView> {
    return this.request('PUT', `/api/model-servers/${encodeURIComponent(id)}`, body);
  }

  removeModelServer(id: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/model-servers/${encodeURIComponent(id)}`);
  }

  /** Test an address before saving it. The key is used for this test only. */
  testModelServerDraft(body: {
    name?: string;
    baseUrl: string;
    flavor?: ModelServerFlavor;
    apiKey?: string;
    confirmCertificate?: string;
  }): Promise<ModelServerTestResult> {
    return this.request('POST', '/api/model-servers/test', body);
  }

  /**
   * Test's pressed stages for one model on a saved server: a short reply
   * with one tool, or finding the context size from the server's refusal of
   * an oversized prompt (saved for the model when found).
   */
  testModelServerTurn(id: string, model: string): Promise<ModelServerPressedResult> {
    return this.request('POST', `/api/model-servers/${encodeURIComponent(id)}/test/turn`, {
      model,
    });
  }

  findModelServerContextSize(id: string, model: string): Promise<ModelServerPressedResult> {
    return this.request('POST', `/api/model-servers/${encodeURIComponent(id)}/test/context-size`, {
      model,
    });
  }

  /** Test a saved server; what it finds is stored on the server. */
  testModelServer(
    id: string,
    body: { apiKey?: string; confirmCertificate?: string } = {},
  ): Promise<ModelServerTestResult> {
    return this.request('POST', `/api/model-servers/${encodeURIComponent(id)}/test`, body);
  }

  ollamaStatus(): Promise<
    | { ok: true; baseUrl: string; modelCount: number }
    | { ok: false; baseUrl: string; error: string }
  > {
    return this.request('GET', '/api/ollama/status');
  }

  ollamaProbe(): Promise<
    | {
        ok: true;
        baseUrl: string;
        elapsedMs: number;
        loaded: Array<{ name: string; sizeVram: number; expiresAt?: string }>;
      }
    | { ok: false; baseUrl: string; elapsedMs: number; error: string }
  > {
    return this.request('GET', '/api/ollama/probe');
  }

  ollamaDetect(): Promise<{
    installed: boolean;
    path?: string;
    installUrl: string;
  }> {
    return this.request('GET', '/api/ollama/detect');
  }

  ollamaStart(): Promise<{
    started: boolean;
    attempts: number;
    baseUrl: string;
    detection: { installed: boolean; path?: string; installUrl: string };
    error?: string;
  }> {
    return this.request('POST', '/api/ollama/start');
  }

  listPendingOllamaPulls(): Promise<{
    pulls: Array<{ name: string; startedAt: string }>;
  }> {
    return this.request('GET', '/api/ollama/pending-pulls');
  }

  clearPendingOllamaPull(name: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/ollama/pending-pulls/${encodeURIComponent(name)}`);
  }

  getMemoryProfile(): Promise<{
    platform: string;
    totalRamBytes: number;
    gpuVramBytes: number | null;
    gpuMemoryKind?: 'discrete' | 'integrated' | 'unified' | 'none' | 'unknown';
    source:
      | 'darwin-unified'
      | 'gpu-nvidia'
      | 'gpu-vulkan'
      | 'gpu-integrated'
      | 'system-ram-fallback';
    /** Fast memory: VRAM on a discrete card, a RAM fraction otherwise. */
    usableBytes: number;
    /**
     * What the capacity broker will admit, summed across every pool a
     * resident engine can use — VRAM PLUS a system-RAM share on a discrete
     * card. Optional: daemons that predate the field omit it.
     */
    budgetBytes?: number;
    gpuVendor?: 'amd' | 'nvidia' | 'intel';
  }> {
    return this.request('GET', '/api/system/memory');
  }

  /**
   * Whether each installed on-device model would start with the memory free
   * now, by the launch check's own arithmetic.
   */
  getModelsFitNow(
    provider: 'llama-cpp' | 'mlx' | 'ds4' = 'llama-cpp',
  ): Promise<ModelsFitNowResponse> {
    return this.request(
      'GET',
      `/api/system/models-fit-now?provider=${encodeURIComponent(provider)}`,
    );
  }

  getMachineMemoryUsage(): Promise<MachineMemoryUsage> {
    return this.request('GET', '/api/system/memory/usage');
  }

  checkModelDownloadSpace(
    body: ModelDownloadPreflightRequest,
  ): Promise<ModelDownloadPreflightResponse> {
    return this.request('POST', '/api/system/model-download-preflight', body);
  }

  /**
   * Shareable machine profile for a bug report. Contains no paths, usernames,
   * hostnames, or user content — see `SystemDiagnosticsSchema`.
   */
  getSystemDiagnostics(signal?: AbortSignal): Promise<SystemDiagnostics> {
    return this.request('GET', '/api/system/diagnostics', undefined, undefined, signal);
  }

  /** Main-thread stalls, slow requests, and renderer timings since the daemon started. */
  getPerfSnapshot(): Promise<PerfSnapshot> {
    return this.request('GET', '/api/system/perf');
  }

  /** Hand a renderer-side timing to the daemon, which logs it beside its own. */
  reportClientPerf(report: ClientPerfReport): Promise<{ ok: true }> {
    return this.request('POST', '/api/system/perf/client', report);
  }

  /**
   * Identity card for the connected daemon: which home it serves, whether
   * that home has ever actually been used, and what is resident right now.
   * The Electron supervisor consults this before committing to a
   * machine-service adoption; it is also the only window into a machine
   * daemon whose home directories are ACL-private to the service identity.
   */
  getSystemHomeInfo(signal?: AbortSignal): Promise<SystemHomeInfo> {
    return this.request('GET', '/api/system/home', undefined, undefined, signal);
  }

  deleteOllamaModel(name: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/ollama/models/${encodeURIComponent(name)}`);
  }

  // ── llama.cpp local model management ──

  listLlamaCppModels(): Promise<{
    models: LlamaCppInstalledModel[];
    unrecognized?: UnrecognizedLocalModel[];
  }> {
    return this.request('GET', '/api/llama-cpp/models');
  }

  /** Incomplete (interrupted/unverified) llama.cpp downloads on disk. */
  listIncompleteLlamaCppModels(): Promise<{ incomplete: IncompleteModelDownload[] }> {
    return this.request('GET', '/api/llama-cpp/incomplete');
  }

  /**
   * Review a Hugging Face GGUF the catalog does not carry: what it is, which
   * file, and whether it passes the pre-download checks. Writes nothing.
   */
  reviewModelImport(request: ModelImportReviewRequest): Promise<ModelImportReview> {
    return this.request('POST', '/api/model-imports/review', request);
  }

  /**
   * Record one reviewed file. Then install the returned id with
   * {@link installLlamaCppModel}, exactly like a catalog model.
   */
  confirmModelImport(request: ModelImportConfirmRequest): Promise<ModelImportConfirmResponse> {
    return this.request('POST', '/api/model-imports/confirm', request);
  }

  /** Start adding GGUF files from this computer; send each with {@link uploadLocalModelFile}. */
  startLocalModelImport(): Promise<{ importId: string }> {
    return this.request('POST', '/api/model-imports/local');
  }

  /**
   * Stream one file's bytes to the daemon, which hashes them as they land.
   * Poll {@link getLocalModelImport} meanwhile for progress.
   */
  async uploadLocalModelFile(
    importId: string,
    file: Blob,
    name: string,
    signal?: AbortSignal,
  ): Promise<{ name: string; sizeBytes: number; sha256: string }> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/model-imports/local/${encodeURIComponent(importId)}/files/${encodeURIComponent(name)}`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/octet-stream',
        },
        body: file,
        ...(signal ? { signal } : {}),
      },
    );
    const payload = (await res.json().catch(() => null)) as {
      name: string;
      sizeBytes: number;
      sha256: string;
      error?: string;
    } | null;
    if (!res.ok || !payload) {
      throw new Error(payload?.error ?? `sending ${name} failed (${res.status})`);
    }
    return payload;
  }

  getLocalModelImport(importId: string): Promise<LocalModelImportStatus> {
    return this.request('GET', `/api/model-imports/local/${encodeURIComponent(importId)}`);
  }

  /** Review what arrived: one model, and whether it passes. */
  reviewLocalModelImport(importId: string): Promise<ModelImportReview> {
    return this.request('POST', `/api/model-imports/local/${encodeURIComponent(importId)}/review`);
  }

  /** Add the received files as a model. Nothing downloads. */
  confirmLocalModelImport(importId: string): Promise<ModelImportConfirmResponse> {
    return this.request('POST', `/api/model-imports/local/${encodeURIComponent(importId)}/confirm`);
  }

  cancelLocalModelImport(importId: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/model-imports/local/${encodeURIComponent(importId)}`);
  }

  // ── portable `.gezmodel` bundles ──

  /** Fetch a streaming model export response. Callers must consume the body. */
  async exportModelBundle(
    engine: GezmodelEngine,
    id: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const url = `${this.baseUrl}/api/model-bundles/${encodeURIComponent(engine)}/${encodeURIComponent(id)}/export`;
    const res = await this.fetchImpl(url, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`model export failed (${res.status}): ${body}`);
    }
    return res;
  }

  /** Upload + fully scan a bundle. This stages bytes but does not install. */
  async scanModelBundle(
    data: Blob | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
    options: ScanModelBundleOptions = {},
  ): Promise<GezmodelImportReview> {
    const body =
      data instanceof Blob || data instanceof ReadableStream
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data);
    const streaming = body instanceof ReadableStream;
    const scanId = options.scanId ?? globalThis.crypto.randomUUID();
    let finished = false;
    options.onProgress?.({
      phase: 'receiving',
      bytesCompleted: 0,
      ...(options.totalBytes === undefined ? {} : { bytesTotal: options.totalBytes }),
    });
    const scanRequest = this.fetchImpl(`${this.baseUrl}/api/model-bundles/imports/scan`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/vnd.gezel.model+zip',
        Prefer: 'respond-async',
        'X-Gezel-Import-Id': scanId,
        ...(options.totalBytes === undefined
          ? {}
          : { 'X-Gezel-Upload-Bytes': String(options.totalBytes) }),
      },
      body: body as never,
      signal: options.signal,
      ...(streaming ? ({ duplex: 'half' } as RequestInit & { duplex: 'half' }) : {}),
    });
    const progressTask = this.pollModelBundleImportProgress(
      scanId,
      () => finished,
      options.onProgress,
      options.signal,
    );
    // If the upload request itself fails, this companion poll is stopped in
    // `finally`; attach a handler now so its shutdown rejection is never
    // reported as an unhandled promise.
    void progressTask.catch(() => {});
    try {
      const res = await scanRequest;
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? `model bundle scan failed (${res.status})`);
      }
      const accepted = (await res.json()) as { importId?: string; manifest?: unknown };
      // Compatibility with a pre-progress daemon, which holds this request
      // open and returns the review directly instead of a 202 job handle.
      if (res.status === 201 && accepted.manifest) {
        return accepted as GezmodelImportReview;
      }
      return await progressTask;
    } finally {
      finished = true;
    }
  }

  private async pollModelBundleImportProgress(
    scanId: string,
    finished: () => boolean,
    onProgress?: (progress: GezmodelImportProgress) => void,
    signal?: AbortSignal,
  ): Promise<GezmodelImportReview> {
    let consecutiveFailures = 0;
    while (!finished() && !signal?.aborted) {
      try {
        const response = await this.fetchImpl(
          `${this.baseUrl}/api/model-bundles/imports/${encodeURIComponent(scanId)}/progress`,
          { headers: { Authorization: `Bearer ${this.token}` }, signal },
        );
        if (response.ok) {
          const status = (await response.json()) as
            | { status: 'active'; progress: GezmodelImportProgress }
            | { status: 'complete'; review: GezmodelImportReview }
            | { status: 'error'; error: string };
          consecutiveFailures = 0;
          if (status.status === 'complete') return status.review;
          if (status.status === 'error') throw new ModelBundleScanError(status.error);
          onProgress?.(status.progress);
        } else {
          consecutiveFailures += 1;
          await response.body?.cancel().catch(() => {});
        }
      } catch (error) {
        if (error instanceof ModelBundleScanError) throw error;
        if (signal?.aborted) throw error;
        consecutiveFailures += 1;
        if (consecutiveFailures >= 20) {
          throw new Error(
            `Lost contact with the model bundle scan: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (consecutiveFailures >= 20) {
        throw new Error('The model bundle scan disappeared from the service.');
      }
      if (!finished() && !signal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    signal?.throwIfAborted();
    throw new Error('Model bundle progress ended before the security scan completed.');
  }

  confirmModelBundleImport(
    importId: string,
    replace = false,
  ): Promise<{ ok: true; engine: GezmodelEngine; id: string }> {
    return this.request('POST', '/api/model-bundles/imports/confirm', { importId, replace });
  }

  cancelModelBundleImport(importId: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/model-bundles/imports/${encodeURIComponent(importId)}`);
  }

  // ── private → shared model migration ──

  /** Current, complete per-user models eligible for the machine shared store. */
  listSharedModelMigrationCandidates(
    engine?: GezmodelEngine,
  ): Promise<SharedModelMigrationCandidatesResponse> {
    const query = engine ? `?engine=${encodeURIComponent(engine)}` : '';
    return this.request('GET', `/api/model-migrations/candidates${query}`);
  }

  /** Safely copy, broker-verify, publish, then remove one per-user model. */
  moveModelToShared(request: SharedModelMigrationRequest): Promise<SharedModelMigrationResult> {
    return this.request('POST', '/api/model-migrations/move', request);
  }

  // ── model fitness (the proeve) ──

  listModelFitness(): Promise<{ records: ModelFitnessEntry[]; probing: string[] }> {
    return this.request('GET', '/api/model-fitness');
  }

  /** Queue a manual fitness probe. 202 on accept; 404 when not installed. */
  runModelFitnessProbe(
    provider: 'llama-cpp' | 'ds4' | 'mlx',
    modelId: string,
  ): Promise<{ started: true }> {
    return this.request(
      'POST',
      `/api/model-fitness/${encodeURIComponent(provider)}/${encodeURIComponent(modelId)}/probe`,
    );
  }

  // ── ds4 local model management — same shape as llama.cpp ──

  listDs4Models(): Promise<{
    models: LlamaCppInstalledModel[];
    unrecognized?: UnrecognizedLocalModel[];
  }> {
    return this.request('GET', '/api/ds4/models');
  }

  /**
   * Launch plan per ds4 catalog id, keyed by model id — including entries that
   * are NOT downloaded. A ds4 download is hundreds of GB, so the window it
   * would run at and the memory that costs belong on the row BEFORE the user
   * commits. Entries whose plan can't be resolved are absent from the map; a
   * daemon that predates the endpoint 404s, which callers treat as "no
   * projections" rather than an error.
   */
  listDs4ContextPlans(): Promise<{ plans: Record<string, Ds4ContextPlan> }> {
    return this.request('GET', '/api/ds4/context-plans');
  }

  /** Incomplete (interrupted/unverified) ds4 downloads on disk. */
  listIncompleteDs4Models(): Promise<{ incomplete: IncompleteModelDownload[] }> {
    return this.request('GET', '/api/ds4/incomplete');
  }

  listDs4ActiveInstalls(): Promise<{ installs: LocalActiveInstall[] }> {
    return this.request('GET', '/api/ds4/active-installs');
  }

  deleteDs4Model(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/ds4/models/${encodeURIComponent(id)}`);
  }

  /** Tail the supervised ds4-server's persistent stdout/stderr log. */
  getDs4Log(bytes?: number): Promise<{ path: string | null; tail: string }> {
    const q = typeof bytes === 'number' ? `?bytes=${bytes}` : '';
    return this.request('GET', `/api/ds4/log${q}`);
  }

  /**
   * Tail the supervised llama-server's rolling log file. Returns
   * `{ path, tail }`: `path` is the absolute path of the current
   * log file (null when no supervised engine exists — external
   * baseUrl mode or the provider has never started); `tail` is the
   * trailing window. `bytes` caps the window, default 4096, max
   * 65536 (service-side clamp).
   */
  getLlamaCppLog(bytes?: number): Promise<{ path: string | null; tail: string }> {
    const q = typeof bytes === 'number' ? `?bytes=${bytes}` : '';
    return this.request('GET', `/api/llama-cpp/log${q}`);
  }

  /**
   * Install a chat-model entry's llama.cpp source and stream the
   * progress events to `onEvent`. Resolves when the stream closes
   * (either `done` or `error`); rejects on HTTP error or if the
   * caller aborts the signal.
   *
   * `skipCompanion` is for callers that own an explicit bundle plan: it keeps
   * the service from implicitly pulling an image reader after the chat model.
   *
   * Mirrors {@link pullOllamaModel} — bearer auth + SSE parsing
   * happen here so UI code doesn't need to reach for the raw
   * token.
   */
  async installLlamaCppModel(
    catalogId: string,
    onEvent: (event: LlamaCppInstallEvent) => void,
    signal?: AbortSignal,
    options?: { skipSha?: boolean; skipCompanion?: boolean },
  ): Promise<void> {
    return this.installGgufSse('llama-cpp', catalogId, onEvent, signal, options);
  }

  /**
   * Install a supported DwarfStar GGUF via the ds4 engine. Same SSE contract as
   * {@link installLlamaCppModel} (ds4 reuses the GGUF downloader); only the
   * route differs — this drives the model picker's "install DeepSeek V4" flow.
   */
  async installDs4Model(
    catalogId: string,
    onEvent: (event: LlamaCppInstallEvent) => void,
    signal?: AbortSignal,
    options?: { skipSha?: boolean },
  ): Promise<void> {
    return this.installGgufSse('ds4', catalogId, onEvent, signal, options);
  }

  /** Shared GGUF-install SSE driver for the llama-cpp + ds4 engines (identical event shape). */
  private async installGgufSse(
    enginePath: 'llama-cpp' | 'ds4',
    catalogId: string,
    onEvent: (event: LlamaCppInstallEvent) => void,
    signal?: AbortSignal,
    options?: { skipSha?: boolean; skipCompanion?: boolean },
  ): Promise<void> {
    const query = [
      ...(options?.skipSha ? ['skipSha=1'] : []),
      ...(options?.skipCompanion ? ['skipCompanion=1'] : []),
    ].join('&');
    const qs = query ? `?${query}` : '';
    const url = `${this.baseUrl}/api/${enginePath}/models/${encodeURIComponent(catalogId)}/install${qs}`;
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      signal,
      fetch: this.fetchImpl,
      schema: LlamaCppInstallEventSchema,
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: `Install stream for "${catalogId}"`,
    });
  }

  deleteLlamaCppModel(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/llama-cpp/models/${encodeURIComponent(id)}`);
  }

  /**
   * Cancel an in-flight llama-cpp model install. Installs run as background
   * jobs on the service — closing the SSE consumer no longer aborts them, so
   * this is the only way to stop one. `.partial` files stay on disk as
   * resume credit for a retried install.
   */
  cancelLlamaCppModelInstall(catalogId: string): Promise<{ aborted: boolean }> {
    return this.request('DELETE', `/api/llama-cpp/models/${encodeURIComponent(catalogId)}/install`);
  }

  /** Cancel an in-flight ds4 model install. Same contract as {@link cancelLlamaCppModelInstall}. */
  cancelDs4ModelInstall(catalogId: string): Promise<{ aborted: boolean }> {
    return this.request('DELETE', `/api/ds4/models/${encodeURIComponent(catalogId)}/install`);
  }

  // ── Evals (in-app Benchmarks panel) ──

  /** The eval harness's registry: every scenario, suite, and provider default. */
  getEvalCatalog(opts?: { refresh?: boolean }): Promise<EvalCatalog> {
    return this.request('GET', opts?.refresh ? '/api/eval/catalog?refresh=1' : '/api/eval/catalog');
  }

  /** What this install can evaluate: models per provider, image models, environment. */
  listEvalTargets(): Promise<EvalTargetsResponse> {
    return this.request('GET', '/api/eval/targets');
  }

  listEvalJobs(): Promise<EvalJobListResponse> {
    return this.request('GET', '/api/eval/jobs');
  }

  /** Queue a job. It runs in the daemon and outlives this request. */
  createEvalJob(spec: EvalJobSpec): Promise<EvalJob> {
    return this.request('POST', '/api/eval/jobs', spec);
  }

  getEvalJob(id: string): Promise<EvalJob> {
    return this.request('GET', `/api/eval/jobs/${encodeURIComponent(id)}`);
  }

  cancelEvalJob(id: string): Promise<EvalJob> {
    return this.request('POST', `/api/eval/jobs/${encodeURIComponent(id)}/cancel`);
  }

  /**
   * Follow one job: a snapshot (record + recent log), then live log lines
   * and record updates. Resolves when the job reaches a terminal status;
   * abort `signal` to stop watching without affecting the job.
   */
  async streamEvalJob(
    id: string,
    onEvent: (event: EvalJobStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const finished = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
    await consumeApiSseJson({
      url: `${this.baseUrl}/api/eval/jobs/${encodeURIComponent(id)}/stream`,
      headers: { Authorization: `Bearer ${this.token}` },
      signal,
      fetch: this.fetchImpl,
      schema: EvalJobStreamWireSchema,
      onEvent,
      isTerminal: (event) => event.type !== 'log' && finished.has(event.job.status),
      label: 'Eval job stream',
    });
  }

  listEvalTrials(filter?: {
    scenarioId?: string;
    modelId?: string;
    provider?: string;
    jobId?: string;
    limit?: number;
  }): Promise<EvalTrialListResponse> {
    const qs = new URLSearchParams();
    if (filter?.scenarioId) qs.set('scenario', filter.scenarioId);
    if (filter?.modelId) qs.set('model', filter.modelId);
    if (filter?.provider) qs.set('provider', filter.provider);
    if (filter?.jobId) qs.set('job', filter.jobId);
    if (filter?.limit != null) qs.set('limit', String(filter.limit));
    const query = qs.toString();
    return this.request('GET', query ? `/api/eval/trials?${query}` : '/api/eval/trials');
  }

  getEvalTrial(trialId: string): Promise<EvalTrialDetail> {
    return this.request('GET', `/api/eval/trials/${encodeURIComponent(trialId)}`);
  }

  /** @deprecated Use `getEvalCatalog()`. */
  listEvalScenarios(): Promise<{ scenarios: readonly EvalScenarioManifest[] }> {
    return this.request('GET', '/api/eval/scenarios');
  }

  /**
   * @deprecated Every install can run in-app evals now; the harness ships
   * with the service.
   */
  getEvalAvailability(): Promise<{ available: boolean; reason: string | null }> {
    return this.request('GET', '/api/eval/availability');
  }

  /** @deprecated Use `listEvalTrials()`. */
  listEvalResults(filter?: {
    scenarioId?: string;
    limit?: number;
  }): Promise<{ results: TrialOutcome[] }> {
    const qs = new URLSearchParams();
    if (filter?.scenarioId) qs.set('scenario', filter.scenarioId);
    if (filter?.limit != null) qs.set('limit', String(filter.limit));
    const path = qs.toString() ? `/api/eval/results?${qs.toString()}` : '/api/eval/results';
    return this.request('GET', path);
  }

  /**
   * @deprecated Use `createEvalJob()` + `streamEvalJob()`; this queues a
   * one-trial job and cancels it if the stream is aborted.
   *
   * Run an eval trial end-to-end. SSE-streams progress events; resolves
   * when the child harness exits. The `done` event carries the final
   * outcome; `error` events surface harness-side failures. UI consumers
   * should keep the listener attached until they see `done` or `error`.
   */
  async runEval(
    body: {
      scenarioId: string;
      modelId: string;
      imageModelId?: string;
      timeoutMs?: number;
    },
    onEvent: (event: RunEvalEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      url: `${this.baseUrl}/api/eval/run`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
      fetch: this.fetchImpl,
      schema: RunEvalEventSchema,
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: 'Eval stream',
    });
  }

  /**
   * Polled snapshot of llama.cpp installs in flight. Used by the
   * Settings catalog UI to surface background installs (notably the
   * first-run bootstrap one) that didn't originate from a click in
   * this UI session.
   */
  listLlamaCppActiveInstalls(): Promise<{ installs: LocalActiveInstall[] }> {
    return this.request('GET', '/api/llama-cpp/active-installs');
  }

  // ── MLX local model management (Apple Silicon only) ──

  listMlxModels(): Promise<{
    models: MlxInstalledModel[];
    unrecognized?: UnrecognizedLocalModel[];
  }> {
    return this.request('GET', '/api/mlx/models');
  }

  /** Incomplete (interrupted/unverified) MLX downloads on disk. */
  listIncompleteMlxModels(): Promise<{ incomplete: IncompleteModelDownload[] }> {
    return this.request('GET', '/api/mlx/incomplete');
  }

  /**
   * Install an MLX model from the catalog, streaming progress events
   * to `onEvent`. Same shape as `installLlamaCppModel`; MLX events
   * additionally carry `fileIndex` / `fileCount` so the UI can render
   * per-file progress inside the overall install.
   */
  async installMlxModel(
    catalogId: string,
    onEvent: (event: MlxInstallEvent) => void,
    signal?: AbortSignal,
    options?: { skipSha?: boolean },
  ): Promise<void> {
    const qs = options?.skipSha ? '?skipSha=1' : '';
    const url = `${this.baseUrl}/api/mlx/models/${encodeURIComponent(catalogId)}/install${qs}`;
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      signal,
      fetch: this.fetchImpl,
      schema: MlxInstallEventSchema,
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: `Install stream for "${catalogId}"`,
    });
  }

  deleteMlxModel(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/mlx/models/${encodeURIComponent(id)}`);
  }

  /** Cancel an in-flight MLX model install. Same contract as {@link cancelLlamaCppModelInstall}. */
  cancelMlxModelInstall(catalogId: string): Promise<{ aborted: boolean }> {
    return this.request('DELETE', `/api/mlx/models/${encodeURIComponent(catalogId)}/install`);
  }

  /**
   * Polled snapshot of MLX installs in flight. Same role as
   * {@link listLlamaCppActiveInstalls} on the Apple Silicon side.
   */
  listMlxActiveInstalls(): Promise<{ installs: LocalActiveInstall[] }> {
    return this.request('GET', '/api/mlx/active-installs');
  }

  /** Describe the resolved Python runtime powering MLX. */
  getMlxRuntime(): Promise<MlxRuntimeInfo> {
    return this.request('GET', '/api/mlx/runtime');
  }

  /** Delete and recreate the MLX venv on the next chat turn. */
  resetMlxRuntime(): Promise<{ ok: true }> {
    return this.request('POST', '/api/mlx/runtime/reset');
  }

  // ── Multi-engine pool (Settings → Local Models) ──

  /** Live pool snapshot for the engines budget bar. */
  getEngineStatus(): Promise<EngineStatusResponse> {
    return this.request('GET', '/api/engines/status');
  }

  /** Effective idle-model retention owned by the process that owns the engines. */
  getEngineRetention(): Promise<{ idleTimeoutMs: number }> {
    return this.request('GET', '/api/engines/retention');
  }

  /** Persist idle-model retention on the local daemon or adopted machine broker. */
  updateEngineRetention(idleTimeoutMs: number): Promise<{ idleTimeoutMs: number }> {
    return this.request('PUT', '/api/engines/retention', { idleTimeoutMs });
  }

  /** Persist the resident-model memory budget on the process that owns the engines. */
  updateEngineMemoryBudget(
    localEngineMemoryGb: number | null,
  ): Promise<{ localEngineMemoryGb: number | null }> {
    return this.request('PUT', '/api/engines/memory-budget', { localEngineMemoryGb });
  }

  /** Persist the discrete-GPU co-residency policy on the engine owner. */
  updateEngineRamSpillover(
    allowRamSpillover: boolean | null,
  ): Promise<{ allowRamSpillover: boolean | null }> {
    return this.request('PUT', '/api/engines/ram-spillover', { allowRamSpillover });
  }

  /** Immediately unload one retained local-model replica if it is still idle. */
  unloadIdleEngine(body: UnloadIdleEngineRequest): Promise<{ ok: true }> {
    return this.request('POST', '/api/engines/unload', body);
  }

  /** Effective context-sizing policy owned by the managed llama.cpp engine. */
  getLlamaCppContextSizing(): Promise<LlamaCppContextSizingResponse> {
    return this.request('GET', '/api/engines/llama-cpp/context-sizing');
  }

  /** Persist the managed llama.cpp context-sizing policy on the engine owner. */
  updateLlamaCppContextSizing(
    policy: LlamaCppContextSizing,
  ): Promise<LlamaCppContextSizingResponse> {
    return this.request('PUT', '/api/engines/llama-cpp/context-sizing', { policy });
  }

  /**
   * llama-server builds the engine owner switched off on this machine after
   * they crashed while starting. A 404 from an older daemon means none are
   * reported.
   */
  getLlamaCppQuarantine(): Promise<LlamaCppQuarantineResponse> {
    return this.request('GET', '/api/engines/llama-cpp/quarantine');
  }

  /**
   * Whether llama-server is getting this machine's hardware: a CUDA build the
   * driver cannot run, a GPU build that started without its GPU, the Linux
   * out-of-memory killer. An empty object is the healthy answer; a 404 from
   * an older daemon means none are reported.
   */
  getLlamaCppBackendHealth(): Promise<LlamaCppBackendHealthResponse> {
    return this.request('GET', '/api/engines/llama-cpp/backend-health');
  }

  /**
   * Turn a switched-off build back on. The next engine launch tries it, and
   * it is switched off again only after it fails to start that many times in
   * a row once more.
   */
  clearLlamaCppQuarantine(
    backend: LlamaCppQuarantineResponse['entries'][number]['backend'],
  ): Promise<LlamaCppQuarantineResponse> {
    return this.request(
      'DELETE',
      `/api/engines/llama-cpp/quarantine/${encodeURIComponent(backend)}`,
    );
  }

  /**
   * Per-model context overrides for one local engine, keyed by model id.
   * Owned by the process that owns the engines (proxied to the machine
   * broker in packaged installs). Also the UI's feature-detect: a 404 from
   * an older daemon/broker means the override surface is unavailable.
   */
  getModelContextOverrides(
    engine: 'llama-cpp' | 'mlx' | 'ds4',
  ): Promise<ModelContextOverridesResponse> {
    return this.request('GET', `/api/engines/${engine}/model-context`);
  }

  /** Set (tokens) or clear (null) one model's context override on the engine owner. */
  updateModelContextOverride(
    engine: 'llama-cpp' | 'mlx' | 'ds4',
    modelId: string,
    contextTokens: number | null,
  ): Promise<{ modelId: string; contextTokens: number | null }> {
    return this.request(
      'PUT',
      `/api/engines/${engine}/model-context/${encodeURIComponent(modelId)}`,
      { contextTokens },
    );
  }

  /** Source-pinned native release and executable availability in the daemon. */
  getNativeEngineStatus(): Promise<NativeEngineStatusResponse> {
    return this.request('GET', '/api/engines/binaries/status');
  }

  /**
   * Download, verify, extract, and activate one native executable. The
   * server-owned job survives an SSE listener disconnect; this call resolves
   * on the terminal `done` or `error` event.
   */
  async ensureNativeEngine(
    engine: NativeEngineName,
    onEvent: (event: NativeEngineResolveEvent) => void,
    variant?: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const query = variant ? `?variant=${encodeURIComponent(variant)}` : '';
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url: `${this.baseUrl}/api/engines/binaries/${encodeURIComponent(engine)}/ensure${query}`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.NativeEngineResolveEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: `Native engine install stream for "${engine}"`,
    });
  }

  /**
   * Apply a new clone-count target to a local provider. The capacity
   * broker is the final arbiter — values that exceed budget are
   * silently capped; the returned snapshot reflects what loaded.
   */
  reconcileEnginePool(body: ReconcileEnginePoolRequest): Promise<{
    ok: true;
    status: EngineStatusResponse;
  }> {
    return this.request('POST', '/api/engines/reconcile', body);
  }

  // ── Image generation (stable-diffusion.cpp sidecar or mock) ──

  generateImage(body: ImageGenerationRequest): Promise<ImageGenerationResponse> {
    return this.request('POST', '/api/image-gen/generate', body);
  }

  listInstalledImageModels(): Promise<ListInstalledImageModelsResponse> {
    return this.request('GET', '/api/image-gen/models');
  }

  /**
   * Whether this machine can run each catalog image model on the local
   * engine. Same contract as {@link getVideoModelFit}.
   */
  /**
   * Rewrite or review a draft before it is sent (the composer's sparkle
   * menu). Returns the rewritten text, or suggestions for `review`.
   */
  promptAssist(
    projectId: string,
    body: PromptAssistRequest,
    opts: { signal?: AbortSignal } = {},
  ): Promise<PromptAssistResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-assist`,
      body,
      undefined,
      opts.signal,
    );
  }

  getImageModelFit(opts: { quality?: ImageQuality } = {}): Promise<MediaModelFitResponse> {
    const query = opts.quality ? `?quality=${encodeURIComponent(opts.quality)}` : '';
    return this.request('GET', `/api/image-gen/models/fit${query}`);
  }

  /**
   * Combined engine-readiness probe + installed model count. Used by
   * Settings → Image generation to render an honest "Ready" pill (engine
   * is reachable AND ≥1 model installed) instead of declaring readiness
   * just because a model file exists on disk.
   */
  getImageEngineStatus(): Promise<ImageEngineStatusResponse> {
    return this.request('GET', '/api/image-gen/engine-status');
  }

  deleteImageModel(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/image-gen/models/${encodeURIComponent(id)}`);
  }

  /**
   * Start (or attach to) the pull of a catalog image-model, invoking
   * `onEvent` for each progress chunk. The actual download is owned by
   * a server-side registry that survives the HTTP request — aborting
   * `signal` only detaches this SSE listener; use
   * {@link cancelImagePull} to actually stop the download.
   */
  async pullImageModel(
    id: string,
    onEvent: (event: ImageModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.consumeImagePullSse(
      `${this.baseUrl}/api/image-gen/models/${encodeURIComponent(id)}/pull`,
      'POST',
      onEvent,
      signal,
    );
  }

  /**
   * Snapshot of every in-flight (or just-finished) image-model pull on
   * the service. The UI calls this on mount so a returning user sees
   * progress for a pull that started in a previous mount of the
   * Settings page.
   */
  listActiveImagePulls(): Promise<ListActiveImagePullsResponse> {
    return this.request('GET', '/api/image-gen/pulls');
  }

  /**
   * Subscribe to live events for an in-progress pull without starting
   * one. Pairs with {@link listActiveImagePulls}: list the active
   * pulls on mount, then subscribe to each. The server replays the
   * latest snapshot on subscribe so the bar renders immediately.
   * Throws (404) when no pull is active for `id`.
   */
  subscribeImagePull(
    id: string,
    onEvent: (event: ImageModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.consumeImagePullSse(
      `${this.baseUrl}/api/image-gen/pulls/${encodeURIComponent(id)}/events`,
      'GET',
      onEvent,
      signal,
    );
  }

  /**
   * Explicitly cancel an in-flight pull. Disconnect alone is NOT
   * sufficient — the registry keeps the download running so other
   * subscribers (or a returning client) still see progress. Returns
   * `aborted: false` when nothing was in flight for that id.
   */
  cancelImagePull(id: string): Promise<{ aborted: boolean }> {
    return this.request('DELETE', `/api/image-gen/pulls/${encodeURIComponent(id)}`);
  }

  /** Styles and fast modes installed beside the local image engine's models. */
  listInstalledImageLoras(): Promise<ListInstalledImageLorasResponse> {
    return this.request('GET', '/api/image-gen/loras');
  }

  /** Install a catalog style or fast mode. Same contract as {@link pullImageModel}. */
  async pullImageLora(
    id: string,
    onEvent: (event: ImageModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.consumeImagePullSse(
      `${this.baseUrl}/api/image-gen/loras/${encodeURIComponent(id)}/pull`,
      'POST',
      onEvent,
      signal,
    );
  }

  listActiveImageLoraPulls(): Promise<ListActiveImagePullsResponse> {
    return this.request('GET', '/api/image-gen/lora-pulls');
  }

  subscribeImageLoraPull(
    id: string,
    onEvent: (event: ImageModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.consumeImagePullSse(
      `${this.baseUrl}/api/image-gen/lora-pulls/${encodeURIComponent(id)}/events`,
      'GET',
      onEvent,
      signal,
    );
  }

  cancelImageLoraPull(id: string): Promise<{ aborted: boolean }> {
    return this.request('DELETE', `/api/image-gen/lora-pulls/${encodeURIComponent(id)}`);
  }

  deleteImageLora(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/image-gen/loras/${encodeURIComponent(id)}`);
  }

  private async consumeImagePullSse(
    url: string,
    method: 'GET' | 'POST',
    onEvent: (event: ImageModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url,
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.ImageModelPullEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: 'Image model pull stream',
    });
  }

  // ── Video generation (bundled diffusers / LTX sidecar or mock) ──

  /** `signal` cancels the render: the route stops it when the request goes away. */
  generateVideo(
    body: VideoGenerationRequest,
    opts: { signal?: AbortSignal } = {},
  ): Promise<VideoGenerationResponse> {
    return this.request('POST', '/api/video-gen/generate', body, undefined, opts.signal);
  }

  listInstalledVideoModels(): Promise<ListInstalledVideoModelsResponse> {
    return this.request('GET', '/api/video-gen/models');
  }

  /** Whether an installed video model can animate a picture. Open to sessions. */
  videoAnimates(): Promise<{ animates: boolean }> {
    return this.request('GET', '/api/video-gen/animates');
  }

  /**
   * Whether this machine can run each catalog video model, priced from its
   * weight files against the capacity the launch path admits. `wont-run`
   * entries are ones the pull route refuses. See docs/media-model-memory.md.
   */
  getVideoModelFit(): Promise<MediaModelFitResponse> {
    return this.request('GET', '/api/video-gen/models/fit');
  }

  /**
   * Combined engine-readiness probe + installed model count. The
   * response's `engine.accelerator` lets Settings → Video generation warn
   * when generation will fall back to the (very slow) CPU path.
   */
  getVideoEngineStatus(): Promise<VideoEngineStatusResponse> {
    return this.request('GET', '/api/video-gen/engine-status');
  }

  deleteVideoModel(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/video-gen/models/${encodeURIComponent(id)}`);
  }

  /**
   * Start (or attach to) the pull of a catalog video-model, invoking
   * `onEvent` for each progress chunk. The download is owned by a
   * server-side registry that survives the HTTP request — aborting
   * `signal` only detaches this SSE listener; use {@link cancelVideoPull}
   * to actually stop it.
   */
  async pullVideoModel(
    id: string,
    onEvent: (event: VideoModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.consumeVideoPullSse(
      `${this.baseUrl}/api/video-gen/models/${encodeURIComponent(id)}/pull`,
      'POST',
      onEvent,
      signal,
    );
  }

  listActiveVideoPulls(): Promise<ListActiveVideoPullsResponse> {
    return this.request('GET', '/api/video-gen/pulls');
  }

  subscribeVideoPull(
    id: string,
    onEvent: (event: VideoModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.consumeVideoPullSse(
      `${this.baseUrl}/api/video-gen/pulls/${encodeURIComponent(id)}/events`,
      'GET',
      onEvent,
      signal,
    );
  }

  cancelVideoPull(id: string): Promise<{ aborted: boolean }> {
    return this.request('DELETE', `/api/video-gen/pulls/${encodeURIComponent(id)}`);
  }

  private async consumeVideoPullSse(
    url: string,
    method: 'GET' | 'POST',
    onEvent: (event: VideoModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url,
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.VideoModelPullEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: 'Video model pull stream',
    });
  }

  // ── OpenRouter: sign-in, spending, and what the key may use ──

  /** `fresh` asks OpenRouter again instead of using an answer up to a minute old. */
  getOpenRouterStatus(opts?: { fresh?: boolean }): Promise<OpenRouterStatus> {
    return this.request('GET', `/api/openrouter${opts?.fresh ? '?fresh=1' : ''}`);
  }

  startOpenRouterSignIn(
    body: OpenRouterSignInStartRequest,
  ): Promise<OpenRouterSignInStartResponse> {
    return this.request('POST', '/api/openrouter/sign-in', body);
  }

  completeOpenRouterSignIn(body: OpenRouterSignInCompleteRequest): Promise<OpenRouterStatus> {
    return this.request('POST', '/api/openrouter/sign-in/complete', body);
  }

  /** Save a key made on OpenRouter's own page. The daemon checks it first. */
  saveOpenRouterKey(apiKey: string): Promise<OpenRouterStatus> {
    return this.request('POST', '/api/openrouter/key', { apiKey });
  }

  /** Forget the key here. It keeps working until it is removed on OpenRouter's page. */
  removeOpenRouterKey(): Promise<OpenRouterStatus> {
    return this.request('DELETE', '/api/openrouter/key');
  }

  /** "Start free" or "Use credits": picks a tested model for it. */
  startWithOpenRouter(
    start: OpenRouterStart,
  ): Promise<OpenRouterStatus & { madeDefault: boolean }> {
    return this.request('POST', '/api/openrouter/start', { start });
  }

  listOpenRouterAudioModels(): Promise<OpenRouterAudioModelsResponse> {
    return this.request('GET', '/api/openrouter/audio-models');
  }

  // ── Audio (whisper.cpp STT + Kokoro TTS) ──

  transcribeAudio(
    body: AudioTranscribeRequest & { signal?: AbortSignal },
  ): Promise<AudioTranscribeResponse> {
    const { signal, ...payload } = body;
    return this.request('POST', '/api/audio/transcribe', payload, undefined, signal);
  }

  synthesizeSpeech(
    body: AudioSynthesizeRequest & { signal?: AbortSignal },
  ): Promise<AudioSynthesizeResponse> {
    const { signal, ...payload } = body;
    return this.request('POST', '/api/audio/synthesize', payload, undefined, signal);
  }

  /** Synthesize speech while reporting sentence-level engine progress. */
  async synthesizeSpeechWithProgress(
    body: AudioSynthesizeRequest,
    callbacks: SpeechSynthesisStreamCallbacks,
    signal?: AbortSignal,
  ): Promise<AudioSynthesizeResponse> {
    let result: AudioSynthesizeResponse | undefined;
    let streamError: string | undefined;
    let streamErrorCode: string | undefined;
    let chunkWork = Promise.resolve();
    await consumeApiSseJson<AudioSynthesizeEvent>({
      url: `${this.baseUrl}/api/audio/synthesize-stream`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.AudioSynthesizeEventSchema),
      onEvent: (event) => {
        if (event.type === 'progress') callbacks.onProgress(event.progress);
        if (event.type === 'chunk' && callbacks.onChunk) {
          chunkWork = chunkWork.then(() => callbacks.onChunk?.(event.chunk));
        }
        if (event.type === 'done') result = event.result;
        if (event.type === 'error') {
          streamError = event.error;
          streamErrorCode = event.code;
        }
      },
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: 'Speech synthesis stream',
      keepaliveTimeoutMs: 10 * 60_000,
    });
    await chunkWork;
    // Same shape as the one-shot route's answer: a voice that is not
    // installed is a 409 carrying `text_to_speech_not_ready`.
    if (streamError) {
      throw streamErrorCode
        ? new GezelApiError(streamError, 409, { error: streamError, code: streamErrorCode })
        : new GezelApiError(streamError, 500);
    }
    if (!result) throw new GezelApiError('Speech synthesis ended without audio.', 500);
    return result;
  }

  /**
   * Combined STT + TTS engine readiness. Settings → Audio renders one
   * status pill per engine from this single round-trip.
   */
  getAudioEngineStatus(): Promise<AudioEngineStatusResponse> {
    return this.request('GET', '/api/audio/engine-status');
  }

  /** What's available to pull (split into stt/tts). */
  listAudioCatalog(): Promise<ListAudioCatalogResponse> {
    return this.request('GET', '/api/audio/catalog');
  }

  listInstalledSttModels(): Promise<ListInstalledAudioModelsResponse> {
    return this.request('GET', '/api/audio/stt/models');
  }

  listInstalledTtsModels(): Promise<ListInstalledAudioModelsResponse> {
    return this.request('GET', '/api/audio/tts/models');
  }

  deleteSttModel(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/audio/stt/models/${encodeURIComponent(id)}`);
  }

  deleteTtsModel(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/audio/tts/models/${encodeURIComponent(id)}`);
  }

  listAudioVoices(): Promise<ListAudioVoicesResponse> {
    return this.request('GET', '/api/audio/voices');
  }

  /**
   * Pull an audio model (STT or TTS), invoking `onEvent` for each
   * progress chunk. Same SSE shape as `pullImageModel`.
   */
  async pullAudioModel(
    kind: 'stt' | 'tts',
    id: string,
    onEvent: (event: AudioModelPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url: `${this.baseUrl}/api/audio/${kind}/models/${encodeURIComponent(id)}/pull`,
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.AudioModelPullEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: 'Audio model pull stream',
    });
  }

  /** Cancel an audio model download. Closing the stream alone only detaches from it. */
  cancelAudioModelPull(kind: 'stt' | 'tts', id: string): Promise<{ cancelled: boolean }> {
    return this.request('DELETE', `/api/audio/${kind}/models/${encodeURIComponent(id)}/pull`);
  }

  /** Cancel an image-recognition model download. Closing the stream alone only detaches. */
  cancelRecognitionModelPull(id: string): Promise<{ cancelled: boolean }> {
    return this.request('DELETE', `/api/recognition/models/${encodeURIComponent(id)}/pull`);
  }

  /** Image-recognition readiness. Never spawns the engine. */
  getRecognitionHealth(): Promise<RecognitionHealth> {
    return this.request('GET', '/api/recognition/health');
  }

  listRecognitionCatalog(): Promise<ListRecognitionCatalogResponse> {
    return this.request('GET', '/api/recognition/catalog');
  }

  listInstalledRecognitionModels(): Promise<ListInstalledRecognitionModelsResponse> {
    return this.request('GET', '/api/recognition/models');
  }

  deleteRecognitionModel(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/recognition/models/${encodeURIComponent(id)}`);
  }

  clearRecognitionCache(): Promise<{ ok: true }> {
    return this.request('POST', '/api/recognition/cache/clear');
  }

  /** Describe / OCR / extract from one image. */
  describeImage(
    body: RecognitionRequest,
    opts?: { projectId?: string },
  ): Promise<ImageRecognition> {
    const qs = opts?.projectId ? `?project=${encodeURIComponent(opts.projectId)}` : '';
    return this.request('POST', `/api/recognition/describe${qs}`, body);
  }

  /**
   * Deterministic image file metadata — no model runs. `includeLocation`
   * surfaces GPS coordinates, which every other path withholds.
   */
  readImageMetadata(
    body: RecognitionRequest & { includeLocation?: boolean },
    opts?: { projectId?: string },
  ): Promise<ImageStaticMeta> {
    const qs = opts?.projectId ? `?project=${encodeURIComponent(opts.projectId)}` : '';
    return this.request('POST', `/api/recognition/metadata${qs}`, body);
  }

  /** Pull a vision model. Same SSE shape as `pullAudioModel`. */
  async pullRecognitionModel(
    id: string,
    onEvent: (event: RecognitionPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url: `${this.baseUrl}/api/recognition/models/${encodeURIComponent(id)}/pull`,
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.RecognitionPullEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: 'Recognition model pull stream',
    });
  }

  /**
   * Pull an Ollama model, invoking `onEvent` for each progress chunk from
   * the server. Resolves when the stream closes. Pass an AbortSignal to
   * cancel the pull — the browser drops the HTTP connection but Ollama's
   * own pull continues server-side (it's robust to re-attachment via
   * re-issuing the pull).
   */
  async pullOllamaModel(
    name: string,
    onEvent: (event: OllamaPullEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url: `${this.baseUrl}/api/ollama/pull`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name }),
      signal,
      fetch: this.fetchImpl,
      schema: OllamaPullEventSchema,
      onEvent,
      isTerminal: (event) => event.type === 'done',
      label: 'Ollama pull stream',
    });
  }

  listGezels(): Promise<ListGezelsResponse> {
    return this.request('GET', '/api/gezels');
  }

  createGezel(body: CreateGezelRequest): Promise<GezelResponse> {
    return this.request('POST', '/api/gezels', body);
  }

  /**
   * Restore every template-derived gezel's about.md to its catalog
   * default, discarding local edits. Returns the ids reset vs. skipped
   * (bespoke / fixed-function / unresolved template).
   */
  resetGezelTemplates(): Promise<{ reset: string[]; skipped: string[] }> {
    return this.request('POST', '/api/gezels/reset-templates');
  }

  getGezel(id: string): Promise<GezelResponse> {
    return this.request('GET', `/api/gezels/${encodeURIComponent(id)}`);
  }

  deleteGezel(id: string): Promise<{ ok: true; id: string; name: string }> {
    return this.request('DELETE', `/api/gezels/${encodeURIComponent(id)}`);
  }

  renameGezel(id: string, body: RenameGezelRequest): Promise<GezelResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/rename`, body);
  }

  updateGezelSettings(id: string, body: UpdateGezelSettingsRequest): Promise<GezelResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/settings`, body);
  }

  updateGezelMarkdown(id: string, body: UpdateGezelMarkdownRequest): Promise<GezelResponse> {
    return this.request('PUT', `/api/gezels/${encodeURIComponent(id)}/md`, body);
  }

  /** Character sheet: growth state + active traits + drift detection. */
  getGezelGrowth(id: string): Promise<GezelGrowthResponse> {
    return this.request('GET', `/api/gezels/${encodeURIComponent(id)}/growth`);
  }

  /** User-initiated XP/proposal recompute (may call the Klerk; slow). */
  refreshGezelGrowth(id: string): Promise<GezelGrowthResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/growth/refresh`);
  }

  /** Resolve a pending level-up by accepting one proposal. */
  acceptGrowthProposal(id: string, proposalId: string): Promise<GezelGrowthResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/growth/accept`, {
      proposalId,
    });
  }

  /**
   * Decline one proposal (keeps the level-up pending), or — with no
   * proposalId — skip the whole level.
   */
  declineGrowthLevelUp(id: string, proposalId?: string): Promise<GezelGrowthResponse> {
    return this.request(
      'POST',
      `/api/gezels/${encodeURIComponent(id)}/growth/decline`,
      proposalId ? { proposalId } : {},
    );
  }

  /** Retire an adopted trait (removes it from frontmatter; audit kept). */
  retireGrowthTrait(id: string, traitId: string): Promise<GezelGrowthResponse> {
    return this.request(
      'DELETE',
      `/api/gezels/${encodeURIComponent(id)}/growth/traits/${encodeURIComponent(traitId)}`,
    );
  }

  updateGezelAbout(id: string, body: UpdateGezelAboutRequest): Promise<GezelResponse> {
    return this.request('PUT', `/api/gezels/${encodeURIComponent(id)}/about`, body);
  }

  /**
   * Replace the `defaults` map on a fixed-function gezel's frontmatter
   * (e.g. width/height/model on an `image-generator` gezel). Pass
   * `null` to clear all defaults. Throws when the gezel isn't
   * fixed-function.
   */
  updateGezelFixedFunctionDefaults(
    id: string,
    body: UpdateGezelFixedFunctionDefaultsRequest,
  ): Promise<GezelResponse> {
    return this.request(
      'PUT',
      `/api/gezels/${encodeURIComponent(id)}/fixed-function-defaults`,
      body,
    );
  }

  generateGezelAbout(id: string, body: GenerateGezelAboutRequest = {}): Promise<GezelResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/about/generate`, body);
  }

  generateGezelIcon(id: string, body: GenerateGezelIconRequest = {}): Promise<GezelResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/icon/generate`, body);
  }

  updateGezelIcon(id: string, body: UpdateGezelIconRequest): Promise<GezelResponse> {
    return this.request('PUT', `/api/gezels/${encodeURIComponent(id)}/icon`, body);
  }

  listGezelIconHistory(id: string): Promise<GezelIconHistoryResponse> {
    return this.request('GET', `/api/gezels/${encodeURIComponent(id)}/icons`);
  }

  revertGezelIcon(id: string, body: RevertGezelIconRequest): Promise<GezelResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/icon/revert`, body);
  }

  /** Read the gezel's persisted poppetje. Auto-generates on first read. */
  getGezelPoppetje(id: string): Promise<{ poppetje: Poppetje }> {
    return this.request('GET', `/api/gezels/${encodeURIComponent(id)}/poppetje`);
  }

  /** Replace the gezel's poppetje wholesale (used by future per-slot pickers). */
  setGezelPoppetje(id: string, body: UpdateGezelPoppetjeRequest): Promise<{ poppetje: Poppetje }> {
    return this.request('PUT', `/api/gezels/${encodeURIComponent(id)}/poppetje`, body);
  }

  /** Draw a fresh integer seed and return the new struct. */
  rerollGezelPoppetje(
    id: string,
    body: RerollGezelPoppetjeRequest = {},
  ): Promise<{ poppetje: Poppetje }> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(id)}/poppetje/reroll`, body);
  }

  messageGezel(toIdOrName: string, body: MessageGezelRequest): Promise<MessageGezelResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(toIdOrName)}/message`, body);
  }

  /**
   * Synchronous gezel-to-gezel consultation (sibling of `messageGezel`).
   * The HTTP request blocks server-side until the target replies, hits
   * a timeout, or fails for a structured reason — returning an
   * `outcome: 'reply' | 'error'` envelope with the relevant payload.
   * Used by the `ask_gezel` MCP tool from the gezel-mcp subprocess.
   */
  askGezel(body: RequestAskRequest): Promise<RequestAskResponse> {
    return this.request('POST', '/api/asks/request-and-wait', body);
  }

  /**
   * An outcome task's owner hands a piece of the task to a teammate and
   * waits for the answer. Used by the `consult_<role>` MCP tools in an
   * outcome task's session.
   */
  askTaskTeammate(
    projectId: string,
    num: number,
    body: TaskTeammateRequest,
  ): Promise<RequestAskResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/teammates`,
      body,
    );
  }

  /**
   * Resolve a role to a concrete gezel — reusing an existing one when
   * the roster has a fit, otherwise creating from a gilde template or
   * writing a bespoke about. Single-call replacement for the
   * list→check→create sequence.
   */
  ensureGezel(body: EnsureGezelRequest): Promise<EnsureGezelResponse> {
    return this.request('POST', '/api/gezels/ensure', body);
  }

  /**
   * @deprecated Blocking rewrite path. New callers use
   * {@link transformTextStream}, which adds insert mode and live
   * thinking/output deltas. Kept for published-client compatibility.
   */
  rewriteText(body: RewriteTextRequest): Promise<RewriteTextResponse> {
    return this.request('POST', '/api/ai/rewrite', body);
  }

  /**
   * Streaming transform behind the editor's transformation dialog.
   * SSE events surface queue status, Klerk thinking metacommentary,
   * and a live output preview; the terminal `done` event's `text` is
   * the authoritative result. Resolves after `done` or `error`.
   */
  async transformTextStream(
    body: TransformTextRequest,
    onEvent: (event: TransformStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      url: `${this.baseUrl}/api/ai/transform`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
      fetch: this.fetchImpl,
      schema: TransformStreamEventSchema,
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: 'Transform stream',
    });
  }

  // ── Chat sessions (preferred) ──

  listChatSessions(filter?: {
    gezelId?: string;
    projectId?: string;
    /** Only threads about these app items (`ChatSession.subject.key`). */
    subjectKeys?: readonly string[];
    /** Only the threads editing this craftbook (`ChatSession.craftbookRef`). */
    craftbookRef?: string;
  }): Promise<ListChatSessionsResponse> {
    const params = new URLSearchParams();
    if (filter?.gezelId) params.set('gezel', filter.gezelId);
    if (filter?.projectId) params.set('project', filter.projectId);
    for (const key of filter?.subjectKeys ?? []) params.append('subject', key);
    if (filter?.craftbookRef) params.set('craftbook', filter.craftbookRef);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/sessions${qs}`);
  }

  createChatSession(body: CreateChatSessionRequest): Promise<ChatSession> {
    return this.request('POST', '/api/sessions', body);
  }

  /** Preview the same per-turn route the daemon will inject on Send. */
  previewTurnIntent(body: TurnIntentPreviewRequest): Promise<TurnIntentPlan> {
    return this.request('POST', '/api/sessions/turn-intent-preview', body);
  }

  getChatSession(sessionId: string): Promise<ChatSession> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}`);
  }

  /**
   * A session's turns as an ATIF trajectory (Harbor's `trajectory.json`),
   * for a session opened with `recordTrajectory: true`. `settle` waits for a
   * turn in flight to end so the trajectory is complete.
   */
  getChatSessionTrajectory(
    sessionId: string,
    opts?: { settle?: boolean },
  ): Promise<AtifTrajectory> {
    const qs = opts?.settle ? '?settle=1' : '';
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/trajectory${qs}`);
  }

  /**
   * Snapshot of the freshly-computed system prompt + the metadata that
   * drove how it was built + the recent message thread. Used by the
   * UI's debug-mode "copy debug bundle" button. `atTimestamp` (the
   * `at` ISO string from `ChatMessage`), when supplied, slices the
   * message window so the bundle reflects the state at the time of a
   * specific assistant turn.
   */
  getChatSessionDebug(
    sessionId: string,
    opts?: { atTimestamp?: string; limit?: number },
  ): Promise<SessionDebugSnapshot> {
    const params = new URLSearchParams();
    if (opts?.atTimestamp) params.set('at', opts.atTimestamp);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/debug${qs}`);
  }

  sendToChatSession(
    sessionId: string,
    body: string | SendToSessionRequest,
  ): Promise<{ accepted: true; sessionId: string }> {
    const payload = typeof body === 'string' ? { message: body } : body;
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/send`, payload);
  }

  /** The composer's attached task: create it from this message with no model turn. */
  launchTaskFromChatSession(
    sessionId: string,
    body: LaunchTaskFromSessionRequest,
  ): Promise<LaunchTaskFromSessionResponse> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/launch-task`, body);
  }

  /** Introduce gezels this session's turn just hired, in the thread the person reads. */
  introduceCrew(sessionId: string, body: IntroduceCrewRequest): Promise<IntroduceCrewResponse> {
    return this.request(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/crew-introduction`,
      body,
    );
  }

  /**
   * List the MCP tools available in a session's context — the same merged
   * toolset the model sees for this gezel. Backs the TUI "CLI mode" tool
   * picker.
   */
  listSessionTools(sessionId: string): Promise<ListSessionToolsResponse> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/tools`);
  }

  /**
   * List the project-wide MCP tools the terminal can run — the full,
   * NOT role-filtered surface. Powers the terminal's tool autocomplete.
   */
  listProjectTools(projectId: string): Promise<ListSessionToolsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/tools`);
  }

  /** Workspace file/dir paths matching a prefix — backs terminal path autocomplete. */
  searchProjectFiles(projectId: string, prefix: string): Promise<{ paths: string[] }> {
    const qs = prefix ? `?prefix=${encodeURIComponent(prefix)}` : '';
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/index/files${qs}`);
  }

  /**
   * Invoke one MCP tool by name in a session's context, outside the model
   * loop, and return its (wrapper-processed) result. Backs TUI "CLI mode"
   * `@tool <name> {…}`.
   */
  invokeSessionTool(
    sessionId: string,
    name: string,
    args?: Record<string, unknown>,
  ): Promise<InvokeSessionToolResponse> {
    return this.request(
      'POST',
      `/api/sessions/${encodeURIComponent(sessionId)}/tools/${encodeURIComponent(name)}/invoke`,
      { args: args ?? {} },
    );
  }

  /**
   * Post a structured `@user_question`. The MCP tool calls this; UIs
   * can call it directly for testing / debugging. The originating
   * session, gezel, and project must already exist.
   */
  askUserQuestion(body: AskQuestionRequest): Promise<AskQuestionResponse> {
    return this.request('POST', '/api/questions', body);
  }

  /** Every project's reminder (set by its scripts), for a notifier to schedule. */
  listReminders(signal?: AbortSignal): Promise<ListRemindersResponse> {
    return this.request('GET', '/api/reminders', undefined, undefined, signal);
  }

  /**
   * List questions. Without `projectId`, returns *only* pending
   * questions across every project (the Home pane's data). With a
   * `projectId`, returns every question for that project; pass
   * `pending: true` to filter to unanswered.
   */
  listQuestions(
    opts?: {
      projectId?: string;
      pending?: boolean;
      /**
       * Only questions attached to these tasks. A daemon that predates the
       * filter ignores it and returns every match, so callers still filter.
       */
      taskRefs?: readonly string[];
    },
    signal?: AbortSignal,
  ): Promise<ListQuestionsResponse> {
    const params = new URLSearchParams();
    if (opts?.projectId) params.set('project', opts.projectId);
    if (opts?.pending) params.set('pending', 'true');
    for (const ref of opts?.taskRefs ?? []) params.append('taskRef', ref);
    const qs = params.toString();
    return this.request('GET', `/api/questions${qs ? `?${qs}` : ''}`, undefined, undefined, signal);
  }

  /**
   * Submit the user's answer to a structured question. The service
   * injects the formatted answer text back into the originating
   * session and kicks off the gezel's next turn — fire-and-forget,
   * so this resolves with the updated `Question` record well before
   * the gezel's reply lands.
   */
  answerQuestion(id: string, body: AnswerQuestionRequest): Promise<Question> {
    return this.request('POST', `/api/questions/${encodeURIComponent(id)}/answer`, body);
  }

  /**
   * Ranked list of projects where this gezel has presence. Drives the
   * project picker in the Gezel screen's Chat tab; the same heuristic
   * decides where a Meester-chat `@mention` re-anchors to, so the
   * dropdown's first entry matches the fan-out target.
   */
  listProjectsForGezel(gezelId: string): Promise<ListProjectsForGezelResponse> {
    return this.request('GET', `/api/gezels/${encodeURIComponent(gezelId)}/projects`);
  }

  /**
   * Roster for the chat composer's `@`-mention popover. Passing a
   * `projectId` weights the voorman + task assignees to the top of the
   * list; omit for the Meester chat (full roster, ungrouped).
   */
  listMentionCandidates(opts: {
    projectId?: string;
    query?: string;
  }): Promise<ListMentionCandidatesResponse> {
    const params = new URLSearchParams();
    if (opts.projectId) params.set('project', opts.projectId);
    if (opts.query) params.set('query', opts.query);
    const qs = params.toString();
    return this.request('GET', `/api/gezels/mention-candidates${qs ? `?${qs}` : ''}`);
  }

  archiveChatSession(sessionId: string): Promise<ChatSession> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/archive`);
  }

  deleteChatSession(sessionId: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/sessions/${encodeURIComponent(sessionId)}`);
  }

  /**
   * Summarize this thread's older messages on demand — the same collapse the
   * runtime performs automatically under context pressure, reached from the
   * context meter. Rejects with 409 while a turn is running, and when the
   * thread is too short to have anything worth summarizing.
   */
  compactChatSession(sessionId: string): Promise<{
    compacted: true;
    removedCount: number;
    compactionCount: number;
    transcriptTokens: number;
  }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/compact`);
  }

  /**
   * Snapshot of any turn currently running on this session. Returns
   * `{ inflight: null }` when idle. Used by the composer to render a
   * "still waiting on X (Ys)" banner + cancel button when a previous
   * turn got wedged.
   */
  getChatSessionInflight(sessionId: string): Promise<{
    inflight: { userText: string; startedAt: number; elapsedMs: number } | null;
  }> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/inflight`);
  }

  /**
   * Snapshot of every turn currently mid-flight across a scope. Timeline
   * views query this on mount so the assistant's thinking-dots bubble
   * re-renders if the user tabbed away during a slow turn and came back
   * — otherwise the bubble is invisible until the next token arrives.
   */
  listInflightTurns(opts: { projectId?: string; gezelId?: string } = {}): Promise<{
    inflight: Array<{
      sessionId: string;
      gezelId: string;
      projectId: string;
      taskRef?: string;
      providerName: ProviderName;
      model?: string;
      userText: string;
      startedAt: number;
      elapsedMs: number;
      lastProgressAgoMs?: number;
      enginePhase?: string;
      engineHold?: 'behind' | 'yielding';
    }>;
  }> {
    const qs = new URLSearchParams();
    if (opts.projectId) qs.set('project', opts.projectId);
    if (opts.gezelId) qs.set('gezel', opts.gezelId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request('GET', `/api/sessions/inflight${suffix}`);
  }

  /**
   * Live per-session progress counters (streamed chars, tool calls, file
   * mutations, activity timestamps). In-memory on the daemon — resets on
   * restart. The eval harness reads this instead of scraping daemon logs;
   * stall diagnostics and the UI share the same surface.
   */
  listSessionTelemetry(
    opts: { projectId?: string; gezelId?: string } = {},
  ): Promise<SessionTelemetryListResponse> {
    const qs = new URLSearchParams();
    if (opts.projectId) qs.set('project', opts.projectId);
    if (opts.gezelId) qs.set('gezel', opts.gezelId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request('GET', `/api/sessions/telemetry${suffix}`);
  }

  /** Telemetry for one session; `{ telemetry: null }` when untracked. */
  getSessionTelemetry(sessionId: string): Promise<{ telemetry: SessionTelemetry | null }> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/telemetry`);
  }

  /**
   * End the running turn. Safe to call when nothing's running. Pass
   * `stopTask` for the person's explicit Stop: a task step the session is
   * working is then paused, so nothing restarts it until they resume.
   */
  cancelChatSessionTurn(
    sessionId: string,
    opts?: CancelSessionTurnRequest,
  ): Promise<{ cancelled: boolean; taskPaused?: boolean }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/cancel`, opts);
  }

  /**
   * Stop every in-progress chat, discard queued chat messages, release
   * resident providers/local engines, and persist install-wide Reactive
   * engagement mode. This is a product-daemon action, not an engine-broker
   * action: the broker never owns chats or user config.
   */
  emergencyStopChats(): Promise<{
    ok: boolean;
    engagementMode: 'reactive';
    persisted: boolean;
    cancelledTurns: number;
    clearedQueuedMessages: number;
    clearedDeferredActions: number;
    error?: string;
  }> {
    return this.request('POST', '/api/sessions/emergency-stop');
  }

  /**
   * Clear the poisoned state on every session in a project (the failed-turn
   * banner's Acknowledge action). One engine crash poisons several sessions,
   * so a project-wide reset is what gets the project working again. Returns
   * the number of sessions cleared.
   */
  clearProjectErrors(projectId: string, signal?: AbortSignal): Promise<{ cleared: number }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/clear-errors`,
      undefined,
      undefined,
      signal,
    );
  }

  /**
   * Re-run the input behind a session's most recent failed turn. The service
   * appends a hidden retry seed, so the provider receives the original input
   * again without duplicating the person's message in the visible transcript.
   * The live result arrives over the ordinary chat event stream.
   */
  retryChatSessionTurn(sessionId: string): Promise<{ accepted: true; sessionId: string }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/retry`);
  }

  /**
   * Whether a session's model would start with the memory free now, and a
   * model already on this computer that would. Read after a capacity denial.
   */
  getSessionModelFit(sessionId: string): Promise<SessionModelFit> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/model-fit`);
  }

  /**
   * Projects with a "poisoned" session — a non-archived session whose last
   * turn aborted and is awaiting a user turn to clear it. One entry per
   * affected project (the most-recent poisoned session). Drives the sidebar
   * "last turn failed" indicator.
   */
  listPoisonedProjects(): Promise<{
    poisoned: Array<{ projectId: string; sessionId: string; gezelId: string; error: string }>;
  }> {
    return this.request('GET', '/api/projects/poisoned');
  }

  /**
   * Discard a specific queued message without running it. Used by
   * the ghost-bubble "Discard" action in the timeline.
   */
  cancelQueuedMessage(sessionId: string, queueId: string): Promise<{ cancelled: boolean }> {
    return this.request(
      'DELETE',
      `/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}`,
    );
  }

  /**
   * Full-text snapshot of one session's pending queue. The
   * `queue_enqueued` event only carries a truncated preview; the
   * ghost-bubble edit affordance loads the complete text from here.
   */
  listSessionQueue(sessionId: string): Promise<ListSessionQueueResponse> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/queue`);
  }

  /**
   * Edit a queued message in place (FIFO position preserved). Rejects
   * with a 404-shaped error when the entry already started or was
   * discarded — callers treat that as "the moment passed".
   */
  updateQueuedMessage(
    sessionId: string,
    queueId: string,
    body: { message: string },
  ): Promise<UpdateQueuedMessageResponse> {
    return this.request(
      'PATCH',
      `/api/sessions/${encodeURIComponent(sessionId)}/queue/${encodeURIComponent(queueId)}`,
      body,
    );
  }

  /**
   * Cancel the in-flight turn (partial reply salvaged, exactly like
   * `cancelChatSessionTurn`) and send `message` immediately, ahead of
   * any queued entries. The composer's "Interrupt" action. 202 shape —
   * the reply streams over the session's SSE feed.
   */
  interruptChatSession(
    sessionId: string,
    body: { message: string; draftId?: string },
  ): Promise<{ accepted: true; sessionId: string }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/interrupt`, body);
  }

  // ── Memory (per-gezel, per-project and the person's own daily files) ──

  saveMemory(body: {
    scope: MemoryScope;
    id: string;
    text: string;
    kind?: MemoryKind;
    source?: { project?: string; gezel?: string };
  }): Promise<{ ok: true; status: 'saved' | 'duplicate' }> {
    return this.request('POST', '/api/memory/save', body);
  }

  listMemoryDays(scope: MemoryScope, id: string): Promise<{ days: string[] }> {
    return this.request('GET', `/api/memory/days?scope=${scope}&id=${encodeURIComponent(id)}`);
  }

  readMemoryDay(scope: MemoryScope, id: string, day: string): Promise<{ content: string }> {
    return this.request(
      'GET',
      `/api/memory/day?scope=${scope}&id=${encodeURIComponent(id)}&day=${encodeURIComponent(day)}`,
    );
  }

  updateMemoryDay(
    scope: MemoryScope,
    id: string,
    day: string,
    content: string,
  ): Promise<{ ok: true; indexed: boolean }> {
    return this.request(
      'PATCH',
      `/api/memory/day?scope=${scope}&id=${encodeURIComponent(id)}&day=${encodeURIComponent(day)}`,
      { content },
    );
  }

  readMemorySummary(scope: MemoryScope, id: string): Promise<{ content: string }> {
    return this.request('GET', `/api/memory/summary?scope=${scope}&id=${encodeURIComponent(id)}`);
  }

  readMemoryLessons(gezelId: string): Promise<{ content: string }> {
    return this.request('GET', `/api/memory/lessons?gezelId=${encodeURIComponent(gezelId)}`);
  }

  /**
   * Read a session's unextracted messages into memory now, as the automatic
   * pass after a turn would, and move its cursor. `failed` leaves the cursor
   * where it was.
   */
  extractSessionMemories(sessionId: string): Promise<MemoryExtractionResult> {
    return this.request('POST', '/api/memory/extract', { sessionId });
  }

  /**
   * What an extraction of this transcript would remember: the same prompt,
   * model and parser, with nothing saved.
   */
  previewMemoryExtraction(body: {
    gezelId: string;
    projectId: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    /** Whether lines about the person may route to their own memory. */
    personMemory?: boolean;
  }): Promise<MemoryExtractionResult> {
    return this.request('POST', '/api/memory/extract', { ...body, dryRun: true });
  }

  /** How far memory has read a gezel's conversations, and how far its lessons are distilled. */
  getMemoryStatus(gezelId: string): Promise<MemoryStatus> {
    return this.request('GET', `/api/memory/status?gezelId=${encodeURIComponent(gezelId)}`);
  }

  /**
   * Distill a gezel's lessons from its recent notes now instead of on the
   * daily sweep. With `dryRun` and `notes`, returns the document those notes
   * distill to and writes nothing.
   */
  distillMemoryLessons(body: {
    gezelId: string;
    dryRun?: boolean;
    notes?: string;
    current?: string;
  }): Promise<MemoryLessonsDistillResult> {
    return this.request('POST', '/api/memory/lessons/distill', body);
  }

  /** Replace a gezel's lessons. Lessons distillation keeps building on this text. */
  writeMemoryLessons(gezelId: string, content: string): Promise<{ ok: true }> {
    return this.request('PUT', `/api/memory/lessons?gezelId=${encodeURIComponent(gezelId)}`, {
      content,
    });
  }

  // ── App tools (tools a connected app runs itself) ──

  /**
   * Open a tool relay for this app. The relay is live only while its event
   * stream is connected, so open the stream promptly after this call.
   */
  openAppToolRelay(body: OpenAppToolRelayRequest = {}): Promise<OpenAppToolRelayResponse> {
    return this.request('POST', '/api/app-tools/relays', body);
  }

  /** Relays this app owns (every relay, for a first-party caller). */
  listAppToolRelays(): Promise<ListAppToolRelaysResponse> {
    return this.request('GET', '/api/app-tools/relays');
  }

  /** Replace this relay's tools for one project. */
  registerAppTools(
    relayId: string,
    body: RegisterAppToolsRequest,
  ): Promise<RegisterAppToolsResponse> {
    return this.request('PUT', `/api/app-tools/relays/${encodeURIComponent(relayId)}/tools`, body);
  }

  /** Withdraw this relay's tools for one project, or for every project. */
  unregisterAppTools(relayId: string, projectId?: string): Promise<{ ok: true }> {
    const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return this.request(
      'DELETE',
      `/api/app-tools/relays/${encodeURIComponent(relayId)}/tools${query}`,
    );
  }

  /** Answer one tool call the relay stream delivered. */
  postAppToolResult(
    relayId: string,
    callId: string,
    body: AppToolCallResultRequest,
  ): Promise<{ ok: true }> {
    return this.request(
      'POST',
      `/api/app-tools/relays/${encodeURIComponent(relayId)}/calls/${encodeURIComponent(callId)}/result`,
      body,
    );
  }

  /** Close the relay and withdraw everything it registered. */
  closeAppToolRelay(relayId: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/app-tools/relays/${encodeURIComponent(relayId)}`);
  }

  appToolRelayEventsUrl(relayId: string): string {
    return `${this.baseUrl}/api/app-tools/relays/${encodeURIComponent(relayId)}/events`;
  }

  sessionEventsUrl(sessionId: string): string {
    return `${this.baseUrl}/events/chat?session=${encodeURIComponent(sessionId)}`;
  }

  /**
   * One session's chat events over this client's own transport and token,
   * ending after the turn's `done` event. Safe to open after sending: the
   * service replays the turn so far to a late subscriber.
   */
  streamSessionEvents(
    sessionId: string,
    opts: { signal?: AbortSignal } = {},
  ): AsyncGenerator<ChatEvent> {
    return streamChatEvents({
      url: this.sessionEventsUrl(sessionId),
      headers: this.authHeader(),
      fetch: this.fetchImpl,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
  }

  // ── Timeline (interleaved cross-session view) ──

  listProjectTimeline(
    projectId: string,
    opts?: {
      limit?: number;
      before?: string;
      gezelId?: string;
      taskRef?: string;
      /** Only threads about these app items (`ChatSession.subject.key`). */
      subjectKeys?: readonly string[];
      /** Only the threads editing this craftbook (`ChatSession.craftbookRef`). */
      craftbookRef?: string;
    },
  ): Promise<ListTimelineResponse> {
    const params = new URLSearchParams();
    if (opts?.limit != null) params.set('limit', String(opts.limit));
    if (opts?.before) params.set('before', opts.before);
    if (opts?.gezelId) params.set('gezel', opts.gezelId);
    if (opts?.taskRef) params.set('task', opts.taskRef);
    for (const key of opts?.subjectKeys ?? []) params.append('subject', key);
    if (opts?.craftbookRef) params.set('craftbook', opts.craftbookRef);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/timeline${qs}`);
  }

  listGezelTimeline(
    gezelId: string,
    opts?: { limit?: number; before?: string; projectId?: string },
  ): Promise<ListTimelineResponse> {
    const params = new URLSearchParams();
    if (opts?.limit != null) params.set('limit', String(opts.limit));
    if (opts?.before) params.set('before', opts.before);
    if (opts?.projectId) params.set('project', opts.projectId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/gezels/${encodeURIComponent(gezelId)}/timeline${qs}`);
  }

  listGlobalTimeline(opts?: {
    limit?: number;
    before?: string;
  }): Promise<ListTimelineResponse> {
    const params = new URLSearchParams();
    if (opts?.limit != null) params.set('limit', String(opts.limit));
    if (opts?.before) params.set('before', opts.before);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/timeline${qs}`);
  }

  projectEventsUrl(projectId: string): string {
    return `${this.baseUrl}/events/chat/project?project=${encodeURIComponent(projectId)}`;
  }

  gezelEventsUrl(gezelId: string): string {
    return `${this.baseUrl}/events/chat/gezel?gezel=${encodeURIComponent(gezelId)}`;
  }

  allEventsUrl(): string {
    return `${this.baseUrl}/events/chat/all`;
  }

  // ── Terminal threads (per-project, in-chat terminal) ──

  listTerminalThreads(projectId: string): Promise<ListTerminalThreadsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/terminals`);
  }

  getTerminalThread(projectId: string, threadId: string): Promise<TerminalThread> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/terminals/${encodeURIComponent(threadId)}`,
    );
  }

  runTerminalCommand(
    projectId: string,
    body: RunTerminalCommandRequest,
  ): Promise<RunTerminalCommandResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/terminals/run`,
      body,
    );
  }

  deleteTerminalThread(projectId: string, threadId: string): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/terminals/${encodeURIComponent(threadId)}`,
    );
  }

  /**
   * Send Ctrl+C to the foreground command of an in-flight run.
   * Returns void on success (204); the server idempotently returns
   * 404 if the run already completed — callers can treat that as
   * "nothing to cancel" and continue without surfacing an error.
   */
  async cancelTerminalRun(projectId: string, runId: string): Promise<void> {
    try {
      await this.request(
        'POST',
        `/api/projects/${encodeURIComponent(projectId)}/terminals/runs/${encodeURIComponent(runId)}/cancel`,
      );
    } catch (err) {
      // Swallow 404 (run already complete) — anything else surfaces.
      if (err instanceof Error && /\b404\b/.test(err.message)) return;
      throw err;
    }
  }

  /**
   * Feed text into the in-flight run's stdin (interactive
   * prompts: sudo passwords, Y/N answers, npm-init responses).
   * Server appends the platform-appropriate line terminator.
   * 404 surfaces as a rejected promise — unlike cancel, the
   * caller usually wants to know that the run has ended so they
   * can clear the input UI.
   */
  sendTerminalInput(projectId: string, runId: string, text: string): Promise<void> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/terminals/runs/${encodeURIComponent(runId)}/input`,
      { text },
    );
  }

  /** SSE URL for terminal events scoped to a project. */
  terminalEventsUrl(projectId: string): string {
    return `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/terminals/events`;
  }

  /**
   * Endpoint for the in-app Copilot login SSE stream. Paired with
   * `streamCopilotLogin` from `./sse` — POSTs to start the login
   * subprocess and streams its stdout/stderr back.
   */
  copilotLoginUrl(): string {
    return `${this.baseUrl}/api/system/copilot-login`;
  }

  // ── Legacy per-(gezel, project) chat helpers — resolve to most-recent session ──

  chatHistory(gezelId: string, projectId = 'default'): Promise<ChatHistoryResponse> {
    return this.request(
      'GET',
      `/api/gezels/${encodeURIComponent(gezelId)}/chat?project=${encodeURIComponent(projectId)}`,
    );
  }

  sendChatMessage(
    gezelId: string,
    body: SendChatRequest & { projectId?: string },
  ): Promise<SendChatResponse> {
    return this.request('POST', `/api/gezels/${encodeURIComponent(gezelId)}/chat/send`, body);
  }

  resetChat(gezelId: string, projectId = 'default'): Promise<{ ok: true }> {
    return this.request(
      'POST',
      `/api/gezels/${encodeURIComponent(gezelId)}/chat/reset?project=${encodeURIComponent(projectId)}`,
    );
  }

  chatEventsUrl(gezelId: string, projectId = 'default'): string {
    return `${this.baseUrl}/events/chat?gezel=${encodeURIComponent(gezelId)}&project=${encodeURIComponent(projectId)}`;
  }

  listProjects(opts?: { rollup?: boolean }): Promise<ListProjectsResponse> {
    return this.request('GET', `/api/projects${opts?.rollup ? '?rollup=1' : ''}`);
  }

  // ---- Remote model execution (paired servers, this device as CLIENT) ----

  /** `check` re-tests reachability first (throttled per server) instead of reporting the last result. */
  listRemotes(opts?: { check?: boolean }): Promise<{ remotes: PairedRemoteInfo[] }> {
    return this.request('GET', `/api/remotes${opts?.check ? '?check=1' : ''}`);
  }

  pairRemote(body: {
    baseUrl: string;
    displayName?: string;
    expectedIdentityFingerprint: string;
    acceptIdentityChange?: boolean;
    approvalTimeoutSec?: number;
  }): Promise<{ remote: PairedRemoteInfo }> {
    return this.request('POST', '/api/remotes/pair', body);
  }

  inspectRemote(body: { baseUrl: string }): Promise<{
    deviceId: string;
    fingerprint: string;
    existingFingerprint?: string;
    identityChanged: boolean;
    /** `code` → pair with {@link pairRemoteWithCode}; only `approval` → {@link pairRemote}. */
    pairingMethods: string[];
  }> {
    return this.request('POST', '/api/remotes/inspect', body);
  }

  /**
   * Pair with the connect code the server shows (Settings → Remote servers →
   * Add a device). Refusals carry a sentence in `details.message`:
   * `pairing_code_rejected`, `pairing_closed`, `pairing_attempts_exhausted`,
   * `pairing_code_unsupported`.
   */
  pairRemoteWithCode(body: {
    baseUrl: string;
    code: string;
    displayName?: string;
  }): Promise<{ remote: PairedRemoteInfo }> {
    return this.request('POST', '/api/remotes/pair-with-code', body);
  }

  // ---- This daemon's connect code (it owns the LAN listener) ----

  getPairingCode(): Promise<PairingCodeState> {
    return this.request('GET', '/api/remote-serving/pairing-code');
  }

  openPairingCode(): Promise<PairingCodeState> {
    return this.request('POST', '/api/remote-serving/pairing-code');
  }

  closePairingCode(): Promise<PairingCodeState> {
    return this.request('DELETE', '/api/remote-serving/pairing-code');
  }

  unpairRemote(remoteId: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/remotes/${encodeURIComponent(remoteId)}`);
  }

  /** Gezel servers announcing themselves on the local network (mDNS). */
  discoverRemotes(): Promise<DiscoverRemotesResponse> {
    return this.request('GET', '/api/remotes/discover');
  }

  /** Every paired server's models and whether it is reachable, in one call. */
  listRemoteServerModels(): Promise<RemoteServerModelsResponse> {
    return this.request('GET', '/api/remotes/models');
  }

  /** The IPv4 addresses other devices can reach this one at, best first. */
  listLanAddresses(): Promise<{ addresses: LanAddressInfo[] }> {
    return this.request('GET', '/api/remotes/lan-addresses');
  }

  // ---- Machine-broker LAN serving (this device as SERVER, broker-owned) ----
  // Proxied by the user daemon to the machine engine's
  // /v1/remote/manage/serving surface; 503 `machine_engine_unavailable`
  // when no broker has been adopted (the UI then falls back to the user
  // daemon's own remoteServing config).

  getMachineServing(): Promise<MachineServingState> {
    return this.request('GET', '/api/machine-serving');
  }

  updateMachineServing(config: MachineServingConfig): Promise<MachineServingState> {
    return this.request('PUT', '/api/machine-serving', config);
  }

  listMachineServingGrants(): Promise<{ grants: MachineServingGrant[] }> {
    return this.request('GET', '/api/machine-serving/grants');
  }

  approveMachineServingGrant(id: string): Promise<{ ok: true; status: string }> {
    return this.request('POST', `/api/machine-serving/grants/${encodeURIComponent(id)}/approve`);
  }

  denyMachineServingGrant(id: string): Promise<{ ok: true; status: string }> {
    return this.request('POST', `/api/machine-serving/grants/${encodeURIComponent(id)}/deny`);
  }

  listMachineServingDevices(): Promise<{ devices: MachineServingDevice[] }> {
    return this.request('GET', '/api/machine-serving/devices');
  }

  revokeMachineServingDevice(appId: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/machine-serving/devices/${encodeURIComponent(appId)}`);
  }

  getMachineServingPairingCode(): Promise<PairingCodeState> {
    return this.request('GET', '/api/machine-serving/pairing-code');
  }

  openMachineServingPairingCode(): Promise<PairingCodeState> {
    return this.request('POST', '/api/machine-serving/pairing-code');
  }

  closeMachineServingPairingCode(): Promise<PairingCodeState> {
    return this.request('DELETE', '/api/machine-serving/pairing-code');
  }

  listRemoteModels(remoteId: string): Promise<{
    remoteId: string;
    /** Absent from daemons that predate reachability tracking. */
    status?: RemoteServerStatus;
    models: RemoteServerModel[];
  }> {
    return this.request('GET', `/api/remotes/${encodeURIComponent(remoteId)}/models`);
  }

  createProject(body: CreateProjectRequest): Promise<ProjectResponse> {
    return this.request('POST', '/api/projects', body);
  }

  /**
   * Create and fully materialize a catalog-backed project as one server-owned
   * operation. The project is not observable until type application commits.
   */
  createTypedProject(body: CreateTypedProjectRequest): Promise<CreateTypedProjectResponse> {
    return this.request('POST', '/api/projects/typed', body);
  }

  getProject(id: string): Promise<ProjectResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}`);
  }

  /**
   * Resolve a document (or folder) path to a project: the project that owns
   * the folder, a new read-only folder project, or the Default project.
   * Omit `path` for an unsaved document. See `project-inference/` in core.
   */
  inferProjectForPath(body: InferProjectForPathRequest): Promise<InferProjectForPathResponse> {
    return this.request('POST', '/api/projects/infer-for-path', body);
  }

  /** The user's Documents / Pictures / cloud folders, with any project that owns each. */
  /**
   * The person's Documents, Pictures and cloud folders. `census` adds what each
   * holds (a bounded walk: seconds on a big Pictures folder) and the git
   * checkouts under the usual code folders.
   */
  listWellKnownFolders(opts: { census?: boolean } = {}): Promise<WellKnownFoldersResponse> {
    return this.request('GET', `/api/projects/well-known-folders${opts.census ? '?census=1' : ''}`);
  }

  setProjectWorkingDir(id: string, workingDir?: string): Promise<ProjectResponse> {
    return this.request('PUT', `/api/projects/${encodeURIComponent(id)}/working-dir`, {
      workingDir,
    });
  }

  updateProject(id: string, body: UpdateProjectRequest): Promise<ProjectResponse> {
    return this.request('PUT', `/api/projects/${encodeURIComponent(id)}`, body);
  }

  /**
   * Ask a model to draw a mark for the project from a description. Returns a
   * sanitized one-color SVG and saves nothing; keep one with
   * `setProjectIconSvg`. A model call, so it can take a minute.
   */
  drawProjectIcon(
    id: string,
    body: DrawProjectIconRequest,
    signal?: AbortSignal,
  ): Promise<DrawProjectIconResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/icon/draw`,
      body,
      undefined,
      signal,
    );
  }

  /** Keep a drawn mark as the project's icon. */
  setProjectIconSvg(id: string, body: SetProjectIconSvgRequest): Promise<ProjectResponse> {
    return this.request('PUT', `/api/projects/${encodeURIComponent(id)}/icon`, body);
  }

  /** Use a picture (PNG, JPEG or WebP, at most 512 KB) as the project's icon. */
  async uploadProjectIcon(id: string, image: Blob): Promise<ProjectResponse> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}/icon`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'content-type': image.type || 'application/octet-stream',
        },
        body: image,
      },
    );
    const result = (await res.json().catch(() => ({}))) as ProjectResponse & { error?: string };
    // The daemon's sentence rides on `details`, where `apiErrorMessage` reads it.
    if (!res.ok) throw new GezelApiError(`icon upload failed: ${res.status}`, res.status, result);
    return result;
  }

  /** The project's own icon art, as stored. Rejects when it has none. */
  async getProjectIcon(id: string, signal?: AbortSignal): Promise<Blob> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/projects/${encodeURIComponent(id)}/icon`,
      {
        headers: { Authorization: `Bearer ${this.token}` },
        ...(signal ? { signal } : {}),
      },
    );
    if (!res.ok) throw new GezelApiError(`project icon: ${res.status}`, res.status);
    return res.blob();
  }

  /** Drop the project's own icon art; its mark shows again. */
  deleteProjectIcon(id: string): Promise<ProjectResponse> {
    return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}/icon`);
  }

  /**
   * Delete a project. By default only the project record is removed — the
   * user's workspace + artifacts stay on disk. Pass `removeWorkspace: true`
   * to also delete the internal workspace + artifacts; the server honors it
   * only when the workspace is gezel-internal (an external `workingDir` is
   * never removed) and reports back which source it resolved.
   */
  deleteProject(
    id: string,
    opts?: { removeWorkspace?: boolean },
  ): Promise<{
    ok: true;
    name: string;
    removedWorkspace: boolean;
    workspaceSource: 'workingDir' | 'githubCheckout' | 'internal';
  }> {
    const qs = opts?.removeWorkspace ? '?removeWorkspace=1' : '';
    return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}${qs}`);
  }

  /**
   * Apply a custom project type to an existing project — renders its
   * about/mission, creates its gezels (setting the voorman), installs its
   * scripts, seeds its workspace, and stamps provenance. Returns the
   * instantiation report. See docs/project-types.md.
   */
  applyProjectType(id: string, body: ApplyProjectTypeRequest): Promise<AppliedProjectType> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/apply-project-type`, body);
  }

  /** Dry-run `applyProjectType`: same request body, no writes. */
  preflightProjectType(id: string, body: ApplyProjectTypeRequest): Promise<ProjectTypeApplyPlan> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/apply-project-type/preflight`,
      body,
    );
  }

  /** Applied type vs installed AI App, plus per-seed drift. */
  projectTypeStatus(id: string): Promise<ProjectTypeStatusResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/project-type/status`);
  }

  /**
   * The app update this project could take now (`upgrade: null` when it runs
   * the newest version of its major). Automatic updates run on their own;
   * the others wait for {@link upgradeProjectType}.
   */
  getProjectTypeUpgrade(id: string): Promise<ProjectTypeUpgradeResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/project-type/upgrade`);
  }

  /**
   * The person approves the update they were shown. 409 `stale_upgrade` when
   * the offer is no longer `toVersion`. Owner credentials only.
   */
  upgradeProjectType(id: string, body: ProjectTypeUpgradeRequest): Promise<AppliedProjectType> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/project-type/upgrade`,
      body,
    );
  }

  /** Package an exact-version AI App into a `.gezapp` artifact. */
  exportAiApp(
    id: string,
    body: {
      typeId?: string;
      version?: string;
      publisherName?: string;
      publisherUrl?: string;
    },
  ): Promise<{ path: string; artifactPath: string; manifest: GezappManifest; bytes: number }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/ai-apps/export`, body);
  }

  /** Preview or install a `.gezapp` artifact. */
  importAiApp(id: string, body: { path: string; confirm?: boolean }): Promise<ImportAiAppResult> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/ai-apps/import`, body);
  }

  // ── AI App management (global /api/ai-apps) ──

  /** Installed AI Apps: registry entries + receipt snapshots. */
  listAiApps(): Promise<ListAiAppsResponse> {
    return this.request('GET', '/api/ai-apps');
  }

  /** One installed app with its manifest, live dependency check, and applied projects. */
  getAiApp(appId: string): Promise<AiAppDetail> {
    return this.request('GET', `/api/ai-apps/${encodeURIComponent(appId)}`);
  }

  /**
   * Preview (default) or install (`confirm`) a `.gezapp` package from raw
   * bytes. Idempotent: re-sending installed bytes re-registers without
   * touching disk; same version with different bytes is refused.
   */
  async importAiAppPackage(
    data: Blob | ArrayBuffer | Uint8Array,
    opts?: { confirm?: boolean },
  ): Promise<ImportAiAppResult> {
    const url = `${this.baseUrl}/api/ai-apps/import${opts?.confirm ? '?confirm=1' : ''}`;
    const body =
      data instanceof Blob
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data as ArrayBuffer);
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        Authorization: `Bearer ${this.token}`,
      },
      body,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let message = text;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (parsed.error) message = parsed.error;
      } catch {
        // Non-JSON error body — surface it verbatim.
      }
      throw new Error(message || `AI App import failed (${res.status})`);
    }
    return res.json() as Promise<ImportAiAppResult>;
  }

  /** Flip an installed app's enabled flag. */
  setAiAppEnabled(appId: string, enabled: boolean): Promise<{ entry: GezappRegistryEntry }> {
    return this.request('PATCH', `/api/ai-apps/${encodeURIComponent(appId)}`, { enabled });
  }

  /** Uninstall an app (registry entry + version dirs unless `keepFiles`). */
  removeAiApp(appId: string, opts?: { keepFiles?: boolean }): Promise<RemoveAiAppResponse> {
    return this.request(
      'DELETE',
      `/api/ai-apps/${encodeURIComponent(appId)}${opts?.keepFiles ? '?keepFiles=1' : ''}`,
    );
  }

  // ── App serve (shareable AI App mini-sites) ──

  /** Start serving a project's applied app; the 201 carries the site key. */
  startAppServe(body: AppServeStartRequest): Promise<AppServeStartResponse> {
    return this.request('POST', '/api/app-serve', body);
  }

  listAppServeSites(): Promise<ListAppServeSitesResponse> {
    return this.request('GET', '/api/app-serve');
  }

  getAppServeSite(siteId: string): Promise<AppServeSiteStatus> {
    return this.request('GET', `/api/app-serve/${encodeURIComponent(siteId)}`);
  }

  rotateAppServeKey(
    siteId: string,
    body?: AppServeRotateKeyRequest,
  ): Promise<{ siteKey: string; shareUrl: string }> {
    return this.request(
      'POST',
      `/api/app-serve/${encodeURIComponent(siteId)}/rotate-key`,
      body ?? {},
    );
  }

  stopAppServeSite(siteId: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/app-serve/${encodeURIComponent(siteId)}`);
  }

  // ── Connectors (external-data sources) ────────────────────────────────────

  /** Browse available connector types (catalog). */
  listConnectorTypes(): Promise<{ items: CatalogItemSummary[] }> {
    return this.listCatalogItems('connector-type');
  }

  /** List a project's bound connectors + their sync status. */
  listConnectors(id: string): Promise<{
    configured: boolean;
    bindings: {
      id: string;
      type: string;
      displayName?: string;
      /** The account the person signed in with (Google, Microsoft). */
      account?: string;
      /**
       * Present only for a type that asks before cloud models may read its
       * data (a Google account's): whether the person allowed them.
       */
      allowCloudModels?: boolean;
      /** `mirror` (faithful copy) vs `window` (recent activity only). */
      completeness?: string;
      lastSyncedAt?: string;
      lastError?: string;
      /**
       * Waiting for the network since `since`: this computer was offline, or
       * `host` did not answer. Not an error; it clears on the next sync that
       * gets through.
       */
      unreachable?: { since: string; offline: boolean; host?: string };
      disabled?: boolean;
      /** Why a device binding is paused (`emergency-stop` needs the person to resume it). */
      disabledReason?: 'user' | 'emergency-stop';
      /** `device` for a binding the live host runs (a camera). */
      driver?: string;
      /** A device binding's settings (synced types omit theirs). */
      config?: Record<string, unknown>;
      /** A device binding's live status. */
      live?: import('@bendyline/gezel').LiveBindingStatus;
      /** Rate-limit backoff expiry (ISO); autonomous sync skips until then. */
      backoffUntil?: string;
      /** Where its records land, relative to the project's artifacts (`data/<name>`). */
      corpusDir?: string;
      /** Records the connection holds (emails, files, …); climbs while it syncs. */
      items?: number;
      /** A sync is running, or another is due right after it. */
      syncing?: boolean;
      /** One short line the connection offers (`Saved 40 pages · 3 waiting`). */
      summary?: string;
      /**
       * Present only for an observation corpus — data mirrored as columnar
       * tables rather than readable records. Its absence means a document
       * corpus, so it is never an empty array.
       */
      tables?: {
        table: string;
        rows: number;
        partitions: number;
        earliestPartition?: string;
        latestPartition?: string;
        schemaInferred: boolean;
        /** Sealed parts still awaiting the night shift's compaction. */
        pendingParts: number;
        lastCompactionAt?: string;
        retentionDays?: number;
      }[];
    }[];
  }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/connectors`);
  }

  /** Bind a connector (credential stored in the SecretStore, not on the project). */
  bindConnector(
    id: string,
    body: {
      type: string;
      displayName?: string;
      config?: Record<string, unknown>;
      credential?: unknown;
      /** Let cloud models read what it brings in, for a type that asks first. */
      allowCloudModels?: boolean;
    },
  ): Promise<{ ok: boolean; binding: { id: string; type: string } }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/connectors/bind`, body);
  }

  /**
   * What connecting a type fetches first: a published component it runs, and
   * whether this build and security level allow the download.
   */
  connectorReadiness(
    id: string,
    type: string,
  ): Promise<
    | { needed: false }
    | {
        needed: true;
        package: { name: string; version: string };
        installed: boolean;
        downloadable: boolean;
        reason?: string;
      }
  > {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/connectors/readiness?type=${encodeURIComponent(type)}`,
    );
  }

  /**
   * Whether Gezel's own sign-in app can connect an OAuth type (`builtin`),
   * and the `clientIdEnv` key its apps are saved under. When it cannot, the
   * person needs an app of their own. An app they saved, or one the daemon's
   * environment sets, still wins at connect time.
   */
  connectorOAuthApp(id: string, type: string): Promise<{ key: string | null; builtin: boolean }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/connectors/oauth-app?type=${encodeURIComponent(type)}`,
    );
  }

  /** Trigger a manual sync of one binding. */
  syncConnector(id: string, bindingId: string): Promise<{ ok: boolean; result: unknown }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/sync`,
      {},
    );
  }

  /** What a connection has downloaded: its files and held records, and their size. */
  connectorStoredData(id: string, bindingId: string): Promise<{ files: number; bytes: number }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/stored`,
    );
  }

  /**
   * Remove a binding + its stored credential. What it downloaded stays in
   * the project unless `deleteData` is set, which answers with what was
   * deleted. A camera's saved pictures go with it unless `keepPictures` is set.
   */
  unbindConnector(
    id: string,
    bindingId: string,
    opts?: { keepPictures?: boolean; deleteData?: boolean },
  ): Promise<undefined | { ok: boolean; deleted?: { files: number; bytes: number } }> {
    const query = new URLSearchParams();
    if (opts?.keepPictures) query.set('keepPictures', '1');
    if (opts?.deleteData) query.set('deleteData', '1');
    const qs = query.toString() ? `?${query.toString()}` : '';
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}${qs}`,
    );
  }

  /**
   * Check a connection with a trial pass that changes nothing the project
   * keeps. `cassette` adds the scrubbed exchanges.
   */
  checkConnector(
    id: string,
    bindingId: string,
    opts: { cassette?: boolean } = {},
  ): Promise<{
    ok: boolean;
    check: {
      ok: boolean;
      error?: string;
      scopes: string[];
      records: number;
      failedScopes?: { scope: string; message: string }[];
      rateLimited?: boolean;
      requests: { method: string; endpoint: string; status: number }[];
      notes: string[];
      cassette?: import('@bendyline/gezel').ConnectorTestExchange[];
    };
  }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/check`,
      opts,
    );
  }

  /** Re-link a connection in place: a new credential, same settings and records. */
  reconnectConnector(
    id: string,
    bindingId: string,
    credential: string | Record<string, unknown>,
  ): Promise<{ ok: boolean; binding: { id: string; type: string } }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/reconnect`,
      { credential },
    );
  }

  /** Rename, reconfigure, pause, or resume a binding. */
  patchConnector(
    id: string,
    bindingId: string,
    patch: {
      displayName?: string;
      config?: Record<string, unknown>;
      disabled?: boolean;
      /** Let cloud models read what it brings in, for a type that asks first. */
      allowCloudModels?: boolean;
    },
  ): Promise<{ ok: boolean; binding: { id: string; type: string } }> {
    return this.request(
      'PATCH',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}`,
      patch,
    );
  }

  // ── Saved web pages ────────────────────────────────────────────────────

  /** Every website connection's pages, saved and not (the Web pages view). */
  listWebPages(
    id: string,
    opts?: { limit?: number; bindingId?: string },
  ): Promise<import('@bendyline/gezel').WebPagesListResponse> {
    const q = new URLSearchParams();
    if (opts?.limit) q.set('limit', String(opts.limit));
    if (opts?.bindingId) q.set('binding', opts.bindingId);
    const qs = q.toString();
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/web-pages${qs ? `?${qs}` : ''}`,
    );
  }

  /** The saved copy of one address; rejects with 404 when it is not saved. */
  getWebPage(id: string, url: string): Promise<{ page: import('@bendyline/gezel').WebPageEntry }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/web-pages/page?url=${encodeURIComponent(url)}`,
    );
  }

  /** The person saves one address now (first-party only). */
  saveWebPage(
    id: string,
    body: import('@bendyline/gezel').SaveWebPageRequest,
  ): Promise<import('@bendyline/gezel').SaveWebPageResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/web-pages/save`, body);
  }

  /**
   * Connections a draft calls for: what is in these words that a connector
   * could bring in and has not yet (first-party only). Finds nothing on a
   * daemon that cannot deliver it.
   */
  promptConnectorOffers(
    id: string,
    text: string,
  ): Promise<import('@bendyline/gezel').PromptConnectorOffersResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/prompt-connectors/offers`,
      { text },
    );
  }

  /** The person takes one offer now: the connector fetches it into the project (first-party only). */
  acceptPromptConnectorOffer(
    id: string,
    body: import('@bendyline/gezel').AcceptPromptConnectorRequest,
  ): Promise<import('@bendyline/gezel').AcceptPromptConnectorResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/prompt-connectors/accept`,
      body,
    );
  }

  /**
   * Ask for a page the crawler already found on a followed site. Anything
   * else answers `needs-permission` and fetches nothing.
   */
  requestWebPage(
    id: string,
    url: string,
  ): Promise<
    | { status: 'saved'; page: import('@bendyline/gezel').WebPageEntry }
    | { status: 'queued'; page: import('@bendyline/gezel').WebPageEntry; message: string }
    | { status: 'needs-permission' | 'gone' | 'limit' | 'failed'; message: string }
  > {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/web-pages/request`, {
      url,
    });
  }

  /** Open a browser window for the person to sign in to a website connection's site. */
  startSiteSignIn(id: string, bindingId: string): Promise<{ signInId: string; host: string }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/sign-in`,
      {},
    );
  }

  /** The person is signed in: save and check the sign-in, close the window. */
  finishSiteSignIn(
    id: string,
    bindingId: string,
    signInId: string,
  ): Promise<{ ok: boolean; message: string; unverifiable?: boolean }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/sign-in/${encodeURIComponent(signInId)}/finish`,
      {},
    );
  }

  /** Open a website connection's site in a window already signed in with its saved sign-in. */
  openSiteBrowser(id: string, bindingId: string): Promise<{ signInId: string; host: string }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/browser`,
      {},
    );
  }

  /**
   * Whether a website connection has a window open, and how the last one the
   * person closed themselves (instead of pressing Done) was saved.
   */
  getSiteWindow(
    id: string,
    bindingId: string,
  ): Promise<{
    open: boolean;
    signInId?: string;
    host?: string;
    mode?: 'sign-in' | 'browse';
    last?: { ok: boolean; message: string; unverifiable?: boolean; at: string };
  }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/sign-in`,
    );
  }

  // ── Acting on a signed-in site (ADR 0037) ─────────────────────────────
  // A gezel's conversation only; the session token says which. Anything a
  // page sends that could change the site waits for the person inside the
  // call, so these can take minutes.

  /** Open an address on a website connection the person switched acting on. */
  openLivePage(id: string, url: string): Promise<LivePageResult> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/live-pages/open`, {
      url,
    });
  }

  readLivePage(id: string): Promise<LivePageResult> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/live-pages/read`, {});
  }

  clickLivePage(id: string, ref: string): Promise<LivePageResult> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/live-pages/click`, {
      ref,
    });
  }

  typeLivePage(id: string, ref: string, text: string, submit = false): Promise<LivePageResult> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/live-pages/type`, {
      ref,
      text,
      submit,
    });
  }

  chooseLivePage(id: string, ref: string, option: string): Promise<LivePageResult> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/live-pages/choose`, {
      ref,
      option,
    });
  }

  closeLivePage(id: string): Promise<{ closed: boolean }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/live-pages/close`, {});
  }

  /** The hosts a website connection's pages were seen loading from. */
  listSiteHosts(id: string, bindingId: string): Promise<{ hosts: string[] }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/hosts`,
    );
  }

  forgetSiteHost(id: string, bindingId: string, host: string): Promise<{ hosts: string[] }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/hosts/${encodeURIComponent(host)}`,
    );
  }

  cancelSiteSignIn(id: string, bindingId: string, signInId: string): Promise<{ ok: boolean }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/sign-in/${encodeURIComponent(signInId)}`,
    );
  }

  /** Whether a website connection has a saved sign-in, and when it last worked. */
  getSiteSession(
    id: string,
    bindingId: string,
  ): Promise<{
    signedIn: boolean;
    hosts?: string[];
    savedAt?: string;
    lastVerifiedAt?: string;
    unverifiable?: boolean;
  }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/session`,
    );
  }

  forgetSiteSession(id: string, bindingId: string): Promise<{ ok: boolean }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/session`,
    );
  }

  /** Where no window can open: save a browser storage state the person exported themselves. */
  importSiteSession(
    id: string,
    bindingId: string,
    state: { cookies: unknown[]; origins?: unknown[] },
  ): Promise<{ ok: boolean }> {
    return this.request(
      'PUT',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/session`,
      state,
    );
  }

  // ── Cameras ─────────────────────────────────────────────────────────────

  /** The cameras this computer has. `refresh` re-checks for ffmpeg first. */
  listCameraDevices(opts?: { refresh?: boolean }): Promise<
    import('@bendyline/gezel').CameraDiscoveryResponse
  > {
    return this.request('GET', `/api/devices/cameras${opts?.refresh ? '?refresh=1' : ''}`);
  }

  /** Every camera that is watching right now, across projects. */
  listWatchingCameras(): Promise<{
    cameras: Array<{ projectId: string; bindingId: string; name: string }>;
  }> {
    return this.request('GET', '/api/devices/cameras/watching');
  }

  /** One test picture from a camera, for the setup panel. */
  async probeCamera(device: string, signal?: AbortSignal): Promise<Blob> {
    const res = await this.fetchImpl(`${this.baseUrl}/api/devices/cameras/probe`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ device }),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new GezelApiError(body.error ?? `camera test failed: ${res.status}`, res.status);
    }
    return res.blob();
  }

  /** A running camera's newest picture (never written to disk). */
  fetchCameraPreview(id: string, bindingId: string, signal?: AbortSignal): Promise<Blob> {
    return this.readBlob(
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/preview`,
      'camera preview failed',
      signal,
    );
  }

  /** A camera's saved pictures, oldest first; one day's when `date` is given. */
  listCameraCaptures(
    id: string,
    bindingId: string,
    date?: string,
  ): Promise<{ captures: import('@bendyline/gezel').CameraCapture[]; totalBytes: number }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/captures${date ? `?date=${encodeURIComponent(date)}` : ''}`,
    );
  }

  fetchCameraCapture(
    id: string,
    bindingId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<Blob> {
    return this.readBlob(
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/captures/file?path=${encodeURIComponent(path)}`,
      'camera picture fetch failed',
      signal,
    );
  }

  /** Delete every picture a camera saved. */
  clearCameraCaptures(id: string, bindingId: string): Promise<void> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/connectors/${encodeURIComponent(bindingId)}/captures`,
    );
  }

  // ── Lookouts ────────────────────────────────────────────────────────────

  listLookouts(id: string): Promise<import('@bendyline/gezel').LookoutListResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/lookouts`);
  }

  createLookout(
    id: string,
    input: import('@bendyline/gezel').LookoutInput,
  ): Promise<{ lookout: import('@bendyline/gezel').Lookout }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/lookouts`, input);
  }

  updateLookout(
    id: string,
    lookoutId: string,
    patch: import('@bendyline/gezel').LookoutUpdate,
  ): Promise<{ lookout: import('@bendyline/gezel').Lookout }> {
    return this.request(
      'PUT',
      `/api/projects/${encodeURIComponent(id)}/lookouts/${encodeURIComponent(lookoutId)}`,
      patch,
    );
  }

  deleteLookout(id: string, lookoutId: string): Promise<void> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/lookouts/${encodeURIComponent(lookoutId)}`,
    );
  }

  /** Approve a gezel's proposed lookout: it becomes the person's and starts. */
  approveLookout(
    id: string,
    lookoutId: string,
  ): Promise<{ lookout: import('@bendyline/gezel').Lookout }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/lookouts/${encodeURIComponent(lookoutId)}/approve`,
      {},
    );
  }

  /** Rehearse a lookout's actions now (AI actions report what they would do). */
  testLookout(
    id: string,
    lookoutId: string,
  ): Promise<{ firing: import('@bendyline/gezel').LookoutFiring }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/lookouts/${encodeURIComponent(lookoutId)}/test`,
      {},
    );
  }

  /** Snooze for `minutes`, or clear the snooze with null. */
  snoozeLookout(
    id: string,
    lookoutId: string,
    minutes: number | null,
  ): Promise<{ lookout: import('@bendyline/gezel').Lookout }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/lookouts/${encodeURIComponent(lookoutId)}/snooze`,
      { minutes },
    );
  }

  /** Mark a firing a false alarm (or clear the mark). */
  lookoutFeedback(id: string, firingId: string, feedback: 'false-alarm' | null): Promise<void> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/lookouts/firings/${encodeURIComponent(firingId)}/feedback`,
      { feedback },
    );
  }

  /**
   * A gezel proposes a lookout; it waits, disabled, for the person to approve
   * it. The daemon resolves the camera by name or id and maps the simple
   * action words (`notify`, `chime`, `alarm`, `whistle`, `phone`).
   */
  proposeLookout(
    id: string,
    input: {
      name: string;
      camera?: string;
      question?: string;
      actions?: Array<'notify' | 'chime' | 'alarm' | 'whistle' | 'phone'>;
      follow_up?: string;
    },
  ): Promise<{ lookout: import('@bendyline/gezel').Lookout }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/lookouts/proposals`,
      input,
    );
  }

  /**
   * The newest frame from a watching camera: the picture when this caller
   * may see it, otherwise a description made on this computer.
   */
  lookAtCamera(
    id: string,
    camera?: string,
  ): Promise<{
    camera: string;
    at: string;
    image?: { mimeType: string; base64: string };
    description?: string;
    note?: string;
  }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/cameras/look`, {
      ...(camera ? { camera } : {}),
    });
  }

  /** Stop any sound a lookout is playing. */
  stopLookoutSounds(): Promise<{ stopped: number }> {
    return this.request('POST', '/api/lookouts/stop-sound', {});
  }

  /** Alerts fired since `since` (default: the last five minutes). */
  recentLookoutAlerts(since?: string): Promise<{
    alerts: Array<Extract<ChatEvent, { type: 'lookout_fired' }>>;
  }> {
    return this.request(
      'GET',
      `/api/lookouts/recent-alerts${since ? `?since=${encodeURIComponent(since)}` : ''}`,
    );
  }

  /** Begin an OAuth link for an OAuth-shaped connector type. */
  startConnectorOAuth(
    id: string,
    body: {
      type: string;
      redirectUri: string;
      config?: Record<string, unknown>;
      displayName?: string;
      /** Pre-fill the provider's account picker (mail: the address being linked). */
      loginHint?: string;
      /** Let cloud models read what it brings in, for a type that asks first. */
      allowCloudModels?: boolean;
    },
  ): Promise<{ ok: boolean; authUrl: string; state: string }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/oauth/start`,
      body,
    );
  }

  /** Finish an OAuth connector link with the captured authorization code. */
  completeConnectorOAuth(
    id: string,
    body: { state: string; code: string },
  ): Promise<{ ok: boolean; binding: { id: string; type: string } }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/oauth/complete`,
      body,
    );
  }

  /** Pending connector write actions (drafted by a gezel, awaiting user commit). */
  listConnectorActions(id: string): Promise<{
    pending: {
      draftId: string;
      bindingId: string;
      connectorType: string;
      action: string;
      /**
       * `uncertain`: sending started and did not finish, so it may have gone
       * out; it is never sent again without the person.
       */
      status: 'draft' | 'queued' | 'uncertain';
      input: unknown;
      /** Why it is uncertain, or why an earlier send did not go out. */
      error?: string;
    }[];
  }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/connectors/actions`);
  }

  /** Stage a drafted action to the outbox (no network). */
  queueConnectorAction(id: string, draftId: string): Promise<{ ok: boolean; relPath: string }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/actions/${encodeURIComponent(draftId)}/queue`,
      {},
    );
  }

  /**
   * Commit a drafted action (the live write). A gezel's commit answers
   * `held-for-approval` and waits in the outbox; the app's own commit is the
   * person's approval and never holds.
   */
  commitConnectorAction(
    id: string,
    draftId: string,
  ): Promise<{ ok: boolean; status: string; result?: unknown }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/connectors/actions/${encodeURIComponent(draftId)}/commit`,
      {},
    );
  }

  /** Discard a drafted action without committing. */
  discardConnectorAction(id: string, draftId: string): Promise<void> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/connectors/actions/${encodeURIComponent(draftId)}`,
    );
  }

  /** Read the project's `gezelIds` roster. */
  listProjectGezels(id: string): Promise<{ projectId: string; gezelIds: string[] }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/gezels`);
  }

  /** Add a gezel to the project's roster (idempotent). */
  addGezelToProject(
    id: string,
    gezelId: string,
  ): Promise<{ projectId: string; gezelIds: string[]; added: boolean }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/gezels`, { gezelId });
  }

  /** Remove a gezel from the project's roster (idempotent). */
  removeGezelFromProject(
    id: string,
    gezelId: string,
  ): Promise<{ projectId: string; gezelIds: string[]; removed: boolean }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/gezels/${encodeURIComponent(gezelId)}`,
    );
  }

  listHistory(filter?: {
    projectId?: string;
    gezelId?: string;
    kind?: string;
    from?: string;
    to?: string;
    q?: string;
    limit?: number;
    /** `person` lists only what a person would recognize as their work changing. */
    audience?: 'person';
  }): Promise<ListHistoryResponse> {
    const params = new URLSearchParams();
    if (filter?.projectId) params.set('project', filter.projectId);
    if (filter?.gezelId) params.set('gezel', filter.gezelId);
    if (filter?.kind) params.set('kind', filter.kind);
    if (filter?.from) params.set('from', filter.from);
    if (filter?.to) params.set('to', filter.to);
    if (filter?.q) params.set('q', filter.q);
    if (filter?.limit != null) params.set('limit', String(filter.limit));
    if (filter?.audience) params.set('audience', filter.audience);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/history${qs}`);
  }

  /**
   * One tracker per person message: the requests written in `sessions` (all
   * threads when omitted), only those still under way with `live`.
   */
  listRequests(
    filter: { sessions?: readonly string[]; live?: boolean } = {},
  ): Promise<ListRequestsResponse> {
    const params = new URLSearchParams();
    if (filter.sessions?.length) params.set('sessions', filter.sessions.join(','));
    if (filter.live) params.set('live', '1');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/requests${qs}`);
  }

  /** Full-text search across chat-session transcripts (global index). */
  searchSessions(req: SearchSessionsRequest): Promise<SearchSessionsResponse> {
    const params = new URLSearchParams();
    params.set('q', req.q);
    if (req.gezel) params.set('gezel', req.gezel);
    if (req.project) params.set('project', req.project);
    if (req.maxResults != null) params.set('maxResults', String(req.maxResults));
    return this.request('GET', `/api/sessions/search?${params.toString()}`);
  }

  /** Full-text search over the shared documents library's content (global index). */
  searchDocuments(req: SearchDocumentsRequest): Promise<SearchDocumentsResponse> {
    const params = new URLSearchParams();
    params.set('q', req.q);
    if (req.maxResults != null) params.set('maxResults', String(req.maxResults));
    return this.request('GET', `/api/documents/search?${params.toString()}`);
  }

  revealProject(
    id: string,
    which: 'artifacts' | 'workspace' = 'artifacts',
  ): Promise<{ ok: true; path: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/reveal?which=${which}`);
  }

  resolveReferenceFileLocation(
    projectId: string,
    request: ReferenceFileLocationRequest,
  ): Promise<ReferenceFileLocationResponse> {
    const params = new URLSearchParams({ kind: request.kind, path: request.path });
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/reference-file-location?${params.toString()}`,
    );
  }

  /** Reveal a validated project-chat file in the daemon host's file manager. */
  revealProjectReference(
    projectId: string,
    request: ReferenceFileLocationRequest,
  ): Promise<ReferenceFileLocationResponse> {
    const params = new URLSearchParams({ kind: request.kind, path: request.path });
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/reveal-reference?${params.toString()}`,
    );
  }

  /**
   * Classify a References-pane file and prepare any document markdown
   * companion. Binary bytes are never returned through this JSON endpoint.
   */
  previewReference(
    projectId: string,
    request: ReferencePreviewRequest,
  ): Promise<ReferencePreviewResponse> {
    const params = new URLSearchParams({ kind: request.kind, path: request.path });
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/reference-preview?${params.toString()}`,
    );
  }

  // ── artifacts (read-write) ──

  listProjectArtifacts(
    id: string,
    subpath?: string,
    recursive?: boolean,
    /** `hidden` also surfaces the reserved `shadow/` cache. */
    opts?: { stats?: boolean; hidden?: boolean },
  ): Promise<{
    files: Array<{
      name: string;
      path: string;
      isDirectory: boolean;
      mtimeMs?: number;
      size?: number;
    }>;
    /** Present on recursive listings: true when the walker's entry cap dropped files. */
    truncated?: boolean;
  }> {
    const params = new URLSearchParams();
    if (subpath) params.set('path', subpath);
    if (recursive) params.set('recursive', '1');
    if (opts?.stats) params.set('stats', '1');
    if (opts?.hidden) params.set('hidden', '1');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/artifacts${qs}`);
  }

  readProjectArtifact(
    id: string,
    filePath: string,
    signal?: AbortSignal,
  ): Promise<{ path: string; content: string; size?: number }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/artifacts/read?path=${encodeURIComponent(filePath)}`,
      undefined,
      undefined,
      signal,
    );
  }

  resolveProjectArtifact(id: string, filePath: string): Promise<ResolveArtifactResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/artifacts/resolve?path=${encodeURIComponent(filePath)}`,
    );
  }

  /**
   * Read an artifact with optional line-based slicing. Backwards
   * compatible: omitting all opts returns the full content (the
   * existing v1 behavior). At most one of `lines` / `head` / `tail`
   * — combining is silently ignored in priority order.
   *
   * Used by the `read_artifact` MCP tool to navigate large
   * outboard-storage artifacts without pulling the whole file back
   * into the model's context window.
   */
  readProjectArtifactSlice(
    id: string,
    filePath: string,
    opts?: ReadArtifactSliceOpts,
  ): Promise<ReadArtifactSliceResponse> {
    const params = new URLSearchParams({ path: filePath });
    if (opts?.lines) {
      params.set('lines', `${opts.lines.start},${opts.lines.count}`);
    } else if (typeof opts?.head === 'number') {
      params.set('head', String(opts.head));
    } else if (typeof opts?.tail === 'number') {
      params.set('tail', String(opts.tail));
    }
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/artifacts/slice?${params.toString()}`,
    );
  }

  /**
   * Regex-grep a single artifact. Returns matches with line numbers
   * and optional surrounding context. Caps results at `maxMatches`
   * (default 20) so a runaway `.*` pattern can't dump the whole
   * file. POST because the pattern can include characters awkward to
   * URL-encode.
   */
  grepProjectArtifact(id: string, body: GrepArtifactRequest): Promise<GrepArtifactResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/artifacts/grep`, body);
  }

  /**
   * A run attributed to a gezel (`gezelId`/`sessionId`, or a session token)
   * needs the user's approval of the exact script first: the reply then
   * carries `approvalPending` + `questionId`, or `declined`.
   */
  runPlaywrightScript(
    projectId: string,
    body: { path: string; mode?: 'test' | 'script'; gezelId?: string; sessionId?: string },
  ): Promise<{
    ok: boolean;
    log: string;
    error?: string;
    approvalPending?: boolean;
    questionId?: string;
    declined?: string;
  }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/run-playwright`,
      body,
    );
  }

  /**
   * Mint an app's key without the approval round-trip (the person asking
   * already decided). The key appears in Integrations like any other.
   */
  createAppToken(
    appId: string,
    opts: { appName?: string; scopes?: string[] } = {},
  ): Promise<{ appId: string; scopes: string[]; token: string }> {
    return this.request('POST', '/api/app-tokens', { appId, ...opts });
  }

  revokeAppToken(appId: string): Promise<{ revoked: boolean }> {
    return this.request('DELETE', `/api/app-tokens/${encodeURIComponent(appId)}`);
  }

  getSystemToolsetStatus(): Promise<SystemBootstrapStatus> {
    return this.request('GET', '/api/system-toolsets/status');
  }

  systemToolsetStatusStreamUrl(): string {
    return `${this.baseUrl}/api/system-toolsets/status/stream`;
  }

  /** In-flight (and recently-finished) on-demand system-toolset installs. */
  listSystemToolsetInstalls(): Promise<{ installs: SystemToolsetInstallSnapshot[] }> {
    return this.request('GET', '/api/system-toolsets/installs');
  }

  /**
   * Install — or attach to a running install of — an on-demand system
   * toolset. Only entries flagged `onDemand` in the pinned manifest are
   * installable this way; today that is the GitHub Copilot SDK.
   *
   * The job is server-owned and survives a listener disconnect, so aborting
   * `signal` stops watching without stopping the install. Use
   * {@link cancelSystemToolsetInstall} to actually stop it. Resolves on the
   * terminal `done` or `error` event.
   */
  async installSystemToolset(
    toolsetId: string,
    onEvent: (event: SystemToolsetInstallEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    await consumeApiSseJson({
      ...MODEL_DOWNLOAD_SSE_POLICY,
      url: `${this.baseUrl}/api/system-toolsets/${encodeURIComponent(toolsetId)}/install`,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
      },
      signal,
      fetch: this.fetchImpl,
      schema: wireSchema((m) => m.SystemToolsetInstallEventSchema),
      onEvent,
      isTerminal: (event) => event.type === 'done' || event.type === 'error',
      label: `System toolset install stream for "${toolsetId}"`,
    });
  }

  cancelSystemToolsetInstall(toolsetId: string): Promise<{ aborted: boolean }> {
    return this.request('DELETE', `/api/system-toolsets/${encodeURIComponent(toolsetId)}/install`);
  }

  /**
   * Whether GitHub Copilot is usable on this device, and via which rung of
   * the resolution ladder (explicit `COPILOT_CLI_PATH`, our managed install,
   * or a CLI the user installed themselves).
   *
   * The gate every "should we offer Copilot?" decision in the UI reads. Note
   * `available: true` with `managed: 'absent'` is a normal state — it means
   * the user brought their own CLI and must not be offered a download.
   * `managed: 'damaged'` means our install is on disk but won't load
   * (`damagedReason` says why); it never satisfies `available` and the
   * Settings card offers a repair for it.
   */
  getCopilotStatus(): Promise<CopilotAvailability> {
    return this.request('GET', '/api/system/copilot-status');
  }

  getMlxRuntimeStatus(): Promise<MlxRuntimeStatus> {
    return this.request('GET', '/api/mlx/runtime/status');
  }

  mlxRuntimeStatusStreamUrl(): string {
    return `${this.baseUrl}/api/mlx/runtime/status/stream`;
  }

  writeProjectArtifact(
    id: string,
    filePath: string,
    content: string,
    /** `createOnly` answers 409 instead of replacing what already has this path. */
    opts?: { gezelId?: string; sessionId?: string; createOnly?: boolean },
  ): Promise<{ ok: true; path: string }> {
    return this.request('PUT', `/api/projects/${encodeURIComponent(id)}/artifacts/write`, {
      path: filePath,
      content,
      ...(opts?.gezelId ? { gezelId: opts.gezelId } : {}),
      ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts?.createOnly ? { createOnly: true } : {}),
    });
  }

  /**
   * Binary sibling of `writeProjectArtifact`. Writes raw bytes to an
   * arbitrary artifact path. Used by the squisq editor's Files panel
   * to upload images alongside a project-scoped markdown document.
   */
  async writeProjectArtifactBinary(
    projectId: string,
    filePath: string,
    data: Blob | ArrayBuffer | Uint8Array,
    mimeType: string,
    options?: { createOnly?: boolean },
  ): Promise<{ ok: true; path: string }> {
    const create = options?.createOnly ? '&create=1' : '';
    const path = `/api/projects/${encodeURIComponent(projectId)}/artifacts/raw?path=${encodeURIComponent(filePath)}${create}`;
    const body =
      data instanceof Blob
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data as ArrayBuffer);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'PUT',
        headers: {
          'content-type': mimeType,
          Authorization: `Bearer ${this.token}`,
        },
        body,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new GezelApiError(
          `artifact binary write failed (${res.status}): ${text}`,
          res.status,
        );
      }
      return (await res.json()) as { ok: true; path: string };
    } catch (error) {
      if (error instanceof GezelApiError || error instanceof SyntaxError) throw error;
      const message = describeTransportError(error);
      // Keep the method, path and nested socket cause for caller-owned recovery.
      // This write is never replayed here: createOnly may already have succeeded.
      throw new GezelApiError(`Gezel API transport unavailable on PUT ${path}: ${message}`, 0, {
        kind: 'transport',
        cause: message,
        causeName: error instanceof Error ? error.name : undefined,
      });
    }
  }

  renderImage(req: RenderImageRequest): Promise<RenderImageResponse> {
    return this.request('POST', '/api/render/image', req);
  }

  // ── Prompt drafts (artifacts/prompts/<draftId>/) ──
  //
  // The draft's own uploads are NOT here: they live at
  // `prompts/<id>/message_files/` and go through the artifact read/raw/list/
  // delete methods above, which is what lets the editor treat a draft as the
  // same kind of document folder it already knows.

  listPromptDrafts(
    projectId: string,
    filter?: { gezelId?: string; sessionId?: string | null; status?: PromptDraftStatus },
  ): Promise<ListPromptDraftsResponse> {
    const params = new URLSearchParams();
    if (filter?.gezelId) params.set('gezelId', filter.gezelId);
    // `null` is "not addressed to a thread yet" and is a different question
    // from an omitted filter, which means "any thread".
    if (filter?.sessionId === null) params.set('sessionId', 'new');
    else if (filter?.sessionId) params.set('sessionId', filter.sessionId);
    if (filter?.status) params.set('status', filter.status);
    const query = params.toString();
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-drafts${query ? `?${query}` : ''}`,
    );
  }

  createPromptDraft(projectId: string, body: CreatePromptDraftRequest): Promise<PromptDraft> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-drafts`,
      body,
    );
  }

  getPromptDraft(projectId: string, draftId: string): Promise<PromptDraft> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-drafts/${encodeURIComponent(draftId)}`,
    );
  }

  /**
   * Autosave the draft's text. A draft left with no text and no files is
   * deleted server-side — the response says so, and the caller should forget
   * the id rather than write to it again.
   */
  writePromptDraftContent(
    projectId: string,
    draftId: string,
    content: string,
  ): Promise<WritePromptDraftContentResponse> {
    return this.request(
      'PUT',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-drafts/${encodeURIComponent(draftId)}/content`,
      { content },
    );
  }

  /** Re-file a draft onto another thread or gezel. `null` clears a ref. */
  patchPromptDraft(
    projectId: string,
    draftId: string,
    patch: PatchPromptDraftRequest,
  ): Promise<PromptDraftSummary> {
    return this.request(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-drafts/${encodeURIComponent(draftId)}`,
      patch,
    );
  }

  /** "Use again" — copy a sent draft's text and files into a fresh draft. */
  duplicatePromptDraft(
    projectId: string,
    draftId: string,
    body: DuplicatePromptDraftRequest = {},
  ): Promise<PromptDraft> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-drafts/${encodeURIComponent(draftId)}/duplicate`,
      body,
    );
  }

  deletePromptDraft(projectId: string, draftId: string): Promise<DeletePromptDraftResponse> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/prompt-drafts/${encodeURIComponent(draftId)}`,
    );
  }

  deleteProjectArtifact(id: string, filePath: string): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/artifacts/delete?path=${encodeURIComponent(filePath)}`,
    );
  }

  createProjectArtifactFolder(id: string, folderPath: string): Promise<{ ok: true; path: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/artifacts/mkdir`, {
      path: folderPath,
    });
  }

  renameProjectArtifactPath(
    id: string,
    fromPath: string,
    toPath: string,
  ): Promise<{ ok: true; fromPath: string; toPath: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/artifacts/rename`, {
      fromPath,
      toPath,
    });
  }

  // ── workspace (CRUD — writes gated by the managed workspace-write policy) ──

  listProjectWorkspace(
    id: string,
    subpath?: string,
    recursive?: boolean,
    /** `hidden` also surfaces `node_modules` and friends — listed, not walked into. */
    opts?: { stats?: boolean; hidden?: boolean },
  ): Promise<{
    files: Array<{
      name: string;
      path: string;
      isDirectory: boolean;
      mtimeMs?: number;
      size?: number;
    }>;
    /** Present on recursive listings: true when the walker's entry cap dropped files. */
    truncated?: boolean;
  }> {
    const params = new URLSearchParams();
    if (subpath) params.set('path', subpath);
    if (recursive) params.set('recursive', '1');
    if (opts?.stats) params.set('stats', '1');
    if (opts?.hidden) params.set('hidden', '1');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/workspace${qs}`);
  }

  /**
   * List workspace HTML pages eligible for the Output pane. The service uses
   * a shallow, pruned traversal rather than the general recursive file list.
   */
  listProjectWorkspaceHtmlPages(
    id: string,
  ): Promise<{ files: Array<{ name: string; path: string; isDirectory: false }> }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/workspace/html-pages`);
  }

  readProjectWorkspaceFile(
    id: string,
    filePath: string,
  ): Promise<{ path: string; content: string; size?: number }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/workspace/read?path=${encodeURIComponent(filePath)}`,
    );
  }

  statProjectWorkspacePath(
    id: string,
    filePath: string,
  ): Promise<{ kind: 'file' | 'dir' | 'missing'; size?: number; mtime?: string }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/workspace/stat?path=${encodeURIComponent(filePath)}`,
    );
  }

  /** `createOnly` answers 409 instead of replacing what already has this path. */
  writeProjectWorkspaceFile(
    id: string,
    body: {
      path: string;
      content: string;
      createOnly?: boolean;
      gezelId?: string;
      sessionId?: string;
    },
  ): Promise<{ ok: true; path: string }> {
    return this.request('PUT', `/api/projects/${encodeURIComponent(id)}/workspace/file`, body);
  }

  /** Raw-byte sibling used by direct user editing of rendered documents and media. */
  async writeProjectWorkspaceBinary(
    projectId: string,
    filePath: string,
    data: Blob | ArrayBuffer | Uint8Array,
    mimeType = 'application/octet-stream',
    options?: { createOnly?: boolean },
  ): Promise<{ ok: true; path: string }> {
    const create = options?.createOnly ? '&create=1' : '';
    const url = `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/workspace/raw?path=${encodeURIComponent(filePath)}${create}`;
    const body =
      data instanceof Blob
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data as ArrayBuffer);
    const res = await this.fetchImpl(url, {
      method: 'PUT',
      headers: {
        'content-type': mimeType,
        Authorization: `Bearer ${this.token}`,
      },
      body,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`workspace binary write failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<{ ok: true; path: string }>;
  }

  listProjectPageImportTargets(projectId: string): Promise<PageImportAvailability[]> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/page-imports`);
  }

  async importProjectPageFile(
    projectId: string,
    target: string,
    name: string,
    file: Blob,
    signal?: AbortSignal,
  ): Promise<PageImportedFile> {
    const query = new URLSearchParams({ target, name });
    const res = await this.fetchImpl(
      `${this.baseUrl}/api/projects/${encodeURIComponent(projectId)}/page-imports?${query}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'content-type': 'application/octet-stream',
        },
        body: file,
        signal,
      },
    );
    const result = (await res.json()) as PageImportedFile & { error?: string };
    if (!res.ok)
      throw Object.assign(new Error(result.error ?? 'Import failed.'), { status: res.status });
    return result;
  }

  copyArtifactToWorkspace(
    id: string,
    body: CopyArtifactToWorkspaceRequest,
  ): Promise<CopyArtifactToWorkspaceResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/workspace/copy-from-artifact`,
      body,
    );
  }

  fetchProjectRepo(id: string, body: FetchRepoRequest): Promise<FetchRepoResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/workspace/fetch-repo`,
      body,
    );
  }

  fetchProjectDiff(id: string, body: FetchDiffRequest): Promise<FetchDiffResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/workspace/fetch-diff`,
      body,
    );
  }

  replaceInProjectWorkspaceFile(
    id: string,
    body: ReplaceInProjectWorkspaceFileRequest,
  ): Promise<WorkspaceEditResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/workspace/replace`, body);
  }

  replaceLinesInProjectWorkspaceFile(
    id: string,
    body: ReplaceLinesInProjectWorkspaceFileRequest,
  ): Promise<WorkspaceEditResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/workspace/replace-lines`,
      body,
    );
  }

  applyPatchToProjectWorkspaceFile(
    id: string,
    body: ApplyPatchToProjectWorkspaceFileRequest,
  ): Promise<WorkspaceEditResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/workspace/patch`, body);
  }

  insertAtMarkerInProjectWorkspaceFile(
    id: string,
    body: InsertAtMarkerInProjectWorkspaceFileRequest,
  ): Promise<WorkspaceEditResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/workspace/insert-at-marker`,
      body,
    );
  }

  rmProjectWorkspacePath(
    id: string,
    filePath: string,
    opts: { recursive?: boolean; gezelId?: string; sessionId?: string } = {},
  ): Promise<{ ok: true }> {
    const params = new URLSearchParams();
    params.set('path', filePath);
    if (opts.recursive) params.set('recursive', '1');
    if (opts.gezelId) params.set('gezelId', opts.gezelId);
    if (opts.sessionId) params.set('sessionId', opts.sessionId);
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(id)}/workspace/path?${params.toString()}`,
    );
  }

  mkdirProjectWorkspace(
    id: string,
    body: { path: string; gezelId?: string; sessionId?: string },
  ): Promise<{ ok: true; path: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/workspace/mkdir`, body);
  }

  renameProjectWorkspacePath(
    id: string,
    body: { fromPath: string; toPath: string; gezelId?: string; sessionId?: string },
  ): Promise<{ ok: true; fromPath: string; toPath: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/workspace/rename`, body);
  }

  copyProjectWorkspacePath(
    id: string,
    body: { fromPath: string; toPath: string; gezelId?: string; sessionId?: string },
  ): Promise<{ ok: true; fromPath: string; toPath: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/workspace/copy`, body);
  }

  // ── tool-bridge endpoints (MCP tools delegate to these) ──

  toolFetchUrl(id: string, body: FetchUrlRequest): Promise<FetchUrlResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/fetch-url`, body);
  }

  toolWebSearch(id: string, body: WebSearchRequest): Promise<WebSearchResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/web-search`, body);
  }

  /**
   * One bounded model call for a repository workflow: the whole input goes
   * in the prompt, the answer comes back in the response. Pass `jsonSchema`
   * for grammar-constrained output (parsed into `json`) and `thinking: false`
   * to skip a local model's reasoning phase. Owner/CLI tokens only.
   */
  completeInProject(
    id: string,
    body: ProjectCompletionRequest,
    signal?: AbortSignal,
  ): Promise<ProjectCompletionResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/completions`,
      body,
      undefined,
      signal,
    );
  }

  toolWikipediaSearch(id: string, body: WikipediaSearchRequest): Promise<WebSearchResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/wikipedia-search`,
      body,
    );
  }

  toolWikimediaImageSearch(
    id: string,
    body: WikimediaImageSearchRequest,
  ): Promise<WikimediaImageSearchResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/wikimedia-image-search`,
      body,
    );
  }

  toolWikipediaRead(id: string, body: WikipediaReadRequest): Promise<WikipediaReadResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/wikipedia-read`,
      body,
    );
  }

  toolSearchFiles(id: string, body: SearchFilesRequest): Promise<SearchFilesResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/search-files`, body);
  }

  // ── observation tables (the tabular connector corpus) ────────────────────

  /** Every observation table in the project, with row counts and time span. */
  toolListTables(id: string): Promise<ListTablesResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/list-tables`, {});
  }

  /** One table's semantic layer, rendered as markdown for a model to read. */
  toolDescribeTable(id: string, body: DescribeTableRequest): Promise<DescribeTableResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/describe-table`,
      body,
    );
  }

  /**
   * Run one read-only SQL statement against the project's observation tables.
   * The statement is validated by DuckDB's own parser service-side before it
   * runs; a rejected statement comes back as a 400 carrying the reason.
   */
  toolQueryTable(id: string, body: QueryTableRequest): Promise<QueryTableResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/query-table`, body);
  }

  toolReadWorkspaceFiles(
    id: string,
    body: ReadWorkspaceFilesRequest,
  ): Promise<ReadWorkspaceFilesResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/read-files`, body);
  }

  toolFindFiles(id: string, body: FindFilesRequest): Promise<FindFilesResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/find-files`, body);
  }

  toolOutlineFile(id: string, body: OutlineFileRequest): Promise<OutlineFileResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/outline-file`, body);
  }

  toolFileContext(id: string, body: FileContextRequest): Promise<FileContextResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/file-context`, body);
  }

  toolFileReview(id: string, body: FileReviewRequest): Promise<FileReviewResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/file-review`, body);
  }

  toolListFileIssues(
    id: string,
    body: ListFileIssuesRequest = {},
  ): Promise<ListFileIssuesResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/list-file-issues`,
      body,
    );
  }

  getBoekwachterIssue(
    id: string,
    body: GetBoekwachterIssueRequest,
  ): Promise<GetBoekwachterIssueResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/get-file-issue`,
      body,
    );
  }

  updateBoekwachterIssue(
    id: string,
    body: UpdateBoekwachterIssueRequest,
  ): Promise<UpdateBoekwachterIssueResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/update-file-issue`,
      body,
    );
  }

  fixBoekwachterIssue(
    id: string,
    body: FixBoekwachterIssueRequest,
  ): Promise<FixBoekwachterIssueResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/fix-file-issue`,
      body,
    );
  }

  toolFindSymbol(id: string, body: FindSymbolRequest): Promise<FindSymbolResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/find-symbol`, body);
  }

  toolReadSymbol(id: string, body: ReadSymbolRequest): Promise<ReadSymbolResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/read-symbol`, body);
  }

  toolFindReferences(id: string, body: FindReferencesRequest): Promise<FindReferencesResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/find-references`,
      body,
    );
  }

  toolMapRepo(id: string, body: MapRepoRequest): Promise<MapRepoResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/map-repo`, body);
  }

  toolFileMap(id: string, body: FileMapRequest = {}): Promise<FileMapResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/file-map`, body);
  }

  toolSearchDocs(id: string, body: SearchDocsRequest): Promise<SearchDocsResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/search-docs`, body);
  }

  toolSearchCode(id: string, body: SearchCodeRequest): Promise<SearchCodeResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/search-code`, body);
  }

  /** Unified indexed search across project content, artifacts, memory, and shared documents. */
  toolKnowledgeNearby(id: string, body: KnowledgeNearbyRequest): Promise<KnowledgeNearbyResponse> {
    return this.filtered(
      body.filter,
      this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/knowledge-nearby`, body),
    );
  }

  toolKnowledgeFields(
    id: string,
    body: KnowledgeFieldsRequest = {},
  ): Promise<KnowledgeFieldsResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/knowledge-fields`,
      body,
    );
  }

  toolKnowledgeCounts(id: string, body: KnowledgeCountsRequest): Promise<KnowledgeCountsResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/knowledge-counts`,
      body,
    );
  }

  toolSearch(id: string, body: ProjectSearchRequest): Promise<ProjectSearchResponse> {
    return this.filtered(
      body.filter,
      this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/search`, body),
    );
  }

  toolSecurityScan(id: string, body: SecurityScanRequest = {}): Promise<SecurityScanResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/security-scan`,
      body,
    );
  }

  toolScanFindings(id: string, body: ScanFindingsRequest = {}): Promise<ScanFindingsResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/scan-findings`,
      body,
    );
  }

  resolveSecurityFinding(
    id: string,
    body: ResolveSecurityFindingRequest,
  ): Promise<ResolveSecurityFindingResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/resolve-finding`,
      body,
    );
  }

  delegateSecurityFinding(
    id: string,
    body: DelegateSecurityFindingRequest,
  ): Promise<DelegateSecurityFindingResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/delegate-finding`,
      body,
    );
  }

  toolMapAttackSurface(id: string): Promise<MapAttackSurfaceResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/map-attack-surface`,
      {},
    );
  }

  toolListDependencies(id: string): Promise<ListDependenciesResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/list-dependencies`,
      {},
    );
  }

  toolSecurityOverview(id: string): Promise<SecurityOverviewResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/security-overview`,
      {},
    );
  }

  toolTraceTaint(id: string, body: TraceTaintRequest): Promise<TraceTaintResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/trace-taint`, body);
  }

  toolSearchImages(id: string, body: SearchImagesRequest): Promise<SearchImagesResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/search-images`,
      body,
    );
  }

  toolFindSimilarImages(
    id: string,
    body: FindSimilarImagesRequest,
  ): Promise<FindSimilarImagesResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/find-similar-images`,
      body,
    );
  }

  toolListPhotos(id: string, body: ListPhotosRequest): Promise<ListPhotosResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/list-photos`, body);
  }

  toolPhotoGroups(id: string, body: PhotoGroupsRequest): Promise<PhotoGroupsResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/photo-groups`, body);
  }

  /** The Boekwachter's summary of one file; null until it has read the current version. */
  async getFileSummary(id: string, path: string): Promise<string | null> {
    const res = await this.request<{ path: string; summary: string | null }>(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/index/file-summary?path=${encodeURIComponent(path)}`,
    );
    return res.summary;
  }

  /** The project's reports, newest first, and which ones Gezel can write for it now. */
  listProjectReports(id: string): Promise<ProjectReportsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/reports`);
  }

  /** Write one model-free report now, replacing today's. */
  generateProjectReport(
    id: string,
    kind: WritableReportKind,
  ): Promise<GenerateProjectReportResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/reports/generate`, {
      kind,
    });
  }

  /** The project's dependency graph, for a Views diagram. */
  getFileGraph(id: string, req: FileGraphRequest = {}): Promise<FileGraphResponse> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(req)) {
      if (value !== undefined) query.set(key, String(value));
    }
    const qs = query.toString();
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/index/graph${qs ? `?${qs}` : ''}`,
    );
  }

  /** The project's files as shelves, for the Gallery view. */
  getGallery(id: string, req: GalleryRequest = {}): Promise<GalleryResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/index/gallery${queryString(req)}`,
    );
  }

  /** The next page of one gallery shelf; null when the shelf no longer exists. */
  async getGalleryShelf(
    id: string,
    req: GalleryShelfRequest,
  ): Promise<GalleryShelfResponse | null> {
    try {
      return await this.request<GalleryShelfResponse>(
        'GET',
        `/api/projects/${encodeURIComponent(id)}/index/gallery/shelf${queryString(req)}`,
      );
    } catch (error) {
      if (error instanceof GezelApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** What changed when in the project, for the Timeline view. */
  getTimeline(id: string, req: TimelineRequest = {}): Promise<TimelineResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/index/timeline${queryString(req)}`,
    );
  }

  /** The commits and files in one stretch of the timeline; null before the first scan. */
  async getTimelineBucket(
    id: string,
    req: TimelineBucketRequest,
  ): Promise<TimelineBucketResponse | null> {
    try {
      return await this.request<TimelineBucketResponse>(
        'GET',
        `/api/projects/${encodeURIComponent(id)}/index/timeline/bucket${queryString(req)}`,
      );
    } catch (error) {
      if (error instanceof GezelApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Everything the index knows about one file; null when the file is not indexed. */
  async getFileInsight(id: string, path: string): Promise<FileInsightResponse | null> {
    try {
      return await this.request<FileInsightResponse>(
        'GET',
        `/api/projects/${encodeURIComponent(id)}/index/file-insight?path=${encodeURIComponent(path)}`,
      );
    } catch (error) {
      if (error instanceof GezelApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Photos taken on this calendar day in earlier years; null before the folder's first scan. */
  async getOnThisDay(id: string): Promise<OnThisDayResponse | null> {
    const res = await this.request<OnThisDayResponse | undefined>(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/index/on-this-day`,
    );
    return res ?? null;
  }

  /**
   * A small JPEG of a photo (`w` snaps to 160, 320 or 640), for grids,
   * albums and file menus. `kind` reads from the artifacts drawer or the
   * shared library instead of the workspace. A Blob because `<img src>`
   * cannot carry the token.
   */
  fetchProjectThumbnail(
    id: string,
    path: string,
    width = 320,
    signal?: AbortSignal,
    kind: 'workspace' | 'artifact' | 'document' = 'workspace',
  ): Promise<Blob> {
    const tree = kind === 'workspace' ? '' : `&kind=${kind}`;
    return this.readBlob(
      `/api/projects/${encodeURIComponent(id)}/index/thumb?path=${encodeURIComponent(path)}&w=${width}${tree}`,
      'thumbnail fetch failed',
      signal,
    );
  }

  /** Album proposals a gezel left in the artifacts drawer, newest first. */
  async listPhotoAlbums(id: string): Promise<PhotoAlbumSummary[]> {
    const res = await this.request<{ albums: PhotoAlbumSummary[] }>(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/albums`,
    );
    return res.albums;
  }

  /** Copy an album's photos into a workspace folder, as the person. Never replaces a file. */
  copyPhotoAlbumToFolder(
    id: string,
    body: { path: string; folder: string },
  ): Promise<{ folder: string; copied: number; skipped: Array<{ path: string; reason: string }> }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/albums/copy`, body);
  }

  /** Store an album's photos with it (resized copies), so it plays and exports. */
  preparePhotoAlbum(
    id: string,
    path: string,
  ): Promise<{ stored: number; skipped: Array<{ src: string; reason: string }> }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/albums/prepare`, {
      path,
    });
  }

  getPhotoAlbum(id: string, path: string): Promise<PhotoAlbum> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/albums/read?path=${encodeURIComponent(path)}`,
    );
  }

  toolDescribeFolder(id: string, body: DescribeFolderRequest): Promise<DescribeFolderResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/describe-folder`,
      body,
    );
  }

  toolFindEntity(id: string, body: FindEntityRequest): Promise<FindEntityResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/find-entity`, body);
  }

  toolListEntityMentions(
    id: string,
    body: ListEntityMentionsRequest,
  ): Promise<ListEntityMentionsResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/list-entity-mentions`,
      body,
    );
  }

  // ── people (face lane, biometric opt-in) ─────────────────────────────────

  listPeople(id: string): Promise<ListPeopleResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/people`);
  }

  renamePerson(id: string, entityId: number, label: string): Promise<{ ok: boolean }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/people/${entityId}/rename`,
      { label },
    );
  }

  /** Forget = stop showing this person (tombstone); wipe is the erasure path. */
  forgetPerson(id: string, entityId: number): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}/people/${entityId}`);
  }

  /** Disable face recognition and erase all face data everywhere. */
  wipeFaceData(): Promise<WipeFaceDataResponse> {
    return this.request('POST', '/api/people/wipe');
  }

  /** OS-idle heartbeat from the Electron shell (gates background enrichment). */
  reportSystemIdle(idleSeconds: number, onBattery?: boolean): Promise<{ ok: boolean }> {
    return this.request('POST', '/api/system/idle', {
      idleSeconds,
      ...(onBattery !== undefined ? { onBattery } : {}),
    });
  }

  /** Push a power-source change between idle reports (Night Shift pauses on battery). */
  reportSystemPower(onBattery: boolean): Promise<{ ok: boolean }> {
    return this.request('POST', '/api/system/idle', { onBattery });
  }

  /**
   * Night-shift power directive for the Electron shell: whether to hold a
   * power-save blocker (`keepAwake`) and when to pre-arm an OS wake
   * (`wakeAtIso`, null = none). Polled on the idle-report cadence.
   */
  getNightShiftPowerIntent(): Promise<{ keepAwake: boolean; wakeAtIso: string | null }> {
    return this.request('GET', '/api/night-shift/power-intent');
  }

  /**
   * The same directive, widened to every reason the machine should not
   * idle-sleep — the night shift plus live work someone is waiting on. Prefer
   * this over {@link getNightShiftPowerIntent}, which stays for older daemons
   * a newly-updated shell may have adopted.
   */
  getSystemPowerIntent(): Promise<{
    keepAwake: boolean;
    wakeAtIso: string | null;
    reason: 'night-shift' | 'active-work' | null;
  }> {
    return this.request('GET', '/api/system/power-intent');
  }

  toolReadDocAsMarkdown(
    id: string,
    body: ReadDocAsMarkdownRequest,
  ): Promise<ReadDocAsMarkdownResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/read-doc-as-markdown`,
      body,
    );
  }

  toolDiffFiles(id: string, body: DiffFilesRequest): Promise<DiffFilesResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/diff-files`, body);
  }

  toolReadImageBase64(id: string, body: ReadImageBase64Request): Promise<ReadImageBase64Response> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/read-image-base64`,
      body,
    );
  }

  toolArchiveList(id: string, body: ArchiveListRequest): Promise<ArchiveListResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/archive/list`, body);
  }

  toolArchiveExtract(id: string, body: ArchiveExtractRequest): Promise<ArchiveExtractResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/tools/archive/extract`,
      body,
    );
  }

  toolRunGit(id: string, body: RunGitRequest): Promise<RunGitResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/tools/git`, body);
  }

  npmInstall(
    id: string,
    body: {
      packages: Array<{ package: string; version?: string }>;
      gezelId?: string;
      sessionId?: string;
    },
  ): Promise<{
    results: Array<
      | { kind: 'installed'; package: string; version: string; stdout: string; stderr: string }
      | {
          kind: 'pending-approval';
          questionId: string;
          package: string;
          version: string;
          deduped: boolean;
        }
      | { kind: 'declined'; package: string; version: string; reason: string }
      | {
          kind: 'failed';
          package: string;
          version: string;
          error: string;
          stdout: string;
          stderr: string;
        }
    >;
  }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/npm-install`, body);
  }

  runNodejsScript(
    id: string,
    body: { path: string; args?: string[]; timeoutMs?: number },
  ): Promise<{
    ok: boolean;
    code: number;
    stdout: string;
    stderr: string;
    stdoutTruncated: boolean;
    stderrTruncated: boolean;
    timedOut: boolean;
    error?: string;
  }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/run-nodejs-script`, body);
  }

  /**
   * Derive a data file by executing an inline Node script in the project
   * sandbox — the transform-by-execution channel for json/csv outputs
   * computed from other files. The script never persists in the
   * workspace; the produced output is verified (exists, non-empty,
   * parses as a data table for data extensions) before `ok: true`.
   */
  deriveFile(
    id: string,
    body: { script: string; outputPath: string; timeoutMs?: number },
  ): Promise<{
    ok: boolean;
    code: number;
    stdout: string;
    stderr: string;
    stdoutTruncated: boolean;
    stderrTruncated: boolean;
    timedOut: boolean;
    output?: { path: string; bytes: number; headPreview: string };
    verifyError?: string;
    error?: string;
  }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/derive-file`, body);
  }

  listPackageScripts(
    id: string,
  ): Promise<{ scripts: Record<string, string>; packageManager?: string }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/package-scripts`);
  }

  runPackageScript(
    id: string,
    body: {
      script: string;
      args?: string[];
      timeoutMs?: number;
      gezelId?: string;
      sessionId?: string;
      taskRef?: string;
      stepId?: string;
    },
  ): Promise<RunWorkspaceCommandResult> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/run-package-script`, body);
  }

  runNpx(
    id: string,
    body: {
      bin: string;
      args?: string[];
      timeoutMs?: number;
      gezelId?: string;
      sessionId?: string;
      taskRef?: string;
      stepId?: string;
    },
  ): Promise<RunWorkspaceCommandResult & { resolvedBinPath?: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/run-npx`, body);
  }

  /**
   * Run a shell command in the project's workspace as the person
   * (`run_command`, ADR 0039). Gezel session tokens only, and only where the
   * security level lets models run commands; `signal` stops the command.
   */
  runCommand(
    id: string,
    body: {
      command: string;
      cwd?: string;
      timeoutMs?: number;
      gezelId?: string;
      sessionId?: string;
      taskRef?: string;
      stepId?: string;
      background?: boolean;
    },
    opts: { signal?: AbortSignal } = {},
  ): Promise<
    RunWorkspaceCommandResult & {
      cwd?: string;
      durationMs?: number;
      notice?: string;
      running?: boolean;
      runId?: string;
    }
  > {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/run-command`,
      body,
      undefined,
      opts.signal,
    );
  }

  /**
   * What a command the calling conversation left running printed since its
   * last read, after waiting up to `waitMs` for it to finish. Session tokens only.
   */
  readCommandOutput(
    id: string,
    body: { runId: string; waitMs?: number; gezelId?: string; sessionId?: string },
    opts: { signal?: AbortSignal } = {},
  ): Promise<CommandRunStatus> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/run-command/output`,
      body,
      undefined,
      opts.signal,
    );
  }

  /** Stop a command the calling conversation left running. Session tokens only. */
  stopCommand(
    id: string,
    body: { runId: string; gezelId?: string; sessionId?: string },
  ): Promise<CommandRunStatus> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/run-command/stop`, body);
  }

  listWorkspaceWrites(
    id: string,
    limit?: number,
  ): Promise<{
    entries: Array<{
      at: string;
      op: 'write' | 'delete' | 'mkdir' | 'rename';
      path: string;
      fromPath?: string;
      bytes?: number;
      sha256?: string;
      gezelId?: string;
      sessionId?: string;
    }>;
  }> {
    const qs = limit ? `?limit=${encodeURIComponent(String(limit))}` : '';
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/workspace/writes${qs}`);
  }

  installPackage(id: string, body: InstallPackageRequest): Promise<InstallPackageResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/install`, body);
  }

  getProjectApprovals(id: string): Promise<ProjectApprovalsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/approvals`);
  }

  // ── per-project GitHub ────────────────────────────────────────────

  getProjectGitStatus(id: string): Promise<GitStatusResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/git/status`);
  }

  cloneProjectGit(id: string): Promise<GitCloneResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/clone`);
  }

  pullProjectGit(id: string): Promise<{ ok: true; branch?: string; updated: boolean }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/pull`);
  }

  setProjectGitBranch(id: string, branch: string): Promise<{ ok: true; branch: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/branch`, {
      branch,
    });
  }

  /** Create a new branch off current HEAD and switch to it. */
  createProjectGitBranch(id: string, branch: string): Promise<{ ok: true; branch: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/branch`, {
      branch,
      create: true,
    });
  }

  listProjectGitBranches(id: string): Promise<GitBranchesResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/git/branches`);
  }

  fetchProjectGit(id: string): Promise<GitFetchResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/fetch`);
  }

  commitProjectGit(id: string, message: string): Promise<GitCommitResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/commit`, {
      message,
    });
  }

  pushProjectGit(id: string): Promise<GitPushResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/push`);
  }

  // ── GitHub tab: changes / sync / merge ───────────────────────────

  /** Working-tree changes vs the last save, with per-file +/- stats. */
  getProjectGitChanges(id: string): Promise<GitChangesResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/git/changes`);
  }

  /** Unified diff of one changed file vs the last save. */
  getProjectGitFileDiff(id: string, filePath: string): Promise<GitFileDiffResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/git/changes/diff?path=${encodeURIComponent(filePath)}`,
    );
  }

  /** Put files back to their last-saved state (or everything, with `all`). */
  discardProjectGitChanges(
    id: string,
    args: { paths?: string[]; all?: boolean },
  ): Promise<GitDiscardResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/discard`, args);
  }

  /** Commit history for the Timeline view, newest first. */
  getProjectGitLog(
    id: string,
    opts: { limit?: number; skip?: number } = {},
  ): Promise<GitLogResponse> {
    const params = new URLSearchParams();
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts.skip !== undefined) params.set('skip', String(opts.skip));
    const qs = params.toString();
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/git/log${qs ? `?${qs}` : ''}`,
    );
  }

  /** One commit with per-file stats and its diff. */
  getProjectGitCommit(id: string, sha: string): Promise<GitCommitDetailResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/git/log/${encodeURIComponent(sha)}`,
    );
  }

  /** One-verb sync: fetch + integrate + push. Switch on `state`. */
  syncProjectGit(id: string): Promise<GitSyncResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/sync`);
  }

  /** Merge-in-progress state + the list of conflicted files. */
  getProjectGitMergeState(id: string): Promise<GitMergeStateResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/git/merge`);
  }

  /** Base/ours/theirs content for one conflicted file. */
  getProjectGitConflictVersions(
    id: string,
    filePath: string,
  ): Promise<GitConflictVersionsResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/git/merge/file?path=${encodeURIComponent(filePath)}`,
    );
  }

  /** Settle one conflicted file: keep mine, keep GitHub's, or custom content. */
  resolveProjectGitConflict(
    id: string,
    args: { path: string; choice: 'mine' | 'theirs' | 'custom'; content?: string },
  ): Promise<GitResolveConflictResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/merge/resolve`, args);
  }

  /** Commit the merge once every conflict is settled. */
  completeProjectGitMerge(id: string, message?: string): Promise<GitCompleteMergeResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/git/merge/complete`,
      message ? { message } : {},
    );
  }

  /** Cancel an in-progress merge, restoring the pre-sync state. */
  abandonProjectGitMerge(id: string): Promise<GitAbandonMergeResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/merge/abandon`);
  }

  /** AI-suggested one-line save description from the current changes. */
  suggestProjectGitMessage(id: string): Promise<GitSuggestMessageResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/ai/suggest-message`);
  }

  /** AI-proposed merged content for one conflicted file (preview only). */
  aiResolveProjectGitConflict(id: string, filePath: string): Promise<GitAiMergeResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/ai/merge`, {
      path: filePath,
    });
  }

  // ── per-project workspace index ──────────────────────────────────

  /** Read the commands manifest + meta. 404 if not yet indexed. */
  getProjectIndex(id: string): Promise<WorkspaceCommandIndex> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/index`);
  }

  /** Lightweight status (state + meta). Cheap to poll. */
  /** What an indexed folder holds (first-look card); null before its first scan. */
  async getProjectIndexOverview(id: string): Promise<ProjectIndexOverview | null> {
    const res = await this.request<ProjectIndexOverview | undefined>(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/index/overview`,
    );
    return res ?? null;
  }

  /** Turn a folder's overnight work on or off ("Work on this folder overnight"). */
  setProjectNightWork(id: string, enabled: boolean): Promise<{ enabled: boolean }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/night-work`, { enabled });
  }

  getProjectIndexStatus(id: string): Promise<WorkspaceIndexStatus> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/index/status`);
  }

  /** Gezel's map of the codebase: folder purposes, key files and the most-imported files. */
  getCodebaseMap(id: string): Promise<CodebaseMapResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/index/codebase-map`);
  }

  /**
   * Complete flat workspace file list from the last static index scan
   * (`{path, size, mtimeMs}` per file, up to the indexer's cap). Empty for
   * never-indexed or indexing-disabled projects — read `/index/status` to
   * tell those states apart. `hidden` exposes Office lock files retained in
   * older index snapshots; new scans exclude lock files and other OS/sync junk.
   */
  listProjectIndexFilesDetail(
    id: string,
    opts?: { hidden?: boolean },
  ): Promise<WorkspaceIndexFilesDetailResponse> {
    const hidden = opts?.hidden ? '&hidden=1' : '';
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/index/files?detail=1${hidden}`,
    );
  }

  /** Force a re-scan. Returns immediately; poll status for completion. */
  refreshProjectIndex(id: string): Promise<{ ok: true; status: WorkspaceIndexStatus }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/index/refresh`);
  }

  /**
   * On-demand enrichment drive ("study now"). Without `intensity`: one
   * bounded synchronous pass — loop until `drained`. With `intensity`
   * (`background` | `full`): starts a server-side job (static refresh first,
   * then every AI tier to drain) and returns immediately with
   * `started: true`; poll `/index/status` or watch `index_progress` events.
   */
  driveIndexEnrichment(
    id: string,
    body: DriveIndexEnrichmentRequest = {},
  ): Promise<DriveIndexEnrichmentResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/index/enrich`, body);
  }

  /**
   * Ask a running enrichment drive to stop at its next batch boundary.
   * Completed work stays in the index; `stopping: false` means no drive was
   * running. The drive is gone once `/index/status` stops reporting `aiDrive`.
   */
  stopIndexEnrichment(id: string): Promise<{ ok: true; stopping: boolean }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/index/enrich/stop`);
  }

  /** Read the discovered-skills index for a project. */
  getProjectSkills(id: string): Promise<WorkspaceSkillIndex> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/index/skills`);
  }

  listProjectGitFiles(
    id: string,
  ): Promise<{ files: Array<{ name: string; path: string; isDirectory: boolean }> }> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/git/files`);
  }

  readProjectGitFile(id: string, filePath: string): Promise<{ path: string; content: string }> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/git/files/read?path=${encodeURIComponent(filePath)}`,
    );
  }

  startProjectCodeReview(
    id: string,
    args: StartCodeReviewRequest,
  ): Promise<StartCodeReviewResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/git/reviews`, args);
  }

  listProjectCodeReviews(id: string): Promise<ListCodeReviewsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/git/reviews`);
  }

  getProjectCodeReview(id: string, reviewId: string): Promise<CodeReviewResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/git/reviews/${encodeURIComponent(reviewId)}`,
    );
  }

  cancelProjectCodeReview(id: string, reviewId: string): Promise<CancelCodeReviewResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/git/reviews/${encodeURIComponent(reviewId)}/cancel`,
    );
  }

  listProjectGitHubPulls(id: string): Promise<ListGitHubPullsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/github/prs`);
  }

  getProjectGitHubPull(id: string, num: number): Promise<GitHubPullDetail> {
    return this.request('GET', `/api/projects/${encodeURIComponent(id)}/github/prs/${num}`);
  }

  listProjectGitHubPullFiles(
    id: string,
    num: number,
    opts: {
      offset?: number;
      limit?: number;
      paths?: readonly string[];
      includePatch?: boolean;
    } = {},
  ): Promise<ListGitHubPullFilesResponse> {
    const params = new URLSearchParams();
    if (opts.offset !== undefined) params.set('offset', String(opts.offset));
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts.includePatch !== undefined) params.set('includePatch', String(opts.includePatch));
    for (const path of opts.paths ?? []) params.append('path', path);
    const query = params.size > 0 ? `?${params.toString()}` : '';
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/github/prs/${num}/files${query}`,
    );
  }

  listProjectGitHubPullComments(id: string, num: number): Promise<ListGitHubPullCommentsResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/github/prs/${num}/comments`,
    );
  }

  getProjectGitHubPullDiff(
    id: string,
    num: number,
    opts: { offset?: number; limit?: number; path?: string } = {},
  ): Promise<GitHubPullDiffResponse> {
    const params = new URLSearchParams();
    if (opts.offset !== undefined) params.set('offset', String(opts.offset));
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts.path) params.set('path', opts.path);
    const query = params.size > 0 ? `?${params.toString()}` : '';
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/github/prs/${num}/diff${query}`,
    );
  }

  createProjectGitHubPullComment(
    id: string,
    num: number,
    body: string,
  ): Promise<GitHubCreateCommentResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(id)}/github/prs/${num}/comments`,
      { body },
    );
  }

  createProjectGitHubPullRequest(
    id: string,
    args: GitHubCreatePullRequest,
  ): Promise<GitHubCreatePullResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(id)}/github/prs`, args);
  }

  listProjectGitHubWorkflowRuns(
    id: string,
    branch: string,
    limit?: number,
  ): Promise<ListGitHubWorkflowRunsResponse> {
    const params = new URLSearchParams({ branch });
    if (limit !== undefined) params.set('limit', String(limit));
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/github/workflow-runs?${params.toString()}`,
    );
  }

  getProjectGitHubChecks(id: string, ref: string): Promise<GitHubCheckStatusResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(id)}/github/checks?ref=${encodeURIComponent(ref)}`,
    );
  }

  // ── documents (shared library, not scoped to project/agent) ──

  /**
   * Unified cross-project search backing the titlebar box. `mode: 'names'`
   * returns the instant quick-open catalog only; `mode: 'full'` (default)
   * adds the content fan-out.
   */
  search(
    query: string,
    opts: { mode?: 'names' | 'full'; maxResults?: number; signal?: AbortSignal } = {},
  ): Promise<UnifiedSearchResponse> {
    const { signal, ...body } = opts;
    return this.request('POST', '/api/search', { query, ...body }, undefined, signal);
  }

  /** Instant name-only quick-open over the search catalog. */
  quickOpen(
    query: string,
    opts: { limit?: number; signal?: AbortSignal } = {},
  ): Promise<UnifiedSearchResponse> {
    const params = new URLSearchParams({ q: query });
    if (opts.limit) params.set('limit', String(opts.limit));
    return this.request(
      'GET',
      `/api/search/quick?${params.toString()}`,
      undefined,
      undefined,
      opts.signal,
    );
  }

  getHandboekToc(): Promise<HandboekToc> {
    return this.request('GET', '/api/handboek/toc');
  }

  getHandboekArticle(
    id: string,
    opts: { mode?: HandboekRenderMode } = {},
  ): Promise<HandboekArticle> {
    const qs = opts.mode ? `?mode=${opts.mode}` : '';
    const encoded = id.split('/').map(encodeURIComponent).join('/');
    return this.request('GET', `/api/handboek/article/${encoded}${qs}`);
  }

  /**
   * Per-block narration manifest for a handboek article. 409s when the
   * TTS engine isn't installed/healthy — gate on `getAudioEngineStatus`
   * first.
   */
  getHandboekNarration(
    id: string,
    opts: { voice?: string } = {},
  ): Promise<HandboekNarrationResponse> {
    const qs = opts.voice ? `?voice=${encodeURIComponent(opts.voice)}` : '';
    const encoded = id.split('/').map(encodeURIComponent).join('/');
    return this.request('GET', `/api/handboek/narration/article/${encoded}${qs}`);
  }

  /** Best-matching handboek articles for a plain-language question, agent-tailored. */
  handboekHowDoI(question: string, opts: { limit?: number } = {}): Promise<HandboekHowDoIResponse> {
    const params = new URLSearchParams({ q: question });
    if (opts.limit) params.set('limit', String(opts.limit));
    return this.request('GET', `/api/handboek/how-do-i?${params.toString()}`);
  }

  /** Narration segment WAV — same bearer-in-fetch pattern as the artifact blobs. */
  async fetchHandboekNarrationAudio(hash: string): Promise<Blob> {
    return this.readBlob(`/api/handboek/narration/audio/${hash}`, 'narration fetch failed');
  }

  listDocuments(
    subpath?: string,
    recursive?: boolean,
    /** `hidden` also surfaces dotfiles and vendor dirs — listed, not walked into. */
    opts?: { stats?: boolean; hidden?: boolean },
  ): Promise<{
    files: Array<{
      name: string;
      path: string;
      isDirectory: boolean;
      mtimeMs?: number;
      size?: number;
    }>;
    /** Present on recursive listings: true when the walker's entry cap dropped files. */
    truncated?: boolean;
  }> {
    const params = new URLSearchParams();
    if (subpath) params.set('path', subpath);
    if (recursive) params.set('recursive', '1');
    if (opts?.stats) params.set('stats', '1');
    if (opts?.hidden) params.set('hidden', '1');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/documents${qs}`);
  }

  /** Open the shared documents library in the OS file manager. */
  revealDocuments(): Promise<{ ok: true; path: string }> {
    return this.request('POST', '/api/documents/reveal');
  }

  /** The absolute host path of one library file. */
  resolveDocumentFileLocation(filePath: string): Promise<ReferenceFileLocationResponse> {
    const params = new URLSearchParams({ path: filePath });
    return this.request('GET', `/api/documents/location?${params.toString()}`);
  }

  readDocument(
    filePath: string,
    opts?: {
      /**
       * Return office documents (.docx/.pdf/.pptx/.xlsx) converted to
       * markdown, and refuse other binaries explicitly, instead of decoding
       * their bytes as utf8. What model-facing callers want; the editor
       * wants the bytes it can round-trip, so this is opt-in.
       */
      as?: 'markdown';
      /**
       * Project context for a bare path: after the shared library misses,
       * the server tries this project's `documents/` then `artifacts/`.
       */
      project?: string;
    },
  ): Promise<{
    path: string;
    content: string;
    /** True when the content was converted from a binary source format. */
    converted?: boolean;
    /**
     * What the server actually resolved the path to.
     *   - `document`: global shared library
     *   - `project-document`: per-project `documents/` folder
     *   - `artifact`: per-project `artifacts/` folder (fuzzy fallback)
     * Older service responses may omit this field.
     */
    kind?: 'document' | 'project-document' | 'artifact';
    /** Only present when a fuzzy fallback resolved the path. */
    resolvedFrom?: { projectId: string; relativePath: string };
    /**
     * On-disk byte size of the file. Only present for a verbatim read of a
     * shared-library document — the converted and fuzzy-fallback branches
     * return content that no single file's size describes.
     */
    size?: number;
  }> {
    const as = opts?.as ? `&as=${opts.as}` : '';
    const project = opts?.project ? `&project=${encodeURIComponent(opts.project)}` : '';
    return this.request(
      'GET',
      `/api/documents/read?path=${encodeURIComponent(filePath)}${as}${project}`,
    );
  }

  writeDocument(
    filePath: string,
    content: string,
    /**
     * `gezelId` and `sessionId` attribute the write in the audit trail: gezels
     * pass their own, the app omits them. `createOnly` answers 409 instead of
     * replacing what already has this path.
     */
    options?: { gezelId?: string; sessionId?: string; createOnly?: boolean },
  ): Promise<{ ok: true; path: string }> {
    return this.request('PUT', '/api/documents/write', {
      path: filePath,
      content,
      ...(options?.gezelId ? { gezelId: options.gezelId } : {}),
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options?.createOnly ? { createOnly: true } : {}),
    });
  }

  /**
   * Binary sibling of `writeDocument`. Writes raw bytes to a path under
   * the shared documents library. Used by the squisq editor's Files
   * panel for image uploads and other media-sidecar writes.
   */
  async writeDocumentBinary(
    filePath: string,
    data: Blob | ArrayBuffer | Uint8Array,
    mimeType: string,
  ): Promise<{ ok: true; path: string }> {
    const url = `${this.baseUrl}/api/documents/raw?path=${encodeURIComponent(filePath)}`;
    const body =
      data instanceof Blob
        ? data
        : data instanceof Uint8Array
          ? data
          : new Uint8Array(data as ArrayBuffer);
    const res = await this.fetchImpl(url, {
      method: 'PUT',
      headers: {
        'content-type': mimeType,
        Authorization: `Bearer ${this.token}`,
      },
      body,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`document binary write failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<{ ok: true; path: string }>;
  }

  /**
   * Fetch a document file as a Blob via the `?raw=1` mode of
   * `/api/documents/read`. `<img src>` can't carry a bearer token, so
   * the editor's MediaProvider goes through this and creates a blob URL.
   */
  async fetchDocumentBlob(filePath: string): Promise<Blob> {
    return this.readBlob(
      `/api/documents/read?path=${encodeURIComponent(filePath)}&raw=1`,
      'document fetch failed',
    );
  }

  /**
   * Render the current document text to MP4/GIF through gezeld. The daemon
   * uses Squisq's native renderer and an ffmpeg discovered from the host
   * environment; no browser-side ffmpeg.wasm runtime is downloaded.
   */
  async exportDocumentMedia(
    request: DocumentMediaExportRequest,
    signal?: AbortSignal,
  ): Promise<Blob> {
    const url = `${this.baseUrl}/api/document-media-export`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(request),
      signal,
    });
    if (!res.ok) {
      const fallback = `document media export failed (${res.status})`;
      const error = await res
        .json()
        .then((body) =>
          body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
            ? body.error
            : fallback,
        )
        .catch(() => fallback);
      throw new Error(error);
    }
    return res.blob();
  }

  deleteDocument(filePath: string, actor?: { gezelId?: string }): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/documents/delete?path=${encodeURIComponent(filePath)}${actor?.gezelId ? `&gezelId=${encodeURIComponent(actor.gezelId)}` : ''}`,
    );
  }

  createDocumentFolder(folderPath: string): Promise<{ ok: true; path: string }> {
    return this.request('POST', '/api/documents/mkdir', { path: folderPath });
  }

  renameDocument(
    fromPath: string,
    toPath: string,
  ): Promise<{ ok: true; fromPath: string; toPath: string }> {
    return this.request('POST', '/api/documents/rename', { fromPath, toPath });
  }

  // ── tasks (per-project, stable numeric IDs) ──

  /** Process due schedules and reconcile active task handoffs in one project. */
  continueProject(projectId: string): Promise<ProjectContinuationResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/continue`);
  }

  listTasks(filter?: { status?: TaskStatus; assignee?: string }): Promise<ListTasksResponse> {
    const params = new URLSearchParams();
    if (filter?.status) params.set('status', filter.status);
    if (filter?.assignee) params.set('assignee', filter.assignee);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/tasks${qs}`);
  }

  listProjectTasks(
    projectId: string,
    filter?: { status?: TaskStatus; assignee?: string },
  ): Promise<ListTasksResponse> {
    const params = new URLSearchParams();
    if (filter?.status) params.set('status', filter.status);
    if (filter?.assignee) params.set('assignee', filter.assignee);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/tasks${qs}`);
  }

  /** `body.dispatchEntry: true` = single-channel kickoff (entry step handed off at create). */
  createTask(projectId: string, body: CreateTaskRequest): Promise<Task> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/tasks`, body);
  }

  /** Durable workflow creation: an old daemon rejects this route instead of ignoring its key. */
  createWorkflowTask(
    projectId: string,
    body: CreateTaskRequest & { workflowInvocationKey: string },
  ): Promise<Task> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/workflow`,
      body,
    );
  }

  getTask(projectId: string, num: number, signal?: AbortSignal): Promise<Task> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}`,
      undefined,
      undefined,
      signal,
    );
  }

  /** The questions a task is still waiting on the person to answer (prompt and asker only). */
  listTaskOpenQuestions(
    projectId: string,
    num: number,
    signal?: AbortSignal,
  ): Promise<TaskOpenQuestionsResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/open-questions`,
      undefined,
      undefined,
      signal,
    );
  }

  getTaskByRef(ref: string, signal?: AbortSignal): Promise<Task> {
    const parsed = parseTaskRef(ref);
    // This method's public contract is promise-based. Returning a rejection
    // keeps malformed or stale persisted refs inside callers' normal
    // `.catch()` / async error paths instead of throwing synchronously from a
    // React effect and unmounting the renderer.
    if (!parsed) return Promise.reject(new Error(`invalid task ref "${ref}"`));
    return this.getTask(parsed.projectId, parsed.num, signal);
  }

  updateTask(projectId: string, num: number, body: UpdateTaskRequest): Promise<Task> {
    return this.request(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}`,
      body,
    );
  }

  setTaskStatus(projectId: string, num: number, status: TaskStatus): Promise<Task> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/status`,
      { status },
    );
  }

  /**
   * "Try again" on a task that paused for help: reset the recovery
   * counters that tripped the pause, flip it back to active, and re-drive
   * the assignee immediately. `dispatched: false` with a `reason` means the
   * task is active again but nothing was queued (a spawn host, an inactive
   * project, or a stale view of an already-running task).
   */
  retryTask(projectId: string, num: number): Promise<TaskRetryResult> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/retry`,
      {},
    );
  }

  /**
   * Activate a draft task (draft → active), kicking off its entry step.
   * `force` bypasses the plan-readiness guardrails (the UI's "Approve anyway").
   */
  activateTask(projectId: string, num: number, force = false): Promise<Task> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/activate`,
      force ? { force: true } : {},
    );
  }

  setTaskAssignee(projectId: string, num: number, assignee: TaskAssignee): Promise<Task> {
    return this.updateTask(projectId, num, { assignee });
  }

  addTaskStep(
    projectId: string,
    num: number,
    step: NewCraftbookStep,
    pos?: StepPosition,
  ): Promise<Task> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/steps`,
      { ...step, ...(pos ?? {}) },
    );
  }

  activateTaskStep(projectId: string, num: number, stepId: string): Promise<Task> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/steps/${encodeURIComponent(stepId)}/activate`,
    );
  }

  completeTaskStep(
    projectId: string,
    num: number,
    stepId: string,
    body: CompleteStepRequest = {},
  ): Promise<CompleteStepResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/steps/${encodeURIComponent(stepId)}/complete`,
      body,
    );
  }

  updateTaskStep(
    projectId: string,
    num: number,
    stepId: string,
    body: UpdateTaskStepRequest,
  ): Promise<UpdateTaskStepResponse> {
    return this.request(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/steps/${encodeURIComponent(stepId)}`,
      body,
    );
  }

  removeTaskStep(projectId: string, num: number, stepId: string): Promise<UpdateTaskStepResponse> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/steps/${encodeURIComponent(stepId)}`,
    );
  }

  reorderTaskSteps(
    projectId: string,
    num: number,
    order: string[],
  ): Promise<UpdateTaskStepResponse> {
    return this.request(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/craftbook/steps/order`,
      { order },
    );
  }

  /** Patch the overall metadata (name/description/plan/defaultAssignee/entryStepId) of a task's craftbook. */
  updateTaskCraftbook(
    projectId: string,
    num: number,
    body: UpdateTaskCraftbookRequest,
  ): Promise<UpdateTaskStepResponse> {
    return this.request(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/craftbook`,
      body,
    );
  }

  /** Promote a task's embedded craftbook into a reusable local template. */
  exportTaskCraftbook(
    projectId: string,
    num: number,
    body: { id?: string; name?: string } = {},
  ): Promise<CraftbookExportResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/export-craftbook`,
      body,
    );
  }

  /**
   * `withFileReferences` asks the daemon to resolve the project files each
   * note names into `referencedFiles`, for surfaces that render notes with
   * clickable paths.
   */
  listTaskNotes(
    projectId: string,
    num: number,
    stepId?: string,
    opts: { withFileReferences?: boolean } = {},
  ): Promise<ListTaskNotesResponse> {
    const params = new URLSearchParams();
    if (stepId) params.set('step', stepId);
    if (opts.withFileReferences) params.set('refs', '1');
    const query = params.toString();
    const qs = query ? `?${query}` : '';
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/notes${qs}`,
    );
  }

  /** The task's deliverable (null until it exists) and every file it has made. */
  getTaskOutputs(projectId: string, num: number): Promise<TaskOutputsResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/outputs`,
    );
  }

  appendTaskNote(
    projectId: string,
    num: number,
    body: AppendTaskNoteRequest,
    opts: { actorGezelId?: string } = {},
  ): Promise<AppendTaskNoteResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/notes`,
      body,
      opts.actorGezelId ? { 'x-gezel-actor': opts.actorGezelId } : undefined,
    );
  }

  updateTaskNote(
    projectId: string,
    num: number,
    noteId: string,
    body: UpdateTaskNoteRequest,
    opts: { actorGezelId?: string } = {},
  ): Promise<UpdateTaskNoteResponse> {
    return this.request(
      'PATCH',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/notes/${encodeURIComponent(noteId)}`,
      body,
      opts.actorGezelId ? { 'x-gezel-actor': opts.actorGezelId } : undefined,
    );
  }

  deleteTaskNote(
    projectId: string,
    num: number,
    noteId: string,
    opts: { actorGezelId?: string } = {},
  ): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/notes/${encodeURIComponent(noteId)}`,
      undefined,
      opts.actorGezelId ? { 'x-gezel-actor': opts.actorGezelId } : undefined,
    );
  }

  listProjectScripts(projectId: string): Promise<ListScriptsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/scripts`);
  }

  runProjectScript(projectId: string, body: RunScriptRequest): Promise<RunScriptResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/scripts/run`, body);
  }

  /**
   * First-party bridge behind interactive type pages: run one of the
   * applied type's declared `pages.tools` (and fire its reaction). Called
   * by the Output pane's postMessage handler on behalf of a served page.
   */
  invokeProjectPageTool(
    projectId: string,
    body: InvokePageToolRequest,
  ): Promise<InvokePageToolResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/page-invoke`, body);
  }

  /**
   * The read half of the same bridge: read/list/stat a path the applied
   * type's manifest declares in `pages.reads`. Backs the injected
   * `window.gezel.data.*` API (Output Pane API v1); scope enforcement is
   * server-side, per request.
   */
  invokeProjectPageRead(projectId: string, body: PageReadRequest): Promise<PageReadResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/page-read`, body);
  }

  /** Query only tables backed by files readable by this project's page. */
  invokeProjectPageTables(projectId: string, body: PageTableRequest): Promise<PageTableResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/page-tables`, body);
  }

  getProjectScriptRun(projectId: string, runId: string): Promise<ScriptRun> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/script-runs/${encodeURIComponent(runId)}`,
    );
  }

  /** Raw script source for the editor — works even when the meta is broken. */
  getProjectScriptSource(projectId: string, name: string): Promise<GetScriptSourceResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/scripts/source?name=${encodeURIComponent(name)}`,
    );
  }

  saveProjectScriptSource(
    projectId: string,
    body: SaveScriptSourceRequest,
  ): Promise<SaveScriptSourceResponse> {
    return this.request(
      'PUT',
      `/api/projects/${encodeURIComponent(projectId)}/scripts/source`,
      body,
    );
  }

  createProjectScript(projectId: string, body: CreateScriptRequest): Promise<CreateScriptResponse> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/scripts`, body);
  }

  /** AI-draft a script from a plain-language description of what it should do. */
  draftProjectScript(projectId: string, body: DraftScriptRequest): Promise<DraftScriptResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/scripts/draft`,
      body,
    );
  }

  deleteProjectScript(projectId: string, name: string): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/scripts/source?name=${encodeURIComponent(name)}`,
    );
  }

  /**
   * SDK typings for the script editor's IntelliSense. Served by the
   * daemon so the types always match the SDK it sandbox-vendors.
   */
  getSdkTypes(): Promise<SdkTypesResponse> {
    return this.request('GET', '/api/sdk/types');
  }

  /** The packed-in standard gate-script library (read-only). */
  listStandardScripts(): Promise<ListScriptsResponse> {
    return this.request('GET', '/api/scripts/standard');
  }

  getStandardScriptSource(name: string): Promise<GetScriptSourceResponse> {
    return this.request('GET', `/api/scripts/standard/source?name=${encodeURIComponent(name)}`);
  }

  /** The user's machine-wide script library (~/.gezel/scripts). */
  listUserScripts(): Promise<ListScriptsResponse> {
    return this.request('GET', '/api/scripts/user');
  }

  getUserScriptSource(name: string): Promise<GetScriptSourceResponse> {
    return this.request('GET', `/api/scripts/user/source?name=${encodeURIComponent(name)}`);
  }

  saveUserScriptSource(body: SaveScriptSourceRequest): Promise<SaveScriptSourceResponse> {
    return this.request('PUT', '/api/scripts/user/source', body);
  }

  createUserScript(body: CreateScriptRequest): Promise<CreateScriptResponse> {
    return this.request('POST', '/api/scripts/user', body);
  }

  deleteUserScript(name: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/scripts/user/source?name=${encodeURIComponent(name)}`);
  }

  /**
   * List named credentials currently stored in the workspace.
   * `stored: false` entries are known-to-the-schema but no value is
   * saved — the UI should still show them so the user can see what
   * IS available if they configure the provider.
   */
  listAvailableCredentials(): Promise<{
    credentials: Array<{
      name: string;
      label: string;
      stored: boolean;
      /** Effective destinations enforced by script HTTP. */
      allowedOrigins: string[];
      originSource: 'provider' | 'webhook' | 'project';
      /** @deprecated Use `allowedOrigins`. */
      defaultOrigins: string[];
    }>;
  }> {
    return this.request('GET', '/api/credentials/available');
  }

  listTaskSessions(projectId: string, num: number): Promise<ListChatSessionsResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/sessions`,
    );
  }

  listTaskChildren(
    projectId: string,
    num: number,
    filter?: { status?: TaskStatus; limit?: number },
    signal?: AbortSignal,
  ): Promise<ListTasksResponse> {
    const params = new URLSearchParams();
    if (filter?.status) params.set('status', filter.status);
    if (filter?.limit) params.set('limit', String(filter.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/children${qs}`,
      undefined,
      undefined,
      signal,
    );
  }

  /**
   * Imperative fanout — spawn `count` children from the parent. Omit
   * `count` to materialize the declarative `fanout` config (if any).
   */
  spawnTaskInstances(
    projectId: string,
    num: number,
    body: SpawnTaskInstancesRequest = {},
  ): Promise<{ parent?: Task; children: Task[] }> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/spawn`,
      body,
    );
  }

  /** For the SSE client — callers need the raw bearer header. */
  authHeader(): { Authorization: string } {
    return { Authorization: `Bearer ${this.token}` };
  }

  /**
   * Daemon base URL. Surfaced for code paths that don't go through
   * the typed client — currently the UI's Integrations panel,
   * which hits `/v1/apps/*` (the public app surface, deliberately
   * NOT wrapped by the internal client). Returned without a trailing
   * slash.
   */
  getBaseUrl(): string {
    return this.baseUrl;
  }

  /**
   * The (possibly injected) `fetch` this client uses. Surfaced so the
   * SSE helpers and other side-channel callers route through the same
   * transport — critical for the VS Code webview, which swaps in a
   * postMessage-RPC fetch via `window.__GEZEL__.fetch`. Returns the
   * already-bound impl from the constructor (don't re-bind).
   */
  getFetch(): typeof fetch {
    return this.fetchImpl;
  }

  /* ── Craftbooks ─────────────────────────────────────────────────── */

  listCraftbooks(
    opts: { source?: 'bundled' | 'local' | 'project' | 'all'; projectId?: string } = {},
  ): Promise<ListCraftbooksResponse> {
    const params: string[] = [];
    if (opts.source) params.push(`source=${opts.source}`);
    if (opts.projectId) params.push(`projectId=${encodeURIComponent(opts.projectId)}`);
    const qs = params.length ? `?${params.join('&')}` : '';
    return this.request('GET', `/api/craftbooks${qs}`);
  }

  getCraftbook(
    id: string,
    opts: { version?: string; source?: 'bundled' | 'local' | 'project'; projectId?: string } = {},
  ): Promise<CraftbookResponse> {
    const params: string[] = [];
    if (opts.version) params.push(`version=${encodeURIComponent(opts.version)}`);
    if (opts.source) params.push(`source=${opts.source}`);
    if (opts.projectId) params.push(`projectId=${encodeURIComponent(opts.projectId)}`);
    const qs = params.length ? `?${params.join('&')}` : '';
    return this.request('GET', `/api/craftbooks/${encodeURIComponent(id)}${qs}`);
  }

  /**
   * Rank the applicable craftbooks against a free-text task description and
   * return the top-K shortlist. The selection entry point — turns "100s of
   * books" into 3-5 a small-model voorman can choose from, or that the
   * meester pins into a kickoff task.
   */
  suggestCraftbooks(body: {
    query: string;
    projectId?: string;
    topK?: number;
  }): Promise<SuggestCraftbooksResponse> {
    return this.request('POST', '/api/craftbooks/suggest', body);
  }

  /**
   * Every kind of next step for one request in one project — a craftbook, a
   * typed or new project, recurring work, or a verdict to answer or ask —
   * ranked by policy. The service side of the coordinator's `suggest_work`.
   */
  suggestWork(projectId: string, body: SuggestWorkRequest): Promise<SuggestWorkResult> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/work-options`,
      body,
    );
  }

  /* ── Craftbook documents (whole-book read/write, JSON or markdown) ── */

  getCraftbookDocument(
    id: string,
    opts: {
      format?: 'json' | 'md' | 'markdown';
      version?: string;
      source?: 'bundled' | 'local' | 'project';
      projectId?: string;
    } = {},
  ): Promise<{ format: 'json' | 'markdown'; content: string }> {
    const params: string[] = [];
    if (opts.format) params.push(`format=${opts.format}`);
    if (opts.version) params.push(`version=${encodeURIComponent(opts.version)}`);
    if (opts.source) params.push(`source=${opts.source}`);
    if (opts.projectId) params.push(`projectId=${encodeURIComponent(opts.projectId)}`);
    const qs = params.length ? `?${params.join('&')}` : '';
    return this.request('GET', `/api/craftbooks/${encodeURIComponent(id)}/document${qs}`);
  }

  /** Create a local (or project) craftbook from one whole document. 422 = repair-grade errors. */
  createCraftbookDocument(body: {
    content: string;
    format?: 'json' | 'md' | 'markdown';
    projectId?: string;
  }): Promise<CraftbookDocumentWriteResponse> {
    return this.request('POST', '/api/craftbooks/document', body);
  }

  /** Replace an existing local (or project) craftbook from one whole document. */
  putCraftbookDocument(
    id: string,
    body: { content: string; format?: 'json' | 'md' | 'markdown'; projectId?: string },
  ): Promise<CraftbookDocumentWriteResponse> {
    return this.request('PUT', `/api/craftbooks/${encodeURIComponent(id)}/document`, body);
  }

  /** Whole-document read of a task's embedded craftbook. */
  getTaskCraftbookDocument(
    projectId: string,
    num: number,
    opts: { format?: 'json' | 'md' | 'markdown' } = {},
  ): Promise<{ format: 'json' | 'markdown'; content: string }> {
    const qs = opts.format ? `?format=${opts.format}` : '';
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/craftbook/document${qs}`,
    );
  }

  /** Whole-document replace of a task's embedded craftbook (lifecycle fields survive by step id). */
  putTaskCraftbookDocument(
    projectId: string,
    num: number,
    body: { content: string; format?: 'json' | 'md' | 'markdown' },
  ): Promise<{ task: Task; format: 'json' | 'markdown'; stepCount: number; gatedSteps: number }> {
    return this.request(
      'PUT',
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${num}/craftbook/document`,
      body,
    );
  }

  /* ─── Project-local gezels + import review ──────────────────────────── */

  /**
   * List the project's OWN gezels — the `@project` gezel + any defined in
   * the workspace `.gezel/` folder. Distinct from {@link listProjectGezels},
   * which returns the project roster (gezelIds of global gezels pulled in).
   */
  listProjectLocalGezels(projectId: string): Promise<ListGezelsResponse> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/local-gezels`);
  }

  getProjectLocalGezel(projectId: string, localId: string): Promise<GezelResponse> {
    return this.request(
      'GET',
      `/api/projects/${encodeURIComponent(projectId)}/local-gezels/${encodeURIComponent(localId)}`,
    );
  }

  createProjectLocalGezel(
    projectId: string,
    body: { name: string; localId?: string; description?: string; role?: string; model?: string },
  ): Promise<GezelResponse> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/local-gezels`,
      body,
    );
  }

  deleteProjectLocalGezel(projectId: string, localId: string): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/projects/${encodeURIComponent(projectId)}/local-gezels/${encodeURIComponent(localId)}`,
    );
  }

  copyGezelToProject(
    projectId: string,
    body: { gezelId: string; mode: 'local' | 'agents-md' },
  ): Promise<unknown> {
    return this.request(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/local-gezels/copy`,
      body,
    );
  }

  getProjectImportsPending(projectId: string): Promise<PendingImports> {
    return this.request('GET', `/api/projects/${encodeURIComponent(projectId)}/imports/pending`);
  }

  approveProjectImport(
    projectId: string,
    skillSource: string,
  ): Promise<{ ok: true; craftbookId: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/imports/approve`, {
      skillSource,
    });
  }

  rejectProjectImport(
    projectId: string,
    skillSource: string,
  ): Promise<{ ok: true; craftbookId: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/imports/reject`, {
      skillSource,
    });
  }

  convertProjectImport(
    projectId: string,
    skillSource: string,
    opts?: { allowLlm?: boolean },
  ): Promise<{
    status: 'written' | 'queued' | 'user-edited' | 'not-found' | 'failed';
    craftbookId?: string;
    scripts: number;
    persona?: string;
    notes: string[];
  }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/imports/convert`, {
      skillSource,
      ...(opts?.allowLlm !== undefined ? { allowLlm: opts.allowLlm } : {}),
    });
  }

  /**
   * Run a discovered workspace skill: creates the triage → run → verify
   * task and hands the entry step to the project's voorman. `started`
   * is false when the kickoff was withheld (an inactive project, no
   * voorman to resolve) — the task exists either way, and `reason` says
   * which guard tripped.
   */
  invokeProjectSkill(
    projectId: string,
    skillSource: string,
  ): Promise<{ task: Task; started: boolean; assigneeName?: string; reason?: string }> {
    return this.request('POST', `/api/projects/${encodeURIComponent(projectId)}/skills/invoke`, {
      skillSource,
    });
  }

  createCraftbook(body: CreateCraftbookRequest): Promise<CraftbookResponse> {
    return this.request('POST', '/api/craftbooks', body);
  }

  /** Copy a plan, whole, into a new local one the person can edit. */
  copyCraftbook(id: string, body: CopyCraftbookRequest): Promise<CraftbookResponse> {
    return this.request('POST', `/api/craftbooks/${encodeURIComponent(id)}/copy`, body);
  }

  updateCraftbook(id: string, body: UpdateCraftbookRequest): Promise<CraftbookResponse> {
    return this.request('PATCH', `/api/craftbooks/${encodeURIComponent(id)}`, body);
  }

  deleteCraftbook(id: string): Promise<{ ok: true }> {
    return this.request('DELETE', `/api/craftbooks/${encodeURIComponent(id)}`);
  }

  /* ── Craftbook-bundled scripts ──────────────────────────────────── */

  listCraftbookScripts(id: string): Promise<{ scripts: Array<{ name: string }> }> {
    return this.request('GET', `/api/craftbooks/${encodeURIComponent(id)}/scripts`);
  }

  getCraftbookScriptSource(id: string, name: string): Promise<GetScriptSourceResponse> {
    return this.request(
      'GET',
      `/api/craftbooks/${encodeURIComponent(id)}/scripts/source?name=${encodeURIComponent(name)}`,
    );
  }

  saveCraftbookScriptSource(
    id: string,
    body: SaveScriptSourceRequest,
  ): Promise<SaveScriptSourceResponse> {
    return this.request('PUT', `/api/craftbooks/${encodeURIComponent(id)}/scripts/source`, body);
  }

  createCraftbookScript(
    id: string,
    body: CreateScriptRequest,
  ): Promise<{ name: string; source: string; hash: string }> {
    return this.request('POST', `/api/craftbooks/${encodeURIComponent(id)}/scripts`, body);
  }

  deleteCraftbookScript(id: string, name: string): Promise<{ ok: true }> {
    return this.request(
      'DELETE',
      `/api/craftbooks/${encodeURIComponent(id)}/scripts/source?name=${encodeURIComponent(name)}`,
    );
  }
  // ── Deprecated aliases — Git/GitHub naming realignment ──
  // Local-git methods were renamed *ProjectGithub* → *ProjectGit* (and now
  // call the canonical /git/ routes); GitHub web-service methods gained a
  // capital H. These delegating aliases keep the published surface
  // compiling; removal is a future breaking release.

  /** @deprecated Use {@link GezelClient.getProjectGitStatus}. */
  getProjectGithubStatus(
    ...args: Parameters<GezelClient['getProjectGitStatus']>
  ): ReturnType<GezelClient['getProjectGitStatus']> {
    return this.getProjectGitStatus(...args);
  }

  /** @deprecated Use {@link GezelClient.cloneProjectGit}. */
  cloneProjectGithub(
    ...args: Parameters<GezelClient['cloneProjectGit']>
  ): ReturnType<GezelClient['cloneProjectGit']> {
    return this.cloneProjectGit(...args);
  }

  /** @deprecated Use {@link GezelClient.pullProjectGit}. */
  pullProjectGithub(
    ...args: Parameters<GezelClient['pullProjectGit']>
  ): ReturnType<GezelClient['pullProjectGit']> {
    return this.pullProjectGit(...args);
  }

  /** @deprecated Use {@link GezelClient.setProjectGitBranch}. */
  setProjectGithubBranch(
    ...args: Parameters<GezelClient['setProjectGitBranch']>
  ): ReturnType<GezelClient['setProjectGitBranch']> {
    return this.setProjectGitBranch(...args);
  }

  /** @deprecated Use {@link GezelClient.createProjectGitBranch}. */
  createProjectGithubBranch(
    ...args: Parameters<GezelClient['createProjectGitBranch']>
  ): ReturnType<GezelClient['createProjectGitBranch']> {
    return this.createProjectGitBranch(...args);
  }

  /** @deprecated Use {@link GezelClient.listProjectGitBranches}. */
  listProjectGithubBranches(
    ...args: Parameters<GezelClient['listProjectGitBranches']>
  ): ReturnType<GezelClient['listProjectGitBranches']> {
    return this.listProjectGitBranches(...args);
  }

  /** @deprecated Use {@link GezelClient.fetchProjectGit}. */
  fetchProjectGithub(
    ...args: Parameters<GezelClient['fetchProjectGit']>
  ): ReturnType<GezelClient['fetchProjectGit']> {
    return this.fetchProjectGit(...args);
  }

  /** @deprecated Use {@link GezelClient.commitProjectGit}. */
  commitProjectGithub(
    ...args: Parameters<GezelClient['commitProjectGit']>
  ): ReturnType<GezelClient['commitProjectGit']> {
    return this.commitProjectGit(...args);
  }

  /** @deprecated Use {@link GezelClient.pushProjectGit}. */
  pushProjectGithub(
    ...args: Parameters<GezelClient['pushProjectGit']>
  ): ReturnType<GezelClient['pushProjectGit']> {
    return this.pushProjectGit(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitChanges}. */
  getProjectGithubChanges(
    ...args: Parameters<GezelClient['getProjectGitChanges']>
  ): ReturnType<GezelClient['getProjectGitChanges']> {
    return this.getProjectGitChanges(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitFileDiff}. */
  getProjectGithubFileDiff(
    ...args: Parameters<GezelClient['getProjectGitFileDiff']>
  ): ReturnType<GezelClient['getProjectGitFileDiff']> {
    return this.getProjectGitFileDiff(...args);
  }

  /** @deprecated Use {@link GezelClient.discardProjectGitChanges}. */
  discardProjectGithubChanges(
    ...args: Parameters<GezelClient['discardProjectGitChanges']>
  ): ReturnType<GezelClient['discardProjectGitChanges']> {
    return this.discardProjectGitChanges(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitLog}. */
  getProjectGithubLog(
    ...args: Parameters<GezelClient['getProjectGitLog']>
  ): ReturnType<GezelClient['getProjectGitLog']> {
    return this.getProjectGitLog(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitCommit}. */
  getProjectGithubCommit(
    ...args: Parameters<GezelClient['getProjectGitCommit']>
  ): ReturnType<GezelClient['getProjectGitCommit']> {
    return this.getProjectGitCommit(...args);
  }

  /** @deprecated Use {@link GezelClient.syncProjectGit}. */
  syncProjectGithub(
    ...args: Parameters<GezelClient['syncProjectGit']>
  ): ReturnType<GezelClient['syncProjectGit']> {
    return this.syncProjectGit(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitMergeState}. */
  getProjectGithubMergeState(
    ...args: Parameters<GezelClient['getProjectGitMergeState']>
  ): ReturnType<GezelClient['getProjectGitMergeState']> {
    return this.getProjectGitMergeState(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitConflictVersions}. */
  getProjectGithubConflictVersions(
    ...args: Parameters<GezelClient['getProjectGitConflictVersions']>
  ): ReturnType<GezelClient['getProjectGitConflictVersions']> {
    return this.getProjectGitConflictVersions(...args);
  }

  /** @deprecated Use {@link GezelClient.resolveProjectGitConflict}. */
  resolveProjectGithubConflict(
    ...args: Parameters<GezelClient['resolveProjectGitConflict']>
  ): ReturnType<GezelClient['resolveProjectGitConflict']> {
    return this.resolveProjectGitConflict(...args);
  }

  /** @deprecated Use {@link GezelClient.completeProjectGitMerge}. */
  completeProjectGithubMerge(
    ...args: Parameters<GezelClient['completeProjectGitMerge']>
  ): ReturnType<GezelClient['completeProjectGitMerge']> {
    return this.completeProjectGitMerge(...args);
  }

  /** @deprecated Use {@link GezelClient.abandonProjectGitMerge}. */
  abandonProjectGithubMerge(
    ...args: Parameters<GezelClient['abandonProjectGitMerge']>
  ): ReturnType<GezelClient['abandonProjectGitMerge']> {
    return this.abandonProjectGitMerge(...args);
  }

  /** @deprecated Use {@link GezelClient.suggestProjectGitMessage}. */
  suggestProjectGithubMessage(
    ...args: Parameters<GezelClient['suggestProjectGitMessage']>
  ): ReturnType<GezelClient['suggestProjectGitMessage']> {
    return this.suggestProjectGitMessage(...args);
  }

  /** @deprecated Use {@link GezelClient.aiResolveProjectGitConflict}. */
  aiResolveProjectGithubConflict(
    ...args: Parameters<GezelClient['aiResolveProjectGitConflict']>
  ): ReturnType<GezelClient['aiResolveProjectGitConflict']> {
    return this.aiResolveProjectGitConflict(...args);
  }

  /** @deprecated Use {@link GezelClient.listProjectGitFiles}. */
  listProjectGithubFiles(
    ...args: Parameters<GezelClient['listProjectGitFiles']>
  ): ReturnType<GezelClient['listProjectGitFiles']> {
    return this.listProjectGitFiles(...args);
  }

  /** @deprecated Use {@link GezelClient.readProjectGitFile}. */
  readProjectGithubFile(
    ...args: Parameters<GezelClient['readProjectGitFile']>
  ): ReturnType<GezelClient['readProjectGitFile']> {
    return this.readProjectGitFile(...args);
  }

  /** @deprecated Use {@link GezelClient.listProjectGitHubPulls}. */
  listProjectGithubPulls(
    ...args: Parameters<GezelClient['listProjectGitHubPulls']>
  ): ReturnType<GezelClient['listProjectGitHubPulls']> {
    return this.listProjectGitHubPulls(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitHubPull}. */
  getProjectGithubPull(
    ...args: Parameters<GezelClient['getProjectGitHubPull']>
  ): ReturnType<GezelClient['getProjectGitHubPull']> {
    return this.getProjectGitHubPull(...args);
  }

  /** @deprecated Use {@link GezelClient.listProjectGitHubPullFiles}. */
  listProjectGithubPullFiles(
    ...args: Parameters<GezelClient['listProjectGitHubPullFiles']>
  ): ReturnType<GezelClient['listProjectGitHubPullFiles']> {
    return this.listProjectGitHubPullFiles(...args);
  }

  /** @deprecated Use {@link GezelClient.listProjectGitHubPullComments}. */
  listProjectGithubPullComments(
    ...args: Parameters<GezelClient['listProjectGitHubPullComments']>
  ): ReturnType<GezelClient['listProjectGitHubPullComments']> {
    return this.listProjectGitHubPullComments(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitHubPullDiff}. */
  getProjectGithubPullDiff(
    ...args: Parameters<GezelClient['getProjectGitHubPullDiff']>
  ): ReturnType<GezelClient['getProjectGitHubPullDiff']> {
    return this.getProjectGitHubPullDiff(...args);
  }

  /** @deprecated Use {@link GezelClient.createProjectGitHubPullComment}. */
  createProjectGithubPullComment(
    ...args: Parameters<GezelClient['createProjectGitHubPullComment']>
  ): ReturnType<GezelClient['createProjectGitHubPullComment']> {
    return this.createProjectGitHubPullComment(...args);
  }

  /** @deprecated Use {@link GezelClient.createProjectGitHubPullRequest}. */
  createProjectGithubPullRequest(
    ...args: Parameters<GezelClient['createProjectGitHubPullRequest']>
  ): ReturnType<GezelClient['createProjectGitHubPullRequest']> {
    return this.createProjectGitHubPullRequest(...args);
  }

  /** @deprecated Use {@link GezelClient.listProjectGitHubWorkflowRuns}. */
  listProjectGithubWorkflowRuns(
    ...args: Parameters<GezelClient['listProjectGitHubWorkflowRuns']>
  ): ReturnType<GezelClient['listProjectGitHubWorkflowRuns']> {
    return this.listProjectGitHubWorkflowRuns(...args);
  }

  /** @deprecated Use {@link GezelClient.getProjectGitHubChecks}. */
  getProjectGithubChecks(
    ...args: Parameters<GezelClient['getProjectGitHubChecks']>
  ): ReturnType<GezelClient['getProjectGitHubChecks']> {
    return this.getProjectGitHubChecks(...args);
  }

  /** @deprecated Use {@link GezelClient.startGitHubLogin}. */
  startGithubLogin(
    ...args: Parameters<GezelClient['startGitHubLogin']>
  ): ReturnType<GezelClient['startGitHubLogin']> {
    return this.startGitHubLogin(...args);
  }

  /** @deprecated Use {@link GezelClient.pollGitHubLogin}. */
  pollGithubLogin(
    ...args: Parameters<GezelClient['pollGitHubLogin']>
  ): ReturnType<GezelClient['pollGitHubLogin']> {
    return this.pollGitHubLogin(...args);
  }

  /** @deprecated Use {@link GezelClient.getGitHubIdentity}. */
  getGithubIdentity(
    ...args: Parameters<GezelClient['getGitHubIdentity']>
  ): ReturnType<GezelClient['getGitHubIdentity']> {
    return this.getGitHubIdentity(...args);
  }

  /** @deprecated Use {@link GezelClient.listGitHubRepos}. */
  listGithubRepos(
    ...args: Parameters<GezelClient['listGitHubRepos']>
  ): ReturnType<GezelClient['listGitHubRepos']> {
    return this.listGitHubRepos(...args);
  }

  /** @deprecated Use {@link GezelClient.previewGitHubRepo}. */
  previewGithubRepo(
    ...args: Parameters<GezelClient['previewGitHubRepo']>
  ): ReturnType<GezelClient['previewGitHubRepo']> {
    return this.previewGitHubRepo(...args);
  }

  /** @deprecated Use {@link GezelClient.gitHubLogout}. */
  githubLogout(
    ...args: Parameters<GezelClient['gitHubLogout']>
  ): ReturnType<GezelClient['gitHubLogout']> {
    return this.gitHubLogout(...args);
  }
}

/** `?a=1&b=2` from a request's defined fields; empty when it has none. */
function listingQuery(
  listing: KnowledgeListing & { offset?: number; limit?: number; around?: string },
): string {
  const params = new URLSearchParams();
  if (listing.topicId) params.set('topic', listing.topicId);
  if (listing.offset) params.set('offset', String(listing.offset));
  if (listing.limit) params.set('limit', String(listing.limit));
  if (listing.descendants === false) params.set('descendants', '0');
  if (listing.around) params.set('around', listing.around);
  if (listing.filter) params.set('filter', JSON.stringify(listing.filter));
  if (listing.spatial) params.set('spatial', JSON.stringify(listing.spatial));
  const query = params.toString();
  return query ? `?${query}` : '';
}

function queryString(req: object): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(req)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const qs = query.toString();
  return qs ? `?${qs}` : '';
}

function toolsetsQueryString(scope: ToolsetsScope): string {
  if (scope.kind === 'shared') return 'scope=shared';
  if (scope.kind === 'system') return 'scope=system';
  if (scope.kind === 'project')
    return `scope=project&project=${encodeURIComponent(scope.projectId)}`;
  return `scope=gezel&gezel=${encodeURIComponent(scope.gezelId)}`;
}
import type { PageImportAvailability, PageImportedFile } from '@bendyline/gezel';
