import { KnowledgeLocationSchema } from '@bendyline/gezk';
import { z } from 'zod';
import { PoppetjeSchema } from '../poppetje/schema.js';
import {
  PROJECT_ICON_BRIEF_MAX_CHARS,
  PROJECT_ICON_SVG_MAX_CHARS,
  ProjectIconIdSchema,
} from '../project-icons.js';
import { MEMORY_KINDS } from '../runtime/memory-markdown.js';
import { OUTCOME_TEAMMATE_SLUGS } from '../task-strategy.js';
import {
  AmbientDashboardDisplayTargetSchema,
  AmbientDashboardResolutionSchema,
  AmbientDashboardStyleSchema,
  AmbientDashboardThemeSchema,
} from './ambient-dashboard.js';
import {
  type GitAbandonMergeResponse,
  GitAbandonMergeResponseSchema,
  type GitAiMergeRequest,
  GitAiMergeRequestSchema,
  type GitAiMergeResponse,
  GitAiMergeResponseSchema,
  type GitBranchSwitchRequest,
  GitBranchSwitchRequestSchema,
  type GitBranchesResponse,
  GitBranchesResponseSchema,
  type GitChangeKind,
  GitChangeKindSchema,
  type GitChangesResponse,
  GitChangesResponseSchema,
  type GitCloneResponse,
  GitCloneResponseSchema,
  type GitCommitDetailResponse,
  GitCommitDetailResponseSchema,
  type GitCommitRequest,
  GitCommitRequestSchema,
  type GitCommitResponse,
  GitCommitResponseSchema,
  type GitCompleteMergeRequest,
  GitCompleteMergeRequestSchema,
  type GitCompleteMergeResponse,
  GitCompleteMergeResponseSchema,
  type GitConflictFile,
  GitConflictFileSchema,
  type GitConflictKind,
  GitConflictKindSchema,
  type GitConflictVersionsResponse,
  GitConflictVersionsResponseSchema,
  type GitDiscardRequest,
  GitDiscardRequestSchema,
  type GitDiscardResponse,
  GitDiscardResponseSchema,
  type GitFetchResponse,
  GitFetchResponseSchema,
  type GitFileDiffResponse,
  GitFileDiffResponseSchema,
  type GitHubCheckStatusResponse,
  GitHubCheckStatusResponseSchema,
  type GitHubCreateCommentRequest,
  GitHubCreateCommentRequestSchema,
  type GitHubCreateCommentResponse,
  GitHubCreateCommentResponseSchema,
  type GitHubCreatePullRequest,
  GitHubCreatePullRequestSchema,
  type GitHubCreatePullResponse,
  GitHubCreatePullResponseSchema,
  type GitHubCredentialSource,
  type GitHubPullComment,
  GitHubPullCommentSchema,
  type GitHubPullDetail,
  GitHubPullDetailSchema,
  type GitHubPullDiffResponse,
  GitHubPullDiffResponseSchema,
  type GitHubPullFile,
  GitHubPullFileSchema,
  type GitHubPullSummary,
  GitHubPullSummarySchema,
  type GitHubWorkflowRun,
  GitHubWorkflowRunSchema,
  type GitLogEntry,
  GitLogEntrySchema,
  type GitLogResponse,
  GitLogResponseSchema,
  type GitMergeStateResponse,
  GitMergeStateResponseSchema,
  type GitPushResponse,
  GitPushResponseSchema,
  type GitResolveConflictRequest,
  GitResolveConflictRequestSchema,
  type GitResolveConflictResponse,
  GitResolveConflictResponseSchema,
  type GitStatusResponse,
  GitStatusResponseSchema,
  type GitSuggestMessageResponse,
  GitSuggestMessageResponseSchema,
  type GitSyncResponse,
  GitSyncResponseSchema,
  type GitSyncState,
  GitSyncStateSchema,
  type GitWorkingChange,
  GitWorkingChangeSchema,
  type ListGitHubPullCommentsResponse,
  ListGitHubPullCommentsResponseSchema,
  type ListGitHubPullFilesResponse,
  ListGitHubPullFilesResponseSchema,
  type ListGitHubPullsResponse,
  ListGitHubPullsResponseSchema,
  type ListGitHubWorkflowRunsResponse,
  ListGitHubWorkflowRunsResponseSchema,
} from './api/git.js';
import { ChannelsConfigSchema } from './channels.js';
import { GezelCharacterSchema } from './character.js';
import { ClaudePermissionModeSchema } from './claude.js';
import { CodexPermissionModeCompatSchema, CodexPermissionModeSchema } from './codex.js';
import { CraftbookSuggestionSchema } from './craftbook.js';
import { DiffpackSummarySchema } from './diffpack.js';
import { Ds4ConfigSchema } from './ds4-config.js';
import { EntityIdSchema } from './entity-id.js';
import { FileGlobSchema } from './file-glob.js';
import { FileReviewIssueSeveritySchema, FileReviewWireSchema } from './file-review.js';
import { FileTurnIntentSchema } from './file-turn-intent.js';
import {
  GezappDependencySchema,
  GezappEmbeddedKindSchema,
  GezappManifestSchema,
} from './gezapp.js';
import {
  ChatMessageSchema,
  GezelDetailSchema,
  GezelGenderSchema,
  GezelSummarySchema,
  GezelTraitSchema,
  ProviderNameSchema,
} from './gezel.js';
import { GezelGrowthStateSchema } from './growth.js';
import { HarnessToolsConfigSchema } from './harness-tools.js';
import { KnowledgeNotSearchedSchema, ProjectKnowledgeCatalogsSchema } from './knowledge.js';
import { LlamaCppV4ConfigResetSchema, LlamaCppV4ConfigSchema } from './llama-cpp-config.js';
import { LookoutDailyCeilingsConfigSchema } from './lookout.js';
import { ModelServersSchema } from './model-servers.js';
import { ChatModelTuningSchema } from './model-tuning.js';
import { NativeEngineNameSchema } from './native-engines.js';
import { NotificationsConfigSchema } from './notifications.js';
import {
  NpmPackageNameSchema,
  NpmRegistryPackageRequestSchema,
  NpmRegistryVersionSchema,
} from './npm-package.js';
import { CloudAudioEngineSchema, OpenRouterConfigSchema } from './openrouter.js';
import {
  HttpsOriginSchema,
  PROJECT_VIEW_ID_PATTERN,
  ProjectDetailSchema,
  ProjectGitHubSchema,
  ProjectManagedWorkspaceWritePolicySchema,
  ProjectModeSchema,
  ProjectNudgeConfigSchema,
  ProjectSchema,
  ProjectTabVisibilitySchema,
  ProjectTypeProvenanceSchema,
  type ProjectZodSchema,
} from './project.js';
import { PromptDraftConfigSchema } from './prompt-draft.js';
import {
  NpmInstallApprovalDecisionSchema,
  QuestionSchema,
  RequestedPermissionSchema,
} from './question.js';
import { RecognitionModeSchema } from './recognition.js';
import { ReferenceFileLocationRequestSchema } from './reference-file-location.js';
import { RetrievalPolicySchema, RetrievalSourceSchema } from './retrieval.js';
import { SecurityPolicySchema } from './security-policy.js';
import { ExpectedDeliverableSchema, ExternalRequestDiagnosticsSchema } from './session.js';
import { TaskRefSchema } from './task.js';
import { TuningProfileIdSchema } from './tuning-profile-registry.js';

export * from './api/code-intel.js';
export * from './api/completions.js';
export * from './api/file-map.js';
export * from './api/project-views.js';
export * from './api/git.js';
export * from './api/issue-triage.js';
export * from './api/security-intel.js';

/**
 * Runtime responsibility of a gezeld process.
 *
 * `legacy-full` is intentionally retained for rolling upgrades: machine
 * services installed by older releases own both product data and inference,
 * while new installs split those responsibilities between a per-user daemon
 * and a machine-wide engine broker.
 */
export const ServiceRoleSchema = z.enum(['user', 'machine-engine', 'legacy-full']);
export type ServiceRole = z.infer<typeof ServiceRoleSchema>;

/**
 * Process-wide semantic-search (embedding pipeline) health. `disabled` is
 * sticky for the daemon's lifetime (model unloadable, kill switch);
 * `unavailable` is a transient load failure behind a retry cooldown —
 * "retrying automatically" is honest copy for it. Returned by `/api/health`
 * and attached to every project's `/index/status`.
 */
export const EmbeddingsHealthSchema = z.object({
  status: z.enum(['cold', 'warming', 'ready', 'disabled', 'unavailable']),
  reason: z.string().optional(),
});
export type EmbeddingsHealth = z.infer<typeof EmbeddingsHealthSchema>;

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  version: z.string(),
  /** Semantic-search pipeline health for this daemon process. */
  embeddings: EmbeddingsHealthSchema.optional(),
  serviceRole: ServiceRoleSchema.optional(),
  /** Present on user daemons that can route native work to the shared broker. */
  machineEngineConnected: z.boolean().optional(),
  startedAt: z.string(),
  nodeVersion: z.string().optional(),
  platform: z.string().optional(),
  /** The daemon's own pid; `gezel stop` compares it with `runtime/pid` before killing. */
  pid: z.number().int().positive().optional(),
  /**
   * `app` when the desktop app owns this daemon's lifetime: it runs inside
   * Electron or the supervisor spawned it. `gezel stop` brakes such a daemon
   * instead of killing it.
   */
  hostedBy: z.enum(['app', 'standalone']).optional(),
  /**
   * Backend the supervisor selected for the bundled llama-server on this
   * launch — `cuda`, `vulkan`, `metal`, or `cpu`. Set by the Electron
   * supervisor in `packages/app/src/supervisor/index.ts` before the
   * service starts. Undefined when launched outside a supervisor or
   * when no llama-cpp binary was bundled. The Home tab uses this to
   * label the on-device engine ("using Nvidia GPU…" / "using GPU…" /
   * "using CPU…") so the user sees what's actually running.
   */
  llamaCppBackend: z.enum(['cuda', 'rocm', 'vulkan', 'metal', 'cpu']).optional(),
  /**
   * What the hardware probe found, **independent of any user override**.
   * Same enum as `llamaCppBackend`. When the user has pinned
   * `config.llamaCppBackendOverride` (e.g. to `cpu` to downgrade from a
   * misbehaving CUDA install), `llamaCppBackend` reflects the pinned
   * choice while `llamaCppDetectedBackend` keeps reporting what the
   * machine actually supports. The Settings dropdown uses this to offer
   * the full set of available downgrades — without it, picking "CPU
   * only" hides the GPU options and the user can't switch back.
   *
   * Undefined when no probe ran (non-supervisor launch).
   */
  llamaCppDetectedBackend: z.enum(['cuda', 'rocm', 'vulkan', 'metal', 'cpu']).optional(),
  /**
   * Best-effort guess of the host's primary GPU vendor, **independent
   * of which llama-server backend was selected**. Set when the
   * supervisor's probe identified an `amd` / `nvidia` / `intel` GPU
   * via PCI sysfs (Linux) or vendor driver DLLs (Windows). The Home
   * tab uses this to label the engine more precisely — e.g. an AMD
   * Radeon user on the Vulkan backend reads "AMD GPU" instead of the
   * generic "GPU." Undefined when no vendor could be identified
   * (macOS, headless containers, exotic GPU drivers).
   */
  llamaCppDetectedVendor: z.enum(['amd', 'nvidia', 'intel']).optional(),
  /**
   * Backends whose bundled build crashed on this machine before the
   * engine ever became ready, and which backend resolution therefore
   * routed around this launch.
   *
   * Distinct from a user pin, and the distinction matters: with a pin,
   * `llamaCppBackend` differs from `llamaCppDetectedBackend` because the
   * user asked for that. Here it differs because a build we shipped does
   * not run on their hardware — which they did not ask for, cannot infer
   * from the two backend fields alone, and would otherwise only notice as
   * an unexplained drop in speed.
   *
   * Empty/undefined in the normal case. Entries clear themselves when the
   * offending binary is replaced (see `llama-quarantine.ts`).
   */
  llamaCppQuarantinedBackends: z
    .array(z.enum(['cuda', 'rocm', 'vulkan', 'metal', 'cpu']))
    .optional(),
  /**
   * Whether a `ds4-server` binary resolved for this host — the honest answer
   * to "can DwarfStar run here", since it ships exactly one build per
   * supported platform (Metal on darwin-arm64, CUDA on linux-x64/arm64,
   * nothing on darwin-x64 or win32) and `discoverNativeBinaries` only stamps
   * `GEZEL_DS4_SERVER_BIN` when that build is actually on disk. An operator
   * pointing the env var at their own build counts too, which is correct: it
   * still means a ds4 engine exists on this machine.
   *
   * Reported because the client had no way to ask. The ds4 Settings panel
   * classified the device from `navigator.platform` alone, so **every** Linux
   * machine — DGX Spark included — read "requires NVIDIA / CUDA" while the
   * llama.cpp tab beside it correctly reported `cuda` from a real probe.
   *
   * Deliberately sent as an explicit `false` rather than omitted when absent:
   * the client must tell "no ds4 build for this host" (a verdict) apart from
   * "this daemon predates the field" (unknown), and those collapse into one
   * if falsy values are dropped. Pair it with `llamaCppDetectedBackend` /
   * `llamaCppDetectedVendor` on Linux — the binary proves the build exists,
   * the probe proves the NVIDIA driver does.
   */
  ds4ServerBundled: z.boolean().optional(),
  /**
   * Whether the daemon may create child processes, probed once at boot.
   *
   * `denied` is a whole-daemon condition rather than one feature's problem:
   * local engines, GPU detection, the stdio MCP server, sandboxed scripts,
   * package installs and git are all child processes, so the user sees a
   * half-dozen unrelated-looking failures with one cause. It is reported
   * here — on health, next to the engine fields — because the client that
   * needs to explain it is the same one already reading them.
   *
   * Windows-only; `undefined` elsewhere and on daemons predating the probe.
   * A denied token cannot be repaired by the daemon: it comes from the
   * service registration, so the only correct response is to say so.
   */
  childProcessSpawn: z.enum(['ok', 'denied']).optional(),
  /**
   * The Windows script container (Microsoft MXC), as the daemon's own probe
   * found it. `probing` at boot, then `active`, `unavailable` (with the
   * reason the probe gave: no launcher, an older Windows, a session with no
   * usable desktop) or `disabled` (the Settings switch or `GEZEL_MXC=off`).
   *
   * Windows-only; `undefined` elsewhere, on the machine-engine role, and on
   * daemons predating the container.
   */
  scriptSandbox: z
    .object({
      boundary: z.literal('windows-mxc'),
      state: z.enum(['active', 'disabled', 'unavailable', 'probing']),
      reason: z.string().optional(),
      tier: z.string().optional(),
    })
    .optional(),
  /**
   * The HTTP contract generation this daemon speaks (`current`) and the
   * oldest one it still serves (`floor`). See `GEZEL_API_GENERATION`.
   *
   * Answers a question `version` cannot: whether a client built separately
   * from this daemon can safely use it. The store builds need that, since
   * they connect to whatever service the user already installed and cannot
   * replace it — their only alternative is running their own.
   *
   * Absence is itself a verdict, not silence: a daemon predating this field
   * is older than any generation a store build knows, so a client reading
   * `undefined` must treat it as incompatible rather than assume the best.
   * Optional in the schema only so older clients keep parsing.
   */
  apiCompat: z
    .object({
      floor: z.number().int(),
      current: z.number().int(),
    })
    .optional(),
  /**
   * Local image generation for apps (`/v1/images/*`). Present on hosts that
   * serve those routes; `available` says whether an engine can render here.
   * An app asks for the `images` scope only when the field is present, so a
   * daemon predating it never sees a scope it would refuse.
   */
  images: z.object({ available: z.boolean() }).optional(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/**
 * Live memory pool used by local inference.
 *
 * `unified` covers Apple Silicon and other UMA devices where the accelerator
 * and CPU share system memory. `ram` is the same physical pool, but selected
 * because the active local backend is CPU-only rather than GPU-accelerated.
 */
export const MachineMemoryKindSchema = z.enum(['vram', 'unified', 'ram']);
export type MachineMemoryKind = z.infer<typeof MachineMemoryKindSchema>;

/**
 * One local chat-model replica group holding a capacity reservation.
 * Aggregated per (provider, model) so clones of the same model read as one
 * row with `replicaCount > 1` rather than N indistinguishable lines.
 */
export const ResidentEngineModelSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
  /** Broker reservation summed across this model's replicas. */
  reservedBytes: z.number().nonnegative(),
  replicaCount: z.number().int().positive(),
});
export type ResidentEngineModel = z.infer<typeof ResidentEngineModelSchema>;

export const GpuProcessOwnerSchema = z.enum([
  'machine-engine',
  'app-engine',
  'development-engine',
  'gezel-engine',
  'external',
]);
export type GpuProcessOwner = z.infer<typeof GpuProcessOwnerSchema>;

/** Driver accounting for one process holding GPU-local memory. */
export const GpuProcessMemorySchema = z.object({
  pid: z.number().int().positive(),
  name: z.string().optional(),
  /** Windows adapter identity parsed from the process-counter instance. */
  adapterLuid: z.string().optional(),
  /** Historical wire name; Windows resident-local samples also use this field. */
  dedicatedBytes: z.number().nonnegative(),
  owner: GpuProcessOwnerSchema,
});
export type GpuProcessMemory = z.infer<typeof GpuProcessMemorySchema>;

/** Live unload policy for one supervised local-model replica. */
export const LocalEngineLifecycleSchema = z.object({
  provider: z.string(),
  modelId: z.string(),
  replicaIdx: z.number().int().nonnegative(),
  running: z.boolean(),
  active: z.boolean(),
  pid: z.number().int().positive().optional(),
  lastUsedAt: z.number().nonnegative().nullable(),
  unloadAt: z.number().nonnegative().nullable(),
  idleTimeoutMs: z.number().nonnegative(),
  releaseReason: z.enum(['idle', 'memory-pressure']).nullable(),
});
export type LocalEngineLifecycle = z.infer<typeof LocalEngineLifecycleSchema>;

/**
 * Lightweight, authenticated machine-memory telemetry for status surfaces.
 *
 * On macOS, `gezelBytesObserved` is the combined physical footprint of gezeld,
 * every process it started (tool servers, agent CLIs, engines), same-home
 * engines, and the desktop app hosting it — the metric Activity Monitor uses,
 * including Metal-backed allocations. Read through the machine engine, the
 * person's own daemon and app are added to that engine's reading. On Windows, the bundled device-health helper uses
 * the OS GPU Process Memory counters; on NVIDIA Linux it uses NVML process
 * accounting to attribute dedicated VRAM to supervised engine PIDs.
 *
 * `engineReservedBytes` stays separate: it is capacity planning, not observed
 * use, and it is NOT a quantity of this pool. Attributing it to the pool once
 * pegged a 32 GiB card at 100% because three resident models had reserved
 * 50 GiB against a budget spanning VRAM and system RAM.
 */
export const MachineMemoryUsageSchema = z.object({
  kind: MachineMemoryKindSchema,
  totalBytes: z.number().nonnegative(),
  usedBytes: z.number().nonnegative().nullable(),
  /** Portable reservation + daemon-RSS fallback estimate. */
  gezelBytesEstimated: z.number().nonnegative(),
  /** Observed Gezel process footprint when the platform exposes it. */
  gezelBytesObserved: z.number().nonnegative().nullable(),
  /** Windows process attribution is reconciled to the pool and remains approximate. */
  processAttributionKind: z.enum(['measured', 'estimated']).optional(),
  /** Gezel daemon + local-engine runtime overhead within the attributed total. */
  gezelInfraBytes: z.number().nonnegative(),
  /** Loaded model parameters, estimated from the installed model payloads. */
  gezelModelWeightsBytes: z.number().nonnegative(),
  /** KV cache, inference buffers, and other model working-set overhead. */
  gezelModelCacheBytes: z.number().nonnegative(),
  /** Capacity-broker reservation for local chat-model replicas. */
  engineReservedBytes: z.number().nonnegative(),
  /**
   * Total model budget `engineReservedBytes` is measured against. On a
   * discrete card that budget spans VRAM *plus* a system-RAM share, so it is
   * routinely larger than `totalBytes` — render the reservation against this,
   * never as a fraction of the pool. Null when no local-engine pool is
   * running or the budget is not enforced.
   */
  engineBudgetBytes: z.number().nonnegative().nullable(),
  /**
   * The memory pools behind `engineBudgetBytes`. Optional for compatibility
   * with daemons that predate the split. This describes capacity planning,
   * not measured placement: a reservation may use either pool depending on
   * the model and backend.
   */
  enginePools: z
    .object({
      kind: z.enum(['unified', 'discrete-gpu', 'system-ram']),
      vramBytes: z.number().nonnegative(),
      ramShareBytes: z.number().nonnegative(),
      fastBytes: z.number().nonnegative(),
    })
    .nullable()
    .optional(),
  /**
   * Whether co-resident models may use the system-RAM share of a discrete
   * GPU host's combined budget. Optional for compatibility with older engine
   * owners; when false, additional models serialize at coResidencyBytes.
   */
  engineRamSpillover: z
    .object({
      allowed: z.boolean(),
      auto: z.boolean(),
      overridden: z.boolean(),
      coResidencyBytes: z.number().nonnegative(),
    })
    .optional(),
  /** The resident models behind `engineReservedBytes`. */
  residentModels: z.array(ResidentEngineModelSchema),
  /** Running supervised replicas and their next policy deadline. */
  engineLifecycles: z.array(LocalEngineLifecycleSchema).optional(),
  /** GPU-local process attribution, when the OS exposes trustworthy counters. */
  gpuProcesses: z.array(GpuProcessMemorySchema).optional(),
  gezelEngineProcessCount: z.number().int().nonnegative(),
  orphanedGezelEngineProcessCount: z.number().int().nonnegative(),
  otherBytes: z.number().nonnegative().nullable(),
  /** Reclaimable file cache, when the host exposes it separately from used RAM. */
  cachedBytes: z.number().nonnegative().nullable().optional(),
  freeBytes: z.number().nonnegative().nullable(),
  sampledAt: z.string(),
  source: z.enum(['device-health', 'system-memory', 'capacity-only']),
  deviceNames: z.array(z.string()),
});
export type MachineMemoryUsage = z.infer<typeof MachineMemoryUsageSchema>;

/**
 * Preflight a user-approved batch of model downloads against the filesystem
 * that owns Gezel's writable model store. The response deliberately names the
 * location generically: absolute service paths are not renderer data.
 */
export const ModelDownloadPreflightRequestSchema = z.object({
  sizeBytes: z
    .number()
    .int()
    .positive()
    .max(10 * 1024 ** 4),
});
export type ModelDownloadPreflightRequest = z.infer<typeof ModelDownloadPreflightRequestSchema>;

export const ModelDownloadPreflightResponseSchema = z.object({
  known: z.boolean(),
  ok: z.boolean(),
  freeBytes: z.number().nonnegative(),
  requiredBytes: z.number().positive(),
  storageLocation: z.literal('Gezel model storage'),
});
export type ModelDownloadPreflightResponse = z.infer<typeof ModelDownloadPreflightResponseSchema>;

/**
 * Shareable machine profile for a user-authored bug report.
 *
 * The contract of this shape is that every field is safe to paste into a
 * PUBLIC GitHub issue: no absolute paths, no hostname, no username, no
 * session/gezel/project identifiers, no prompts, no transcripts, no log
 * tails, no credentials.
 *
 * GPU card model names ARE included. "NVIDIA GeForce RTX 4070" is a hardware
 * SKU, not an identifier — no serial, no UUID, no bus address — and it is the
 * single most triage-relevant fact for the native-engine crash class this
 * report exists to capture.
 *
 * The route parses its response through this schema on the way out, so a
 * field the handler assembles but does not declare here is stripped rather
 * than shipped. That strip is the privacy boundary, not a formality: adding
 * a field here is the deliberate act that the route's guard test watches.
 */
export const SystemDiagnosticsSchema = z.object({
  version: z.string(),
  sampledAt: z.string(),
  runtime: z.object({
    nodeVersion: z.string(),
    platform: z.string(),
    arch: z.string(),
    /** `os.release()` — kernel/build string, e.g. `24.5.0`, `10.0.26100`. */
    osRelease: z.string(),
    /** Native-binary subtree key, e.g. `darwin-arm64`. Null off shipped targets. */
    platformKey: z.string().nullable(),
  }),
  hardware: z.object({
    totalRamBytes: z.number().nonnegative(),
    gpuVramBytes: z.number().nonnegative().nullable(),
    gpuMemoryKind: z.enum(['discrete', 'integrated', 'unified', 'none', 'unknown']).optional(),
    /** Fast memory: VRAM on a discrete card, a RAM fraction otherwise. */
    usableBytes: z.number().nonnegative(),
    /**
     * What the capacity broker admits across every pool. Differs from
     * `usableBytes` on a discrete card (VRAM plus a system-RAM share), and a
     * memory bug report is unreadable without knowing which of the two a
     * refusal was measured against.
     */
    budgetBytes: z.number().nonnegative().optional(),
    source: z.enum([
      'darwin-unified',
      'gpu-nvidia',
      'gpu-vulkan',
      'gpu-integrated',
      'system-ram-fallback',
    ]),
    gpuVendor: z.enum(['amd', 'nvidia', 'intel']).optional(),
    /** Prose sentence — the same copy local-model onboarding shows. */
    description: z.string(),
    tier: z.enum(['tiny', 'small', 'medium', 'large']),
    /** Card model names as the engine reports them. No bus ids, no serials. */
    gpuDevices: z.array(
      z.object({
        name: z.string(),
        totalMiB: z.number().nonnegative(),
        computeCapability: z.string().optional(),
        driverVersion: z.string().optional(),
      }),
    ),
  }),
  engine: z.object({
    nativeRelease: z.string(),
    nativePinned: z.boolean(),
    /** Engine names resolvable by this daemon. Names only — never paths. */
    installedEngines: z.array(NativeEngineNameSchema),
    llamaCppBackend: z.enum(['cuda', 'rocm', 'vulkan', 'metal', 'cpu']).optional(),
    llamaCppDetectedBackend: z.enum(['cuda', 'rocm', 'vulkan', 'metal', 'cpu']).optional(),
    llamaCppBackendOverride: z.enum(['auto', 'cuda', 'rocm', 'vulkan', 'metal', 'cpu']).optional(),
    /** From `gezel-llama-build.json` beside the binary. */
    llamaCppRevision: z.string().optional(),
    llamaCppBuildBackend: z.string().optional(),
    cudaArchitectures: z.array(z.string()).optional(),
    cudaToolkit: z.string().optional(),
  }),
  models: z.object({
    defaultProvider: ProviderNameSchema,
    defaultModel: z.string().optional(),
    /**
     * Local chat models installed on this daemon. Catalog ids only, and
     * deliberately excluding Ollama: Ollama tags are user-authored
     * (`acme-corp/internal-7b:latest`) and can name an employer.
     */
    installed: z.array(
      z.object({
        id: z.string(),
        provider: z.enum(['llama-cpp', 'mlx', 'ds4']),
        parameterSize: z.string().optional(),
      }),
    ),
  }),
  /**
   * Local engines currently resident, with what each ACTUALLY granted at
   * launch. `contextPerSlot` is the one-glance answer to "is this model
   * looping because its window is smaller than its prompt?" — the field
   * support asks for first on any small-model misbehavior report. Catalog
   * ids and engine names only, never paths. Collected fresh on every
   * request (engines start and stop between dialog openings); absent when
   * no local engine is up.
   */
  localEngines: z
    .array(
      z.object({
        provider: z.enum(['llama-cpp', 'mlx', 'ds4']),
        /** Catalog id the engine launched with. */
        model: z.string().optional(),
        pid: z.number().optional(),
        startedAt: z.string().optional(),
        /** Per-slot context window in tokens — the granted working window. */
        contextPerSlot: z.number().optional(),
        /** Total context across slots (`--ctx-size`). */
        contextTotal: z.number().optional(),
        slots: z.number().optional(),
        kvCacheType: z.string().optional(),
        backend: z.string().optional(),
      }),
    )
    .optional(),
});
export type SystemDiagnostics = z.infer<typeof SystemDiagnosticsSchema>;

/**
 * Identity card for a running daemon: which home it serves, whether that
 * home has ever actually been used, and what it has resident right now.
 *
 * `GET /api/system/home`. Two audiences:
 *
 *   1. The Electron supervisor's home-preference decision. A machine
 *      service whose home was never used must not win over a per-user
 *      home full of real gezels and projects — adopting it presents an
 *      empty app. The supervisor asks this endpoint before committing.
 *   2. Humans debugging split-home installs. The machine home's config
 *      and state directories are ACL-private to the service identity, so
 *      without this endpoint there is no way to see which home, model,
 *      or config a machine daemon is actually serving.
 *
 * Deliberately separate from {@link SystemDiagnosticsSchema}: that schema
 * is the privacy boundary for public GitHub bug reports and must never
 * carry home paths; this one exists precisely to name them, and stays on
 * the authenticated local API.
 *
 * `usage.everUsed` is structural evidence ("a person worked here"), not
 * `config.firstRunCompleted` — the first-run bootstrap sets that flag on
 * every daemon boot, including headless machine services no human has
 * ever seen. Gezel count is bootstrap noise too (the whole system crew is
 * auto-created); a persisted session or a project beyond the auto-created
 * `default` is what only ever comes from use.
 */
export const SystemHomeInfoSchema = z.object({
  home: z.string(),
  /** `machine` when the daemon runs under the system service identity. */
  scope: z.enum(['machine', 'user']),
  version: z.string(),
  startedAt: z.string(),
  firstRunCompleted: z.boolean(),
  usage: z.object({
    gezelCount: z.number().int().nonnegative(),
    projectCount: z.number().int().nonnegative(),
    sessionCount: z.number().int().nonnegative(),
    everUsed: z.boolean(),
  }),
  provider: ProviderNameSchema.optional(),
  defaultModel: z.string().optional(),
  memory: z.object({
    totalBytes: z.number().nonnegative(),
    freeBytes: z.number().nonnegative(),
  }),
  /** Local engines currently holding capacity reservations. */
  engines: z.array(
    z.object({
      key: z.string(),
      residentBytes: z.number().nonnegative(),
    }),
  ),
});
export type SystemHomeInfo = z.infer<typeof SystemHomeInfoSchema>;

/**
 * Non-secret metadata about the user's GitHub auth state. The token itself
 * lives in the SecretStore (see `applyCredentialPatch`); this slot holds
 * the parts the UI wants to render without unmasking the token (login,
 * granted scopes, when it was acquired, whether it came from OAuth or a
 * manually-pasted PAT). Written by the OAuth device-flow completion
 * handler and cleared by sign-out.
 */
export const GitHubAuthMetaSchema = z.object({
  kind: z.enum(['pat', 'oauth']),
  login: z.string().optional(),
  name: z.string().optional(),
  avatarUrl: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  acquiredAt: z.string().optional(),
});
export type GitHubAuthMeta = z.infer<typeof GitHubAuthMetaSchema>;

/**
 * Per-scope external roots for folder externalization. When a field is
 * set, that scope's content lives outside `~/.gezel/` (e.g. on a
 * OneDrive folder so it syncs across machines and gets backed up).
 *
 * The path resolver in `paths.ts` consumes this on every per-scope
 * helper call. Some subdirectories deliberately stay local even when
 * their parent scope is externalized — see the `*LocalDir` helpers in
 * `paths.ts` for the exhaustive list. Configured via Settings → Folders;
 * mutated only by the move worker (the `PUT /api/config` route rejects
 * direct writes to this field — restart-required).
 */
export const ExternalFoldersSchema = z.object({
  documents: z.string().min(1).optional(),
  gezels: z.string().min(1).optional(),
  projects: z.string().min(1).optional(),
});
export type ExternalFolders = z.infer<typeof ExternalFoldersSchema>;

export { type SecurityPolicy, SecurityPolicySchema } from './security-policy.js';

/**
 * Admission policy for sustained native accelerator workloads.
 *
 * The policy is intentionally vendor-neutral. Runtime probes may obtain richer
 * telemetry from NVIDIA SMI, AMD SMI, ROCm SMI, or a future platform adapter,
 * but the decision surface stays the same for CUDA, Vulkan, ROCm, and Metal.
 * Missing telemetry is allowed by default so unsupported consumer devices do
 * not lose all on-device functionality; safety-sensitive unattended runs can
 * opt into `onTelemetryFailure: 'block'`.
 */
export const DeviceSafetyPolicySchema = z.object({
  mode: z.enum(['off', 'observe', 'guard']).optional(),
  maxStartTemperatureC: z.number().min(40).max(110).optional(),
  resumeTemperatureC: z.number().min(35).max(105).optional(),
  minThermalMarginC: z.number().min(0).max(40).optional(),
  pollIntervalMs: z.number().int().min(500).max(60_000).optional(),
  maxWaitMs: z.number().int().min(0).max(3_600_000).optional(),
  consecutiveHealthySamples: z.number().int().min(1).max(20).optional(),
  onTelemetryFailure: z.enum(['allow', 'block']).optional(),
});
export type DeviceSafetyPolicyConfig = z.infer<typeof DeviceSafetyPolicySchema>;

/**
 * Last-used document export settings.
 *
 * The UI keeps a localStorage cache for immediate toolbar rendering, but the
 * durable copy belongs in config.json because the embedded daemon may bind a
 * different loopback port on each launch (and localStorage is origin-scoped).
 */
export const DocumentExportOptionsSchema = z.object({
  format: z.enum(['docx', 'pdf', 'pptx', 'md', 'html']),
  themeId: z.string().min(1),
  transformStyle: z.string().min(1),
  pageSize: z.enum(['letter', 'a4']),
  htmlStyle: z.enum(['rendered', 'plain']),
  htmlBundle: z.enum(['single', 'zip']),
});
export type DocumentExportOptions = z.infer<typeof DocumentExportOptionsSchema>;

/**
 * How the document viewers lay out a file: the editor's View menu (outline,
 * previews, status bar, block tags, theme styling) and its Document/Block
 * choice. One choice for the whole app, not per file, and an absent field
 * is the editor's default (the outline starts hidden). Mirrors squisq's
 * `ViewPreferences`.
 *
 * Every field drops a value this build does not know rather than failing:
 * a config that fails its schema is left untouched and unreadable, and a
 * newer squisq can add a layout or theme mode an older build never saw.
 */
export const DocumentViewPreferencesSchema = z.object({
  outline: z.boolean().optional().catch(undefined),
  inlinePreview: z.boolean().optional().catch(undefined),
  showStatusBar: z.boolean().optional().catch(undefined),
  blockTagVisibility: z.enum(['none', 'active', 'always']).optional().catch(undefined),
  themeInheritance: z.enum(['none', 'fonts', 'fonts-colors']).optional().catch(undefined),
  layoutMode: z.enum(['document', 'block', 'timeline']).optional().catch(undefined),
});
export type DocumentViewPreferences = z.infer<typeof DocumentViewPreferencesSchema>;

/**
 * How the managed llama.cpp engine chooses its per-turn context window.
 *
 * `adaptive` keeps Gezel's practical model/tuning target and may reduce a
 * larger requested window after reducing concurrency. `model-max` requests
 * the model's advertised native window and treats that full window as a hard
 * admission requirement: concurrency may fall, but context may not.
 */
export const LlamaCppContextSizingSchema = z.enum(['adaptive', 'model-max']);
export type LlamaCppContextSizing = z.infer<typeof LlamaCppContextSizingSchema>;
export const LlamaCppContextSizingResponseSchema = z.object({
  policy: LlamaCppContextSizingSchema,
});
export type LlamaCppContextSizingResponse = z.infer<typeof LlamaCppContextSizingResponseSchema>;

const LlamaCppBackendNameSchema = z.enum(['cuda', 'rocm', 'vulkan', 'metal', 'cpu']);

/**
 * `/api/engines/llama-cpp/quarantine` — llama-server builds the engine owner
 * has switched off on this machine after they crashed while starting (see
 * `llama-quarantine.ts`). Lists only entries for the build on disk now; one
 * whose binary an update replaced no longer applies and is left out.
 */
export const LlamaCppQuarantineResponseSchema = z.object({
  entries: z.array(
    z.object({
      backend: LlamaCppBackendNameSchema,
      /** A signal (`SIGILL`), `exit:<code>` (`exit:0xc0000005`), or `cuda-unsupported-device`. */
      signal: z.string(),
      /** Technical explanation, for a "Technical details" disclosure. */
      reason: z.string(),
      /** ISO 8601 timestamp of the crash that completed the strikes. */
      at: z.string(),
      /**
       * Crashes in a row that switched the build off. Absent for entries
       * written before strikes, which switched it off on the first crash.
       */
      crashes: z.number().int().positive().optional(),
    }),
  ),
  /** Crashes in a row that quarantine a build. */
  strikeThreshold: z.number().int().positive(),
  /** The build the engine launches now, when one is resolved. */
  running: LlamaCppBackendNameSchema.optional(),
});
export type LlamaCppQuarantineResponse = z.infer<typeof LlamaCppQuarantineResponseSchema>;

/**
 * `/api/engines/llama-cpp/backend-health` — what the engine owner knows about
 * whether llama-server is getting the hardware this machine has. Each field
 * is present only while its condition holds, so an empty object is the
 * healthy answer. Owned by the process that launches the engines (proxied to
 * the machine engine in packaged installs), unlike `/api/health`.
 */
export const LlamaCppBackendHealthResponseSchema = z.object({
  /** The build the engine launches now. */
  running: LlamaCppBackendNameSchema.optional(),
  /**
   * Linux: the CUDA build was passed over because the NVIDIA driver cannot
   * run it. Re-checked on every launch, so a restart or a driver update
   * brings CUDA back by itself.
   */
  cudaBlocker: z
    .object({
      kind: z.enum(['module-not-loaded', 'restart-required', 'driver-too-old']),
      /** The installed driver (the library's version). */
      installed: z.string().optional(),
      /** The loaded kernel module, when it differs from `installed`. */
      loaded: z.string().optional(),
      /** The oldest driver the build accepts. */
      required: z.string().optional(),
      cudaToolkit: z.string().optional(),
      /** Technical explanation, for a "Technical details" disclosure. */
      detail: z.string(),
    })
    .optional(),
  /**
   * The ROCm build was passed over, so an AMD GPU runs the Vulkan build.
   * Usually `no-supported-gpu`: a Radeon outside the ROCm build's architecture
   * list, which Vulkan serves as it always did. `no-device-access` (Linux) is
   * the one a person can fix. Informational, never a notice.
   */
  rocmBlocker: z
    .object({
      kind: z.enum(['no-supported-gpu', 'no-device-access', 'probe-failed']),
      /** Technical explanation, for a "Technical details" disclosure. */
      detail: z.string(),
      /**
       * `no-device-access`: the account that cannot open `/dev/kfd`. A Linux
       * package install's shared engine runs as `gezel`, not as the person.
       */
      account: z.string().optional(),
    })
    .optional(),
  /**
   * The latest start of a GPU build ran without its GPU — every token on the
   * CPU. Cleared by a start that found it.
   */
  gpuUnused: z
    .object({
      backend: z.enum(['cuda', 'rocm', 'vulkan']),
      /** `init-failed`: CUDA or ROCm refused to start. `no-devices`: none usable. `not-loaded`: the GPU library never loaded. */
      reason: z.enum(['init-failed', 'no-devices', 'not-loaded']),
      /** The engine's own words, when it gave any. */
      detail: z.string().optional(),
      /** ISO 8601. */
      at: z.string(),
    })
    .optional(),
  /**
   * Windows: the on-device engines cannot start because this PC lacks the
   * Microsoft Visual C++ runtime they all import, which only the desktop
   * installer provides. Read from the engine's import table, so installing
   * the runtime clears it without a restart.
   */
  missingRuntime: z
    .object({
      /** The engines' architecture, which picks the download. */
      arch: z.enum(['arm64', 'x64']),
      /** The first runtime DLL Windows could not load. */
      dll: z.string(),
      /** Microsoft's redistributable installer for `arch`. */
      downloadUrl: z.string(),
      /** Technical explanation, for a "Technical details" disclosure. */
      detail: z.string(),
    })
    .optional(),
  /** Linux's out-of-memory killer stopped the engine since the engine owner started. */
  outOfMemory: z
    .object({
      count: z.number().int().positive(),
      /** ISO 8601 timestamp of the latest. */
      at: z.string(),
      /** The model that was running, when known. */
      model: z.string().optional(),
      /** True when the latest one hit while the model was loading. */
      whileStarting: z.boolean(),
    })
    .optional(),
});
export type LlamaCppBackendHealthResponse = z.infer<typeof LlamaCppBackendHealthResponseSchema>;

/**
 * Wire shapes for the per-model context override surface
 * (`/api/engines/:engine/model-context`). The response map is keyed by the
 * installed model id (engine is already in the route); values are per-turn
 * tokens.
 */
export const ModelContextOverridesResponseSchema = z.object({
  overrides: z.record(z.string(), z.number().int().positive()),
});
export type ModelContextOverridesResponse = z.infer<typeof ModelContextOverridesResponseSchema>;

/**
 * `contextTokens: null` returns the model to automatic sizing. The lower
 * bound matches the smallest window Gezel serves its tool surface with
 * (the constrained-host floor); the upper bound is a sanity cap of 4M —
 * launch-time resolution clamps to the model's native window regardless.
 */
export const ModelContextOverrideUpdateSchema = z.object({
  contextTokens: z.number().int().min(32_768).max(4_194_304).nullable(),
});
export type ModelContextOverrideUpdate = z.infer<typeof ModelContextOverrideUpdateSchema>;

/**
 * Remote model execution — serving a device's models to paired client devices
 * over the LAN. Named schema (not inline in {@link GezelConfigSchema}) because
 * the machine-engine broker's manage surface parses it standalone: the broker
 * has no `/api/config`, so `/v1/remote/manage/serving` is the only
 * reader/writer of the broker's own `remoteServing` key.
 */
export const RemoteServingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /**
   * Interface to bind the LAN listener to. Default `0.0.0.0`. Must be an IP
   * literal or empty; enforced at bind time in the serving controller rather
   * than as a zod refine — a schema failure fails the WHOLE config read at
   * boot, which must never brick an install over one hand-edited field.
   */
  bindAddress: z.string().optional(),
  /** Port for the LAN listener. Default 6229 (loopback stays on 6228). */
  port: z.number().int().positive().optional(),
  /**
   * Announce the listener over multicast DNS (`_gezel._tcp`) so devices on
   * the same network find it without typing an address. Default on while
   * serving; `false` keeps it unlisted (peers then need its address).
   */
  advertise: z.boolean().optional(),
  /**
   * How remote turns compete with this device's own local work in the
   * provider queue. `equal` (default) → interactive lane like local;
   * `below-local` → background lane so local always drains first;
   * `above-local` → remote favored.
   */
  priority: z.enum(['equal', 'below-local', 'above-local']).optional(),
  /** GB of model budget reserved for local work; remote loads can't evict into it. */
  reserveLocalGb: z.number().nonnegative().optional(),
  /** Catalog/model ids remote clients may use. Omit → all installed. */
  allowModels: z.array(z.string()).optional(),
  /** Per-tenant resource caps. */
  limits: z
    .object({
      maxConcurrentPerDevice: z.number().int().positive().optional(),
      maxChatPerDevice: z.number().int().positive().optional(),
      requestsPerMinute: z.number().int().positive().optional(),
    })
    .optional(),
});
export type RemoteServingConfig = z.infer<typeof RemoteServingConfigSchema>;

/** Balanced local-model retention: warm enough for follow-ups, short enough to return VRAM. */
export const DEFAULT_LOCAL_ENGINE_IDLE_TIMEOUT_MS = 5 * 60_000;

const GezelConfigObject = z.object({
  /** Default LLM provider. Missing → 'copilot' for backwards compatibility. */
  provider: ProviderNameSchema.optional(),
  /**
   * Compatibility preference for full-product daemons installed before the
   * service-role split. New desktop releases always attach the UI to a user
   * daemon and may independently use a machine-wide `machine-engine` broker.
   * In particular, `'per-user'` declines a legacy machine product home but
   * does not disable shared model downloads or GPU/RAM scheduling.
   *
   * Retained so rolling upgrades do not strand data or discard an existing
   * preference. A future project-level machine-wide storage choice is a
   * separate authorization/storage setting and must not reuse this field.
   */
  hosting: z.enum(['auto', 'machine-service', 'per-user']).optional(),
  /**
   * Supervisor Branch-1 remote mode: point this desktop shell at a
   * user-managed remote gezel daemon instead of running one locally. Read
   * RAW by the Electron supervisor before any daemon exists
   * (`supervisor/mode.ts` `readRemoteConfig` — bare JSON, not this schema);
   * declared here so Store writes round-trip it — an undeclared key is
   * stripped by `readConfig` and silently deleted on the next settings
   * save. The token is the remote daemon's first-party runtime credential
   * and rotates on every remote daemon start; a loopback-preserving tunnel
   * (SSH `-L` / Tailscale toward loopback) is the recommended transport —
   * see docs/remote-access.md. Deliberately absent from the
   * `GET /api/config` projection so the token never reflects to clients.
   */
  service: z.object({ url: z.string(), token: z.string() }).optional(),
  /**
   * Idle timeout (ms) before the supervisor stops a running local LLM engine
   * (llama-cpp, mlx, ds4) to free accelerator memory. Applied to local native
   * supervisors; the freeze stage fires at half this value when set. Default
   * 5 min. This clock measures time since the engine's last native request,
   * not the duration of the surrounding tool loop, so long generations remain
   * protected while turns parked on tools or a person can release VRAM. Floor
   * is 60s — anything lower starts thrashing the engine.
   */
  localEngineIdleTimeoutMs: z.number().int().min(60_000).optional(),
  /**
   * Cross-engine accelerator safety policy. `observe` records concerning
   * telemetry without delaying work; `guard` pauses admission until the device
   * cools and throttle signals clear. Defaults are resolved by the native
   * device-health module so the service and eval harness use identical rules.
   */
  deviceSafety: DeviceSafetyPolicySchema.optional(),
  /**
   * "Boring mode": when true, every UI surface, system prompt, and chat
   * event renders a gezel's `roleBasedName` (e.g. `visual-designer`)
   * instead of their friendly name (e.g. "Mira"). Titles like "Meester"
   * are dropped. Defaults to `false`.
   */
  roleBasedNameOnlyMode: z.boolean().optional(),
  /**
   * Whether poppetje avatars (the parametric character figures) are shown
   * across the UI — chat bubbles, the sidebar, project chips, home cards.
   * When false, those surfaces fall back to a legacy sigil or letter
   * avatar instead. The gezel-detail poppetje editor is unaffected.
   * Defaults to `true`.
   */
  showPoppetjes: z.boolean().optional(),
  /**
   * Social mode: gezels show their character (temperament, quirk, style,
   * sociability) in how they talk, growth is on display, and opening a chat
   * greets you with what is waiting. Off reproduces the plain register byte
   * for byte. Absent means the host's default: on for phones, off for the
   * desktop (`resolveSocialMode`).
   */
  social: z.boolean().optional(),
  /**
   * Earned notifications: how many a day may reach the person (questions,
   * finished work, level-ups, the morning review, project reminders). See
   * `core/notifications`.
   */
  notifications: NotificationsConfigSchema.optional(),
  /**
   * Lookouts ("keep a lookout for X, then do Y"). `paused` holds every
   * lookout's actions on the install without changing any of them; cameras
   * keep watching and recording. `dailyCeilings` raises or lowers the
   * install-wide daily limits. See docs/lookouts.md.
   */
  lookouts: z
    .object({
      paused: z.boolean().optional(),
      dailyCeilings: LookoutDailyCeilingsConfigSchema.optional(),
    })
    .optional(),
  /**
   * When true, the chat UI calls `/api/audio/synthesize` for each
   * completed assistant message and plays the resulting WAV using the
   * speaking gezel's per-character voice (see `GezelFrontmatter.voice`).
   * Defaults to `false` — narration is opt-in to avoid surprising users
   * with audio output the first time they open a chat.
   */
  narrateAssistantReplies: z.boolean().optional(),
  /**
   * Sub-option of {@link narrateAssistantReplies}: also speak the short
   * updates a gezel gives between tool calls, not only the reply it ends
   * its turn with. Defaults to `true`; has no effect while narration is off.
   */
  narrateProgressUpdates: z.boolean().optional(),
  /**
   * Catalog id of the whisper.cpp model transcription runs on. whisper-server
   * binds one model per process, so this is the model the engine launches
   * with. Unset (or naming a model that is no longer installed) falls back to
   * the first installed model by id.
   */
  defaultSttModel: z.string().optional(),
  /**
   * Preferred browser microphone for prompt narration. Device ids are scoped
   * to the renderer origin and can change when the local daemon port changes,
   * so the human-readable label is persisted as a fallback lookup key.
   */
  microphoneDeviceId: z.string().max(1024).optional(),
  microphoneDeviceLabel: z.string().max(1024).optional(),
  githubToken: z.string().optional(),
  /** Non-secret companion to `githubToken`. See {@link GitHubAuthMetaSchema}. */
  githubAuth: GitHubAuthMetaSchema.optional(),
  /**
   * Bring-your-own OAuth apps for OAuth-shaped connectors (X, Instagram,
   * mail, calendar). Gezel is an open-source local-first app, so no OAuth
   * client is ever shipped — each install registers its own developer app
   * with the provider and records it here. Keyed by the connector
   * manifest's `clientIdEnv` name (e.g. `GEZEL_X_CLIENT_ID`), which
   * naturally shares one entry across types that use the same provider
   * app (mail-gmail + calendar-google). Only the PUBLIC client id lives
   * here; the client secret (when the provider requires one — PKCE
   * public clients don't) goes to the SecretStore. Env vars with the
   * same names remain the operator/dev override and win when set.
   */
  oauthClients: z.record(z.string(), z.object({ clientId: z.string() })).optional(),
  openaiApiKey: z.string().optional(),
  openaiOrganization: z.string().optional(),
  /** Anthropic API key for the `anthropic` provider. SecretStore-routed. */
  anthropicApiKey: z.string().optional(),
  /** OpenRouter key, from its sign-in or pasted. SecretStore-routed. */
  openrouterApiKey: z.string().optional(),
  /** The person's choices for OpenRouter. See docs/openrouter.md. */
  openrouter: OpenRouterConfigSchema.optional(),
  /**
   * What turns speech into text. `local` (the default, including when unset)
   * is whisper.cpp on this computer; `openrouter` sends each recording to a
   * hosted model.
   */
  transcriptionEngine: CloudAudioEngineSchema.optional(),
  /** What reads replies aloud: `local` (the default) is Kokoro on this computer. */
  speechEngine: CloudAudioEngineSchema.optional(),
  /**
   * Google AI Studio API key, used by the `google-ai` image provider
   * (Nano Banana 2 / `gemini-3.1-flash-image-preview`). SecretStore-routed.
   */
  googleAiApiKey: z.string().optional(),
  /**
   * Image-generation provider selection. `'sd-cpp'` (default) uses the
   * local stable-diffusion.cpp sidecar; `'google-ai'` and `'openai'`
   * route to cloud APIs. `'copilot'` uses the user's Copilot runtime and
   * cloud account. `'mock'` is for tests and headless flows.
   */
  imageProvider: z
    .enum(['sd-cpp', 'google-ai', 'openai', 'openrouter', 'copilot', 'codex-cli', 'mock'])
    .optional(),
  /**
   * Default model id per image provider. `'sd-cpp'` names one of the
   * locally installed models; when unset (or naming a model that is no
   * longer installed) the engine falls back to the first installed model
   * by id, which is what every install used before this setting existed.
   */
  defaultImageModel: z
    .object({
      'sd-cpp': z.string().optional(),
      'google-ai': z.string().optional(),
      openai: z.string().optional(),
      openrouter: z.string().optional(),
    })
    .optional(),
  /**
   * Fast mode per local image model id. A model renders with its installed
   * speed LoRA unless this says `false`; absent means on. Read per request,
   * so changing it resets nothing.
   */
  imageFastMode: z.record(z.string(), z.boolean()).optional(),
  /**
   * Cost confirmation behaviour for cloud image generation. `'ask'`
   * (default) prompts the user before each cloud call; `'always-allow'`
   * skips the prompt; `'snooze'` (future) silences for a window. The
   * gate is only consulted when the active provider is cloud — local
   * generations never prompt.
   */
  imageGenerationConfirmation: z
    .union([
      z.literal('always-allow'),
      z.literal('ask'),
      z.object({
        mode: z.literal('snooze'),
        until: z.string(),
      }),
    ])
    .optional(),
  /**
   * GPU memory tenancy for the local engines (llama-cpp, sd-cpp).
   *
   *   - `'auto'` (default) — pick `'coexist'` on Apple Silicon with
   *     ≥24 GB unified memory, `'swap'` everywhere else.
   *   - `'coexist'` — both engines stay loaded together. Right when
   *     the user has plenty of VRAM/unified memory.
   *   - `'swap'` — image generation evicts the LLM (and vice-versa)
   *     so the active engine has the GPU to itself. The evicted
   *     engine lazy-restarts on its next request, so the user sees
   *     a small one-time latency only on the turn after a swap.
   *
   * Only consulted when the active LLM provider is local (llama-cpp
   * / mlx / ollama) AND the active image provider is sd-cpp; cloud
   * combinations bypass the arbiter entirely.
   */
  gpuMemoryPolicy: z.enum(['auto', 'coexist', 'swap']).optional(),
  /**
   * Video-generation provider selection. `'diffusers'` (default) uses
   * the local bundled diffusers/PyTorch sidecar (LTX / WAN); `'mock'`
   * is for tests and headless flows. Cloud video providers are a future
   * addition — the enum is open for them.
   */
  videoProvider: z.enum(['diffusers', 'mock']).optional(),
  /**
   * Default video model id. The local engine's default otherwise comes
   * from the on-disk install layout (first installed model).
   */
  defaultVideoModel: z.string().optional(),
  /**
   * Cost/duration confirmation behaviour for video generation. `'ask'`
   * (default) prompts before each generation; `'always-allow'` skips the
   * prompt; `'snooze'` silences for a window. Local generations consult
   * this too because video is long-running and GPU-monopolizing —
   * unlike local image gen, an unprompted multi-minute job that evicts
   * the chat model is a surprise worth gating.
   */
  videoGenerationConfirmation: z
    .union([
      z.literal('always-allow'),
      z.literal('ask'),
      z.object({
        mode: z.literal('snooze'),
        until: z.string(),
      }),
    ])
    .optional(),
  /**
   * Image-recognition engine selection. `'llama-cpp'` (default) runs a small
   * local vision model under its own supervisor; `'mock'` is for tests and
   * headless flows. Distinct from `imageProvider`, which *generates* images.
   */
  recognitionProvider: z.enum(['llama-cpp', 'mlx', 'mock']).optional(),
  /** Catalog id of the vision model. Falls back to the recommended entry. */
  defaultRecognitionModel: z.string().optional(),
  recognition: z
    .object({
      /**
       *   - `'auto'` (default) — describe locally only when the chat model
       *     genuinely can't see images.
       *   - `'always'` — describe locally even for vision-capable models.
       *     The cost lever: a local 4B pass is cheaper than shipping pixels
       *     to a frontier model, and no bytes leave the machine.
       *   - `'off'` — never run recognition.
       */
      mode: z.enum(['auto', 'always', 'off']).optional(),
      modes: z.array(RecognitionModeSchema).optional(),
      /**
       * Beyond this, the remaining images get static metadata only. A chat
       * turn is not a batch job — bulk work belongs in the MCP tool or the
       * idle-gated indexer.
       */
      maxImagesPerTurn: z.number().int().min(1).max(16).optional(),
      timeoutMsPerImage: z.number().int().min(5_000).optional(),
      maxDigestChars: z.number().int().min(200).optional(),
      /**
       * Images above this many megapixels skip the model. llama.cpp's mtmd
       * tiles large inputs into a token explosion, and there is no image
       * resizer in the dependency tree to downscale first.
       */
      maxMegapixels: z.number().positive().optional(),
    })
    .optional(),
  /**
   * Per-model native vision (`--mmproj` at launch), keyed by catalog id.
   *
   * **Absent means ON** (MLX aside, below); `false` is an explicit opt-out. The projector now
   * ships with the model and memory planning prices it in, so a model that
   * can see does, without the user first finding a switch. Resolve it only
   * through `nativeVisionEnabledFor` — three layers read this and a default
   * spelled out in three places drifts.
   *
   * Turning it off is a real trade, not just a modality toggle: the
   * projector's bytes leave the memory budget, so a text-only model can be
   * granted a larger context window. Worth it for, say, a night-shift model
   * that will never be handed a screenshot.
   *
   * Enabled by default even though an mmproj-backed llama-server 501s on slot
   * save/restore, so gezel cannot persist that model's KV to disk. Scope
   * that precisely, because it is narrower than it first reads: llama-server's
   * own in-request prefix reuse (`cache_prompt` + `id_slot`, which
   * `LlamaCppCacheAdapter.buildRequestExtras` sends unconditionally) is NOT
   * affected, so turn-to-turn speed inside a live conversation is unchanged.
   * What is lost is the *disk* layer — resuming a session's KV after slot
   * recycle or an engine restart, and the `prefix-<hash>.bin` seed that lets
   * a fresh session for the same gezel skip the system-prompt prefill. The
   * cost lands on cold starts, not on every turn.
   *
   * The cold-start trade applies to llama.cpp's mmproj path. ds4 uses this
   * same per-model preference for its `--vision` encoder.
   *
   * MLX reads it differently, because its vision tower slows every text turn:
   * absent means the engine starts text-only and reloads with vision the
   * first time a request carries an image; `true` keeps vision loaded from
   * launch; `false` never loads it. See `nativeVisionPreferenceFor` and the
   * service's `mlx/vision-mode.ts`.
   */
  nativeVision: z.record(z.string(), z.boolean()).optional(),
  /** Optional bearer token used by the webhook channel. Never stored in config.json —
   *  routed to SecretStore by the config PUT handler. */
  webhookBearerToken: z.string().optional(),
  /** Optional "user:pass" used by the webhook channel (base64-encoded at send
   *  time). Never stored in config.json — routed to SecretStore. */
  webhookBasicAuth: z.string().optional(),
  /** Brave Search API key for the `web_search` MCP tool. SecretStore-routed. */
  braveSearchApiKey: z.string().optional(),
  /** Tavily API key for the `web_search` MCP tool (stretch). SecretStore-routed. */
  tavilyApiKey: z.string().optional(),
  /**
   * Ollama server base URL. Defaults to http://localhost:11434 when unset.
   * No credential — Ollama is unauthenticated.
   */
  ollamaBaseUrl: z.string().optional(),
  /**
   * When true (the default), Gezel will try to launch a locally-installed
   * Ollama app if a connection probe fails. Up to three launch attempts.
   * Set to false to keep Ollama lifecycle entirely under the user's control.
   */
  autoStartOllama: z.boolean().optional(),
  /** Default model ID per provider. Optional; providers fall back to their own defaults. */
  defaultModel: z
    .object({
      copilot: z.string().optional(),
      openai: z.string().optional(),
      anthropic: z.string().optional(),
      'anthropic-cli': z.string().optional(),
      'codex-cli': z.string().optional(),
      ollama: z.string().optional(),
      'llama-cpp': z.string().optional(),
      'apple-foundation-models': z.string().optional(),
      'android-mlkit': z.string().optional(),
      mlx: z.string().optional(),
      ds4: z.string().optional(),
      // A namespaced `remote:<remoteId>/<model>` default. Rarely set — remote
      // models are normally pinned per-gezel — but present so the per-provider
      // default lookup stays total over ProviderName.
      remote: z.string().optional(),
      // A namespaced `<serverId>/<model>` default for model servers.
      'openai-compatible': z.string().optional(),
      openrouter: z.string().optional(),
    })
    .optional(),
  /** Default reasoning effort per provider, for models that support it. */
  defaultReasoningEffort: z
    .object({
      copilot: z.string().optional(),
      openai: z.string().optional(),
      anthropic: z.string().optional(),
      'anthropic-cli': z.string().optional(),
      'codex-cli': z.string().optional(),
      ollama: z.string().optional(),
      'llama-cpp': z.string().optional(),
      'apple-foundation-models': z.string().optional(),
      'android-mlkit': z.string().optional(),
      mlx: z.string().optional(),
      ds4: z.string().optional(),
      remote: z.string().optional(),
      'openai-compatible': z.string().optional(),
      openrouter: z.string().optional(),
    })
    .optional(),
  /**
   * Install-wide per-model tuning override. Keyed by catalog model id
   * (e.g. `gemma4-26b`, `qwen3.6`). When a session resolves its model
   * id, this map is consulted as a layer BETWEEN the per-gezel
   * frontmatter override and the catalog manifest's recommended
   * defaults. Effective resolution order, highest wins:
   *
   *   1. gezel frontmatter `tuning`
   *   2. `config.modelTuning[modelId]`  ← this field
   *   3. catalog manifest `tuning`
   *   4. provider built-in default
   *
   * Useful when the user wants a global "always run Gemma 4 with
   * temperature 0.7" without editing each gezel individually. Sparse
   * — only set fields override; unset fields fall through to the
   * catalog default.
   */
  modelTuning: z.record(z.string(), ChatModelTuningSchema).optional(),
  /**
   * Persisted fitness records from the per-model competence trial
   * (proeve), keyed `"<provider>:<modelId>"`. Deliberately loose
   * (`z.unknown()` values): `Store.readConfig` fails the WHOLE config
   * when any field fails to parse, so a hand-mangled or
   * future-versioned record must never brick the install. The strict
   * shape (`ModelFitnessRecordSchema` in schemas/model-fitness.ts) is
   * enforced per entry by the service's ModelFitnessManager, which
   * skips invalid entries on read.
   */
  modelFitness: z.record(z.string(), z.unknown()).optional(),
  /**
   * Remote model execution — serving THIS device's models to paired client
   * devices over the LAN. OFF by default; enabling it binds a second,
   * routable listener (the loopback listener is untouched). See
   * `packages/service/src/remotes/`. The pairing/identity trust and per-device
   * tokens are independent of this toggle — this only controls whether the
   * inference-only `/v1/remote/*` surface is reachable off-box.
   */
  remoteServing: RemoteServingConfigSchema.optional(),
  /**
   * Boekwachter review pass (per-file cliffs notes, issues, 1-10 health).
   * ON by default when a local enrich model is configured — same best-effort,
   * local-only stance as enrichment summaries; reviews queue strictly behind
   * summaries so search coverage never slows. `GEZEL_FILE_REVIEWS=0` is the
   * env off-switch (used by index-bench control arms).
   */
  fileReviews: z
    .object({
      enabled: z.boolean().default(true),
      /** classify.ts file kinds to skip, e.g. ['config']. */
      disabledKinds: z.array(z.string()).optional(),
    })
    .optional(),
  /**
   * Install-wide per-model **preset** selection. Keyed by catalog model
   * id (same key space as {@link modelTuning}); value is a tuning
   * profile id (e.g. `thinking-coding`, `creative`). When a session
   * resolves its model id, this map supplies a default profile the
   * resolver walks against the model's `tuning.profiles` map.
   *
   * Precedence between presets:
   *   1. gezel frontmatter `tuningProfile`  ← per-gezel pick wins
   *   2. `config.modelTuningProfile[modelId]`  ← this field
   *
   * The resolved profile then layers BETWEEN `installDefault` (the
   * explicit-value override above) and the catalog base — same slot as
   * the per-gezel profile, so a custom override at the install level
   * still wins over the preset's sampling values. Unknown / unmatched
   * profile ids are silently ignored (forward-compat with future
   * canonical ids).
   */
  modelTuningProfile: z.record(z.string(), z.string()).optional(),
  /**
   * The gezel currently designated as "meester" — the team concierge.
   * See packages/service/src/meester/prompt.ts.
   */
  meesterGezelId: z.string().optional(),
  /**
   * Id of the canonical shared-library project when it could not take the
   * default `shared` id — i.e. a user project already owned it. Absent on
   * every ordinary install; see core `shared-project.ts`.
   */
  sharedProjectId: z.string().optional(),
  /**
   * The gezel currently designated as "klerk" — the workshop scribe.
   * Handles utility text generation (about.md drafts, rewrites, session
   * summaries, memory consolidation) so users can route grunt work to
   * a different model than their conversational gezels. See
   * packages/service/src/klerk/prompt.ts.
   */
  klerkGezelId: z.string().optional(),
  /**
   * The gezel currently designated as "boekwachter" — the workshop's
   * index-keeper. This is the preferred worker when a project includes
   * them in its `gezelIds` roster. A project without any Boekwachter on
   * that roster keeps structural indexing, but opts out of AI summaries,
   * reviews, rollups, and digests.
   */
  boekwachterGezelId: z.string().optional(),
  /**
   * The gezel currently designated as "keurmeester" — the quality
   * inspector summoned when a small/local model's recovery machinery
   * gives up. Runs on a frontier provider (see `config.keurmeester`).
   * See packages/service/src/keurmeester/prompt.ts.
   */
  keurmeesterGezelId: z.string().optional(),
  /**
   * Gezel's tools in other AI apps (Settings → Integrations): whether
   * outside harnesses may trade the owner credential for a project-bound
   * `harness` token, what they may do with memory and images, whether a
   * folder Gezel does not know yet becomes a project, and the harness and
   * project pairs the person stopped. Read through `resolveHarnessToolsConfig`.
   */
  harnessTools: HarnessToolsConfigSchema.optional().catch(undefined),
  /**
   * The public OpenAI-compatible facade (`/v1/responses`, `/v1/chat/*`,
   * the rest of `/v1/*`, and `/ollama/v1/*`) that third-party apps
   * (Codex, VS Code, browser tools) call. Managed from
   * Settings → Integrations.
   *
   *   - `enabled` — master switch. `false` gates the inference routes
   *     AND new app registrations with `403 openai_endpoints_disabled`;
   *     already-issued tokens stay stored but are refused while off.
   *     Unset/`true` → on (per-app consent remains the primary gate).
   *   - `servingGezelId` — optional override for the fallback gezel who
   *     answers when a caller's `model` string is missing from gezel's
   *     namespace (e.g. a hardcoded "gpt-4o"). Resolved like a
   *     `gezel:<id>` target: persona + provider/model tuning apply.
   *     Unset or stale → the Meester (then the first available gezel),
   *     so public inference always has a gezel-backed fallback.
   *   - `supportingBehaviors` — whether `/v1` inference sessions get the resolved
   *     per-model behavior PROFILE (ramble detection, preamble folding,
   *     transcript shaping, family-specific fixes). Unset/`true` → on.
   *     `false` → plain serving: persona + model + TUNING (sampling,
   *     thinking/instruct folds) still apply — tuning is "what the
   *     model is", not a behavior — but no runtime interventions.
   *   - `emulateOllama` — host an UNAUTHENTICATED Ollama-compatible
   *     listener on loopback port 11434 so apps that auto-discover
   *     Ollama find gezel. Default OFF and deliberately opt-in: the
   *     Ollama ecosystem's contract is no-auth plain HTTP, so any
   *     local process can run inference through it without the
   *     app consent flow. The daemon refuses to bind when
   *     something (usually real Ollama) already owns the port.
   */
  openaiEndpoints: z
    .object({
      enabled: z.boolean().optional(),
      servingGezelId: z.string().optional(),
      supportingBehaviors: z.boolean().optional(),
      emulateOllama: z.boolean().optional(),
    })
    .optional(),
  /**
   * Ollama-only: override the `num_ctx` sent on every /api/chat request.
   * Unset → service picks a parameter-size-aware default (8192 baseline).
   */
  ollamaNumCtx: z.number().int().positive().optional(),
  /**
   * Ollama-only: how many seconds of mid-stream silence are allowed
   * before the watchdog aborts the turn. Default 300s. Bump higher
   * (e.g. 600+) for reasoning models that produce long silent
   * thinking phases between visible tokens, or for big models on
   * slow / shared GPU hardware. Lower it if you'd rather catch
   * stalls faster on a healthy setup. Pre-first-byte cap is a
   * separate knob (see {@link ollamaPreFirstByteIdleSec}).
   */
  ollamaStreamingIdleSec: z.number().int().positive().optional(),
  /**
   * Ollama-only: how many seconds the model is allowed to spend on
   * cold-start load + prompt prefill before producing its first
   * visible token. Default 300s. Bump higher (e.g. 600+) for big
   * models with heavy system prompts or reasoning models that do
   * long silent thinking phases before any output. The "Ollama
   * probe" reported "model still loaded" but the abort fired at
   * 180s mid-prefill on a 30B+ qwen3 model — that's why the
   * default is 5 min now. Lower for fast-startup models on dedicated
   * hardware if you want the watchdog tighter.
   */
  ollamaPreFirstByteIdleSec: z.number().int().positive().optional(),
  /**
   * Ollama-only: total wall-clock cap for one chat turn, in
   * minutes. Counts from the moment the queue slot is acquired
   * until the model produces its final reply (or the cap fires).
   * Default 30 min. Distinct from the two idle caps above —
   * those reset on activity; this one ticks down regardless.
   * Bump higher for genuinely long-running tool-heavy turns; the
   * idle caps will still catch real stalls inside the bigger
   * window.
   */
  ollamaTurnTimeoutMin: z.number().int().positive().optional(),
  /**
   * Ollama-only: max tokens the model is allowed to generate per turn.
   * Maps to Ollama's `options.num_predict`. Ollama's own default (128)
   * is too small for reasoning + chat — small local models emit
   * `done` with no visible content because the first 128 tokens were
   * entirely silent thinking. Gezel default is 4096; bump higher if
   * you're seeing empty bubbles with `done_reason: "length"` in the
   * logs.
   */
  ollamaNumPredict: z.number().int().positive().optional(),
  /**
   * Ollama-only: whether to enable the model's reasoning/thinking
   * mode. Maps to Ollama's top-level `think` flag (0.4+). When unset,
   * the service auto-decides based on model family — reasoning models
   * (qwq, deepseek-r1, qwen3-thinking, gpt-oss) default to `false` so
   * their chain-of-thought doesn't silently consume the `num_predict`
   * budget. Force `true` to capture thinking as streamed deltas, or
   * `false` to skip reasoning entirely. On the request side
   * (`UpdateConfigRequest`) the field also accepts `null` as a
   * reset-to-auto signal; the store strips it before persistence so
   * the on-disk / read-side shape stays `true | false | undefined`.
   */
  ollamaThink: z.boolean().optional(),
  /**
   * llama-cpp-only (Phase 1 MVP): absolute path to a single GGUF file
   * that the supervised `llama-server` will load. Until Phase 2 lands a
   * proper model catalog, this is the user's one knob for picking a
   * model. Point it at a file on disk (Hugging Face download, custom
   * quant, whatever) and the supervisor passes it to `llama-server
   * --model`. Environment override: `GEZEL_LLAMA_CPP_MODEL`.
   */
  llamaCppModelPath: z.string().optional(),
  /**
   * llama-cpp-only: base URL of an already-running `llama-server` the
   * service should talk to instead of supervising its own child
   * process. Useful in dev when iterating on llama.cpp itself
   * (`llama-server --model ... --port 18080`) or when the user points
   * Gezel at a shared LAN instance. When unset, the Electron
   * supervisor spawns the bundled binary on an ephemeral port.
   */
  llamaCppBaseUrl: z.string().optional(),
  /**
   * llama-cpp-only: context window (tokens) the supervised llama-server
   * boots with. Passed as `--ctx-size` at launch. Also drives the
   * pre-turn context-pressure check in `ChatManager` — when the
   * estimated prompt approaches this limit, older messages get
   * collapsed into a synthetic compaction-summary bubble (same path
   * as Ollama). Unset requests 65536. Long-context models are never
   * launched below 65536: admission reduces engine slots first, then
   * refuses the model if one slot still cannot fit. A model whose native
   * context is genuinely smaller retains that native limit.
   */
  llamaCppNumCtx: z.number().int().positive().optional(),
  /**
   * Managed llama.cpp context policy. Unset is `adaptive`. `model-max`
   * requests the model's advertised native window and refuses admission when
   * one engine slot cannot safely retain it. Stored by the engine owner so a
   * machine-engine broker and an in-process/dev engine use identical policy.
   */
  llamaCppContextSizing: LlamaCppContextSizingSchema.optional(),
  /**
   * Per-model per-turn context override (tokens), keyed
   * `"<engine>:<modelId>"` for the machine engines (llama-cpp, mlx, ds4) —
   * the same key convention as `modelFitness`. Engine-owner state written
   * only through `PUT /api/engines/:engine/model-context/:modelId` (the
   * machine broker in packaged installs), never through `/api/config`. An
   * override wins over the engine-wide numCtx setting and the sizing policy
   * for that model; launch resolution still clamps it to the model's native
   * window, and memory admission may grant less.
   */
  modelContextOverrides: z.record(z.string(), z.number().int().positive()).optional(),
  ...Ds4ConfigSchema.shape,
  /**
   * llama-cpp-only: mid-stream idle cap (seconds). After this many
   * seconds with no SSE chunk arriving, the in-flight chat completion
   * is aborted with an idle-stall error so the runtime publishes
   * `done`, the engine pill clears, and the user can retry. Default
   * 300 (5 min) is set inside the provider; raise for legitimately
   * slow models that need more headroom mid-generation, lower if
   * you'd rather cut losses sooner. Mirrors `ollamaStreamingIdleSec`.
   */
  llamaCppStreamingIdleSec: z.number().int().positive().optional(),
  /**
   * llama-cpp-only: pre-first-byte idle cap (seconds). Covers cold
   * model load, prompt prefill, and the first-token wait. Separate
   * from `llamaCppStreamingIdleSec` so a slow first-chunk on a 30B-
   * class model doesn't trip the streaming-idle watchdog meant for
   * mid-generation silence. Default 300s.
   */
  llamaCppPreFirstByteIdleSec: z.number().int().positive().optional(),
  /**
   * llama-cpp-only: force a specific backend variant instead of letting
   * the Electron supervisor auto-detect (CUDA → Vulkan → CPU on
   * Windows/Linux, Metal-only on Mac). `'auto'` (or unset) keeps the
   * auto-detect behavior. Useful for:
   *   - Falling back to Vulkan/CPU on a CUDA-capable machine when the
   *     CUDA bundle has a problem (driver mismatch, missing transitive
   *     DLL, OOM with full layer offload).
   *   - Reproducing user-reported bugs across backends without
   *     uninstalling drivers.
   *   - Pinning a slower-but-safer backend for benchmarks.
   *
   * Read by the supervisor at app boot — changes take effect on next
   * launch (the supervisor decides which bundled binary to point at
   * before the service starts). The Settings UI surfaces this with a
   * "restart required" hint.
   */
  llamaCppBackendOverride: z.enum(['auto', 'cuda', 'rocm', 'vulkan', 'metal', 'cpu']).optional(),
  /**
   * When the on-device engine binary (llama-server) is missing, may the
   * daemon download it on demand from the pinned native release? Default
   * (unset) = enabled. Set `false` for air-gapped / bandwidth-constrained
   * installs — on-device chat then surfaces an actionable "install the
   * engine" error instead of auto-downloading. Explicit downloads via
   * Settings / `POST /api/engines/binaries/:engine/ensure` always work.
   */
  autoDownloadEngines: z.boolean().optional(),
  /**
   * How strictly a downloaded engine binary's code signature is enforced:
   *   - `require` (default) — reject anything not validly signed on
   *     Windows/macOS. Linux remains checksum-anchored.
   *   - `prefer` — verify if signed, allow explicitly unsigned upstream
   *     binaries with a warning.
   *   - `off` — skip the check (bundled archive sha256 still gates).
   * Unset = `require`.
   */
  engineSignaturePolicy: z.enum(['off', 'prefer', 'require']).optional(),
  /**
   * KV-cache quantization for llama-server. Halves cache memory at a
   * minor accuracy cost — frees up RAM for longer contexts and more
   * concurrent slots. Default `q8_0` is the well-trodden balance:
   * essentially indistinguishable quality, ~50% memory savings vs.
   * f16. Operators on small models with sensitive attention can opt
   * out via `f16`; q4_0 is for the truly memory-starved.
   *
   * Maps to llama-server's `--cache-type-k` / `--cache-type-v` flags;
   * we always set both to the same value (asymmetric KV quant rarely
   * helps and complicates pressure math).
   */
  llamaCppKvCacheType: z.enum(['f16', 'q8_0', 'q4_0']).optional(),
  /**
   * Pin llama-server's weights into RAM via `--mlock`. Prevents the
   * OS from paging weight pages out under memory pressure — turns
   * "model load took 8s" into "first token in 200ms" after a long
   * idle. Cost: pinned pages can't back other apps when the system
   * is genuinely out of memory.
   *
   * Default `false` (mlock off). Power users with abundant RAM and a
   * single dedicated chat workflow can flip this on; we don't
   * auto-detect because the trade-off is workload-specific.
   */
  llamaCppMlock: z.boolean().optional(),
  ...LlamaCppV4ConfigSchema.shape,
  /**
   * Flash Attention mode for llama-server (`--flash-attn on|off|auto`).
   * On modern Metal/CUDA/Vulkan builds FA is meaningfully faster
   * (especially at long contexts) and is effectively required for the
   * fast path under quantized KV cache (our `q8_0` default). b9843's
   * own default is `auto`.
   *
   * Accepts the tri-state string (`'on' | 'off' | 'auto'`) or a legacy
   * boolean for back-compat: `true` → force on, `false`/unset → leave
   * to the server default (`auto`). The launcher additionally forces
   * `on` when the KV cache is quantized and this is unset — see
   * `buildLlamaCppEngineArgs`.
   */
  llamaCppFlashAttn: z.union([z.boolean(), z.enum(['on', 'off', 'auto'])]).optional(),
  /**
   * Override llama-server's GPU-layer offload (`--n-gpu-layers`). b9843
   * defaults to `auto` (with `--fit on`), which right-sizes the layer
   * count to device memory by DROPPING whole layers to CPU. Set an
   * explicit count to pin it, or `-1` for `all` (force full offload —
   * pair with `llamaCppCpuMoe`/`llamaCppNCpuMoe` to keep a big MoE's
   * experts in system RAM while every attention/dense layer stays on
   * the GPU). Unset = inherit b9843's `auto`/`--fit`.
   */
  llamaCppNGpuLayers: z.number().int().min(-1).optional(),
  /**
   * Keep ALL Mixture-of-Experts weights in system RAM (`--cpu-moe`),
   * streaming experts from RAM while attention/dense/shared layers run
   * on the GPU. The lever for running a big MoE (qwen3.6-35b-a3b,
   * gpt-oss-120b, …) on a constrained-VRAM discrete GPU. Pair with
   * `llamaCppNGpuLayers: -1`. For a partial split use `llamaCppNCpuMoe`
   * instead. Default unset (off). The hardware offload planner sets this
   * automatically when a model won't otherwise fit VRAM.
   */
  llamaCppCpuMoe: z.boolean().optional(),
  /**
   * Keep the MoE weights of only the FIRST N layers in system RAM
   * (`--n-cpu-moe N`) — the granular form of `llamaCppCpuMoe`. Spills
   * just enough expert layers to fit VRAM, keeping the rest (and all
   * attention) on the GPU. Ignored when `llamaCppCpuMoe` is set (all
   * experts already on CPU). Default unset.
   */
  llamaCppNCpuMoe: z.number().int().min(0).optional(),
  /**
   * Minimum chunk size for cross-request prompt-prefix KV reuse via
   * KV-shifting (`--cache-reuse N`), on top of the always-on prompt
   * cache. Big prefill savings when a new request shares a long prefix
   * (stable system prompt + history) with a cached one. Default when
   * unset: `256` (auto-on — near-zero risk, meaningful multi-turn
   * speedup). Set `0` to disable.
   *
   * The engine may still refuse it: `--cache-reuse` needs a context that
   * can KV-shift, which rules out a windowed SWA cache (Gemma — see
   * `llamaCppSwaFull`) and hybrid-attention models (Qwen 3.5/3.6) outright.
   * Note this is only PARTIAL, position-shifted reuse; exact-prefix reuse
   * via `cache_prompt` is always on and already does the heavy lifting
   * (measured 2026-07-31: median prompt-eval 593 tokens against 38–52K
   * token prompts on gemma4-26b-q4).
   */
  llamaCppCacheReuse: z.number().int().min(0).optional(),
  /**
   * Use a full-size SWA (sliding-window-attention) KV cache
   * (`--swa-full`) for SWA models (Gemma family). Buys prefix reuse across
   * turns at the cost of memory AND decode speed: on gemma4-31b (2026-10-15)
   * it decoded 17-25% slower and trials ran 19% longer, because decode reads
   * each SWA layer's whole cache. Default unset (off — llama-server uses the
   * memory-efficient windowed cache); a model manifest's `swaFull` applies
   * when this is unset.
   *
   * Also the PRECONDITION for `llamaCppCacheReuse` on these models:
   * llama-server tests whether the loaded context can KV-shift and, for a
   * windowed SWA cache, it cannot — so it logs `cache_reuse is not
   * supported by this context, it will be disabled` and drops the flag no
   * matter what `cacheReuse` is set to. Measured 2026-07-31 on
   * gemma4-e4b-q4 at 64K context: windowed = 8,772 MB RSS + cache_reuse
   * refused; `--swa-full` = 11,415 MB RSS (+30%) + cache_reuse accepted.
   * That is one measured configuration, not a general memory multiplier:
   * the cache delta depends on context, SWA geometry, and shared-KV layers.
   * Qwen 3.5/3.6 cannot KV-shift at all (hybrid attention) and this flag
   * does not help them.
   */
  llamaCppSwaFull: z.boolean().optional(),
  /**
   * Override llama-server's generation thread count (`--threads`).
   * Default unset (server picks, usually physical core count). Mostly
   * relevant on the CPU backend / big-NUMA boxes.
   */
  llamaCppThreads: z.number().int().positive().optional(),
  /**
   * Override llama-server's logical batch size (`--batch-size`, prompt
   * processing). Larger can speed prompt ingest on big GPUs at a memory
   * cost. Default unset (server default 2048).
   */
  llamaCppBatchSize: z.number().int().positive().optional(),
  /**
   * Speculative-decoding mode (`--spec-type`). These algorithms verify
   * drafted tokens against the target distribution and are designed to be
   * lossless, but experimental model/backend pairs must still be A/B tested.
   * `ngram-mod`/`ngram-simple` need no draft model; `draft-mtp` uses a
   * model prediction head; `draft-simple`, `draft-dflash` and `draft-eagle3`
   * need a separate draft model, from the catalog or
   * `llamaCppDraftModelPath`. Unset follows the model's catalog entry for this
   * backend, then `draft-mtp` for a confirmed MTP head; otherwise it stays off.
   */
  llamaCppSpecType: z
    .enum([
      'none',
      'draft-mtp',
      'draft-eagle3',
      'draft-dflash',
      'draft-simple',
      'ngram-mod',
      'ngram-simple',
      'ngram-map-k',
      'ngram-map-k4v',
      'ngram-cache',
    ])
    .optional(),
  /**
   * Absolute path to a draft-model GGUF (`--spec-draft-model`), used by any
   * `draft-*` `llamaCppSpecType`. Default unset.
   */
  llamaCppDraftModelPath: z.string().optional(),
  /**
   * Number of tokens to draft per step for speculative decoding
   * (`--spec-draft-n-max`). Default unset (server default 3).
   */
  llamaCppSpecDraftNMax: z.number().int().positive().optional(),
  /**
   * Draft-token selection (`--spec-draft-sampling`) for compatible MTP
   * heads and for simple and DFlash2 draft models. Probabilistic mode is an
   * opt-in experiment; speed varies by model and workload. Unset follows the
   * model's catalog entry, then the upstream greedy default. Requires
   * llama.cpp v0.6.0 or later.
   */
  llamaCppSpecDraftSampling: z.enum(['greedy', 'probabilistic']).optional(),
  /**
   * Escape hatch for any llama-server flag not first-classed above.
   * Keys are flag names (with or without leading `--`); values become
   * the flag's argument. A `true` value emits a bare flag (`--foo`);
   * `false` omits it. Applied LAST, so it overrides the first-class
   * flags on conflict. For power users: `--override-tensor`,
   * `--override-kv`, `--rope-scale`, `--numa`, `--direct-io`,
   * `--no-mmap`, `--metrics`, `--sleep-idle-seconds`, …
   *
   * Example: `{ "numa": "distribute", "override-tensor": "\\.ffn_.*_exps\\.=CPU", "metrics": true }`
   */
  llamaCppExtraArgs: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional(),
  /**
   * Override llama-server's `--ubatch-size` (the inner microbatch).
   * Smaller values reduce peak memory at a small throughput cost
   * (sensible for tiny models on memory-tight machines); larger
   * values can boost throughput on big GPUs. Default unset (server
   * picks per-backend).
   */
  llamaCppUbatchSize: z.number().int().positive().optional(),
  /**
   * mlx-only: base URL of an already-running `mlx_lm.server` the service
   * should talk to instead of supervising its own child. Same role as
   * `llamaCppBaseUrl` — dev iteration or LAN-shared setups. When unset,
   * the supervisor spawns `mlx_lm.server` via UvRuntime's managed venv.
   */
  mlxBaseUrl: z.string().optional(),
  /**
   * mlx-only: explicit model directory path — overrides catalog-based
   * model resolution. Useful when pointing mlx_lm.server at a
   * hand-downloaded HuggingFace repo checkout.
   */
  mlxModelPath: z.string().optional(),
  /**
   * mlx-only: optional managed context limit. MLX has no fixed-context
   * launch allocation, so the default is the selected model's native catalog
   * window (64K fallback when unknown). Set this only to impose a lower cap.
   */
  mlxNumCtx: z.number().int().positive().optional(),
  /**
   * mlx-only: per-venv pip-install spec for mlx-lm. Pin here so mlx-lm
   * upgrades don't silently break first-run installs. Default
   * `mlx-lm` (unpinned) when unset — UvRuntime recreates the venv if
   * this value changes across boots.
   */
  mlxPackageSpec: z.string().optional(),
  /**
   * MLX-only: bits to quantize the KV cache to. **Default 0 (off).**
   *
   * Originally shipped default-on at 4 bits as a Phase 0 latency win,
   * but mlx-vlm raises `NotImplementedError: RotatingKVCache
   * Quantization NYI` mid-stream whenever a prompt approaches the
   * model's context limit (the rotating cache kicks in for those, and
   * its `to_quantized` isn't implemented). That's exactly the workload
   * we care about — long Meester sessions with deep history — so the
   * crash hits real users hardest. Defaulting off until either upstream
   * implements rotating-cache quantization or we add a `--max-kv-size`
   * pre-flight that pins the cache to a non-rotating variant. Operators
   * with short sessions can opt in here.
   *
   * Useful values: 4 (best speedup, requires non-rotating cache),
   * 6 (compromise), 8 (mild speedup, near-zero quality impact).
   */
  mlxKvBits: z.number().int().min(0).max(8).optional(),
  /**
   * MLX-only: absolute path to an MTP drafter directory (built from an
   * MTP-preserving source checkpoint via mlx_vlm's qwen3_5_mtp split).
   * When set, the wrapped server arms speculative decoding for eligible
   * (greedy, processor-free) requests — measured +34% decode on
   * qwen3.8-27b at 11k and 73k context, token-exact under greedy. The
   * sidecar owns every safety: capability probe, an mlx-vlm >= 0.6.17
   * exactness gate (older MTP verify is measured-inexact), per-request
   * eligibility, and `[spec]` log fingerprints; any failure degrades to
   * normal serving with a logged reason. Default unset (off).
   */
  mlxSpecDraftModelPath: z.string().optional(),
  /**
   * MLX-only: master switch for MTP speculative decoding. **Unset = on**,
   * which means "on for any model that has a drafter beside it" (see
   * providers/mlx/spec-drafter.ts) — a model without one serves normally.
   * Set false to keep every turn on the ordinary decode path regardless.
   * Measured +34% decode on qwen3.8-27b; greedy output is token-exact and
   * sampled output is drawn from the same (processor-shaped) distribution
   * as the ordinary path, though from a different RNG stream — so sampled
   * text differs token-for-token from a non-speculative run.
   */
  mlxSpeculativeDecoding: z.boolean().optional(),
  /**
   * MLX-only: draft block size override for speculative decoding.
   * Default unset = the drafter's configured block_size, which measured
   * optimal — deeper drafting measured net-negative (acceptance per
   * draft collapses past the MTP head's depth).
   */
  mlxSpecBlockSize: z.number().int().positive().optional(),
  /**
   * MLX-only: tokens per prefill chunk. Smaller values reduce peak
   * memory during prefill (useful on tight unified-memory machines)
   * at the cost of throughput; larger values can speed up prefill
   * for very long prompts. Maps to the wrapped server's
   * `--prefill-step-size`. Default 2048 — sane balance for the
   * 4–8B Apple Silicon model class. Operators on tight RAM (8 GB)
   * may dial down to 1024; operators on M-Ultra-class hosts with
   * abundant unified memory can push to 4096+ for faster cold-start
   * prefill.
   */
  mlxPrefillStepSize: z.number().int().positive().optional(),
  /**
   * Total RAM budget (GB) for resident local-engine processes
   * combined. Used by the CapacityBroker to decide whether to spawn
   * a new engine or evict an LRU one. Unset = auto-derive as
   * `min(systemRamGB * 0.6, 96)`. Hard-set to a low number on
   * tight-RAM hosts to keep gezel from monopolizing memory; raise
   * on Mac Studio / 128 GB machines that want the pool to keep
   * multiple models warm. Explicit `null` clears the override and
   * returns the broker to the auto-derived value.
   */
  localEngineMemoryGb: z.number().positive().nullable().optional(),
  /**
   * Whether models already sharing a discrete card may spill into system
   * RAM. This governs CO-RESIDENCY only: one model on its own is always
   * free to use the full budget, so a MoE larger than the card still runs
   * by streaming experts. With this off, a second model that would push
   * the resident set past the card's own memory causes an eviction instead
   * — the pool serializes rather than running everything degraded.
   *
   * Unset = auto: off for discrete GPUs, keeping concurrent resident models
   * within VRAM and unloading idle models instead. One larger model may still
   * offload into system RAM; explicit true permits RAM-backed co-residency.
   * Non-discrete hosts have one pool and ignore this entirely.
   */
  allowRamSpillover: z.boolean().nullable().optional(),
  /**
   * Per-model clone count, keyed by catalog `modelId`. Missing keys
   * default to 1 (one resident replica). Drives the warm-pool
   * pre-spawn at boot and the reconcileEnginePool path when the
   * user changes the Settings clone-count picker. Example:
   * `{ "gemma4-26b": 2, "qwen3.6": 1 }` keeps two Gemma replicas
   * and one Qwen replica resident concurrently — assuming the
   * capacity broker has the headroom (it's the final arbiter).
   */
  localEngineReplicas: z.record(z.string(), z.number().int().min(0)).optional(),
  /**
   * Hard ceiling per model for the Settings clone-count picker.
   * Defaults to 4. Defense-in-depth against a fat-finger config
   * value; the broker is still the final arbiter when budget runs
   * out.
   */
  localEngineReplicasMax: z.number().int().positive().optional(),
  /**
   * Read-only summary of the last Python runtime resolution. Written
   * by UvRuntime on first successful `ensureVenv`; surfaced in Settings
   * so users can see which Python is powering their MLX runtime.
   * Unset when no MLX venv has ever been provisioned.
   */
  pythonRuntime: z
    .object({
      source: z.enum(['system-uv', 'system-python', 'bundled-uv']),
      installerPath: z.string().optional(),
      uvVersion: z.string().optional(),
      pythonVersion: z.string().optional(),
      resolvedAt: z.string().optional(),
    })
    .optional(),
  /**
   * First-run bootstrap bookkeeping for the on-device default-provider
   * flow. When absent, `bootstrapOnDeviceFirstRun` runs on service
   * start: picks a Gemma 4 tier based on detected hardware, flips
   * `provider` to llama-cpp (or `mlx` on Apple Silicon), and kicks off
   * the model download. Set to true once the bootstrap has attempted
   * (success OR failure) so we don't pester the user on every boot.
   *
   * Users who explicitly set `provider` before first boot (Settings
   * UI, config edit) skip first-run entirely — presence of any
   * provider choice is treated as "user has opinions, don't override."
   */
  firstRunCompleted: z.boolean().optional(),
  /**
   * ISO time this home was first used, stamped once by `Store.ensureLayout`
   * when it boots an empty home. Absent on every install that predates the
   * stamp, which is what marks an established install: the first-use grace
   * periods in `first-use.ts` (deferred background indexing, no quiet-night
   * reports yet) apply only to a home that has it.
   */
  firstUseAt: z.string().optional(),
  /**
   * ISO time the first-use indexing hold released: half an hour in and a chat
   * model ready. Latched so a later state without a model (one removed, the
   * inventory briefly unreadable) never holds an established home's indexing
   * again.
   */
  firstUseIndexingReleasedAt: z.string().optional(),
  /**
   * Centralized security & compliance posture. See
   * {@link SecurityPolicySchema}. Absent → resolves fail-safe to `lockdown`.
   * The first-run migration writes `free` for a configured legacy install
   * and `lockdown` for a genuinely new install, so normal operation quickly
   * replaces absence with an explicit policy.
   */
  securityPolicy: SecurityPolicySchema.optional(),
  /**
   * Human-readable error from the last first-run install attempt, if
   * it failed. The Home view surfaces this with a "Retry" button;
   * clearing it retries on next boot (or the user can install
   * manually from Settings → On-device and ignore this field).
   */
  firstRunInstallError: z.string().optional(),
  /**
   * Copilot-only: total wall-clock cap for one chat turn, in minutes.
   * Default 3 min (the service-side `CHAT_TURN_TIMEOUT_MS`). Bump for
   * tool-heavy gezels that run long chains of shell/playwright/MCP
   * calls without emitting reply text between them — the idle
   * watchdog only rescues silence when there's already buffered
   * output, so long tool loops can legitimately eat the whole budget.
   */
  copilotTurnTimeoutMin: z.number().int().positive().optional(),
  /**
   * Max concurrent LLM turns per provider. Caps how many `sendAndWait`
   * calls run at once against a given backend. Interactive user sends
   * jump ahead of queued background work (memory extraction, task
   * handoffs, nudges) within the same slot budget.
   *
   * Defaults:
   *   - `ollama: 1` — local, GPU-memory-bound. Raise to 2–3 if you've
   *     tuned Ollama's `num_parallel` and have GPU headroom.
   *   - `copilot: 10` / `openai: 10` — cloud, rate-limit-bound
   *     upstream. Low enough that a 50-task batch drains gracefully
   *     (10 streaming bubbles at once is busy but manageable) and
   *     doesn't fight the provider's own rate limits.
   */
  providerConcurrency: z
    .object({
      copilot: z.number().int().min(1).optional(),
      openai: z.number().int().min(1).optional(),
      anthropic: z.number().int().min(1).optional(),
      openrouter: z.number().int().min(1).optional(),
      'anthropic-cli': z.number().int().min(1).optional(),
      'codex-cli': z.number().int().min(1).optional(),
      ollama: z.number().int().min(1).optional(),
      'llama-cpp': z.number().int().min(1).optional(),
      mlx: z.number().int().min(1).optional(),
      ds4: z.number().int().min(1).optional(),
    })
    .optional(),
  /**
   * Per-engine prompt-cache memory budget in MB. Caps the
   * SessionCacheController's tracked usage before LRU eviction kicks
   * in. When unset, the controller picks a tiered default from system
   * RAM (1/2/4/8 GB across <16/16-32/32-64/≥64 GB systems) — see
   * `cache/budget.ts`. Operators with unusual setups tune up via
   * Settings → On-device → Advanced.
   */
  cacheBudgetMb: z
    .object({
      mlx: z.number().int().min(64).optional(),
      'llama-cpp': z.number().int().min(64).optional(),
    })
    .optional(),
  /**
   * Bound on disk-persisted MLX prompt cache. The wrapped server saves
   * evicted entries (and warmed gezel-prefixes) to
   * `<home>/engines/mlx/cache/<modelFingerprint>/<cacheId>.safetensors`
   * so the next supervisor boot or new sibling session can mmap-load
   * the prefix in milliseconds instead of paying full prefill cost.
   * LRU pruning runs on each save when total disk usage exceeds this
   * cap. 0 disables pruning (operator manages disk space themselves).
   * Default 8 GB — generous for several large sessions.
   */
  mlxDiskCacheBudgetMb: z.number().int().min(0).optional(),
  /**
   * Bound on disk-persisted llama.cpp slot caches. Mirrors
   * `mlxDiskCacheBudgetMb`: llama-server's slot save/restore writes
   * `<home>/engines/llama-cpp/slots/<modelHash>/<sessionId>.bin` files
   * that survive supervisor restarts. LRU pruning runs as session
   * caches are saved; 0 disables. Default 8 GB.
   */
  llamaCppDiskCacheBudgetMb: z.number().int().min(0).optional(),
  /**
   * Layered prompt-prefix caching (experimental; A/B-gated).
   *
   * When enabled, `buildInstructions` emits a *purely stable* system
   * message ordered `[model-universal][gezel][project]` and moves the
   * volatile band (workspace files, task, recall, active-task anchor)
   * out of the system message — the context block becomes a frozen
   * message after the tool block, the recency anchor a per-turn user
   * prelude. This makes the wire prefix `[stable system][tools]`
   * reusable across sessions/gezels, and the cache adapters key on
   * cumulative layer hashes (`prefix-model/gezel/gp-<hash>`) instead of
   * the whole-prompt hash. Default OFF — when off, the system message is
   * byte-identical to the legacy single-band ordering.
   *
   * Scope & defaults: this is a LOCAL-ENGINE optimization and never
   * applies to cloud providers (they'd drop the volatile band). When
   * `enabled` is unset it defaults per-engine — ON for `llama-cpp`
   * (perf-proven, no regression) and OFF for `mlx` (wired + unit-tested
   * but not yet validated end-to-end). Set `enabled: true` to opt MLX in
   * too, or `false` to disable both. The `GEZEL_LAYERED_PREFIX_CACHE` env
   * var (`1`/`true`/`0`/`false`) overrides config — used as the eval A/B
   * toggle.
   */
  layeredPrefixCache: z
    .object({
      enabled: z.boolean().optional(),
    })
    .optional(),
  /**
   * Shared-band prompt-prefix reuse on MLX (ADR 0010). Keys the engine's
   * prefix entry on the leading run of the system prompt that sibling
   * sessions of the same (gezel, project) render identically — everything
   * before the task band — instead of the whole prompt, and publishes that
   * entry from a real turn's boundary snapshot so it stays a strict token
   * prefix. **Default ON for mlx** (matched A/B: 43% less prefill from one
   * sibling); set `enabled: false` to opt out.
   * `GEZEL_MLX_SHARED_BAND_PREFIX` (`1`/`true`/`0`/`false`) overrides config
   * as the eval A/B toggle.
   *
   * Distinct from `layeredPrefixCache`, which restructures the prompt into
   * two system messages — a layout the Qwen chat template rejects outright
   * (`System message must be at the beginning.`). This flag changes only
   * cache KEYING; the rendered prompt is byte-identical either way.
   */
  mlxSharedBandPrefix: z
    .object({
      enabled: z.boolean().optional(),
    })
    .optional(),
  /**
   * Tuning knobs for the per-provider request queue.
   *   - `affinity`: when true (the default), the queue prefers
   *     dispatching items that share a session / gezel with recently
   *     running items. Keeps the local-model KV cache warm for
   *     batched work. Disable only to debug FIFO behavior.
   */
  providerQueue: z
    .object({
      affinity: z.boolean().optional(),
    })
    .optional(),
  /**
   * Tuning for the TaskRunner — the layer that paces phase-handoff
   * dispatches so a voorman advancing 50 tasks at once produces a
   * controlled drain rather than 50 simultaneous LLM calls.
   *   - `tickIntervalMs`: how often the runner wakes to check for
   *     pending handoffs it can dispatch. Default 5000ms.
   */
  taskRunner: z
    .object({
      tickIntervalMs: z.number().int().min(500).optional(),
    })
    .optional(),
  /**
   * Fail-fast per-task token/request budget (Theme F). A cumulative ceiling
   * on a task's UNATTENDED spend (a genuine user message resets it), tripping
   * a soft nudge then the existing pause-for-help path so a doomed task stops
   * burning 3–7× the wall-clock instead of spinning to the ceiling.
   *   - `enabled` / `softNudge` / `hardPause`: master + per-stage switches (all default on).
   *   - `scale`: uniform multiplier on every default limit (operator dial).
   *   - `limits`: per-tier overrides (unset fields fall back to defaults × scale).
   * Tier-scaled: a tiny model gets more headroom (it needs more turns for the
   * same work). See providers-adjacent `chat/task-budget.ts` for the defaults.
   */
  taskBudget: z
    .object({
      enabled: z.boolean().optional(),
      softNudge: z.boolean().optional(),
      hardPause: z.boolean().optional(),
      scale: z.number().positive().optional(),
      limits: z
        .record(
          z.enum(['tiny', 'small', 'medium', 'large', 'cloud']),
          z
            .object({
              softTurns: z.number().int().positive().optional(),
              hardTurns: z.number().int().positive().optional(),
              softOutputTokens: z.number().int().positive().optional(),
              hardOutputTokens: z.number().int().positive().optional(),
            })
            .partial(),
        )
        .optional(),
    })
    .optional(),
  /**
   * Idle step supervisor (`TaskScheduler.sweepStuckSteps`). The runner
   * dispatches one turn per step ACTIVATION; if that turn ends without the
   * assignee producing the deliverable or calling `advance_task_step` (it
   * parked on a consultation, aborted, or just stopped), nothing otherwise
   * re-drives the step — it sits active forever. This sweep is the safety
   * net: for an active, non-terminal step whose assignee is idle and which
   * has gone silent past `stallMs`, it first AUTO-ADVANCES when the
   * deliverable already clears the gate, else RE-NUDGES the assignee in
   * their own session — up to `maxRedrives` times, then pauses the task for
   * a human. Gated by engagement mode (off under `reactive`/`off`, like
   * cron ticks) and by per-project ambient-work status. `enabled` defaults
   * true; set false to restore the old "one dispatch, then silence"
   * behavior.
   */
  stuckStep: z
    .object({
      enabled: z.boolean().optional(),
      /** Idle time before a silent step is eligible for re-drive. Default 8 min. */
      stallMs: z.number().int().positive().optional(),
      /** Autonomous re-pokes before the task pauses for a human. Default 3. */
      maxRedrives: z.number().int().positive().optional(),
    })
    .optional(),
  /**
   * Auto-recall: inject top-N relevant memories into the system prompt at
   * the start of each new session. Default on. `topK` caps how many hits
   * are injected; `minScore` filters out weak matches.
   */
  autoRecall: z
    .object({
      enabled: z.boolean().optional(),
      topK: z.number().int().positive().optional(),
      minScore: z.number().optional(),
    })
    .optional(),
  /**
   * Proactive project grounding on each substantive turn. When absent, the
   * balanced preset is used (subject to the legacy autoRecall enabled flag).
   */
  retrieval: RetrievalPolicySchema.optional(),
  /**
   * Auto-summarize: distill a session into project memory when it's
   * archived or has been idle past `idleHours`. The summarization itself
   * runs through the provider/model specified here; falls back to the
   * session's own provider when unset.
   */
  summarization: z
    .object({
      enabled: z.boolean().optional(),
      provider: ProviderNameSchema.optional(),
      model: z.string().optional(),
      minUserTurns: z.number().int().positive().optional(),
      idleHours: z.number().positive().optional(),
    })
    .optional(),
  /**
   * Memory lifecycle. `maintenance` controls the periodic Klerk-driven
   * compaction of aged daily memory files; `lessons` controls the
   * gezel-scope lessons distillation injected into the system prompt.
   * Both default to enabled.
   */
  memory: z
    .object({
      maintenance: z
        .object({
          enabled: z.boolean().optional(),
          /**
           * Only days at least this old are compacted. Min 2 is the
           * extraction-race invariant: appends only ever touch today's
           * file, so compaction and extraction stay disjoint even
           * across a midnight rollover.
           */
          olderThanDays: z.number().int().min(2).optional(),
          /** Skip compaction when the eligible window has fewer entries. */
          minEntries: z.number().int().positive().optional(),
        })
        .optional(),
      lessons: z
        .object({
          enabled: z.boolean().optional(),
          /** Hard cap on the distilled lessons document. */
          maxChars: z.number().int().positive().optional(),
          /** How many days of gezel-scope notes feed each distillation. */
          lookbackDays: z.number().int().positive().optional(),
        })
        .optional(),
    })
    .optional(),
  /**
   * The global search index (`~/.gezel/index/global.db`) — FTS mirrors of
   * session transcripts, the history log, and the documents library. All
   * default to enabled; `enabled` is the master switch. Disabling only stops
   * the writer — sources of truth are untouched and search falls back to
   * scans (history) or empty results (sessions/documents).
   */
  searchIndex: z
    .object({
      enabled: z.boolean().optional(),
      sessions: z.boolean().optional(),
      history: z.boolean().optional(),
      documents: z.boolean().optional(),
    })
    .optional(),
  /**
   * Weekly "what changed" project digests, generated by the Klerk from
   * commits + history events + session activity and written to the project's
   * artifacts drawer under reports/. Default on; also gated by engagement
   * mode (proactive only), like memory maintenance.
   */
  digest: z
    .object({
      enabled: z.boolean().optional(),
    })
    .optional(),
  /** Retention for chat prompt drafts under `artifacts/prompts/`. */
  promptDrafts: PromptDraftConfigSchema.optional(),
  /**
   * Opt-in live gilde content updates. Default OFF. When enabled, the
   * daemon checks registry.npmjs.org roughly daily for newer
   * `@bendyline/gilde` patch releases on the bundled pin's minor line,
   * verifies the tarball against the registry's integrity hash, validates
   * that no currently-resolvable catalog item regresses, and activates the
   * new content under `~/.gezel/gilde/` without a restart. Nothing about
   * the install is sent — the only outbound traffic is the public registry
   * fetch, and it is additionally gated by the security policy's
   * `allowAppNetwork` (the auto-update capability, off only under
   * super-lockdown). Disabling reverts to the bundled content immediately
   * and prunes the cache.
   */
  gildeUpdates: z
    .object({
      enabled: z.boolean().optional(),
    })
    .optional(),
  /**
   * Page libraries (docs/page-libraries.md): browser-ready libraries pages
   * load from this computer. `autoDownload` (default on) fetches a pinned
   * library the first time a page needs it, when the security policy allows
   * app network. Off, only libraries the person installs in Settings, or that
   * came with the app, are used.
   */
  pageLibraries: z
    .object({
      autoDownload: z.boolean().optional(),
    })
    .optional(),
  /**
   * Face recognition (person correlation across photos) — an explicit
   * biometric opt-in, default OFF. Enabling downloads the pinned local face
   * models (~261 MB) and lets the indexer cluster faces into anonymous
   * "Person N" entities the user can name. All processing is on-device; the
   * wipe endpoint (`POST /api/people/wipe`) is the data-erasure path and
   * flips this back off.
   */
  faceRecognition: z
    .object({
      enabled: z.boolean().optional(),
    })
    .optional(),
  /**
   * The launch reference list (`Task.references`): when a craftbook is
   * started with a subject, search knowledge catalogs and the shared library
   * for it and name what matched in every step's prompt. Default on.
   */
  taskReferences: z
    .object({
      enabled: z.boolean().optional(),
    })
    .optional(),
  /**
   * The relevance model: a small on-device cross-encoder that checks each
   * indexed passage against the request before it reaches a prompt. First
   * run turns it on for new installs; absent means off, which is what
   * existing installs keep. Enabling downloads the selected model (pinned in
   * the service's relevance registry) when app network access is allowed.
   */
  relevanceModel: z
    .object({
      enabled: z.boolean().optional(),
      modelId: z.string().min(1).optional(),
    })
    .optional(),
  /**
   * Search photos, video and audio by meaning: an on-device multimodal
   * embedding model (EmbeddingGemma 2) indexes workspace media in the idle
   * tier, and text queries reach them. Absent means on. Enabling downloads
   * the model (~510 MB; ~340 MB more on the first audio or video) when app
   * network access is allowed. `imageTokenBudget` trades indexing time for
   * fidelity (70–1120 vision tokens per image, default 280).
   */
  mediaSearch: z
    .object({
      enabled: z.boolean().optional(),
      imageTokenBudget: z
        .union([z.literal(70), z.literal(140), z.literal(280), z.literal(560), z.literal(1120)])
        .optional(),
    })
    .optional(),
  /**
   * Knowledge catalogs (.gezk) — user-global defaults. The authoritative
   * per-catalog state (exact refs, enablement) lives in
   * `~/.gezel/knowledge/registry.json`; this holds only the preferences the
   * Settings page edits. Network operations honor the security policy's
   * `allowAppNetwork` like every other registry check.
   */
  knowledge: z
    .object({
      /**
       * Install newer versions of catalog-sourced knowledge automatically
       * (default off). Newer versions come from the shipped gilde content;
       * a per-catalog `autoUpdate` in the registry overrides this default.
       */
      autoUpdate: z.boolean().optional(),
      /**
       * Signed publisher registry URL, the machine-shared broker's operator
       * seam. The user daemon resolves updates from gilde and ignores this.
       */
      registryUrl: z.string().optional(),
    })
    .optional(),
  /**
   * The meester's occasional status report — headline + dashboard for
   * the Home greeting band, plus follow-up draft tasks. Runs as the
   * meester gezel when the install is idle, capped per day, and only
   * when projects meaningfully changed since the last run. Default on;
   * gated by engagement mode (proactive, or scheduled during night
   * shift). Manual runs via `POST /api/meester-status/run` bypass the
   * budget and idle gates.
   */
  meesterStatus: z
    .object({
      enabled: z.boolean().optional(),
      /** Automatic runs per local calendar day. Default 4. */
      maxRunsPerDay: z.number().int().min(1).max(24).optional(),
      /** How recent project activity must be to count as "changed". Default 24. */
      changeWindowHours: z.number().positive().optional(),
    })
    .optional(),
  /**
   * The ambient dashboard — the meester periodically composes a squisq
   * dashboard (6-9 markdown blocks) summarizing the whole workshop and
   * renders it to a PNG under `~/.gezel/ambient/` for the OS
   * ambient-display integration (wallpaper / lock-screen rotation).
   * Default OFF: it burns an LLM call plus a Chromium render every
   * interval, so showing it is an explicit choice.
   */
  ambientDashboard: z
    .object({
      enabled: z.boolean().optional(),
      /** Minimum minutes between automatic runs. Default 60. */
      intervalMinutes: z.number().int().min(15).optional(),
      /** Squisq dashboard resolution preset id. Default 'fhd' (1920x1080). */
      resolution: AmbientDashboardResolutionSchema.optional(),
      /** Squisq visual theme. Default 'gezellig' (warm dark). */
      themeId: AmbientDashboardThemeSchema.optional(),
      /**
       * Last physical-pixel primary-display target reported by the Electron
       * shell. Exact canvas dimensions prevent Fill/Zoom wallpaper modes from
       * cropping; the safe area keeps content clear of OS chrome.
       */
      displayTarget: AmbientDashboardDisplayTargetSchema.optional(),
      /** Squisq dashboard cell style. Default 'panel'. */
      style: AmbientDashboardStyleSchema.optional(),
      /** Dated PNGs retained before pruning. Default 48 (~2 days hourly). */
      keep: z.number().int().min(1).max(200).optional(),
    })
    .optional(),
  /**
   * OS ambient display — whether the Electron shell keeps the desktop
   * wallpaper set to the latest ambient dashboard PNG. Applied from the
   * app's user session (never the machine service). Default OFF; the
   * enable flow captures the previous wallpaper for restore-on-disable.
   */
  ambientDisplay: z
    .object({
      applyWallpaper: z.boolean().optional(),
    })
    .optional(),
  /**
   * Gezel growth (purposeful gamification). XP accrues from deduplicated
   * learning signals; level-ups offer evidence-grounded trait / tuning /
   * cosmetic choices the user must approve — nothing is applied without
   * consent. Default ON. Ambient recomputation rides the memory
   * compactor's daily sweep (so it also pauses when memory maintenance
   * or proactive engagement is off); the explicit refresh endpoint is
   * always available.
   */
  growth: z.object({ enabled: z.boolean().optional() }).optional(),
  /**
   * Keurmeester supervision — when a small/local model spins or goes
   * off the rails and the existing recovery machinery (continuation
   * nudges, stuck-step redrives, gates) has exhausted its budget, a
   * frontier model is consulted to diagnose and intervene. Off by
   * default: consults send conversation/task excerpts to the configured
   * cloud provider, so enabling is an explicit, consented choice —
   * local-model users may have chosen local precisely for privacy.
   */
  keurmeester: z
    .object({
      enabled: z.boolean().optional(),
      /** Explicit frontier consult target. Must be a non-local provider. */
      providerName: z.string().optional(),
      model: z.string().optional(),
      /** Permit the bounded takeover rung of the ladder. Default true. */
      allowTakeover: z.boolean().optional(),
      /** Consult budget per chat session. Default 2. */
      maxConsultsPerSession: z.number().int().positive().optional(),
      /** Consult budget per task. Default 3. */
      maxConsultsPerTask: z.number().int().positive().optional(),
      /** Minimum gap between consults on the same session. Default 5 min. */
      cooldownMs: z.number().int().positive().optional(),
    })
    .optional(),
  /**
   * Global defaults for ambient voorman nudges on active projects. Each
   * project can override any of these via `project.nudgeConfig`. Defaults
   * applied when unset (see `packages/service/src/tasks/scheduler.ts`):
   *   rapidIntervalMs:            20 * 60_000     (20 min)
   *   slowIntervalMs:             6 * 60 * 60_000 (6 h)
   *   recentActivityWindowMs:     60 * 60_000     (1 h)
   *   rapidAttemptsBeforeBackoff: 3
   */
  projectNudge: z
    .object({
      enabled: z.boolean().optional(),
      rapidIntervalMs: z.number().int().positive().optional(),
      slowIntervalMs: z.number().int().positive().optional(),
      recentActivityWindowMs: z.number().int().positive().optional(),
      rapidAttemptsBeforeBackoff: z.number().int().positive().optional(),
      firstNudgeGraceMs: z.number().int().nonnegative().optional(),
    })
    .optional(),
  /**
   * Verbose diagnostics — full tool-call args + responses, bridge
   * startup failures with stacks, scheduler cadence reasoning, memory
   * extraction bodies. Off by default; flip on when troubleshooting a
   * specific issue and off again afterward. Output goes to stdout
   * (captured in `~/.gezel/logs/service-YYYY-MM-DD.log`); a small
   * subset also lands in the History view under `debug.*` kinds.
   */
  debugMode: z.boolean().optional(),
  /**
   * When `true`, advanced/power-user surfaces are revealed in the UI —
   * currently the "Scripts" area link in the sidebar. Off by default so
   * the default navigation stays focused. Toggled from Settings → About →
   * Advanced.
   */
  showAdvancedFeatures: z.boolean().optional(),
  /**
   * When `true`, very early work-in-progress surfaces are revealed in the
   * UI and CLI. This is a discoverability preference, not a security or
   * service-layer capability boundary. Defaults on in development builds
   * and off in releases; an explicit user choice always wins.
   */
  showWorkInProgressFeatures: z.boolean().optional(),
  /**
   * Debug-only opt-in: when `true`, the service rewrites every
   * template-derived gezel's `about.md` back to the prose its catalog
   * template ships on each boot — discarding any local edits. Bespoke
   * (LLM-authored) gezels have no template to reset to and are left
   * untouched. Off by default. Read once at startup in
   * `startService` (packages/service/src/service.ts); the same reset can
   * be triggered on demand via `POST /api/gezels/reset-templates`.
   */
  resetTemplatesOnStartup: z.boolean().optional(),
  /**
   * Global "panic button" controlling how much AI activity is allowed.
   *   - `proactive` (default): everything on — proactive prompts,
   *     anti-stall nudges, voorman/meester health checks, cross-gezel
   *     `message_gezel`, all task handoffs, and scheduled triggers.
   *   - `scheduled` (shown as "Tasks + Reactive"): chat, all task
   *     handoffs, and scheduled triggers. No proactive nudges and no
   *     cross-gezel messaging from gezels.
   *   - `reactive`: chat only. Task handoffs and scheduled triggers are
   *     paused. No nudges or cross-gezel messaging from gezels.
   *   - `off`: AI disabled — chat composer is inactive, HTTP chat
   *     sends return 403, schedulers short-circuit. In-flight turns
   *     finish; the pending-sends queue is canceled on transition.
   * Degrading to scheduled/reactive does NOT kill the in-flight
   * queue — it drains normally. Only `off` stops the drain.
   *
   * Background indexing splits across this line rather than sitting on
   * one side of it. The model-backed tiers — Boekwachter summaries,
   * per-file reviews, AI media shadows, area rollups — are task work and
   * stand down below `scheduled` (`isTaskWorkAllowed`, checked at the
   * roster boundary in IndexEnrichmentManager). The local tiers —
   * structural scan, text/image embeddings, faces — keep running in every
   * mode but `off`: they make no model call, and the retrieval that
   * reactive-mode chat still depends on would decay silently without
   * them.
   */
  aiEngagementMode: z.enum(['proactive', 'scheduled', 'reactive', 'off']).optional(),
  /**
   * Whether the desktop app shows a persistent system-tray / menu-bar
   * icon. The tray is the locus for notifications, the engagement-mode
   * toggle, and quick actions; on Windows/Linux it also keeps the app
   * resident when the window is closed (close-to-tray). On by default —
   * `false` disables the tray and restores plain quit-on-close. Read by
   * the Electron main process (packages/app/src/tray.ts), not the
   * service. Absent = enabled.
   */
  showSystemTray: z.boolean().optional(),
  /**
   * Whether the packaged desktop app checks GitHub release metadata for
   * updates when it launches. On by default. `false` suppresses only the
   * automatic launch check; the user-initiated "Check for updates" tray
   * action remains available (subject to the security policy).
   *
   * Read by the Electron main process, not the service. Absent = enabled.
   */
  autoUpdateChecks: z.boolean().optional(),
  /**
   * When the system tray is enabled, controls what the window's close
   * (Red X) button does on Windows/Linux. Off by default → close-to-tray
   * (the window hides and Gezel stays resident in the tray). When `true`,
   * the close button quits the entire app and removes the tray icon
   * instead. Only meaningful when `showSystemTray` is enabled; ignored on
   * macOS, which keeps the app alive on window-all-closed regardless. Read
   * by the Electron main process (packages/app/src/main.ts), not the
   * service. Absent = disabled (close-to-tray).
   */
  quitOnClose: z.boolean().optional(),
  /**
   * Persisted UI theme preference. Server-side because Electron's
   * embedded service binds an ephemeral port every launch — the same
   * install lands on `http://127.0.0.1:55555` one boot and `:44444`
   * the next, and `localStorage` is keyed by origin so a localStorage-
   * only pref strands itself on the previous port. The renderer keeps
   * a localStorage cache for fast first paint, but this field is the
   * source of truth across boots.
   */
  themePref: z.enum(['system', 'light', 'dark']).optional(),
  /**
   * Whether the terminal UI renders streamed and persisted model reasoning
   * inline with the chat transcript. CLI-only presentation preference;
   * absent/true shows reasoning, while false keeps it represented only by
   * the live token counter.
   */
  cliShowThinking: z.boolean().optional(),
  /**
   * Whether the terminal UI shows streamed write payloads inline. This is
   * deliberately opt-in because file, artifact, and task-note bodies can be
   * long; absent/false keeps the compact tool activity row only.
   */
  cliShowWrites: z.boolean().optional(),
  /**
   * Last-used document export settings. This is the cross-boot source of
   * truth for the editor's quick-export action; see
   * `DocumentExportOptionsSchema`.
   */
  documentExportOptions: DocumentExportOptionsSchema.optional(),
  /**
   * The document viewers' View menu choices, one set for the whole app (see
   * `DocumentViewPreferencesSchema`). Server-side for the same reason as
   * `themePref`; the renderer keeps a localStorage cache for first paint.
   */
  documentView: DocumentViewPreferencesSchema.optional().catch(undefined),
  /**
   * Whether the document editors paint red spelling squiggles as you
   * write. Defaults to `true`. Turning both this and
   * `inlineGrammarChecking` off means the proofing engine never loads at
   * all — the WASM is fetched lazily on the first pass, not on mount.
   */
  inlineSpellChecking: z.boolean().optional(),
  /**
   * Whether the document editors paint grammar and style squiggles.
   * Defaults to `true`. Separate from spelling because grammar findings
   * are the opinionated half: harper flags usage, punctuation, and
   * readability, and someone drafting notes may want the misspellings
   * without the advice.
   */
  inlineGrammarChecking: z.boolean().optional(),
  /**
   * Which side of the window the primary navigation sidebar
   * (projects / gezellen / documents / …) sits on. Server-side for the
   * same reason as `themePref` — the embedded service rebinds an
   * ephemeral port each launch and `localStorage` is keyed by origin, so
   * a localStorage-only pref would strand on the previous boot's port.
   * The renderer keeps a localStorage cache for fast first paint; this is
   * the cross-boot source of truth. Absent = the default
   * (`DEFAULT_SIDEBAR_SIDE`, `left`; it was `right` until 2026-11-11). The
   * picker always writes the side by name, so a choice outlives a change
   * of default.
   */
  sidebarSide: z.enum(['left', 'right']).optional(),
  /**
   * @deprecated Nothing reads this. Home's greeting was a sheet over the
   * conversation that could be rolled up; it is an ordinary tab since 2026-12.
   * Kept so an older client's write still validates.
   */
  homeGreetingCollapsed: z.boolean().optional(),
  /**
   * First-run onboarding steps the person finished or skipped: which folders
   * the crew should look after, and whether to work while they sleep. A step
   * with no stamp is offered on Home until it has one.
   */
  onboarding: z
    .object({
      foldersStepDoneAt: z.string().optional(),
      overnightStepDoneAt: z.string().optional(),
      /** When the first project the person asked for finished. */
      firstProjectDoneAt: z.string().optional(),
      /**
       * When the person first opened a finished result from its card. The
       * folder and night-work question waits for it, so it never competes
       * with the first thing the crew made.
       */
      firstResultOpenedAt: z.string().optional(),
      /** When the downloads first run deferred (the image reader) started; once per install. */
      optionalDownloadsAt: z.string().optional(),
    })
    .optional(),
  /**
   * What the person said they want help with, as interest-area ids in the
   * order they were picked. It orders what the welcome, Home's Create tab and
   * the galleries offer; it never hides anything and never enters a prompt.
   * Raw strings so a build that does not know an id keeps it on the next
   * save; read it through `resolveInterestAreas`. `askedAt` is stamped on an
   * answer or a skip, so the question is never asked twice.
   */
  interests: z
    .object({
      areas: z.array(z.string()).default([]),
      askedAt: z.string().optional(),
    })
    .optional(),
  /**
   * Workshop tempo — how frenetic the meester/voorman's proactive
   * behavior feels. Only has any effect when `aiEngagementMode` is
   * `proactive`; gated behaviors read intervals + prompt text from
   * the tempo instead of the bare defaults. The three graded tiers
   * stay in Dutch to match the gezel vocabulary:
   *   - `gezellig` — cozy. Long gaps between nudges, gentle tone.
   *   - `bedrijvig` (default) — "busy in a good way." Current cadence.
   *   - `druk` — pressured. Short gaps, direct tone.
   *   - `dolle-boel` — tiny gaps, all-caps prompts.
   */
  workshopTempo: z.enum(['gezellig', 'bedrijvig', 'druk', 'dolle-boel']).optional(),
  /**
   * Night Shift — a nightly window during which deferred, idle-friendly
   * batch work runs (boekwachter enrichment, code scanning, the bundled
   * daily meester oversight review). Tasks flagged `nightShift.enabled`
   * only dispatch while the shift is ON; interactive and scheduled work
   * always preempts them. The shift activates inside `window` (local
   * hours, wraps midnight) and latches OFF once no pending night-shift
   * work remains, restarting next night.
   *
   *   - `enabled` — master toggle. Absent = on.
   *   - `window` — local start/end hour. Absent = 22:00 → 06:00.
   *   - `keepAwakeWhileRunning` — hold a power-save blocker so the machine
   *     does not sleep while night-shift work is in flight (all OS).
   *   - `wakeOnStart` — schedule an OS wake at window start so a sleeping
   *     machine comes up for the shift (macOS `pmset` only; no-op else).
   *   - `pauseOnBattery` — stand the shift down while the computer runs on
   *     battery (as the desktop app reports it) and resume on mains. Absent
   *     = on. Unknown power state never holds the shift.
   *   - `modelOverride` — optional Night Shift provider/model defaults.
   *     Disabled or absent inherits the ordinary install defaults. Per-gezel
   *     provider/model pins still win because this remains a default, not a
   *     forced routing rule.
   *   - `quotaReserve` — quota reserve for metered services. Night-shift
   *     handoffs and index summaries on a quota-reporting provider (Copilot,
   *     Claude CLI, Codex CLI, OpenRouter) are held while any of its non-unlimited
   *     buckets sits at or below the effective floor; running turns are
   *     never interrupted, and providers without quota data are allowed.
   *     `overall` holds while a bucket's remaining% <= percent — ON by
   *     default (absent = enabled, percent 20). `perDay` reserves
   *     percent x fractional-days-until-reset — opt-in (absent =
   *     disabled, percent 10 when enabled); buckets without a future
   *     resetDate skip it. The strictest applicable floor wins per
   *     bucket, clamped to 0-100. Read by `NightShiftQuotaGate`.
   *   - `allowApiKeys` — night work may spend on an OpenAI or Anthropic API
   *     key. Those companies report no quota or limit Gezel can read, so
   *     nothing would stop a night that runs away: absent or false, night
   *     tasks and index summaries on either wait for the person's OK.
   *
   * Read by `NightShiftManager` (window/enable), the task/chat and index
   * enrichment paths (model defaults), and the Electron main process
   * (power flags, via the power-intent poll).
   */
  nightShift: z
    .object({
      enabled: z.boolean().optional(),
      window: z
        .object({
          startHour: z.number().int().min(0).max(23),
          endHour: z.number().int().min(0).max(23),
        })
        .optional(),
      keepAwakeWhileRunning: z.boolean().optional(),
      wakeOnStart: z.boolean().optional(),
      pauseOnBattery: z.boolean().optional(),
      /** One desktop notification when the morning review is ready. Absent = on. */
      morningNotification: z.boolean().optional(),
      allowApiKeys: z.boolean().optional(),
      modelOverride: z
        .object({
          enabled: z.boolean().optional(),
          provider: ProviderNameSchema.optional(),
          model: z.string().optional(),
        })
        .optional(),
      quotaReserve: z
        .object({
          overall: z
            .object({
              enabled: z.boolean().optional(),
              percent: z.number().min(0).max(100).optional(),
            })
            .optional(),
          perDay: z
            .object({
              enabled: z.boolean().optional(),
              percent: z.number().min(0).max(100).optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
  /**
   * Tool-filtering policy for MCP tool calls exposed to a gezel. When
   * active, the service narrows the tool surface to what a gezel's
   * `role` typically needs, stripping the long tail of unrelated tools
   * before they reach the model. This cuts several kilobytes of JSON
   * schema out of every request — critical for small local models
   * where each tool schema competes with conversation for context,
   * but also a sensible default that keeps big-model turns focused.
   *
   *   - `always`: filter every session by role.
   *   - `never`: expose every available tool to every gezel.
   *   - `small-model`: filter only when the active model's parameter
   *     size is under 5B (local providers only).
   *
   * Default when unset: `always`. Tier-1 OpenAI accounts hit TPM
   * caps on the first message when the full ~60-tool surface is
   * sent every turn, so the filter applies cloud-side too. Users
   * who genuinely want the full surface can set `'never'`. Copilot
   * sessions route through the Copilot SDK which owns its own MCP
   * wiring; filtering there is a future refinement.
   */
  toolFilterMode: z.enum(['always', 'never', 'small-model']).optional(),
  /**
   * Communication channels — user-chosen transports that gezels can
   * send messages over to reach the user outside the app window.
   * Per-channel credentials (webhook bearer/basic auth) live in
   * SecretStore, not in this file.
   */
  channels: ChannelsConfigSchema.optional(),
  /**
   * Copilot-only install-level default: when true, new Copilot sessions
   * deny the CLI's built-in tools (bash, web_fetch, file ops, grep) and
   * force the model to work through our MCP tools. Per-gezel override
   * lives in `GezelFrontmatter.sandboxCopilot`. Missing defaults to true;
   * explicit false is the deliberate unrestricted-SDK escape hatch.
   */
  sandboxCopilot: z.boolean().optional(),
  /**
   * Script sandbox switches. `windowsContainer` (missing = on) lets Windows
   * run sandboxed Node scripts inside Microsoft's MXC process container
   * whenever the daemon's probe finds one that works. Off restores the
   * behavior without it: scripts that need a network boundary fail closed.
   * Kept out of `securityPolicy` so the presets never toggle it.
   */
  scriptSandbox: z.object({ windowsContainer: z.boolean().optional() }).optional(),
  /**
   * Settings for the `anthropic-cli` provider — the wrapper that drives
   * the local `claude` CLI per chat turn. Auth is whatever the CLI is
   * already logged in with on this host; no API key field here.
   *
   *   - `binaryPath`: explicit override of the `claude` executable. When
   *     unset, the provider resolves it from `$PATH`.
   *   - `manageRuntimeFiles` (default true): write a per-session
   *     `.mcp.json` to `~/.gezel/runtime/anthropic-cli/...` and pass it
   *     via `--mcp-config` so gezel-mcp tools (memories, tasks, team
   *     management, documents, history) are visible to Claude. Setting
   *     this to false skips the MCP wiring and runs Claude with only
   *     its built-in tools.
   *   - `defaultPermissionMode` (default `acceptEdits`): per-install
   *     fallback when neither the project nor gezel sets
   *     `claudePermissionMode`. Forwarded as `--permission-mode <value>`.
   *   - `extraModels`: extend the hardcoded model list (e.g. to pin a
   *     newly-released id ahead of an app update).
   */
  anthropicCli: z
    .object({
      binaryPath: z.string().optional(),
      manageRuntimeFiles: z.boolean().optional(),
      defaultPermissionMode: ClaudePermissionModeSchema.optional(),
      extraModels: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
      /**
       * Number of long-lived `claude` subprocesses to keep warm at once.
       * Each pool slot holds one stream-json child process pinned to a
       * specific chat session — turn 2+ of a session skips the
       * ~1–2 sec cold-start tax. When N+1 sessions need slots, the
       * least-recently-used worker is evicted (skipping any worker
       * mid-turn). More slots = lower per-turn latency for parallel
       * gezel-to-gezel work; more memory (each `claude` process can be
       * 100–200 MB resident). Workers spawn on demand and idle-reap, so
       * the cap prices burst width, not resident cost. Default 10.
       */
      poolSize: z.number().int().min(1).max(32).optional(),
      /**
       * Seconds a warm worker can sit idle before being shut down to
       * free memory. Resets on every turn. Default 600 (10 min) —
       * mirrors `NativeEngineSupervisor`'s idle convention.
       */
      workerIdleSec: z.number().int().min(60).max(3600).optional(),
    })
    .optional(),
  /**
   * Settings for the `codex-cli` provider — the wrapper that drives
   * OpenAI's `codex` CLI (`@openai/codex`) per chat turn. Like the
   * `anthropic-cli` provider, auth is whatever the CLI is already set
   * up with on this host (either `codex login` for ChatGPT-account
   * auth, or an `OPENAI_API_KEY` / `CODEX_API_KEY` in the user's
   * environment); no API key field here. Each turn spawns a fresh
   * `codex exec` (or `codex exec resume <thread_id>` for follow-ups)
   * subprocess — Codex CLI has no long-lived streaming-input equivalent
   * to Claude's `--input-format stream-json`, so there's no warm worker
   * pool. Current CLIs still receive each individual prompt over stdin.
   *
   *   - `binaryPath`: explicit override of the `codex` executable.
   *     When unset, the provider resolves it from `$PATH`.
   *   - `manageRuntimeFiles` (default true): write a per-session
   *     `CODEX_HOME` directory containing `config.toml` (instructions,
   *     model, MCP servers, reasoning effort) and a symlink to the
   *     user's `~/.codex/auth.json` if it exists. Setting this to
   *     false runs `codex exec` against the user's default
   *     `~/.codex/` and skips the gezel-mcp wiring.
   *   - `defaultPermissionMode` (default `edit`): per-install fallback
   *     when neither a project nor gezel has selected a Codex posture.
   *     Mapped onto Codex's sandbox / approval model: legacy `default`
   *     and `acceptEdits`, plus current `edit`, →
   *     `--sandbox workspace-write --ask-for-approval never`; `plan` →
   *     `--sandbox read-only --ask-for-approval never`; `reviewed` →
   *     `--approve-for-me`; current `full` and legacy `bypassPermissions`
   *     → `--dangerously-bypass-approvals-and-sandbox`.
   *   - `defaultReasoningEffort`: per-install fallback for Codex's
   *     `model_reasoning_effort` config knob. Forwarded as `-c
   *     model_reasoning_effort="<effort>"`; supported values remain
   *     model-dependent.
   *   - `extraModels`: extend the hardcoded model list (e.g. to pin
   *     a newly-released id ahead of an app update).
   *   - `extraConfigOverrides`: power-user escape hatch — extra
   *     `-c <key>=<value>` flags appended verbatim to every `codex
   *     exec` invocation. Use sparingly; the values are JSON-parsed
   *     by Codex.
   */
  codexCli: z
    .object({
      binaryPath: z.string().optional(),
      manageRuntimeFiles: z.boolean().optional(),
      defaultPermissionMode: CodexPermissionModeCompatSchema.optional(),
      defaultReasoningEffort: z
        .enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
        .optional(),
      extraModels: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
      extraConfigOverrides: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  /**
   * Generalist mode — one switch for how much orchestration wraps a piece
   * of work. See `core/generalist-mode.ts` and `docs/generalist-mode.md`.
   *
   *  - `on`: craftbook tasks run in **generalist** execution — one gezel
   *    owns every step in one continuous session, with the union of every
   *    step's tools and the task outline in view; steps are still disclosed
   *    one at a time and every step gate still applies. The Meester's
   *    `start_project` routes concrete asks to a single solo lead.
   *  - `off`: **stepwise** execution — a specialist per `suggestedRole`, a
   *    fresh session per gezel change, a per-step tool kit — and crew
   *    kickoff (the escape hatch for a frontier provider).
   *  - `auto` (**the default**, including when unset): generalist execution
   *    for hosted frontier providers (copilot, anthropic, anthropic-cli,
   *    openai, codex-cli), stepwise for on-device models; solo kickoff for
   *    frontier providers and local MEDIUM (the measured 2026-07-17 rule).
   *
   * The quality gates stay the universal floor in both modes — that is what
   * makes generalist execution safe. Resolved once per task at create and
   * stamped as `Task.executionMode`, so changing this never flips a running
   * task.
   */
  generalistMode: z.enum(['auto', 'on', 'off']).optional(),
  /**
   * How much of a craftbook's recipe a task imposes: `stepwise`,
   * `generalist`, or `outcome` (one owner held to the book's contract, the
   * recipe as advice). Outranks the task half of `generalistMode`; `auto`
   * (the default, including when unset) defers to it. `generalistMode`
   * still decides the Meester's kickoff shape. See docs/task-strategies.md.
   */
  taskStrategy: z.enum(['auto', 'stepwise', 'generalist', 'outcome']).optional(),
  /**
   * Settings → Artificial intelligence → "Check work before handing it in".
   * `auto` (the default, including when unset) reviews an outcome task's
   * work once its contract checks pass, where the book's work suits a review
   * and the model running it was measured to gain from one; `off` never
   * does. See `resolveOutcomeReview` (core tasks/outcome-review.ts).
   */
  taskReview: z.enum(['auto', 'off']).optional(),
  /**
   * Settings → Artificial intelligence → "Model use". `off` (Full power, the
   * default, including when unset) runs every gezel set to Default on the
   * Default model. `efficiency` keeps the Default model for everything but
   * work marked light (`modelNeed: 'light'` on a craftbook step or book, and
   * the background chores that ask for it), which runs on a lighter model of
   * the same provider. A gezel with its own model is never moved, and the
   * Default model is never unloaded for light work. `GEZEL_MODEL_ROUTING`
   * overrides it. See core model-efficiency.ts.
   */
  modelRouting: z.enum(['off', 'efficiency']).optional(),
  /**
   * The lighter model Efficiency mode uses, per provider. Unset: one step
   * down on Claude and ChatGPT (Opus to Sonnet, Sol to Luna), and on this
   * computer the best installed model that fits beside the Default one.
   */
  efficientModel: z
    .object({
      copilot: z.string().optional(),
      openai: z.string().optional(),
      anthropic: z.string().optional(),
      'anthropic-cli': z.string().optional(),
      'codex-cli': z.string().optional(),
      ollama: z.string().optional(),
      'llama-cpp': z.string().optional(),
      'apple-foundation-models': z.string().optional(),
      'android-mlkit': z.string().optional(),
      mlx: z.string().optional(),
      ds4: z.string().optional(),
      remote: z.string().optional(),
      'openai-compatible': z.string().optional(),
      openrouter: z.string().optional(),
    })
    .optional(),
  /**
   * @deprecated Pre-v2 name for `generalistMode` (`flat` ≙ `on`, `scaffold`
   * ≙ `off`). Still declared so `Store.ensureLayout` can read and migrate a
   * config written by an older daemon — this schema is non-strict and would
   * otherwise strip the key before the migration ever saw it. Never written
   * by current code.
   */
  executionDensity: z.enum(['auto', 'flat', 'scaffold']).optional(),
  /**
   * Whether the `@playwright/mcp` system toolset should launch Chromium
   * in headless mode. Default `true` — avoids a visible Chrome window
   * popping up every time a gezel uses `browser_*` tools. Set to `false`
   * to watch the browser while debugging automation. Applies only when
   * the toolset is in use; no effect when the toolset isn't installed.
   */
  playwrightHeadless: z.boolean().optional(),
  /**
   * Allow/deny globs evaluated by the `fetch_url` MCP tool. Default
   * behavior with both unset: every URL is allowed. When `allow` is
   * populated, only matching URLs are allowed. `deny` always wins
   * when both match. Glob syntax is standard shell (`*`, `**`, etc.);
   * matched against the full URL string.
   */
  fetchUrl: z
    .object({
      allow: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
    })
    .optional(),
  /**
   * Configuration for the `web_search` MCP tool. `provider` picks the
   * active backend; `fallbackProvider` runs when the primary is
   * unavailable (missing key, transport error). When both unset,
   * `web_search` defaults to `wikipedia` — zero key, always available.
   *
   * `allow` / `deny` are glob-matched against the *query string* (not
   * URLs); use them for abuse prevention. Empty defaults are fine.
   */
  webSearch: z
    .object({
      provider: z.enum(['brave', 'wikipedia', 'tavily', 'mock']).optional(),
      fallbackProvider: z.enum(['brave', 'wikipedia', 'tavily']).optional(),
      defaultLimit: z.number().int().min(1).max(20).optional(),
      allow: z.array(z.string()).optional(),
      deny: z.array(z.string()).optional(),
    })
    .optional(),
  /**
   * Recently-opened projects, newest-first. Deprecated — superseded by
   * `recentTabs`, which carries projects alongside gezels, documents,
   * and tasks. Kept for one-shot boot-time migration; new writes go to
   * `recentTabs`.
   */
  projectMru: z
    .array(
      z.object({
        id: z.string(),
        at: z.number(),
      }),
    )
    .optional(),
  /**
   * Last N items the user clicked, across all four entity kinds. Two
   * fields drive behavior:
   *  - `at` (epoch ms) is `lastAccessedAt`, used **only** for LRU
   *    eviction at the cap.
   *  - `order` is the stable left-to-right tab position. Assigned when
   *    a tab is first opened; never changed by re-clicks. Drag-rearrange
   *    (future) will rewrite `order` values directly.
   * Display fields (name, icon) are NOT stored — resolved live at render
   * time so renames don't leave stale labels in the bar.
   */
  recentTabs: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('project'),
          id: z.string(),
          at: z.number(),
          order: z.number(),
        }),
        z.object({
          kind: z.literal('gezel'),
          id: z.string(),
          at: z.number(),
          order: z.number(),
        }),
        z.object({
          kind: z.literal('document'),
          path: z.string(),
          at: z.number(),
          order: z.number(),
        }),
        z.object({
          kind: z.literal('task'),
          ref: z.string(),
          at: z.number(),
          order: z.number(),
        }),
        z.object({
          kind: z.literal('area'),
          area: z.enum([
            'projects',
            'gezels',
            'documents',
            'tasks',
            'scripts',
            'history',
            'settings',
            'benchmarks',
          ]),
          at: z.number(),
          order: z.number(),
        }),
      ]),
    )
    .optional(),
  /**
   * External-folder configuration. When unset, all data lives under
   * `~/.gezel/` (the local-first default). When a per-scope field is
   * set, that scope's content lives at the configured absolute path.
   * Mutated only by the folders move worker; never written directly
   * via the config PUT endpoint. See {@link ExternalFoldersSchema}.
   */
  externalFolders: ExternalFoldersSchema.optional(),
  /**
   * OpenAI-compatible servers the person added (Settings → Model servers).
   * Written only by `/api/model-servers`; `PUT /api/config` refuses it. A list
   * that does not parse reads as unset, and the routes then refuse to write
   * over it rather than discard it. See {@link ModelServerSchema}.
   */
  modelServers: ModelServersSchema.optional().catch(undefined),
});
/**
 * Named so the declarations that build on the config ({@link
 * UpdateConfigRequestSchema}) print this name rather than every setting
 * again. Each copy was about 33 KB, too far apart for gzip to fold, against
 * the package's size budget. Named through the object, not a bare shape
 * const like CraftbookStepShape: a shape const carries every setting's doc
 * comment into the declarations, which here is about 78 KB more.
 */
export interface GezelConfigZodSchema extends z.ZodObject<(typeof GezelConfigObject)['shape']> {}
export const GezelConfigSchema: GezelConfigZodSchema = GezelConfigObject;

export const RecentTabAreaSchema = z.enum([
  'projects',
  'gezels',
  'documents',
  'tasks',
  'craftbooks',
  'scripts',
  'history',
  'settings',
  // In-app eval-running panel ("Benchmarks"). Lives alongside the
  // other top-level areas so users can launch + review benchmark
  // runs without leaving the app.
  'benchmarks',
  // Built-in documentation (TOC + articles, served by /api/handboek).
  'handboek',
  // Knowledge catalog browser (appears once the user registers ≥1 catalog).
  'knowledge',
]);
export type RecentTabArea = z.infer<typeof RecentTabAreaSchema>;

/**
 * `pinned: true` exempts a tab from MRU eviction. The cap stays the
 * same for unpinned tabs; pinned tabs can grow the list past it.
 * Optional / absent = unpinned.
 */
export const RecentTabSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('project'),
    id: z.string(),
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('gezel'),
    id: z.string(),
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('document'),
    path: z.string(),
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('task'),
    ref: z.string(),
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('area'),
    area: RecentTabAreaSchema,
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('script'),
    projectId: z.string(),
    name: z.string(),
    /** Library scope the editor loads from; absent = the project's own scripts. */
    scope: z.enum(['standard', 'user']).optional(),
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('craftbook'),
    id: z.string(),
    /** Which catalog the book lives in. `local` is editable; others are read-only. */
    source: z.enum(['bundled', 'local', 'project']).optional(),
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('craftbook-script'),
    craftbookId: z.string(),
    name: z.string(),
    at: z.number(),
    order: z.number(),
    pinned: z.boolean().optional(),
  }),
]);
export type RecentTab = z.infer<typeof RecentTabSchema>;
export type GezelConfig = z.infer<typeof GezelConfigSchema>;

const UpdateConfigRequestOverridesShape = {
  defaultSttModel: z.string().nullable().optional(),
  ollamaThink: z.boolean().nullable().optional(),
  firstRunInstallError: z.string().nullable().optional(),
  microphoneDeviceId: z.string().max(1024).nullable().optional(),
  microphoneDeviceLabel: z.string().max(1024).nullable().optional(),
  // Request side accepts `null` so "disconnect from the remote daemon"
  // can clear the stored Branch-1 target; writeConfig strips the null.
  service: z.object({ url: z.string(), token: z.string() }).nullable().optional(),
  // llama-cpp Advanced overrides the Settings UI can reset to their
  // default. The read/on-disk shape stays non-null (`.optional()`); the
  // request side accepts `null` so picking the default sentinel (Auto /
  // q8_0 / Off) clears a previously-pinned value. `writeConfig` strips
  // the null before persistence. Without this, sending `undefined` is
  // dropped by JSON.stringify and the field can never be un-pinned.
  llamaCppBaseUrl: z.string().nullable().optional(),
  llamaCppModelPath: z.string().nullable().optional(),
  llamaCppBackendOverride: z
    .enum(['auto', 'cuda', 'rocm', 'vulkan', 'metal', 'cpu'])
    .nullable()
    .optional(),
  llamaCppKvCacheType: z.enum(['f16', 'q8_0', 'q4_0']).nullable().optional(),
  llamaCppFlashAttn: z
    .union([z.boolean(), z.enum(['on', 'off', 'auto'])])
    .nullable()
    .optional(),
  llamaCppSpecType: z
    .enum([
      'none',
      'draft-mtp',
      'draft-eagle3',
      'draft-dflash',
      'draft-simple',
      'ngram-mod',
      'ngram-simple',
      'ngram-map-k',
      'ngram-map-k4v',
      'ngram-cache',
    ])
    .nullable()
    .optional(),
  llamaCppCpuMoe: z.boolean().nullable().optional(),
  llamaCppSpecDraftSampling: z.enum(['greedy', 'probabilistic']).nullable().optional(),
  ...LlamaCppV4ConfigResetSchema.shape,
  llamaCppSwaFull: z.boolean().nullable().optional(),
  // MLX Advanced overrides the Settings UI can reset to their default —
  // same reset-on-null contract as the llama-cpp fields above.
  mlxBaseUrl: z.string().nullable().optional(),
  mlxModelPath: z.string().nullable().optional(),
  mlxPackageSpec: z.string().nullable().optional(),
  mlxKvBits: z.number().int().min(0).max(8).nullable().optional(),
  mlxSpecDraftModelPath: z.string().nullable().optional(),
  mlxSpeculativeDecoding: z.boolean().nullable().optional(),
  mlxSpecBlockSize: z.number().int().positive().nullable().optional(),
  /**
   * Direct mutation is rejected by the route — the move worker is the
   * only writer, immediately before triggering a service restart. The
   * schema accepts the shape (with nullable variants) so the worker can
   * reuse the same code path.
   */
  externalFolders: z
    .object({
      documents: z.string().min(1).nullable().optional(),
      gezels: z.string().min(1).nullable().optional(),
      projects: z.string().min(1).nullable().optional(),
    })
    .nullable()
    .optional(),
};
/** Named for the reason {@link GezelConfigZodSchema} is. */
export interface UpdateConfigRequestZodSchema
  extends z.ZodObject<
    z.core.util.Extend<GezelConfigZodSchema['shape'], typeof UpdateConfigRequestOverridesShape>
  > {}
/** Request shape for PUT /api/config. Mirrors `GezelConfig` but
 *  widens select fields to accept explicit `null` as a
 *  reset-to-default signal — the store treats null as "delete the
 *  key" so the on-disk read shape stays narrow. */
export const UpdateConfigRequestSchema: UpdateConfigRequestZodSchema = GezelConfigSchema.extend(
  UpdateConfigRequestOverridesShape,
);
export type UpdateConfigRequest = z.infer<typeof UpdateConfigRequestSchema>;

export const ListGezelsResponseSchema = z.object({
  gezels: z.array(GezelSummarySchema),
});

export const CreateGezelRequestSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  role: z.string().optional(),
  /**
   * Optional gender (`male` / `female` / `non-binary`). When omitted the
   * service derives one from the name's gendered pool with a small flat
   * chance of non-binary regardless of name. Pass explicitly when the
   * caller already paired a name with a gender (UI form, or the
   * `pickRandomNameWithGender` helper) so the NB share isn't re-rolled.
   */
  gender: GezelGenderSchema.optional(),
  model: z.string().optional(),
  /**
   * The gezel's about.md — injected verbatim into their system prompt.
   * MCP's `create_gezel` tool requires this with a min length. UI flows
   * (where an icon + about are generated asynchronously) may omit and
   * the service fills in a placeholder; those code paths always follow
   * up with an explicit `updateGezelAbout` once generation completes.
   */
  about: z.string().optional(),
});

export const GezelResponseSchema = GezelDetailSchema;

/**
 * Character-sheet payload returned by every growth route (GET and all
 * mutations) — mutating responses return the full refreshed payload so
 * the UI swaps state in atomically.
 */
export const GezelGrowthResponseSchema = z.object({
  state: GezelGrowthStateSchema,
  /** XP needed for the NEXT level — the progress-bar denominator. */
  nextLevelXp: z.number().int(),
  /** Active traits from frontmatter (the authoritative set). */
  activeTraits: z.array(GezelTraitSchema),
  /**
   * Adopted-but-missing-from-frontmatter trait ids — a wholesale
   * gezel.md save (squisq editor) can silently drop a trait; the UI
   * surfaces these as "lost to an edit".
   */
  driftedTraitIds: z.array(z.string()),
});
export type GezelGrowthResponse = z.infer<typeof GezelGrowthResponseSchema>;

export const AcceptGrowthProposalRequestSchema = z.object({
  proposalId: z.string().min(1),
});
export type AcceptGrowthProposalRequest = z.infer<typeof AcceptGrowthProposalRequestSchema>;

export const DeclineGrowthLevelUpRequestSchema = z.object({
  /** Omit to skip the whole level (all trait proposals → declined). */
  proposalId: z.string().min(1).optional(),
});
export type DeclineGrowthLevelUpRequest = z.infer<typeof DeclineGrowthLevelUpRequestSchema>;

export const UpdateGezelMarkdownRequestSchema = z.object({
  source: z.string(),
});

export const UpdateGezelAboutRequestSchema = z.object({
  source: z.string(),
});

export const RenameGezelRequestSchema = z.object({
  name: z.string().min(1),
});
export type RenameGezelRequest = z.infer<typeof RenameGezelRequestSchema>;

/**
 * Replace the `defaults` map on a fixed-function gezel's frontmatter.
 * `tool` and `promptKey` are template-owned — only `defaults` is
 * editable from the UI today. Pass `null` to clear all defaults.
 */
export const UpdateGezelFixedFunctionDefaultsRequestSchema = z.object({
  defaults: z.record(z.string(), z.unknown()).nullable(),
});
export type UpdateGezelFixedFunctionDefaultsRequest = z.infer<
  typeof UpdateGezelFixedFunctionDefaultsRequestSchema
>;

export const UpdateGezelSettingsRequestSchema = z.object({
  /** `null` clears the override and lets the gezel inherit the global default. */
  provider: ProviderNameSchema.nullable().optional(),
  model: z.string().nullable().optional(),
  reasoningEffort: z.string().nullable().optional(),
  /** `null` goes back to following the role. */
  factualWriting: z.boolean().nullable().optional(),
  /** `null` clears the per-gezel num_ctx override. */
  numCtx: z.number().int().positive().nullable().optional(),
  /** `null` inherits the global autoRecall default. */
  autoRecall: z.boolean().nullable().optional(),
  /** `null` clears the per-gezel indexed-context policy. */
  retrieval: RetrievalPolicySchema.nullable().optional(),
  /** `null` clears the chat bubble font override. */
  font: z.string().nullable().optional(),
  /** `null` inherits the install-level `GezelConfig.sandboxCopilot`. */
  sandboxCopilot: z.boolean().nullable().optional(),
  /** `null` clears the gezel override so project/install Claude defaults apply. */
  claudePermissionMode: ClaudePermissionModeSchema.nullable().optional(),
  /** `null` inherits the project/install Codex execution posture. */
  codexPermissionMode: CodexPermissionModeCompatSchema.nullable().optional(),
  /**
   * `null` clears the per-gezel sampling/reasoning/structured-output
   * override; the gezel falls back to the catalog manifest's recommended
   * defaults. A value replaces the override wholesale.
   */
  tuning: ChatModelTuningSchema.nullable().optional(),
  /**
   * Canonical tuning-profile id (e.g. `thinking-coding`). `null` clears
   * the selection (revert to template default or "automatic"). The
   * resolver applies the profile as a layer between installDefault and
   * catalog base — see `tuning-profile-registry.ts`.
   */
  tuningProfile: TuningProfileIdSchema.nullable().optional(),
  /**
   * When `true`, the UI renders the gezel's custom `icon.svg` instead of
   * their parametric poppetje. `null` clears the override (default —
   * render poppetje).
   */
  iconOverride: z.boolean().nullable().optional(),
  /**
   * Per-gezel override of `config.recognition.mode`. `null` clears it
   * (inherit the install default).
   */
  recognition: z.enum(['auto', 'always', 'off']).nullable().optional(),
  /** Replaces the gezel's character record. */
  character: GezelCharacterSchema.optional(),
});
export type UpdateGezelSettingsRequest = z.infer<typeof UpdateGezelSettingsRequestSchema>;

export const GenerateGezelIconRequestSchema = z.object({
  instruction: z.string().optional(),
});
export type GenerateGezelIconRequest = z.infer<typeof GenerateGezelIconRequestSchema>;

export const GenerateGezelAboutRequestSchema = z.object({
  role: z.string().optional(),
});

export const ModelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** One short line a picker shows beside the name, never in the closed control. */
  description: z.string().optional(),
  /**
   * Heading a picker lists this model under. Models sharing one are listed
   * together, groups in the order they first appear; ungrouped models come
   * first without a heading.
   */
  group: z.string().optional(),
  supportsReasoning: z.boolean().optional(),
  reasoningEfforts: z.array(z.string()).optional(),
  defaultReasoningEffort: z.string().optional(),
  contextWindow: z.number().optional(),
  /** Reply ceiling this host applies by default. Phones report it with the
   * window they actually run the model at, not the provider maximum. */
  maxOutputTokens: z.number().int().positive().optional(),
  /**
   * Whether the model supports structured tool / function calling. Cloud
   * providers can assume true for their current chat models; Ollama sets
   * this per-model via a family-prefix allowlist so the UI can warn when
   * a gezel is pinned to a non-tool-capable local model.
   */
  supportsTools: z.boolean().optional(),
  /** Whether a reply can be held to a JSON Schema. Absent where nobody has checked. */
  structuredOutput: z.boolean().optional(),
  /** Short human-friendly size hint (Ollama's `details.parameter_size`, etc). */
  parameterSize: z.string().optional(),
  /**
   * Whether the model reads pictures itself. Absent where the provider does
   * not say; the picker then shows nothing rather than "no".
   */
  supportsImages: z.boolean().optional(),
  /** Price in US dollars per million tokens, where the provider publishes a fixed one. */
  pricing: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }).optional(),
  /** Costs nothing on this provider. Its own request limits still apply. */
  free: z.boolean().optional(),
  /** One Gezel suggests; pickers list these first. */
  recommended: z.boolean().optional(),
  /** The day the provider stops serving the model (YYYY-MM-DD), when it has said so. */
  retiresAt: z.string().optional(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

export const ListModelsResponseSchema = z.object({
  provider: ProviderNameSchema,
  models: z.array(ModelInfoSchema),
});
export type ListModelsResponse = z.infer<typeof ListModelsResponseSchema>;
export type GenerateGezelAboutRequest = z.infer<typeof GenerateGezelAboutRequestSchema>;

export const UpdateGezelIconRequestSchema = z.object({
  svg: z.string(),
});
export type UpdateGezelIconRequest = z.infer<typeof UpdateGezelIconRequestSchema>;

export const GezelIconHistoryEntrySchema = z.object({
  timestamp: z.string(),
  svg: z.string(),
});
export const GezelIconHistoryResponseSchema = z.object({
  current: z.string().nullable(),
  history: z.array(GezelIconHistoryEntrySchema),
});
export type GezelIconHistoryResponse = z.infer<typeof GezelIconHistoryResponseSchema>;

export const RevertGezelIconRequestSchema = z.object({
  timestamp: z.string(),
});
export type RevertGezelIconRequest = z.infer<typeof RevertGezelIconRequestSchema>;

/**
 * Body for `PUT /api/gezels/:id/poppetje` — replace the gezel's
 * appearance struct. The server forces `key` back to the gezel id
 * regardless of what's posted so the wood-grain seed stays anchored.
 */
export const UpdateGezelPoppetjeRequestSchema = z.object({
  poppetje: PoppetjeSchema,
});
export type UpdateGezelPoppetjeRequest = z.infer<typeof UpdateGezelPoppetjeRequestSchema>;

/**
 * Body for `POST /api/gezels/:id/poppetje/reroll` — draw a fresh seed
 * for this gezel's appearance. The optional `seed` is for deterministic
 * tests; production callers leave it unset.
 */
export const RerollGezelPoppetjeRequestSchema = z.object({
  seed: z.number().int().optional(),
});
export type RerollGezelPoppetjeRequest = z.infer<typeof RerollGezelPoppetjeRequestSchema>;

export const RewriteTextContextSchema = z.enum([
  'about',
  'chat-composer',
  'task-description',
  'generic',
]);
export type RewriteTextContext = z.infer<typeof RewriteTextContextSchema>;

export const RewriteTextRequestSchema = z.object({
  text: z.string(),
  context: RewriteTextContextSchema.optional(),
  instruction: z.string().optional(),
  // If true, the input is just a fragment of a larger document and the
  // rewriter should return a matching fragment (no added headings etc.).
  isSelection: z.boolean().optional(),
  // Optional contextual hints the rewriter can use when the input text
  // is empty (synthesize-from-scratch) or thin: a short subject line
  // (e.g. task title, gezel name) and a longer parent-context blob
  // (e.g. project description). Both are advisory.
  subject: z.string().optional(),
  parentContext: z.string().optional(),
});
export type RewriteTextRequest = z.infer<typeof RewriteTextRequestSchema>;

export const RewriteTextResponseSchema = z.object({
  text: z.string(),
});
export type RewriteTextResponse = z.infer<typeof RewriteTextResponseSchema>;

/**
 * The streaming successor to `POST /api/ai/rewrite`. `rewrite` transforms
 * an existing fragment (the user's selection); `insert` generates new
 * content for a marked position inside a document. Whole-document rewrite
 * is deliberately not a mode — callers select all instead.
 */
export const TransformTextModeSchema = z.enum(['rewrite', 'insert']);
export type TransformTextMode = z.infer<typeof TransformTextModeSchema>;

export const TransformTextRequestSchema = z.object({
  mode: TransformTextModeSchema.default('rewrite'),
  // The selected fragment to rewrite. Empty in insert mode.
  text: z.string().default(''),
  // The user's instruction. Optional for rewrites (context guidance
  // alone suffices); the route rejects insert requests without one.
  instruction: z.string().optional(),
  context: RewriteTextContextSchema.optional(),
  subject: z.string().optional(),
  parentContext: z.string().optional(),
  // Insert mode only: advisory document context around the insertion
  // point (callers send a bounded tail/head, not the whole document).
  textBefore: z.string().optional(),
  textAfter: z.string().optional(),
});
export type TransformTextRequest = z.infer<typeof TransformTextRequestSchema>;

/**
 * SSE events streamed by `POST /api/ai/transform`. `thinking-delta`
 * carries reasoning metacommentary where the provider exposes it;
 * `output-delta` is a live preview only — the `done` event's `text`
 * (fence-stripped, reasoning-free) is the authoritative result.
 */
export const TransformStreamEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('status'),
    phase: z.enum(['queued', 'started']),
    detail: z.string().optional(),
  }),
  z.object({ type: z.literal('thinking-delta'), text: z.string() }),
  z.object({ type: z.literal('output-delta'), text: z.string() }),
  z.object({ type: z.literal('done'), text: z.string() }),
  z.object({ type: z.literal('error'), error: z.string() }),
]);
export type TransformStreamEvent = z.infer<typeof TransformStreamEventSchema>;

export const WriteDocumentRequestSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
  /** Refuse with 409 when something already has this path, instead of replacing it. */
  createOnly: z.boolean().optional(),
  /**
   * Who is writing. A gezel's MCP subprocess passes its own id so the audit
   * trail can attribute the edit; the app omits it, which reads as the user.
   */
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type WriteDocumentRequest = z.infer<typeof WriteDocumentRequestSchema>;

const DocumentMediaExportPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1_024)
  .refine(
    (value) => {
      const normalized = value.replace(/\\/g, '/');
      return (
        !normalized.startsWith('/') &&
        !/^[A-Za-z]:\//.test(normalized) &&
        normalized.split('/').every((segment) => segment !== '..')
      );
    },
    { message: 'must be a relative path without .. segments' },
  );

export const DocumentMediaExportSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('documents') }),
  z.object({
    kind: z.literal('project-artifacts'),
    projectId: z.string().trim().min(1),
  }),
]);
export type DocumentMediaExportSource = z.infer<typeof DocumentMediaExportSourceSchema>;

/**
 * Body for native MP4/GIF document export. The daemon renders the supplied
 * current editor text while resolving media sidecars from the selected
 * document's Store-backed directory.
 */
export const DocumentMediaExportRequestSchema = z.object({
  markdown: z.string().max(5_000_000),
  selectedFile: DocumentMediaExportPathSchema,
  format: z.enum(['mp4', 'gif']),
  source: DocumentMediaExportSourceSchema,
});
export type DocumentMediaExportRequest = z.infer<typeof DocumentMediaExportRequestSchema>;

export const CreateDocumentFolderRequestSchema = z.object({
  path: z.string().min(1),
});
export type CreateDocumentFolderRequest = z.infer<typeof CreateDocumentFolderRequestSchema>;

export const RenameDocumentRequestSchema = z.object({
  fromPath: z.string().trim().min(1),
  toPath: z.string().trim().min(1),
});
export type RenameDocumentRequest = z.infer<typeof RenameDocumentRequestSchema>;

export const ChatHistoryResponseSchema = z.object({
  gezelId: z.string(),
  messages: z.array(ChatMessageSchema),
});
export type ChatHistoryResponse = z.infer<typeof ChatHistoryResponseSchema>;

export const SendChatRequestSchema = z.object({
  fileTurnIntent: FileTurnIntentSchema.optional(),
  message: z.string().min(1),
  /**
   * Optional project scope. When set, the message lands in (or
   * creates) a session for `{gezelId, projectId}` instead of the
   * gezel's default-project session. Used by code paths that want to
   * drop a message into a specific project's chat (e.g. the
   * `self-correction-broken-js` eval setup hook seeds work into
   * `broken-counter` rather than `default`). Without this field, the
   * route was silently dropping projectId via Zod strip-unknowns and
   * always routing to `default` regardless of what the caller passed.
   */
  projectId: z.string().optional(),
  expectedDeliverable: ExpectedDeliverableSchema.optional(),
});
export type SendChatRequest = z.infer<typeof SendChatRequestSchema>;

export const SendChatResponseSchema = z.object({
  accepted: z.literal(true),
  gezelId: z.string(),
});
export type SendChatResponse = z.infer<typeof SendChatResponseSchema>;

/**
 * Message one gezel from another. `fromGezelId` / `fromSessionId` identify
 * the sender; `fromSessionId` gates whether the reply flows back into the
 * sender's inbox. `projectId` defaults to the sender's project.
 */
export const MessageGezelRequestSchema = z.object({
  fileTurnIntent: FileTurnIntentSchema.optional(),
  fromGezelId: z.string().min(1),
  fromSessionId: z.string().optional(),
  projectId: z.string().optional(),
  text: z.string().min(1),
  /**
   * One-way system/harness feedback. The recipient still runs normally, but
   * its completion is not injected back into and auto-processed by the sender.
   */
  suppressReply: z.boolean().optional(),
  /**
   * Shape-of-deliverable hint persisted on the target's session so
   * their consultation-mode addendum knows whether to default to
   * chat reply or file deliverable. See `ExpectedDeliverableSchema`.
   */
  expectedDeliverable: ExpectedDeliverableSchema.optional(),
});
export type MessageGezelRequest = z.infer<typeof MessageGezelRequestSchema>;

export const MessageGezelResponseSchema = z.object({
  accepted: z.literal(true),
  sessionId: z.string(),
  toGezelId: z.string(),
  toGezelName: z.string(),
  /**
   * `parked` means the sender still owns its provider turn, so the recipient
   * has not entered the provider queue yet. `dispatched` means the recipient
   * send has been handed to that queue; completion remains asynchronous.
   */
  deliveryState: z.enum(['parked', 'dispatched']),
  /** True when an identical file handoff was already pending and was joined. */
  deduplicated: z.boolean().optional(),
});
export type MessageGezelResponse = z.infer<typeof MessageGezelResponseSchema>;

/**
 * Ensure a gezel capable of the given job-title exists, creating one if
 * the roster + gilde templates don't already have a fit. The single-tool
 * shape collapses the list→check→create sequence voormen routinely get
 * wrong into a single idempotent call.
 */
export const EnsureGezelRequestSchema = z.object({
  jobTitle: z.string().min(1),
  preferredName: z.string().optional(),
  /**
   * Exact gilde template id. A crew member already made from that template is
   * reused, else one is created from exactly it. This is how a new project's
   * main gezel is found: one Builder can run several projects.
   */
  templateId: z.string().min(1).optional(),
});
export type EnsureGezelRequest = z.infer<typeof EnsureGezelRequestSchema>;

export const EnsureGezelResponseSchema = z.object({
  gezelId: z.string(),
  name: z.string(),
  role: z.string(),
  action: z.enum(['reused', 'created-from-gilde', 'created-bespoke']),
  matchScore: z.number().optional(),
  templateId: z.string().optional(),
  alternatives: z.array(z.string()).optional(),
});
export type EnsureGezelResponse = z.infer<typeof EnsureGezelResponseSchema>;

/**
 * One candidate for the `@`-mention popover in the chat composer.
 * `group` is a sort/label hint — project chats return candidates in
 * three groups (`voorman`, `assignees`, `team`) so the UI can render
 * section headers without re-deriving the roster.
 */
export const MentionCandidateSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().optional(),
  /**
   * Kebab-case role-based slug for the gezel. Carried through so the
   * `@`-popover can filter on it and surface both names in the row.
   */
  roleBasedName: z.string().optional(),
  group: z.enum(['voorman', 'assignees', 'team']).optional(),
});
export type MentionCandidate = z.infer<typeof MentionCandidateSchema>;

export const ListMentionCandidatesResponseSchema = z.object({
  candidates: z.array(MentionCandidateSchema),
});
export type ListMentionCandidatesResponse = z.infer<typeof ListMentionCandidatesResponseSchema>;

/**
 * One row in the per-gezel project picker (Gezel screen → Chat tab).
 * `precedence` reflects WHY this project is in the list — it's the same
 * heuristic used to pick a project for an `@mention` from Meester chat.
 */
export const ProjectForGezelSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  /**
   * Why the project is shown:
   *   - `voorman` — the gezel is this project's main gezel
   *   - `assignment` — the gezel is on an active task / phase here
   *   - `session` — they have a non-archived chat session here
   *   - `fallback` — `default` always appears so the dropdown is never empty
   */
  precedence: z.enum(['voorman', 'assignment', 'session', 'fallback']),
  /** On a `voorman` row: the project's shape and lead title, for what to call them there. */
  mode: ProjectModeSchema.optional(),
  leadLabel: z.string().optional(),
  /** Most recent session activity for this gezel in this project, when any. */
  lastActivityAt: z.string().optional(),
});
export type ProjectForGezel = z.infer<typeof ProjectForGezelSchema>;

export const ListProjectsForGezelResponseSchema = z.object({
  projects: z.array(ProjectForGezelSchema),
});
export type ListProjectsForGezelResponse = z.infer<typeof ListProjectsForGezelResponseSchema>;

/**
 * `POST /api/questions` — gezel-side question creation. The MCP tool
 * fills in `gezelId` / `sessionId` / `projectId` from its env-var
 * bridge; clients other than MCP can also post directly (debugging).
 */
export const AskQuestionRequestSchema = z.object({
  projectId: z.string(),
  gezelId: z.string(),
  sessionId: z.string(),
  prompt: z.string().min(1),
  permissionRequest: RequestedPermissionSchema.optional(),
  choices: z.array(z.string()).max(20).optional(),
  allowWriteIn: z.boolean().optional(),
  multiSelect: z.boolean().optional(),
  taskRef: TaskRefSchema.optional(),
  documentPath: z.string().optional(),
});
export type AskQuestionRequest = z.infer<typeof AskQuestionRequestSchema>;

export const AskQuestionResponseSchema = z.object({
  questionId: z.string(),
  /**
   * Reuses an outstanding plain question or matching permission request
   * in this chat. The MCP tool tells the model to wait for that card's
   * answer rather than stack duplicates.
   */
  deduped: z.boolean().optional(),
  /**
   * The runtime posted nothing, because nobody can answer this asker (the
   * unattended nightly review). The text says what to do instead, and the
   * MCP tool returns it as the result so the model does not retry.
   */
  declined: z.string().optional(),
});
export type AskQuestionResponse = z.infer<typeof AskQuestionResponseSchema>;

/**
 * `POST /api/permissions/request-and-wait` — synchronous tool-permission
 * gate used by the Claude CLI provider's `--permission-prompt-tool` hook.
 * gezel-mcp posts the request when Claude CLI asks for permission to run
 * an MCP tool; the service creates a `tool-permission` question, blocks
 * the HTTP response until the user answers Allow / Deny, and returns the
 * verdict in the shape Claude CLI expects.
 *
 * The blocking lives entirely on the server side — the call has a
 * generous timeout (default 10 minutes) so the user has time to come
 * back to the app and respond. The client (gezel-mcp) just waits.
 */
export const RequestPermissionRequestSchema = z.object({
  projectId: z.string(),
  gezelId: z.string(),
  sessionId: z.string(),
  toolName: z.string().min(1),
  toolInput: z.record(z.string(), z.unknown()),
});
export type RequestPermissionRequest = z.infer<typeof RequestPermissionRequestSchema>;

/**
 * Response shape mirrors Claude Code's `--permission-prompt-tool`
 * contract verbatim: `behavior: 'allow'` carries the (possibly
 * modified) input the CLI should run with; `behavior: 'deny'` carries
 * a short message the CLI feeds back to the model so it knows why the
 * call didn't go through.
 */
export const RequestPermissionResponseSchema = z.discriminatedUnion('behavior', [
  z.object({
    behavior: z.literal('allow'),
    updatedInput: z.record(z.string(), z.unknown()),
  }),
  z.object({
    behavior: z.literal('deny'),
    message: z.string(),
  }),
]);
export type RequestPermissionResponse = z.infer<typeof RequestPermissionResponseSchema>;

/**
 * `POST /api/asks/request-and-wait` — synchronous gezel-to-gezel
 * consultation. The asking gezel's MCP tool (`ask_gezel`) blocks on this
 * endpoint until the target gezel produces a reply (or the call fails).
 *
 * Distinct from the existing `message_gezel` async path: there's no
 * follow-up turn on the asker's side — the target's reply text is
 * returned directly as the tool result, so the asking gezel can use it
 * inline within their current turn.
 *
 * Deadlock protection lives in ChatManager (`askGezelAndWait`):
 *   - cycles in the in-flight ask graph are rejected with `cycle`
 *   - chains deeper than `maxDepth` (default 5) are rejected with `depth`
 *   - idle timeout defaults to 5 min; DS4/frontier local targets use a
 *     15 min floor so slow first action is not mistaken for a dead ask
 *
 * `fromSessionId`/`fromGezelId` are required so the deadlock detector
 * can build the call graph; one-shot callers can't use this tool.
 */
export const RequestAskRequestSchema = z.object({
  fromGezelId: z.string().min(1),
  fromSessionId: z.string().min(1),
  toGezelIdOrName: z.string().min(1),
  projectId: z.string().optional(),
  question: z.string().min(1),
  /** Idle budget (ms). Clamped to [10s, 30min]; default 5 min, with a 15 min DS4/frontier-local floor. */
  timeoutMs: z.number().int().positive().optional(),
  /**
   * Optional task to scope the consultation session to. Same shape as
   * `ChatSession.taskRef` — `<projectId>/<num>`. When set, the
   * consultation session is created with this `taskRef` (and optional
   * `stepId`), which injects the task's description, status, and
   * notes into the target gezel's system prompt — same pipeline that
   * powers task-handoff sessions. When unset, the route falls back to
   * the asker's session's `taskRef` if it has one, so a gezel mid-task
   * who asks for help gets that context inherited automatically.
   */
  taskRef: z.string().optional(),
  /** Optional step id within `taskRef`. Ignored when taskRef is unset. */
  stepId: z.string().optional(),
  /**
   * Shape-of-deliverable hint persisted on the consultation session so
   * the target's consultation-mode addendum knows whether to default
   * to chat reply (the historical default — fine for short Q&A) or
   * to file deliverable (right for long-form reviews / analyses).
   * See `ExpectedDeliverableSchema`.
   */
  expectedDeliverable: ExpectedDeliverableSchema.optional(),
});
export type RequestAskRequest = z.infer<typeof RequestAskRequestSchema>;

export const RequestAskResponseSchema = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('reply'),
    /** The target gezel's assistant text. */
    text: z.string(),
    toGezelId: z.string(),
    toGezelName: z.string(),
    sessionId: z.string(),
  }),
  z.object({
    outcome: z.literal('error'),
    /**
     * Why the ask failed. Discriminator values map to specific
     * conditions the calling gezel can branch on:
     *   - `cycle`: A → B (and B is currently asking A directly or transitively).
     *   - `depth`: A → B would push the chain past the max-depth cap.
     *   - `self`: A tried to ask itself.
     *   - `not-found`: target gezel doesn't exist.
     *   - `engagement-off`: AI engagement mode forbids cross-gezel work.
     *   - `timeout`: target didn't reply within the call's timeout.
     *   - `target-error`: target's turn failed (provider error, etc.).
     *   - `target-deleted`: target's session was deleted mid-ask.
     *   - `delivery-failed`: couldn't seed the target's session.
     */
    reason: z.enum([
      'cycle',
      'depth',
      'self',
      'not-found',
      'engagement-off',
      'timeout',
      'target-error',
      'target-deleted',
      'delivery-failed',
    ]),
    message: z.string(),
  }),
]);
export type RequestAskResponse = z.infer<typeof RequestAskResponseSchema>;

/**
 * `POST /api/projects/:id/tasks/:num/teammates` — an outcome task's owner
 * hands a self-contained piece of the task to a teammate and waits for the
 * answer. Answered with {@link RequestAskResponseSchema}. The teammate's
 * session works for the task (its reads and runs count toward the task's
 * evidence) without being a task session.
 */
export const TaskTeammateRequestSchema = z.object({
  fromGezelId: z.string().min(1),
  fromSessionId: z.string().min(1),
  role: z.enum(OUTCOME_TEAMMATE_SLUGS),
  question: z.string().min(1),
  /** Idle budget (ms), clamped like an ask's. */
  timeoutMs: z.number().int().positive().optional(),
});
export type TaskTeammateRequest = z.infer<typeof TaskTeammateRequestSchema>;

/**
 * `POST /api/questions/:id/answer` — user submits a structured answer.
 * At least one of `selectedChoices`, `writeIn`, `declined`, or
 * `silentSkip` must be set. `declined` and `silentSkip` are distinct:
 * `declined` triggers a "proceed with defaults" follow-up turn,
 * `silentSkip` just closes the card with no follow-up.
 */
export const AnswerQuestionRequestSchema = z.object({
  selectedChoices: z.array(z.number().int().min(0)).optional(),
  writeIn: z.string().optional(),
  declined: z.boolean().optional(),
  silentSkip: z.boolean().optional(),
  /** Per-package decisions for `npm-install-approval` questions. */
  npmInstallDecisions: z.array(NpmInstallApprovalDecisionSchema).optional(),
});
export type AnswerQuestionRequest = z.infer<typeof AnswerQuestionRequestSchema>;

export const ListQuestionsResponseSchema = z.object({
  questions: z.array(QuestionSchema),
});
export type ListQuestionsResponse = z.infer<typeof ListQuestionsResponseSchema>;

/**
 * A question a task is still waiting on the person to answer, as a gezel
 * reading the task sees it: the prompt and who asked, never an answer.
 */
export const TaskOpenQuestionSchema = z.object({
  id: z.string(),
  prompt: z.string(),
  gezelId: z.string(),
  gezelName: z.string().optional(),
  stepId: z.string().optional(),
  createdAt: z.string(),
});
export type TaskOpenQuestion = z.infer<typeof TaskOpenQuestionSchema>;

/** `GET /api/projects/:projectId/tasks/:num/open-questions`. */
export const TaskOpenQuestionsResponseSchema = z.object({
  questions: z.array(TaskOpenQuestionSchema),
});
export type TaskOpenQuestionsResponse = z.infer<typeof TaskOpenQuestionsResponseSchema>;

export {
  type ReferenceFileLocationRequest,
  ReferenceFileLocationRequestSchema,
  type ReferenceFileLocationResponse,
  ReferenceFileLocationResponseSchema,
} from './reference-file-location.js';

/**
 * Classify and prepare a file for the References viewer without decoding
 * arbitrary binary bytes as UTF-8 in the renderer. Convertible documents are
 * represented by their generated markdown sidecar; media stays binary and is
 * fetched through the authenticated raw-file endpoints.
 */
export const ReferencePreviewRequestSchema = ReferenceFileLocationRequestSchema;
export type ReferencePreviewRequest = z.infer<typeof ReferencePreviewRequestSchema>;

export const ReferencePreviewResponseSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('text'),
    content: z.string(),
  }),
  z.object({
    mode: z.literal('markdown'),
    content: z.string(),
    /** Path to the generated markdown companion, relative to its source root. */
    sidecarPath: z.string().min(1),
  }),
  z.object({
    mode: z.literal('media'),
    mediaKind: z.enum(['image', 'video', 'audio']),
  }),
  z.object({
    mode: z.literal('binary'),
  }),
]);
export type ReferencePreviewResponse = z.infer<typeof ReferencePreviewResponseSchema>;

/**
 * Resolve-and-read for project artifacts. Agents frequently guess paths
 * (pass the basename alone, or include a redundant `artifacts/` prefix);
 * this endpoint tries the exact path first, then falls back to a
 * case-insensitive basename walk. Ambiguous matches surface candidates
 * so the agent can disambiguate on the next call.
 */
export const ResolveArtifactResponseSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    content: z.string(),
    path: z.string(),
    fuzzy: z.boolean(),
  }),
  z.object({
    kind: z.literal('ambiguous'),
    candidates: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('missing'),
  }),
]);
export type ResolveArtifactResponse = z.infer<typeof ResolveArtifactResponseSchema>;

/**
 * Slice options for `read_artifact`. At most one of `lines` / `head` /
 * `tail` should be set; combining them is a caller bug we don't
 * actively reject (the implementation picks the first non-undefined
 * in priority `lines` → `head` → `tail`).
 */
export const ReadArtifactSliceOptsSchema = z.object({
  lines: z.object({ start: z.number().int().min(1), count: z.number().int().min(0) }).optional(),
  head: z.number().int().min(0).optional(),
  tail: z.number().int().min(0).optional(),
});
export type ReadArtifactSliceOpts = z.infer<typeof ReadArtifactSliceOptsSchema>;

/**
 * Response shape for `read_artifact` when slice options are passed.
 * Adds `linesReturned` / `totalLines` / `bytesReturned` / `totalBytes`
 * / `hasMore` so the model can paginate without guessing where the
 * file ends. Backwards compatible: callers that pass no opts get a
 * `found` shape with the slice fields covering the full file.
 */
export const ReadArtifactSliceResponseSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    content: z.string(),
    path: z.string(),
    fuzzy: z.boolean(),
    linesReturned: z.number().int().nonnegative(),
    totalLines: z.number().int().nonnegative(),
    bytesReturned: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    hasMore: z.boolean(),
  }),
  z.object({
    kind: z.literal('ambiguous'),
    candidates: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('missing'),
  }),
]);
export type ReadArtifactSliceResponse = z.infer<typeof ReadArtifactSliceResponseSchema>;

/**
 * Request body for `grep_artifact`. `pattern` is a JS RegExp source
 * string; `caseInsensitive` defaults to true (the model rarely cares
 * about exact case). `contextLines` adds N surrounding lines per
 * match; `maxMatches` caps the result so a runaway `.*` pattern
 * can't dump the whole file back through.
 */
export const GrepArtifactRequestSchema = z.object({
  path: z.string().min(1),
  pattern: z.string().min(1),
  caseInsensitive: z.boolean().optional(),
  contextLines: z.number().int().min(0).max(10).optional(),
  maxMatches: z.number().int().min(1).max(100).optional(),
});
export type GrepArtifactRequest = z.infer<typeof GrepArtifactRequestSchema>;

export const GrepArtifactResponseSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('found'),
    matches: z.array(
      z.object({
        lineNumber: z.number().int().min(1),
        line: z.string(),
        contextBefore: z.array(z.string()).optional(),
        contextAfter: z.array(z.string()).optional(),
      }),
    ),
    totalMatches: z.number().int().nonnegative(),
    totalLines: z.number().int().nonnegative(),
    truncated: z.boolean(),
    path: z.string(),
    fuzzy: z.boolean(),
  }),
  z.object({
    kind: z.literal('ambiguous'),
    candidates: z.array(z.string()),
  }),
  z.object({
    kind: z.literal('missing'),
  }),
  z.object({
    kind: z.literal('invalid-pattern'),
    error: z.string(),
  }),
]);
export type GrepArtifactResponse = z.infer<typeof GrepArtifactResponseSchema>;

/**
 * Status of the system-toolset bootstrap (Playwright install + Chromium
 * download). Streamed via SSE from `GET /api/system-toolsets/status` and
 * rendered as pills in the Home screen HealthPanel.
 */
export const SystemBootstrapStatusSchema = z.object({
  phase: z.enum([
    'idle',
    'installing-toolsets',
    'downloading-browser',
    'ready',
    // Terminal non-error state the bootstrap publishes when the shipped
    // manifest is entirely placeholders (dev build before pins exist).
    // Distinct from `error` — nothing failed, but nothing installed,
    // and gezel flows depending on system toolsets won't work. UI
    // renders this as a warning, not green.
    'setup-incomplete',
    'error',
  ]),
  currentToolset: z.string().optional(),
  browserProgress: z
    .object({
      bytesDownloaded: z.number(),
      bytesTotal: z.number().nullable(),
    })
    .optional(),
  error: z.string().optional(),
  updatedAt: z.string(),
});
export type SystemBootstrapStatus = z.infer<typeof SystemBootstrapStatusSchema>;

/**
 * Lifecycle of the lazy MLX Python venv. Surfaced as a header pill so
 * users see a "warming up" signal while uv installs torch / mlx-vlm
 * wheels (1–5 min on first install) instead of a hung chat. Streamed
 * via SSE from `GET /api/mlx/runtime/status/stream`.
 */
export const MlxRuntimeStatusSchema = z.object({
  phase: z.enum(['idle', 'provisioning', 'ready', 'error']),
  message: z.string().optional(),
  error: z.string().optional(),
  updatedAt: z.string(),
});
export type MlxRuntimeStatus = z.infer<typeof MlxRuntimeStatusSchema>;

/**
 * Event streamed while the in-app Copilot login flow runs (the
 * `POST /api/system/copilot-login` endpoint). Fronts an `@github/copilot
 * login` subprocess: stdout/stderr lines relay back verbatim, `exit`
 * signals completion, `error` signals failure to spawn. The UI renders
 * the lines in a terminal-like pane and re-queries
 * `/api/system/copilot-user` after a clean exit.
 */
export const CopilotLoginEventSchema = z.union([
  z.object({ kind: z.literal('stdout'), line: z.string() }),
  z.object({ kind: z.literal('stderr'), line: z.string() }),
  z.object({ kind: z.literal('exit'), code: z.number() }),
  z.object({ kind: z.literal('error'), message: z.string() }),
]);
export type CopilotLoginEvent = z.infer<typeof CopilotLoginEventSchema>;

/**
 * Progress from a user-triggered on-demand system-toolset install
 * (`POST /api/system-toolsets/:toolsetId/install`).
 *
 * Deliberately separate from {@link SystemBootstrapStatusSchema}: that one
 * is boot health, a single global phase with no job identity. This one
 * belongs to one install the user asked for, and an in-flight copy of it
 * must never move the Home health pill.
 *
 * `log` carries raw pnpm output for the details pane — chunk-sized, not
 * necessarily one line each.
 */
export const SystemToolsetInstallEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('phase'),
    phase: z.enum(['resolving', 'downloading', 'extracting', 'installing-deps', 'publishing']),
  }),
  z.object({
    type: z.literal('progress'),
    bytesWritten: z.number().nonnegative(),
    /** 0 when the registry sent no `content-length`. */
    totalBytes: z.number().nonnegative(),
  }),
  z.object({
    type: z.literal('retrying'),
    attempt: z.number().int().positive(),
    maxAttempts: z.number().int().positive(),
    delayMs: z.number().nonnegative(),
    reason: z.string(),
  }),
  z.object({ type: z.literal('log'), line: z.string() }),
  z.object({ type: z.literal('done'), installPath: z.string(), version: z.string() }),
  z.object({ type: z.literal('error'), error: z.string() }),
]);
export type SystemToolsetInstallEvent = z.infer<typeof SystemToolsetInstallEventSchema>;

/** Phases an on-demand system-toolset install moves through, in order. */
export type SystemToolsetInstallPhase = Extract<
  SystemToolsetInstallEvent,
  { type: 'phase' }
>['phase'];

/**
 * Server-owned snapshot of one on-demand install, replayed to every new
 * subscriber so a late SSE connection doesn't render a blank progress bar.
 */
export const SystemToolsetInstallSnapshotSchema = z.object({
  toolsetId: z.string(),
  version: z.string(),
  startedAt: z.string(),
  phase: z.enum(['resolving', 'downloading', 'extracting', 'installing-deps', 'publishing']),
  bytesWritten: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
  retrying: z
    .object({
      attempt: z.number().int().positive(),
      maxAttempts: z.number().int().positive(),
      delayMs: z.number().nonnegative(),
      reason: z.string(),
    })
    .optional(),
  /** Tail of the pnpm output, capped so replay stays cheap. */
  log: z.array(z.string()),
  finished: z.boolean(),
  error: z.string().optional(),
  installPath: z.string().optional(),
});
export type SystemToolsetInstallSnapshot = z.infer<typeof SystemToolsetInstallSnapshotSchema>;

/**
 * Whether GitHub Copilot can be used on this device, and how we got there.
 *
 * The Copilot SDK is an on-demand system toolset, so "is it available?" is a
 * ladder, not a boolean on disk: an explicit `COPILOT_CLI_PATH`, then our own
 * managed install, then a Copilot CLI the user installed themselves. The last
 * rung is why this exists — someone who ran `npm i -g @github/copilot` must
 * never be offered a second copy.
 */
export const CopilotAvailabilitySchema = z.object({
  /** The single boolean every "should we offer Copilot?" gate reads. */
  available: z.boolean(),
  /** Which rung answered, or null when none did. */
  source: z.enum(['env', 'managed', 'path']).nullable(),
  /**
   * Our managed install specifically, independent of the other rungs.
   * `damaged` means the tracking record and install directory exist but the
   * tree won't load (dangling links, missing entry file) — the install must
   * be repaired, and the managed rung never answers `available` from it.
   */
  managed: z.enum(['current', 'outdated', 'absent', 'damaged']),
  /** Human-readable detail for `managed: 'damaged'` — what failed the probe. */
  damagedReason: z.string().optional(),
  /** Version on disk, when `managed !== 'absent'`. */
  installedVersion: z.string().optional(),
  /** Version this build pins. */
  pinnedVersion: z.string(),
  /** Package root of the managed install, for the `copilot login` hint. */
  installDir: z.string().optional(),
  /** Path of a CLI found via `COPILOT_CLI_PATH` or PATH, for display. */
  cliPath: z.string().optional(),
  /** True when a managed install exists but this build pins a different version. */
  updateAvailable: z.boolean(),
  /**
   * Whether this build may install the managed SDK at all.
   *
   * False in store builds, which cannot download executable code. It is a
   * separate question from `available`: the `env` and `path` rungs still work
   * there, so someone who installed the Copilot CLI themselves keeps full
   * Copilot support — they simply are never offered an install button. Absent
   * on daemons predating the field, which the UI reads as "installing is
   * fine", matching how those builds behave.
   */
  canInstall: z.boolean().optional(),
});
export type CopilotAvailability = z.infer<typeof CopilotAvailabilitySchema>;

const ProjectListEntryShape = {
  /** Deep-pass architecture note, present only on `?rollup=1` requests
   *  for projects whose index has been enriched. Truncated ~400 chars. */
  architecture: z.string().optional(),
};
/** Named for the reason `ProjectDetailZodSchema` (./project.ts) is. */
export interface ProjectListEntryZodSchema
  extends z.ZodObject<
    z.core.util.Extend<ProjectZodSchema['shape'], typeof ProjectListEntryShape>
  > {}
const ProjectListEntrySchema: ProjectListEntryZodSchema =
  ProjectSchema.extend(ProjectListEntryShape);

export const ListProjectsResponseSchema = z.object({
  projects: z.array(ProjectListEntrySchema),
});

/**
 * Project creation. `about` and `missionObjectives` are required at the
 * MCP boundary so voormen landing on a project have real context to work
 * from. `description` stays as the optional one-liner for list views.
 *
 * Persistence: `about` and `missionObjectives` are written to
 * `documents/about.md` + `documents/missionObjectives.md` at creation
 * time (see `Store.createProject`). `getProject` reads them back lazily
 * so the first read after creation returns them populated.
 */
export const CreateProjectRequestSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  /** Optional per-project maker's-mark override. Missing inherits from its type. */
  icon: ProjectIconIdSchema.optional(),
  /**
   * Existing local folder to use as the project workspace. Folder-backed
   * projects are created with ambient Meester progress check-ins disabled;
   * the user can opt back in from Project Settings.
   */
  workingDir: z.string().min(1).optional(),
  // about/missionObjectives are *encouraged, not required* at the wire level.
  // The New Project dialog still enforces the 60/40 richness minimums for the
  // blank/GitHub flows (where the user is authoring context from scratch), but
  // the "from folder" flow deliberately skips them — a folder project draws its
  // context from the files themselves (an AGENTS.md/CLAUDE.md is auto-read into
  // About), so forcing the user to type a paragraph first is pure friction.
  about: z
    .string()
    .optional()
    .describe(
      "A few paragraphs about who this project is for, what's in scope, what's explicitly out of scope. " +
        'First thing any gezel reads when they join the project.',
    ),
  missionObjectives: z
    .string()
    .optional()
    .describe('Concrete success criteria — usually a bullet list. What does "done" look like?'),
  /**
   * Project shape. `crew` (default) → traditional voorman-coordinates-
   * specialists. `solo` → a "job": one Builder does
   * everything themselves; team-management tools are filtered out for
   * sessions on this project.
   */
  mode: z.enum(['crew', 'solo']).optional(),
  /**
   * With no `mode`, let the daemon pick the shape from the strategy the
   * install's default model works best under (`resolveNewProjectMode`):
   * a crew for stepwise, one gezel working alone otherwise. The app's New
   * project sends it. Absent keeps `crew`, which callers written before this
   * field rely on.
   */
  autoMode: z.boolean().optional(),
  /**
   * `none` skips the lead the route otherwise seats (a Voorman for a crew
   * project, a Builder for a solo folder project). For callers that seat their
   * own lead right after creating the project: the Meester's kickoff macros
   * seat the crew lead themselves, and with the route seating one too a
   * kickoff roster could carry two, one of them idle.
   */
  lead: z.enum(['auto', 'none']).optional(),
  /**
   * Give a folder project its crew: the Boekwachter, plus a lead suited to what
   * the folder holds (`recruitCrewForFolder`). Sent only when the person adds a
   * folder themselves (onboarding, the add-folder sheet); the service ignores
   * it from any caller but the app's own credential.
   */
  recruitCrew: z.boolean().optional(),
  /**
   * With `recruitCrew`: whether the folder's night work starts switched on
   * (default) or off. The add-folder sheet's "Work on this folder overnight".
   */
  nightWork: z.boolean().optional(),
  /**
   * Opt out of structural and content indexing for this project's workspace.
   * Missing/true keeps the historical indexing behavior.
   */
  indexingEnabled: z.boolean().optional(),
  /**
   * Optional GitHub repo to associate with the project at creation. When
   * present, the URL is persisted into `project.github.url` and a
   * background clone is kicked off; the project lands ready-to-use on
   * disk by the time the user opens its GitHub tab.
   */
  github: z
    .object({
      url: z.string().url(),
    })
    .optional(),
});

/** Ask a model to draw a project's mark. Nothing is saved. */
export const DrawProjectIconRequestSchema = z.object({
  /** What to draw, in the person's words. */
  description: z.string().trim().min(1).max(PROJECT_ICON_BRIEF_MAX_CHARS),
});
export type DrawProjectIconRequest = z.infer<typeof DrawProjectIconRequestSchema>;

export const DrawProjectIconResponseSchema = z.object({
  /** A sanitized, one-color SVG mark. */
  svg: z.string(),
});
export type DrawProjectIconResponse = z.infer<typeof DrawProjectIconResponseSchema>;

/** Keep a drawn mark as the project's icon. */
export const SetProjectIconSvgRequestSchema = z.object({
  svg: z.string().min(1).max(PROJECT_ICON_SVG_MAX_CHARS),
});
export type SetProjectIconSvgRequest = z.infer<typeof SetProjectIconSvgRequestSchema>;

export const UpdateProjectRequestSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  /** Set a maker's-mark override, or null to resume inheriting from the type. */
  icon: ProjectIconIdSchema.nullable().optional(),
  /** null clears the external working directory (falls back to internal). */
  workingDir: z.string().nullable().optional(),
  /** null clears the voorman. */
  voormanGezelId: z.string().nullable().optional(),
  /**
   * Replace this project's one-way links. An empty array removes every link.
   * The service rejects self-links, missing projects, duplicates, and the
   * implicit shared-library project.
   */
  linkedProjectIds: z.array(EntityIdSchema).max(32).optional(),
  /** When passed, written to documents/about.md inside the project. */
  about: z.string().optional(),
  /** When passed, written to documents/missionObjectives.md inside the project. */
  missionObjectives: z.string().optional(),
  /** Which of the user's knowledge catalogs are in scope for this project. */
  knowledgeCatalogs: ProjectKnowledgeCatalogsSchema.optional(),
  /** Patch the github association. `null` unlinks. Pass an object with `url`
   *  to link or change the repo, or with only `branch` to switch the
   *  tracked branch. `checkoutDir` and `lastSyncedAt` are managed by the
   *  service and ignored here. */
  github: z
    .union([
      z.null(),
      z.object({
        url: z.string().url().optional(),
        branch: z.string().optional(),
      }),
    ])
    .optional(),
  /** Policy for mutations through Gezel-managed tools and automation. */
  managedWorkspaceWritePolicy: ProjectManagedWorkspaceWritePolicySchema.optional(),
  /**
   * Compatibility input for clients predating `managedWorkspaceWritePolicy`.
   * The service translates it to `allow` / `deny` and stops persisting it.
   * @deprecated Use `managedWorkspaceWritePolicy`.
   */
  allowGezelWrites: z.boolean().optional(),
  /** Override the Codex execution posture for every Codex session in this project. */
  codexPermissionMode: CodexPermissionModeSchema.optional(),
  /** Override the Claude CLI permission posture for every Claude session in this project. */
  claudePermissionMode: ClaudePermissionModeSchema.optional(),
  /**
   * Per-project override of the ambient Meester-to-voorman progress-check
   * cadence. The supplied object replaces the stored override, so callers
   * updating one field should preserve any other fields they care about.
   */
  nudgeConfig: ProjectNudgeConfigSchema.optional(),
  /** Replace the project's optional-tab visibility overrides. */
  tabVisibility: ProjectTabVisibilitySchema.optional(),
  /**
   * Show or hide the Output pane for this project. `null` clears the choice
   * and returns the pane to its capability-driven default.
   */
  outputPaneVisible: z.boolean().nullable().optional(),
  /** Remember the expanded Output page; `null` returns to the split-pane default. */
  outputPaneMaximized: z.boolean().nullable().optional(),
  /** Show or hide the project chat's threads bar. Missing on the project = hidden. */
  threadsBarVisible: z.boolean().optional(),
  /**
   * The view the Views tab shows for this project. `null` clears the choice
   * and returns the tab to the project's default view.
   */
  selectedView: z.string().regex(PROJECT_VIEW_ID_PATTERN).nullable().optional(),
  /**
   * Enable or disable structural and content indexing for this workspace.
   * Chat history, memories, and shared-document indexing are unaffected.
   */
  indexingEnabled: z.boolean().optional(),
  /**
   * Turn overnight bug fixing on or off for this project. Missing = ON when
   * the project has both a Boekwachter and a developer on its roster; this
   * only exists so a user with that crew can stop the night work without
   * disbanding it.
   */
  nightlyFixesEnabled: z.boolean().optional(),
  /**
   * Project-level operational status. `active` (default) lets ambient
   * gezel work flow; `readonly` and `inactive` pause meester nudges,
   * auto-phase-advance handoffs, cron-tick recording, and boot-time
   * rehydration. `stable` is the same ambient-pause as those, but is the
   * lifecycle-owned "finished/at rest" state — set automatically when a
   * project's last active task closes and cleared when task work
   * resumes. Chat remains functional in all states.
   */
  status: z.enum(['active', 'readonly', 'inactive', 'stable']).optional(),
  /**
   * Move the project into or out of the archived section. Archiving also
   * forces the operational status to `inactive`; restoring only clears this
   * flag so the user can choose when to reactivate background work.
   */
  archived: z.boolean().optional(),
  /** Per-project override of the `run_nodejs_script` wall-clock timeout. */
  workspaceScriptTimeoutMs: z
    .number()
    .int()
    .min(30_000)
    .max(30 * 60_000)
    .optional(),
  /**
   * Explicit list of named credentials this project may resolve at
   * runtime (e.g. "github.token"). Credentials are stored globally
   * in the `SecretStore`; this list is the per-project grant so the
   * same credential can be shared across projects the user has
   * authorized. `[]` revokes all grants.
   */
  grantedCredentials: z.array(z.string()).optional(),
  /**
   * Replace advanced HTTPS-origin bindings for toolset credentials. Built-in
   * provider and webhook destinations are controlled by the service.
   */
  credentialAllowedOrigins: z.record(z.string(), z.array(HttpsOriginSchema)).optional(),
  /**
   * Explicit override of the project's type (an id from the project-type
   * taxonomy). Drives which craftbooks the rail suggests. `null` clears the
   * override and falls back to auto-detection.
   */
  projectTypeId: z.string().nullable().optional(),
  /**
   * Merge values into the project's shared configuration bag (see core
   * `project-properties.ts`). Empty-string values delete the key; keys
   * not mentioned are untouched.
   */
  properties: z.record(z.string(), z.string()).optional(),
  /**
   * Project shape — `solo` (one gezel handles the whole job) vs `crew`. The
   * Store has always accepted this; it reaches the wire so a solo job can be
   * promoted when the user brings a second role onto it. Without the
   * promotion a recruited Voorman keeps the solo tool surface, which strips
   * exactly the team-management tools they were recruited for.
   */
  mode: ProjectModeSchema.optional(),
});
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequestSchema>;

/**
 * Apply a custom project type to an existing project. See
 * docs/project-types.md — the service resolves the type from the catalog and
 * runs the instantiation engine.
 */
export const ApplyProjectTypeRequestSchema = z.object({
  /** Catalog id of the project type to apply. */
  typeId: z.string().min(1),
  /** Explicit version pin; default = catalog's auto-resolved latest. */
  version: z.string().optional(),
  /** Param values collected at adoption, substituted into templates + seed files. */
  params: z.record(z.string(), z.unknown()).optional(),
  /**
   * Seed-file collision policy. `overwrite` (the default, the original
   * behavior) re-renders and writes every declared seed. `preserve` keeps
   * files the user modified since the last apply — reported in
   * `seedsSkipped` — while still writing new seeds and refreshing
   * stale-but-untouched ones against the overlay manifest.
   */
  seedPolicy: z.enum(['overwrite', 'preserve']).optional(),
  /**
   * Fill the type's crew with gezels the user already has — this project's
   * roster first, then the rest of the install — matched by template, then by
   * role title. Defaults to true; `false` hires a fresh gezel per slot
   * (lean types reuse regardless).
   */
  reuseRosterGezels: z.boolean().optional(),
  /**
   * Keep the project on this version: automatic app updates skip it. Defaults
   * to true when `version` is given, false otherwise.
   */
  pin: z.boolean().optional(),
});
export type ApplyProjectTypeRequest = z.infer<typeof ApplyProjectTypeRequestSchema>;

/** One declared schedule's materialization outcome (see `schedulesCreated`). */
export const ScheduleMaterializationSchema = z.object({
  /** Host task ref (`projectId/num`). */
  ref: z.string(),
  craftbook: z.string(),
  cron: z.string(),
  consent: z.enum(['ask', 'auto', 'disabled']),
  status: z.enum(['active', 'paused']),
  /** False on an idempotent re-apply that matched an existing host. */
  created: z.boolean(),
});
export type ScheduleMaterialization = z.infer<typeof ScheduleMaterializationSchema>;

/**
 * What applying a project type materialized, plus what it deferred to later
 * phases (toolsets, script-tools, Output pages, schedules). The instantiation
 * engine's return shape; surfaced verbatim to callers.
 */
export const AppliedProjectTypeSchema = z.object({
  typeId: z.string(),
  version: z.string(),
  source: z.string(),
  /** The type's crew, in manifest order: newly hired gezels and reused ones. */
  gezelsCreated: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      templateId: z.string(),
      voorman: z.boolean(),
      /** An existing gezel filled this slot instead of a new hire. */
      reused: z.boolean().optional(),
    }),
  ),
  scriptsInstalled: z.array(z.string()),
  workspaceSeeded: z.array(z.string()),
  /** Seed files kept because the user modified them (`seedPolicy: 'preserve'`). */
  seedsSkipped: z.array(z.string()).default([]),
  /** Toolset ids registered into the project scope on adoption (http-mcp — just a URL). */
  toolsetsInstalled: z.array(z.string()),
  /**
   * Names of the type's script-backed tools. Type-owned references (the
   * copy-vs-reference rule): nothing installs — sessions resolve the
   * binding from `projectType` provenance and register the tools live.
   */
  toolsBound: z.array(z.string()),
  /**
   * Craftbooks newly copy-installed into the project this apply (with
   * provenance sidecars). A clean re-apply reports [] here — unchanged
   * copies are skipped, user-modified copies are left alone.
   */
  craftbooksInstalled: z.array(z.string()),
  /**
   * Schedule hosts materialized (or matched) for the type's `schedules[]`.
   * `status` reflects the consent rule — only `consent:'auto'` arms on
   * adoption; `created:false` marks an idempotent re-apply match.
   */
  schedulesCreated: z.array(ScheduleMaterializationSchema),
  aboutRendered: z.boolean(),
  missionRendered: z.boolean(),
  deferred: z.object({
    /**
     * Toolsets the type declares that were NOT auto-registered — npm-package
     * (needs a consent-gated code download) and builtin (needs a per-gezel
     * group unlock). Install these explicitly. http-mcp toolsets install on
     * adoption and appear in `toolsetsInstalled` instead.
     */
    toolsets: z.array(z.string()),
    /** Declared craftbook ids that failed to resolve or install. */
    craftbooks: z.array(z.string()),
    pages: z.boolean(),
    /** Count of declared schedules that failed to materialize. */
    schedules: z.number(),
  }),
  /** Set when this apply moved the project from an earlier version of the same type. */
  upgradedFrom: z.string().optional(),
  /** Edited scripts the update replaced, each saved first to the artifacts drawer. */
  scriptsBackedUp: z.array(z.object({ name: z.string(), path: z.string() })).optional(),
});
export type AppliedProjectType = z.infer<typeof AppliedProjectTypeSchema>;

/**
 * Atomically create a project from a catalog project type. Unlike the legacy
 * client-side create-then-apply sequence, the service does not publish the
 * project until the type has been completely materialized.
 */
export const CreateTypedProjectRequestSchema = CreateProjectRequestSchema.pick({
  name: true,
  description: true,
  mode: true,
  icon: true,
  workingDir: true,
}).extend({
  projectType: ApplyProjectTypeRequestSchema,
});
export type CreateTypedProjectRequest = z.infer<typeof CreateTypedProjectRequestSchema>;

export const CreateTypedProjectResponseSchema = z.object({
  project: ProjectDetailSchema,
  applied: AppliedProjectTypeSchema,
});
export type CreateTypedProjectResponse = z.infer<typeof CreateTypedProjectResponseSchema>;

/** What an apply would do to one declared seed file, per the requested policy. */
export const SeedPlanStateSchema = z.enum(['new', 'unchanged', 'update', 'keep-modified']);
export type SeedPlanState = z.infer<typeof SeedPlanStateSchema>;

/**
 * The dry-run report for `POST /:id/apply-project-type/preflight` — what an
 * apply with the same body would materialize, computed without writing
 * anything. Validation problems surface as a 400, not as a plan.
 */
export const ProjectTypeApplyPlanSchema = z.object({
  typeId: z.string(),
  version: z.string(),
  source: z.string(),
  gezels: z.array(
    z.object({
      templateId: z.string(),
      voorman: z.boolean(),
      /** True when an existing gezel would be reused instead of minted. */
      reuse: z.boolean(),
    }),
  ),
  scripts: z.array(z.string()),
  seeds: z.array(z.object({ path: z.string(), state: SeedPlanStateSchema })),
  toolsets: z.object({
    /** http-mcp toolsets registered on adoption. */
    installNow: z.array(z.string()),
    /** npm-package / builtin / unresolvable — installed explicitly later. */
    deferred: z.array(z.string()),
  }),
  craftbooks: z.array(z.string()),
  schedules: z.array(
    z.object({
      craftbook: z.string(),
      cron: z.string().optional(),
      consent: z.enum(['ask', 'auto', 'disabled']),
    }),
  ),
  pages: z.boolean(),
});
export type ProjectTypeApplyPlan = z.infer<typeof ProjectTypeApplyPlanSchema>;

export const ProjectTypeSeedStateSchema = z.enum(['ok', 'modified', 'missing', 'untracked']);
export type ProjectTypeSeedState = z.infer<typeof ProjectTypeSeedStateSchema>;

/**
 * `GET /:id/project-type/status` — the applied type vs the installed AI App,
 * plus per-seed drift against the overlay manifest. `untracked` marks a
 * declared seed with no overlay record (e.g. the folder moved machines, or
 * the apply predates overlay tracking).
 */
export const ProjectTypeStatusResponseSchema = z.object({
  projectId: z.string(),
  provenance: ProjectTypeProvenanceSchema.nullable(),
  installedApp: z
    .object({ appId: z.string(), version: z.string(), enabled: z.boolean() })
    .nullable(),
  updateAvailable: z.boolean(),
  /** The version an app update would move this project to; absent when current. */
  latestVersion: z.string().optional(),
  seeds: z.array(z.object({ path: z.string(), state: ProjectTypeSeedStateSchema })),
});
export type ProjectTypeStatusResponse = z.infer<typeof ProjectTypeStatusResponseSchema>;

/**
 * Why an app update waits for the person instead of running on its own:
 * - `edited-script`: a script the app installed was changed here; it is saved
 *   to the artifacts drawer before being replaced.
 * - `new-crew`: the new version brings a crew member the project lacks.
 * - `new-toolset`: the new version connects a tool service (http-mcp).
 * - `new-schedule`: the new version adds a recurring run that starts on its own.
 * - `folder-write`: new files would go into a folder Gezel holds no write grant for.
 * - `network-access`: a script now asks for network access or a credential.
 * - `other-source`: the app came from somewhere other than Gezel's own catalog.
 * - `pinned`: the project was set up on this exact version on purpose.
 */
export const ProjectTypeUpgradeNeedsOkKindSchema = z.enum([
  'edited-script',
  'new-crew',
  'new-toolset',
  'new-schedule',
  'folder-write',
  'network-access',
  'other-source',
  'pinned',
]);
export type ProjectTypeUpgradeNeedsOkKind = z.infer<typeof ProjectTypeUpgradeNeedsOkKindSchema>;

/** What an app update would do to one installed script. */
export const ProjectTypeScriptChangeSchema = z.enum([
  'add',
  'unchanged',
  'replace',
  'replace-edited',
]);
export type ProjectTypeScriptChange = z.infer<typeof ProjectTypeScriptChangeSchema>;

/** What an app update would do to the project's about or mission document. */
export const ProjectTypeDocChangeSchema = z.enum(['unchanged', 'replace', 'keep-edited']);
export type ProjectTypeDocChange = z.infer<typeof ProjectTypeDocChangeSchema>;

/**
 * `GET /:id/project-type/upgrade` — moving a project to a newer version of
 * its app, computed without writing anything. `automatic` is true when
 * nothing in `needsOk` applies; the daemon then runs it on its own.
 */
export const ProjectTypeUpgradePlanSchema = z.object({
  projectId: z.string(),
  typeId: z.string(),
  /** The app's display name ("Shift Roster"). */
  typeName: z.string(),
  source: z.string(),
  fromVersion: z.string(),
  toVersion: z.string(),
  automatic: z.boolean(),
  needsOk: z.array(
    z.object({
      kind: ProjectTypeUpgradeNeedsOkKindSchema,
      /** Script names, template ids, toolset ids, craftbook ids or paths, per kind. */
      items: z.array(z.string()).default([]),
    }),
  ),
  changes: z.object({
    /** The app's page or tool declarations differ between the two versions. */
    page: z.boolean(),
    scripts: z.array(z.object({ name: z.string(), change: ProjectTypeScriptChangeSchema })),
    seeds: z.array(z.object({ path: z.string(), state: SeedPlanStateSchema })),
    craftbooks: z.array(z.string()),
    about: ProjectTypeDocChangeSchema,
    mission: ProjectTypeDocChangeSchema,
    /** Gezel template ids for crew slots the new version adds. */
    crew: z.array(z.string()),
    toolsets: z.array(z.string()),
    schedules: z.array(z.string()),
    /** Project settings the app manages that would change (`mode`, `tabVisibility`, …). */
    settings: z.array(z.string()),
  }),
});
export type ProjectTypeUpgradePlan = z.infer<typeof ProjectTypeUpgradePlanSchema>;

export const ProjectTypeUpgradeResponseSchema = z.object({
  upgrade: ProjectTypeUpgradePlanSchema.nullable(),
});
export type ProjectTypeUpgradeResponse = z.infer<typeof ProjectTypeUpgradeResponseSchema>;

/** `POST /:id/project-type/upgrade` — the person approves moving to `toVersion`. */
export const ProjectTypeUpgradeRequestSchema = z.object({
  /** The version the person saw; refused if the offer has moved on since. */
  toVersion: z.string().min(1),
});
export type ProjectTypeUpgradeRequest = z.infer<typeof ProjectTypeUpgradeRequestSchema>;

// ─ AI App management (global /api/ai-apps) ─────────────────────────
//
// The install-level view over `~/.gezel/ai-apps/`. Distinct from the
// project-nested export/import routes, which move `.gezapp` bytes through a
// project's artifacts drawer: these shapes manage the machine's registry of
// installed apps regardless of any project.

/** One installed AI App as reported by `GET /api/ai-apps`. */
export const AiAppStatusSchema = z.object({
  appId: z.string(),
  version: z.string(),
  packageSha256: z.string(),
  installedAt: z.string(),
  enabled: z.boolean(),
  /** Review snapshot from the install receipt; null when the receipt is unreadable. */
  name: z.string().nullable(),
  description: z.string().nullable(),
  publisher: z.object({ name: z.string(), url: z.string().optional() }).nullable(),
  itemCount: z.number().int(),
  dependencyCount: z.number().int(),
  /** Every version directory present on disk for this app (rollback material). */
  versionsOnDisk: z.array(z.string()),
});
export type AiAppStatus = z.infer<typeof AiAppStatusSchema>;

export const ListAiAppsResponseSchema = z.object({
  apps: z.array(AiAppStatusSchema),
});
export type ListAiAppsResponse = z.infer<typeof ListAiAppsResponseSchema>;

/** A project outfitted by this app (matched on `projectType` provenance). */
export const AiAppAppliedProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Type version the project was outfitted with — may lag the installed app. */
  version: z.string(),
});
export type AiAppAppliedProject = z.infer<typeof AiAppAppliedProjectSchema>;

export const AiAppDetailSchema = AiAppStatusSchema.extend({
  /** Full receipt manifest; null when the receipt is unreadable. */
  manifest: GezappManifestSchema.nullable(),
  /** Dependency locks that do not currently resolve from the catalog. */
  missingDependencies: z.array(GezappDependencySchema),
  appliedProjects: z.array(AiAppAppliedProjectSchema),
});
export type AiAppDetail = z.infer<typeof AiAppDetailSchema>;

export const UpdateAiAppRequestSchema = z.object({
  enabled: z.boolean(),
});
export type UpdateAiAppRequest = z.infer<typeof UpdateAiAppRequestSchema>;

export const RemoveAiAppResponseSchema = z.object({
  appId: z.string(),
  removedVersions: z.array(z.string()),
  /** Version dirs left on disk — `keepFiles`, or a delete failure (see logs). */
  keptVersions: z.array(z.string()),
  appliedProjects: z.array(AiAppAppliedProjectSchema),
});
export type RemoveAiAppResponse = z.infer<typeof RemoveAiAppResponseSchema>;

/**
 * Wire shape of a `.gezapp` import, preview and confirmed alike. Mirrors the
 * service engine's result: `installed` is present only after a confirmed
 * install; `previous` only when the same app id was already registered.
 */
export const ImportAiAppResultSchema = z.object({
  manifest: GezappManifestSchema,
  items: z.array(z.object({ kind: GezappEmbeddedKindSchema, id: z.string(), version: z.string() })),
  dependencies: z.array(GezappDependencySchema),
  missingDependencies: z.array(GezappDependencySchema),
  packageSha256: z.string(),
  installed: z
    .object({
      appId: z.string(),
      version: z.string(),
      receiptPath: z.string(),
      alreadyPresent: z.boolean(),
    })
    .optional(),
  previous: z.object({ version: z.string(), enabled: z.boolean() }).optional(),
});
export type ImportAiAppResult = z.infer<typeof ImportAiAppResultSchema>;

export const ProjectResponseSchema = ProjectDetailSchema;

export const InstallPackageRequestSchema = z
  .object({
    name: NpmPackageNameSchema,
    version: NpmRegistryVersionSchema.optional(),
  })
  .strict();

/** Batch model-facing npm install request, plus its legacy singular shape. */
export const NpmInstallRequestSchema = z
  .object({
    packages: z.array(NpmRegistryPackageRequestSchema).min(1).max(50).optional(),
    package: NpmPackageNameSchema.optional(),
    version: NpmRegistryVersionSchema.optional(),
    gezelId: z.string().optional(),
    sessionId: z.string().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasBatch = value.packages !== undefined;
    const hasSingle = value.package !== undefined;
    if (hasBatch === hasSingle) {
      ctx.addIssue({
        code: 'custom',
        message: 'provide exactly one of packages or package',
      });
    }
    if (!hasSingle && value.version !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['version'],
        message: 'version requires the singular package field',
      });
    }
  });
export type NpmInstallRequest = z.infer<typeof NpmInstallRequestSchema>;

export const InstallPackageResponseSchema = z.object({
  project: ProjectDetailSchema,
  log: z.string(),
});

/**
 * Scripts defined in the project workspace's `package.json`. Keys are
 * script names (`build`, `test`, `lint`, …), values the script bodies.
 * `packageManager` is parsed from `package.json#packageManager` when set
 * — informational only today.
 */
export const ListPackageScriptsResponseSchema = z.object({
  scripts: z.record(z.string(), z.string()),
  packageManager: z.string().optional(),
});
export type ListPackageScriptsResponse = z.infer<typeof ListPackageScriptsResponseSchema>;

/**
 * Shared outcome shape for the two command-execution tools. Mirrors
 * `runWorkspaceScript`'s result envelope, plus approval-flow fields for
 * first-use gating.
 *
 *  - `approvalPending` / `questionId`: the gezel called the tool on a
 *    script/bin the user hasn't approved yet. A question was posted;
 *    the turn should end. A follow-up seed arrives when the user answers.
 *  - `declined`: the user previously declined this script/bin — don't retry.
 */
const RunWorkspaceCommandResponseSchema = z.object({
  ok: z.boolean(),
  code: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  stdoutTruncated: z.boolean(),
  stderrTruncated: z.boolean(),
  timedOut: z.boolean(),
  error: z.string().optional(),
  approvalPending: z.boolean().optional(),
  questionId: z.string().optional(),
  declined: z.string().optional(),
  resolvedBinPath: z.string().optional(),
});

export const RunPackageScriptRequestSchema = z.object({
  script: z.string().min(1),
  args: z.array(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type RunPackageScriptRequest = z.infer<typeof RunPackageScriptRequestSchema>;
export const RunPackageScriptResponseSchema = RunWorkspaceCommandResponseSchema;
export type RunPackageScriptResponse = z.infer<typeof RunPackageScriptResponseSchema>;

export const RunNpxRequestSchema = z.object({
  bin: z.string().min(1),
  args: z.array(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type RunNpxRequest = z.infer<typeof RunNpxRequestSchema>;
export const RunNpxResponseSchema = RunWorkspaceCommandResponseSchema;
export type RunNpxResponse = z.infer<typeof RunNpxResponseSchema>;

/**
 * Longest command `run_command` accepts. Generous on purpose: a model writes
 * files with heredocs, and a cut command would run a different program.
 */
export const RUN_COMMAND_MAX_CHARS = 200_000;

/** A gezel's shell command (`run_command`, ADR 0039). Session callers only. */
export const RunCommandRequestSchema = z.object({
  command: z.string().min(1).max(RUN_COMMAND_MAX_CHARS),
  /** A folder inside the workspace to run in, relative to its root. */
  cwd: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  /** Start it and return at once; read it later with the run's id. */
  background: z.boolean().optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
  taskRef: z.string().optional(),
  stepId: z.string().optional(),
});
export type RunCommandRequest = z.infer<typeof RunCommandRequestSchema>;
export const RunCommandResponseSchema = RunWorkspaceCommandResponseSchema.extend({
  /** The folder the command ran in, relative to the workspace root. */
  cwd: z.string().optional(),
  durationMs: z.number().optional(),
  /** Damage the command did to the computer that later commands would trip over, and the repair. */
  notice: z.string().optional(),
  /** Still running (started in the background, or the call stopped waiting), as `runId`. */
  running: z.boolean().optional(),
  runId: z.string().optional(),
});
export type RunCommandResponse = z.infer<typeof RunCommandResponseSchema>;

/** Read what a still-running command printed since the last read. Session callers only. */
export const CommandRunReadRequestSchema = z.object({
  runId: z.string().min(1),
  /** Wait up to this long (at most 10 minutes) for it to finish first. */
  waitMs: z.number().int().nonnegative().optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type CommandRunReadRequest = z.infer<typeof CommandRunReadRequestSchema>;

/** Stop a command its conversation left running. Session callers only. */
export const CommandRunStopRequestSchema = z.object({
  runId: z.string().min(1),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type CommandRunStopRequest = z.infer<typeof CommandRunStopRequestSchema>;

export const CommandRunStatusSchema = z.object({
  ok: z.boolean(),
  runId: z.string(),
  command: z.string(),
  running: z.boolean(),
  exitCode: z.number().optional(),
  durationMs: z.number(),
  /** What it printed since the last read. */
  output: z.string(),
  /** Earlier output was left out of `output`. */
  outputSkipped: z.boolean(),
  /** The file a background command writes to. */
  logPath: z.string().optional(),
  error: z.string().optional(),
});
export type CommandRunStatus = z.infer<typeof CommandRunStatusSchema>;

/**
 * Aggregated approval state for a project — what the user has explicitly
 * approved or declined for `npm_install`, `run_package_script`, and
 * `run_npx`. Powers the per-project Approvals UI: the user can see at
 * a glance which packages and commands their gezels are trusted to
 * invoke without re-prompting, and (eventually) revoke decisions.
 *
 * `npmShipped` is the gezel-bundled allowlist of common-and-safe
 * packages — pre-approved on every install with no per-project entry
 * needed. Surfaced here so the user knows why some packages installed
 * silently.
 */
export const ProjectApprovalsResponseSchema = z.object({
  npmApproved: z.array(
    z.object({
      package: z.string(),
      version: z.string(),
      at: z.string(),
      approvedBy: z.enum(['user', 'shipped']),
    }),
  ),
  npmDeclined: z.array(
    z.object({
      package: z.string(),
      version: z.string(),
      at: z.string(),
    }),
  ),
  scriptApprovals: z.record(z.string(), z.enum(['approved', 'declined'])),
  npxApprovals: z.record(z.string(), z.enum(['approved', 'declined'])),
  /** What the project's own plans may use without asking; absent from an older service. */
  planApprovals: z
    .array(
      z.object({
        craftbookId: z.string(),
        toolsetId: z.string(),
        decision: z.enum(['approved', 'declined']),
      }),
    )
    .optional(),
  npmShipped: z.array(
    z.object({
      package: z.string(),
      allowedVersions: z.array(z.string()),
    }),
  ),
});
export type ProjectApprovalsResponse = z.infer<typeof ProjectApprovalsResponseSchema>;

export const ErrorResponseSchema = z.object({
  error: z.string(),
  details: z.unknown().optional(),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

// ── Tool-bridge endpoints ─────────────────────────────────────────────
// Server-side implementations of cross-platform "bash-ish" and network
// tools the MCP server exposes to gezels. The MCP subprocess is thin —
// it validates args locally then hits the service, which owns policy
// (URL allow/deny, project workspace scoping, etc.) and can emit
// history events uniformly with the rest of the tool surface.

export const FetchUrlRequestSchema = z.object({
  url: z.string().url(),
  method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional(),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
  maxBytes: z
    .number()
    .int()
    .positive()
    .max(50 * 1024 * 1024)
    .optional(),
});
export type FetchUrlRequest = z.infer<typeof FetchUrlRequestSchema>;

export const FetchUrlResponseSchema = z.object({
  /** URL actually fetched after redirect validation; used for evidence provenance. */
  finalUrl: z.string().optional(),
  status: z.number().int(),
  statusText: z.string(),
  headers: z.record(z.string(), z.string()),
  /** Populated when the body decoded cleanly as text. */
  body: z.string().optional(),
  /** Populated instead of `body` when the content was binary. */
  bodyBase64: z.string().optional(),
  mimeType: z.string().optional(),
  truncated: z.boolean(),
});
export type FetchUrlResponse = z.infer<typeof FetchUrlResponseSchema>;

export const WebSearchRequestSchema = z.object({
  query: z.string().min(1).max(400),
  /** 1..20. Route normalizes; provider may return fewer results. */
  limit: z.number().int().min(1).max(20).optional(),
  /** Restrict to recently-published pages. Honored by Brave; Wikipedia ignores. */
  freshness: z.enum(['day', 'week', 'month', 'year']).optional(),
  /** ISO-3166 country bias (e.g. "us"). Brave-only. */
  country: z.string().length(2).optional(),
  /** BCP-47 language code (e.g. "en"). Honored by Brave + Wikipedia. */
  language: z.string().min(2).max(8).optional(),
});
export type WebSearchRequest = z.infer<typeof WebSearchRequestSchema>;

export const SearchResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
  domain: z.string(),
  /** ISO 8601 when the backend supplies it. */
  publishedAt: z.string().optional(),
  source: z.enum(['brave', 'wikipedia', 'tavily', 'mock']),
  /**
   * Substantive body text the backend returned alongside the hit, already
   * plain text (no HTML). Optional because most backends only supply a
   * snippet; Wikipedia hydrates its top results because a single API call
   * can join search + article extract, and the alternative — telling the
   * model to `fetch_url` the article — returns megabytes of page chrome
   * that is truncated away before any prose is reached.
   *
   * Never a substitute for `snippet`: callers that only want a compact
   * result list keep reading `snippet` and stay unaffected.
   */
  content: z.string().optional(),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

/**
 * `wikipedia_search` request — narrower than {@link WebSearchRequestSchema}
 * because the Wikipedia corpus is timeless (no `freshness`) and language-
 * keyed by article corpus rather than country (no `country`).
 */
export const WikipediaSearchRequestSchema = z.object({
  query: z.string().min(1).max(400),
  limit: z.number().int().min(1).max(20).optional(),
  /** BCP-47 language code; selects the Wikipedia corpus. */
  language: z.string().min(2).max(8).optional(),
});
export type WikipediaSearchRequest = z.infer<typeof WikipediaSearchRequestSchema>;

/** Free reference-image discovery; licenses belong to individual Commons files. */
export const WikimediaImageSearchRequestSchema = z.object({
  query: z.string().min(1).max(400),
  limit: z.number().int().min(1).max(10).optional(),
});
export type WikimediaImageSearchRequest = z.infer<typeof WikimediaImageSearchRequestSchema>;
export const WikimediaImageResultSchema = z.object({
  title: z.string(),
  sourceUrl: z.string(),
  imageUrl: z.string(),
  width: z.number(),
  height: z.number(),
  description: z.string(),
  credit: z.string(),
  license: z.string(),
  licenseUrl: z.string(),
  usageTerms: z.string(),
});
export type WikimediaImageResult = z.infer<typeof WikimediaImageResultSchema>;
export const WikimediaImageSearchResponseSchema = z.object({
  query: z.string(),
  results: z.array(WikimediaImageResultSchema),
});
export type WikimediaImageSearchResponse = z.infer<typeof WikimediaImageSearchResponseSchema>;

export const WebSearchResponseSchema = z.object({
  results: z.array(SearchResultSchema),
  /** Identifier of the provider that actually answered. */
  source: z.enum(['brave', 'wikipedia', 'tavily', 'mock']),
  /** Echo of the input query for at-a-glance debug. */
  query: z.string(),
  /** Round-trip duration in milliseconds. */
  durationMs: z.number().int().nonnegative(),
});
export type WebSearchResponse = z.infer<typeof WebSearchResponseSchema>;

/**
 * `wikipedia_read` request — fetch one article's full plain-text body by
 * exact title. Separate from {@link WikipediaSearchRequestSchema} because a
 * full article does not fit the search response budget: the English "Italy"
 * extract alone is ~96 KB, over the MCP bridge's whole-result cap, so
 * hydrating every search hit to full text is not an option and a per-title
 * read is.
 */
export const WikipediaReadRequestSchema = z.object({
  /** Exact article title, as returned in a `wikipedia_search` result. */
  title: z.string().min(1).max(400),
  /** BCP-47 language code; selects the Wikipedia corpus. */
  language: z.string().min(2).max(8).optional(),
  /**
   * Character ceiling for the returned body. Bounded well under the bridge's
   * cap so a long article can never consume a whole context window.
   */
  maxChars: z.number().int().min(500).max(60_000).optional(),
});
export type WikipediaReadRequest = z.infer<typeof WikipediaReadRequestSchema>;

export const WikipediaReadResponseSchema = z.object({
  /** Wikipedia's canonical title, which may differ from the request after a redirect. */
  title: z.string(),
  url: z.string(),
  /** Plain-text article body (no wiki markup, no HTML). */
  content: z.string(),
  /** True when `maxChars` clipped the body. */
  truncated: z.boolean(),
  durationMs: z.number().int().nonnegative(),
});
export type WikipediaReadResponse = z.infer<typeof WikipediaReadResponseSchema>;

/**
 * Bounds for the model-facing workspace read tools. The ordinary project
 * file API remains byte-for-byte compatible for the UI and internal callers;
 * these limits apply to `read_file` ranges and `read_files` batches crossing
 * the MCP boundary.
 */
export const WORKSPACE_READ_MAX_FILES = 8;
export const WORKSPACE_READ_MAX_RANGE_LINES = 400;
export const WORKSPACE_READ_MAX_RESULT_BYTES = 32 * 1024;
export const WORKSPACE_READ_MAX_BATCH_RESULT_BYTES = 48 * 1024;
export const WORKSPACE_READ_MAX_BATCH_LINES = 800;
export const WORKSPACE_READ_MAX_SCAN_BYTES = 8 * 1024 * 1024;
export const WORKSPACE_READ_MAX_BATCH_SCAN_BYTES = 32 * 1024 * 1024;
export const WORKSPACE_READ_DEADLINE_MS = 5_000;

export const WorkspaceReadFileRequestSchema = z
  .object({
    path: z.string().min(1).max(4096),
    /** Inclusive, 1-based first line. Defaults to 1. */
    startLine: z.number().int().min(1).max(10_000_000).optional(),
    /** Inclusive, 1-based last line. Omit to read a bounded next chunk. */
    endLine: z.number().int().min(1).max(10_000_000).optional(),
  })
  .superRefine((value, ctx) => {
    const start = value.startLine ?? 1;
    if (value.endLine !== undefined && value.endLine < start) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endLine'],
        message: 'endLine must be greater than or equal to startLine',
      });
    }
    if (value.endLine !== undefined && value.endLine - start + 1 > WORKSPACE_READ_MAX_RANGE_LINES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endLine'],
        message: `a read range may contain at most ${WORKSPACE_READ_MAX_RANGE_LINES} lines`,
      });
    }
  });
export type WorkspaceReadFileRequest = z.infer<typeof WorkspaceReadFileRequestSchema>;

export const ReadWorkspaceFilesRequestSchema = z.object({
  files: z.array(WorkspaceReadFileRequestSchema).min(1).max(WORKSPACE_READ_MAX_FILES),
});
export type ReadWorkspaceFilesRequest = z.infer<typeof ReadWorkspaceFilesRequestSchema>;

export const WorkspaceReadFileSuccessSchema = z.object({
  status: z.literal('ok'),
  path: z.string(),
  content: z.string(),
  startLine: z.number().int().positive(),
  endLine: z.number().int().nonnegative(),
  linesReturned: z.number().int().nonnegative(),
  bytesReturned: z.number().int().nonnegative(),
  scannedBytes: z.number().int().nonnegative(),
  /** Known only when the reader reached EOF. */
  totalLines: z.number().int().nonnegative().optional(),
  totalBytes: z.number().int().nonnegative(),
  eof: z.boolean(),
  completeFile: z.boolean(),
  hasMore: z.boolean(),
  nextStartLine: z.number().int().positive().optional(),
  truncated: z.boolean(),
  truncationReason: z.enum(['line-limit', 'output-limit']).optional(),
});
export type WorkspaceReadFileSuccess = z.infer<typeof WorkspaceReadFileSuccessSchema>;

export const WorkspaceReadFileErrorSchema = z.object({
  status: z.literal('error'),
  path: z.string(),
  code: z.enum([
    'path-not-found',
    'path-safety',
    'not-file',
    'binary-file',
    'unsupported-encoding',
    'range-out-of-bounds',
    'line-too-long',
    'scan-limit',
    'deadline',
    'read-failed',
    'aggregate-limit',
  ]),
  error: z.string(),
  scannedBytes: z.number().int().nonnegative().optional(),
});
export type WorkspaceReadFileError = z.infer<typeof WorkspaceReadFileErrorSchema>;

export const WorkspaceReadFileResultSchema = z.discriminatedUnion('status', [
  WorkspaceReadFileSuccessSchema,
  WorkspaceReadFileErrorSchema,
]);
export type WorkspaceReadFileResult = z.infer<typeof WorkspaceReadFileResultSchema>;

export const ReadWorkspaceFilesResponseSchema = z.object({
  results: z.array(WorkspaceReadFileResultSchema),
  truncated: z.boolean(),
  totalBytesReturned: z.number().int().nonnegative(),
  totalScannedBytes: z.number().int().nonnegative(),
});
export type ReadWorkspaceFilesResponse = z.infer<typeof ReadWorkspaceFilesResponseSchema>;

export const SearchFilesRequestSchema = z.object({
  pattern: z.string().min(1).max(4000),
  /** File or directory path relative to the project workspace. Defaults to project root. */
  path: z.string().max(4096).optional(),
  /** Legacy single include glob. Prefer `includeGlobs` for new callers. */
  glob: z.string().min(1).max(512).optional(),
  /** Include files matching at least one of these globs, relative to the search root. */
  includeGlobs: z.array(z.string().min(1).max(512)).max(32).optional(),
  /** Exclude files matching any of these globs, relative to the search root. */
  excludeGlobs: z.array(z.string().min(1).max(512)).max(32).optional(),
  /** Perform case-insensitive matching. */
  caseInsensitive: z.boolean().optional(),
  /** When true, treat pattern as a literal string (escape regex metacharacters). */
  literal: z.boolean().optional(),
  /** Number of surrounding lines to return on each side of a match. */
  contextLines: z.number().int().min(0).max(5).optional(),
  /** Return matching lines, unique file paths, or only a bounded match count. */
  resultMode: z.enum(['matches', 'files', 'count']).optional(),
  /** Zero-based continuation cursor returned by a previous search. */
  cursor: z.number().int().min(0).max(10_000).optional(),
  maxResults: z.number().int().positive().max(200).optional(),
  /** Inner search deadline. The HTTP/MCP transport timeout is intentionally longer. */
  timeoutMs: z.number().int().min(100).max(30_000).optional(),
});
export type SearchFilesRequest = z.infer<typeof SearchFilesRequestSchema>;

export const SearchFilesContextLineSchema = z.object({
  line: z.number().int().positive(),
  text: z.string(),
});
export type SearchFilesContextLine = z.infer<typeof SearchFilesContextLineSchema>;

export const SearchFilesMatchSchema = z.object({
  path: z.string(),
  line: z.number().int().positive(),
  text: z.string(),
  before: z.array(SearchFilesContextLineSchema).optional(),
  after: z.array(SearchFilesContextLineSchema).optional(),
});
export type SearchFilesMatch = z.infer<typeof SearchFilesMatchSchema>;

export const SearchFilesResponseSchema = z.object({
  mode: z.enum(['matches', 'files', 'count']).default('matches'),
  matches: z.array(SearchFilesMatchSchema),
  files: z.array(z.string()).default([]),
  count: z.number().int().nonnegative().default(0),
  truncated: z.boolean(),
  truncationReason: z.enum(['limit', 'output']).optional(),
  nextCursor: z.number().int().nonnegative().optional(),
  engine: z.enum(['ripgrep', 'javascript']),
});
export type SearchFilesResponse = z.infer<typeof SearchFilesResponseSchema>;

// ── observation tables (the tabular connector corpus) ───────────────────────

export const ListTablesRequestSchema = z.object({});
export type ListTablesRequest = z.infer<typeof ListTablesRequestSchema>;

export const ObservationTableSummarySchema = z.object({
  /** The name a query uses. Qualified only when two corpora collide. */
  table: z.string(),
  title: z.string().optional(),
  /** What one row is. Prevents double-counting more effectively than prose. */
  grain: z.string().optional(),
  rows: z.number().int().nonnegative(),
  columns: z.number().int().nonnegative(),
  partitions: z.number().int().nonnegative(),
  earliestPartition: z.string().optional(),
  latestPartition: z.string().optional(),
  /** Whether this table mirrors an external system or a file in the project. */
  origin: z.enum(['connector', 'workspace']).default('connector'),
  /** The connector's display name, or the workspace file the table came from. */
  source: z.string(),
  /** True when the schema was probed from the data rather than authored. */
  schemaInferred: z.boolean(),
});
export type ObservationTableSummary = z.infer<typeof ObservationTableSummarySchema>;

export const ListTablesResponseSchema = z.object({
  tables: z.array(ObservationTableSummarySchema),
});
export type ListTablesResponse = z.infer<typeof ListTablesResponseSchema>;

export const DescribeTableRequestSchema = z.object({
  table: z.string().min(1).max(200),
});
export type DescribeTableRequest = z.infer<typeof DescribeTableRequestSchema>;

export const DescribeTableResponseSchema = z.object({
  table: z.string(),
  /** The semantic layer rendered as markdown, for a model to read. */
  markdown: z.string(),
  summary: ObservationTableSummarySchema,
});
export type DescribeTableResponse = z.infer<typeof DescribeTableResponseSchema>;

export const QueryTableRequestSchema = z.object({
  /** A single read-only SQL statement. Validated by DuckDB's own parser. */
  sql: z.string().min(1).max(20_000),
  /** Rows to return. Clamped server-side; one extra is fetched to detect more. */
  limit: z.number().int().positive().max(10_000).optional(),
  /** Restrict which table views are in scope. Default: every table. */
  tables: z.array(z.string().min(1).max(200)).max(32).optional(),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
});
export type QueryTableRequest = z.infer<typeof QueryTableRequestSchema>;

export const QueryTableResponseSchema = z.object({
  /** Result rows. Cell values are whatever the engine returned. */
  rows: z.array(z.record(z.string(), z.unknown())),
  columns: z.array(z.string()),
  /** More rows matched than were returned. */
  truncated: z.boolean(),
  limit: z.number().int().positive(),
  tablesInScope: z.array(z.string()),
});
export type QueryTableResponse = z.infer<typeof QueryTableResponseSchema>;

export const FindFilesRequestSchema = z.object({
  glob: FileGlobSchema,
  path: z.string().optional(),
  caseInsensitive: z.boolean().optional(),
  maxResults: z.number().int().positive().max(5000).optional(),
});
export type FindFilesRequest = z.infer<typeof FindFilesRequestSchema>;

export const FindFilesResponseSchema = z.object({
  files: z.array(z.string()),
  truncated: z.boolean(),
});
export type FindFilesResponse = z.infer<typeof FindFilesResponseSchema>;

// ── doc-intel (converted-document intelligence) ─────────────────────────────

export const SearchDocsRequestSchema = z.object({
  query: z.string().min(1),
  maxResults: z.number().int().positive().max(100).optional(),
});
export type SearchDocsRequest = z.infer<typeof SearchDocsRequestSchema>;

export const SearchDocsResponseSchema = z.object({
  results: z.array(
    z.object({
      /** Original document path (e.g. jobs/resume.docx). */
      sourcePath: z.string(),
      /** Converted markdown path under .gezel/files/…_files/. */
      markdownPath: z.string(),
      lineStart: z.number().int().positive(),
      lineEnd: z.number().int().positive(),
      snippet: z.string(),
    }),
  ),
  engine: z.enum(['fts', 'unavailable']),
  truncated: z.boolean(),
});
export type SearchDocsResponse = z.infer<typeof SearchDocsResponseSchema>;

export const ReadDocAsMarkdownRequestSchema = z.object({
  path: z.string().min(1),
  /** Read from the artifacts drawer instead of the project workspace. */
  artifact: z.boolean().optional(),
});
export type ReadDocAsMarkdownRequest = z.infer<typeof ReadDocAsMarkdownRequestSchema>;

export const ReadDocAsMarkdownResponseSchema = z.object({
  found: z.boolean(),
  sourcePath: z.string().optional(),
  markdownPath: z.string().optional(),
  markdown: z.string().optional(),
  truncated: z.boolean(),
});
export type ReadDocAsMarkdownResponse = z.infer<typeof ReadDocAsMarkdownResponseSchema>;

// ── search_code (semantic + keyword hybrid) ─────────────────────────────────

export const SearchCodeRequestSchema = z.object({
  query: z.string().min(1),
  mode: z.enum(['auto', 'semantic', 'keyword']).optional(),
  maxResults: z.number().int().positive().max(100).optional(),
});
export type SearchCodeRequest = z.infer<typeof SearchCodeRequestSchema>;

export const SearchCodeResponseSchema = z.object({
  results: z.array(
    z.object({
      path: z.string(),
      lineStart: z.number().int().positive(),
      lineEnd: z.number().int().positive(),
      kind: z.string(),
      name: z.string().optional(),
      snippet: z.string(),
      score: z.number(),
      source: z.enum(['vector', 'fts']),
    }),
  ),
  engine: z.enum(['hybrid', 'semantic', 'fts', 'unavailable']),
  truncated: z.boolean(),
});
export type SearchCodeResponse = z.infer<typeof SearchCodeResponseSchema>;

// ── unified search (cross-project quick-open + content) ──────────────────────

/**
 * Result kinds the titlebar search box returns, in display-group order:
 * name/quick-open matches first (`project`/`gezel`/`file`/`document`), then the
 * heavier content matches (`content`/`symbol`/`memory`). The renderer groups by
 * `kind`; the backend ranks within and across groups via `score`.
 */
export const UNIFIED_SEARCH_RESULT_KINDS = [
  'project',
  'gezel',
  'file',
  'document',
  'content',
  'symbol',
  'memory',
  'session',
  // Product objects reachable by name from the titlebar (name catalog only —
  // the model-scoped project search never emits these kinds):
  'task',
  'craftbook',
  // Built-in documentation articles — previously the least findable content
  // in the app (no result kind, no search box in the Handboek view).
  'handboek',
  // Mail messages by subject/sender (name catalog only) — the message BODY
  // is already reachable through the artifacts content arm; this kind is
  // the subject-line quick-open a body search can't provide. Hits navigate
  // as artifact files (mail syncs into the project artifacts tree).
  'mail',
  // Knowledge catalog hits (.gezk read-only reference corpora). Carry the
  // knowledge provenance fields below and a `knowledge://` citation URI.
  'knowledge',
] as const;

export const UnifiedSearchResultKindSchema = z.enum(UNIFIED_SEARCH_RESULT_KINDS);
export type UnifiedSearchResultKind = z.infer<typeof UnifiedSearchResultKindSchema>;

export const SearchMediaSchema = z.object({
  modality: z.enum(['image', 'video', 'audio']),
  assetPath: z.string(),
  mimeType: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  startMs: z.number().int().nonnegative().optional(),
  endMs: z.number().int().nonnegative().optional(),
  thumbnailAssetPath: z.string().optional(),
  attribution: z.record(z.string(), z.unknown()).optional(),
});
export type SearchMedia = z.infer<typeof SearchMediaSchema>;

export const UnifiedSearchResultSchema = z.object({
  kind: UnifiedSearchResultKindSchema,
  /** Stable identity for React keys + dedup (kind-scoped). */
  id: z.string(),
  /** Primary label shown in the palette (project name, file basename, …). */
  title: z.string(),
  /** Secondary line (path, project name, gezel role, …). */
  subtitle: z.string().optional(),
  /** Content/snippet preview for content/doc/memory hits. */
  snippet: z.string().optional(),
  /** Owning project (absent for global documents + global gezels). */
  projectId: z.string().optional(),
  /** Project name for display when `projectId` is set. */
  projectName: z.string().optional(),
  /** Relative path within the project workspace/artifacts, or a document path. */
  path: z.string().optional(),
  /** Which file root `path` lives in — drives how the UI opens it. */
  source: z.enum(['workspace', 'artifacts']).optional(),
  /** Corpus provenance for model-facing retrieval and audit telemetry. */
  retrievalSource: RetrievalSourceSchema.optional(),
  /**
   * Which retrieval arm produced the hit. `fts` means the text literally
   * contains a query term; `vector` means it was merely a near neighbour.
   * Proactive injection holds the two to different bars — a keyword hit has
   * to be grounded in the text it injects, while a semantic hit has already
   * cleared a cosine floor and shares no words by nature.
   */
  arm: z.enum(['vector', 'fts']).optional(),
  /**
   * Cosine similarity of the hit's best vector evidence, when that evidence
   * cleared its embedder's floor. On that embedder's own scale — never
   * compare it across embedders or catalogs.
   */
  similarity: z.number().optional(),
  /** 1-based line for content/symbol hits. */
  line: z.number().int().positive().optional(),
  /** Inclusive end line when the underlying index provides a span. */
  lineEnd: z.number().int().positive().optional(),
  /** Owning gezel for session hits — lets the palette navigate without parsing ids. */
  gezelId: z.string().optional(),
  /**
   * Merged ordering key: 0–1 relevance × per-kind merge weight (0–1000 scale).
   * Comparable across kinds for RANKING only — it is not a calibrated
   * confidence; use `relevance`/`tier` for that.
   */
  score: z.number(),
  /**
   * Calibrated 0–1 within-corpus relevance, before the kind weight. Uniform
   * scale across corpora: floors and confidence tiers are defined on this,
   * never on `score`.
   */
  relevance: z.number().min(0).max(1).optional(),
  /** Coarse confidence derived from `relevance` — render hints, early-stop cues. */
  tier: z.enum(['strong', 'weak']).optional(),
  /** What a memory hit records: the day it was written and its kind (kind 'memory' only). */
  memory: z
    .object({
      day: z.string(),
      kind: z.enum(MEMORY_KINDS),
      /** Kept on models on this computer: the connections it came from. */
      kept: z.string().optional(),
    })
    .optional(),
  // ── knowledge provenance (kind 'knowledge' only) ────────────────────────
  /** Catalog the hit came from, plus the exact installed version. */
  catalogId: z.string().optional(),
  catalogVersion: z.string().optional(),
  distanceMeters: z.number().finite().nonnegative().optional(),
  matchedLocation: KnowledgeLocationSchema.optional(),
  documentId: z.string().optional(),
  /** Root→leaf topic names for display ("Physics › Mechanics"). */
  topicPath: z.array(z.string()).optional(),
  /** Stable `knowledge://` citation URI (readable via read_document). */
  uri: z.string().optional(),
  sourceUrl: z.string().optional(),
  attribution: z.string().optional(),
  /**
   * A media hit — an image, or a window of audio or video — from a knowledge
   * catalog's media rows or a project's media index. `assetPath` is the
   * catalog asset (`assets/…`) or the workspace path; `startMs`/`endMs`
   * place a window in its file.
   */
  media: SearchMediaSchema.optional(),
});
export type UnifiedSearchResult = z.infer<typeof UnifiedSearchResultSchema>;

export const UnifiedSearchRequestSchema = z.object({
  query: z.string().min(1).max(400),
  /** 'names' = quick-open catalog only (instant); 'full' = catalog + content. */
  mode: z.enum(['names', 'full']).optional(),
  maxResults: z.number().int().positive().max(100).optional(),
});
export type UnifiedSearchRequest = z.infer<typeof UnifiedSearchRequestSchema>;

export const UnifiedSearchResponseSchema = z.object({
  results: z.array(UnifiedSearchResultSchema),
  /** True when the content fan-out hit its cap or a source errored/timed out. */
  truncated: z.boolean(),
  /**
   * True only when a source scope blew its per-scope budget (timed out), so
   * the results genuinely under-represent what exists. Distinct from
   * `truncated`, which also fires on ordinary caps/dedupe — the UI shows a
   * "results may be partial" note for this flag, never for plain caps.
   */
  sourcesIncomplete: z.boolean().optional(),
});
export type UnifiedSearchResponse = z.infer<typeof UnifiedSearchResponseSchema>;

/** Body of POST /api/memory/search — previously an untyped cast in the route. */
export const MemorySearchRequestSchema = z.object({
  gezelId: z.string().min(1),
  projectId: z.string().min(1),
  query: z.string().min(1).max(400),
  topK: z.number().int().positive().max(50).optional(),
});
export type MemorySearchRequest = z.infer<typeof MemorySearchRequestSchema>;

export { ProjectSearchRequestSchema } from './project-search.js';
export type { ProjectSearchRequest } from './project-search.js';
export const ProjectSearchCraftbookSuggestionSchema = CraftbookSuggestionSchema.pick({
  id: true,
  name: true,
  description: true,
  source: true,
  version: true,
  stepCount: true,
  score: true,
}).extend({
  /** A compact, directly executable recipe for models that have this tool. */
  invocation: z.object({
    tool: z.literal('invoke_craftbook'),
    arguments: z.object({
      craftbookId: z.string().min(1),
      description: z.string().min(1),
    }),
  }),
});
export type ProjectSearchCraftbookSuggestion = z.infer<
  typeof ProjectSearchCraftbookSuggestionSchema
>;
export const ProjectSearchResponseSchema = UnifiedSearchResponseSchema.extend({
  /** Strong, applicable Gilde or local procedures that may help execute the query. */
  craftbooks: z.array(ProjectSearchCraftbookSuggestionSchema),
  /** Results the relevance model scored as off-topic and left out of this page. */
  hiddenBelowRelevanceFloor: z.number().int().positive().optional(),
  /** With a `filter`, always present: the catalogs that lack a field it names. */
  notSearched: z.array(KnowledgeNotSearchedSchema).optional(),
});
export type ProjectSearchResponse = z.infer<typeof ProjectSearchResponseSchema>;

// ── global index search (sessions + documents) ──────────────────────────────

export const SearchSessionsRequestSchema = z.object({
  q: z.string().min(1).max(400),
  gezel: z.string().optional(),
  project: z.string().optional(),
  maxResults: z.number().int().positive().max(100).optional(),
});
export type SearchSessionsRequest = z.infer<typeof SearchSessionsRequestSchema>;

export const SessionSearchResultSchema = z.object({
  sessionId: z.string(),
  gezelId: z.string(),
  projectId: z.string(),
  title: z.string(),
  snippet: z.string(),
  /** 1-based index of the first message in the matched transcript chunk. */
  messageStart: z.number().int().positive(),
  lastActivityAt: z.string(),
  archived: z.boolean(),
});
export type SessionSearchResult = z.infer<typeof SessionSearchResultSchema>;

export const SearchSessionsResponseSchema = z.object({
  results: z.array(SessionSearchResultSchema),
  /** 'fts' when the global index answered; 'unavailable' when sqlite is off. */
  engine: z.enum(['fts', 'unavailable']),
});
export type SearchSessionsResponse = z.infer<typeof SearchSessionsResponseSchema>;

export const SearchDocumentsRequestSchema = z.object({
  q: z.string().min(1).max(400),
  maxResults: z.number().int().positive().max(100).optional(),
});
export type SearchDocumentsRequest = z.infer<typeof SearchDocumentsRequestSchema>;

export const DocumentSearchResultSchema = z.object({
  path: z.string(),
  lineStart: z.number().int().positive(),
  lineEnd: z.number().int().positive().optional(),
  snippet: z.string(),
  /** 0..1 relevance. Optional: older services returned unranked hits. */
  score: z.number().optional(),
  /**
   * For an office document, the converted markdown the snippet came from.
   * The source path stays the identity — that is the file the user filed.
   */
  markdownPath: z.string().optional(),
  /**
   * Which retrieval arm produced the hit. `fts` means the document literally
   * contains the query; `vector` means it was merely the nearest neighbour.
   * A reader cannot tell those apart from the snippet — the vector arm's
   * snippet is usually the file's generated summary — so the distinction has
   * to survive onto the wire or a related document reads as a match.
   * Optional: older services returned unlabelled hits.
   */
  source: z.enum(['vector', 'fts']).optional(),
  /** Chunk class the snippet came from — `summary`, `doc`, `chunk`, … */
  kind: z.string().optional(),
});
export type DocumentSearchResult = z.infer<typeof DocumentSearchResultSchema>;

export const SearchDocumentsResponseSchema = z.object({
  results: z.array(DocumentSearchResultSchema),
  /** `hybrid`/`semantic` once the library carries embeddings. */
  engine: z.enum(['hybrid', 'semantic', 'fts', 'lexical', 'unavailable']),
  /** Source scans are bounded, and expose incomplete coverage honestly. */
  truncated: z.boolean().optional(),
  sourcesIncomplete: z.boolean().optional(),
});
export type SearchDocumentsResponse = z.infer<typeof SearchDocumentsResponseSchema>;

// ── entity-intel (meta-boekwachter) ─────────────────────────────────────────

export const FindEntityRequestSchema = z.object({
  query: z.string().optional(),
  kind: z.string().optional(),
  maxResults: z.number().int().positive().max(200).optional(),
});
export type FindEntityRequest = z.infer<typeof FindEntityRequestSchema>;

export const EntitySchema = z.object({
  id: z.number().int(),
  kind: z.string(),
  label: z.string(),
  canonical: z.string(),
  mentions: z.number().int().nonnegative(),
});
export type Entity = z.infer<typeof EntitySchema>;

export const FindEntityResponseSchema = z.object({
  entities: z.array(EntitySchema),
  engine: z.enum(['index', 'unavailable']),
});
export type FindEntityResponse = z.infer<typeof FindEntityResponseSchema>;

export const ListEntityMentionsRequestSchema = z.object({
  entity: z.string().min(1),
  maxResults: z.number().int().positive().max(500).optional(),
});
export type ListEntityMentionsRequest = z.infer<typeof ListEntityMentionsRequestSchema>;

/** Pixel-space rectangle within a source image (face regions, crops). */
export const ImageRegionSchema = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number(),
  h: z.number(),
});
export type ImageRegion = z.infer<typeof ImageRegionSchema>;

export const ListEntityMentionsResponseSchema = z.object({
  found: z.boolean(),
  entity: z.object({ kind: z.string(), label: z.string() }).optional(),
  mentions: z.array(
    z.object({
      path: z.string(),
      line: z.number().int().optional(),
      date: z.string().optional(),
      /** Face-lane mentions carry the region within the image. */
      region: ImageRegionSchema.optional(),
      confidence: z.number().optional(),
    }),
  ),
});
export type ListEntityMentionsResponse = z.infer<typeof ListEntityMentionsResponseSchema>;

// ── People (face lane, biometric opt-in) ────────────────────────────────────

export const PersonSampleSchema = z.object({
  path: z.string(),
  region: ImageRegionSchema.optional(),
});
export type PersonSample = z.infer<typeof PersonSampleSchema>;

export const PersonSummarySchema = z.object({
  entityId: z.number().int(),
  label: z.string(),
  clusterId: z.string(),
  count: z.number().int(),
  exemplar: PersonSampleSchema.optional(),
  samples: z.array(PersonSampleSchema),
});
export type PersonSummary = z.infer<typeof PersonSummarySchema>;

export const ListPeopleResponseSchema = z.object({
  people: z.array(PersonSummarySchema),
  /** False when face recognition is disabled or the index is unavailable. */
  available: z.boolean(),
});
export type ListPeopleResponse = z.infer<typeof ListPeopleResponseSchema>;

export const RenamePersonRequestSchema = z.object({
  label: z.string().min(1).max(120),
});
export type RenamePersonRequest = z.infer<typeof RenamePersonRequestSchema>;

export const WipeFaceDataResponseSchema = z.object({
  projects: z.number().int(),
  disabled: z.boolean(),
});
export type WipeFaceDataResponse = z.infer<typeof WipeFaceDataResponseSchema>;

export const DiffFilesRequestSchema = z
  .object({
    leftPath: z.string().optional(),
    leftText: z.string().optional(),
    rightPath: z.string().optional(),
    rightText: z.string().optional(),
    contextLines: z.number().int().min(0).max(20).optional(),
  })
  .refine((d) => (d.leftPath || d.leftText) && (d.rightPath || d.rightText), {
    message: 'Provide {leftPath|leftText} and {rightPath|rightText}.',
  });
export type DiffFilesRequest = z.infer<typeof DiffFilesRequestSchema>;

export const DiffFilesResponseSchema = z.object({
  /** Unified diff body. Empty string when the inputs are identical. */
  diff: z.string(),
  identical: z.boolean(),
});
export type DiffFilesResponse = z.infer<typeof DiffFilesResponseSchema>;

export const ReadImageBase64RequestSchema = z.object({
  path: z.string().min(1),
  /** When true, resolve against the project artifacts directory first. */
  artifact: z.boolean().optional(),
});
export type ReadImageBase64Request = z.infer<typeof ReadImageBase64RequestSchema>;

export const ReadImageBase64ResponseSchema = z.object({
  path: z.string(),
  mimeType: z.string(),
  base64: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type ReadImageBase64Response = z.infer<typeof ReadImageBase64ResponseSchema>;

export const ArchiveListRequestSchema = z.object({
  path: z.string().min(1),
  maxEntries: z.number().int().positive().max(5000).optional(),
});
export type ArchiveListRequest = z.infer<typeof ArchiveListRequestSchema>;

export const ArchiveEntrySchema = z.object({
  name: z.string(),
  size: z.number().int().nonnegative(),
  isDirectory: z.boolean(),
});
export type ArchiveEntry = z.infer<typeof ArchiveEntrySchema>;

export const ArchiveListResponseSchema = z.object({
  format: z.enum(['zip', 'tar', 'tar.gz']),
  entries: z.array(ArchiveEntrySchema),
  truncated: z.boolean(),
});
export type ArchiveListResponse = z.infer<typeof ArchiveListResponseSchema>;

export const ArchiveExtractRequestSchema = z.object({
  path: z.string().min(1),
  /** Destination path, relative to the project workspace. */
  outputPath: z.string().min(1),
});
export type ArchiveExtractRequest = z.infer<typeof ArchiveExtractRequestSchema>;

export const ArchiveExtractResponseSchema = z.object({
  format: z.enum(['zip', 'tar', 'tar.gz']),
  extractedCount: z.number().int().nonnegative(),
  destination: z.string(),
  /**
   * Entries left in the archive because they land in a `.git` folder, which
   * is git's own configuration and can name commands for git to run.
   */
  skippedGitEntries: z.number().int().nonnegative().optional(),
});
export type ArchiveExtractResponse = z.infer<typeof ArchiveExtractResponseSchema>;

/**
 * `run_git` supports a narrow, inspection-oriented subcommand allowlist.
 * Broad write operations (add, commit, push, reset, rebase) are excluded,
 * but arguments to `branch` can still mutate local refs, so callers must
 * treat the tool as potentially mutating. Arguments are always passed as a
 * structured argv array; shell metacharacters are never evaluated.
 */
export const RunGitRequestSchema = z.object({
  subcommand: z.enum(['status', 'log', 'diff', 'show', 'blame', 'branch', 'rev-parse', 'ls-files']),
  args: z.array(z.string()).max(32).optional(),
  timeoutMs: z.number().int().positive().max(120_000).optional(),
});
export type RunGitRequest = z.infer<typeof RunGitRequestSchema>;

export const RunGitResponseSchema = z.object({
  code: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  stdoutTruncated: z.boolean(),
  timedOut: z.boolean(),
});
export type RunGitResponse = z.infer<typeof RunGitResponseSchema>;

// ── GitHub OAuth device flow ───────────────────────────────────────────

/**
 * Result of starting a device-flow login. The UI shows `userCode` to
 * the user, opens `verificationUri` in their browser, and polls with
 * `deviceCode` every `interval` seconds until either `expiresIn`
 * elapses or the user completes the auth in their browser.
 */
export const GitHubLoginStartResponseSchema = z.object({
  deviceCode: z.string(),
  userCode: z.string(),
  verificationUri: z.string(),
  /** Seconds between polls; honor `slow_down` by adding 5s on the fly. */
  interval: z.number().int().positive(),
  /** Total seconds the user has to complete the flow. */
  expiresIn: z.number().int().positive(),
});
export type GitHubLoginStartResponse = z.infer<typeof GitHubLoginStartResponseSchema>;

export const GitHubIdentitySchema = z.object({
  login: z.string(),
  name: z.string().optional(),
  avatarUrl: z.string().optional(),
});
export type GitHubIdentity = z.infer<typeof GitHubIdentitySchema>;

export const GitHubLoginPollRequestSchema = z.object({
  deviceCode: z.string(),
});
export type GitHubLoginPollRequest = z.infer<typeof GitHubLoginPollRequestSchema>;

/**
 * Outcome of a single poll. `pending` and `slow_down` mean keep polling;
 * `expired` and `denied` are terminal failures; `success` returns the
 * fetched identity (and the token has been persisted to the SecretStore
 * by the time this returns).
 */
export const GitHubLoginPollResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('slow_down') }),
  z.object({ status: z.literal('expired') }),
  z.object({ status: z.literal('denied'), error: z.string().optional() }),
  z.object({
    status: z.literal('success'),
    identity: GitHubIdentitySchema,
    scopes: z.array(z.string()).optional(),
  }),
  z.object({
    status: z.literal('not_configured'),
    error: z.string(),
  }),
]);
export type GitHubLoginPollResponse = z.infer<typeof GitHubLoginPollResponseSchema>;

export const GitHubIdentityResponseSchema = z.union([
  GitHubIdentitySchema.extend({ signedIn: z.literal(true) }),
  z.object({ signedIn: z.literal(false) }),
]);
export type GitHubIdentityResponse = z.infer<typeof GitHubIdentityResponseSchema>;

// ── GitHub repo listing (authenticated user's accessible repos) ──────

/**
 * Lightweight summary used by the New Project dialog's repo-picker
 * dropdown. Includes the bits we need to render a suggestion list:
 * full name (owner/repo), HTTPS clone URL, optional description, and
 * a privacy flag so the UI can render a small lock for private repos.
 */
export const GitHubRepoSummarySchema = z.object({
  fullName: z.string(),
  url: z.string(),
  description: z.string().optional(),
  private: z.boolean().optional(),
  pushedAt: z.string().optional(),
});
export type GitHubRepoSummary = z.infer<typeof GitHubRepoSummarySchema>;

export const GitHubReposResponseSchema = z.object({
  repos: z.array(GitHubRepoSummarySchema),
});
export type GitHubReposResponse = z.infer<typeof GitHubReposResponseSchema>;

// ── GitHub repo preview (URL → metadata + README) ──────────────────────

export const GitHubRepoPreviewRequestSchema = z.object({
  url: z.string(),
});
export type GitHubRepoPreviewRequest = z.infer<typeof GitHubRepoPreviewRequestSchema>;

export const GitHubRepoPreviewResponseSchema = z.object({
  owner: z.string(),
  repo: z.string(),
  canonicalUrl: z.string(),
  defaultBranch: z.string().optional(),
  description: z.string().optional(),
  topics: z.array(z.string()).optional(),
  language: z.string().optional(),
  /** README contents, truncated to keep the one-shot prompt manageable. */
  readme: z.string(),
  readmeTruncated: z.boolean(),
});
export type GitHubRepoPreviewResponse = z.infer<typeof GitHubRepoPreviewResponseSchema>;

// ── Project about/mission preview (LLM draft from repo) ────────────────

export const ProjectAboutPreviewRequestSchema = z.object({
  name: z.string().min(1),
  repoUrl: z.string(),
  description: z.string().optional(),
  topics: z.array(z.string()).optional(),
  /** Already truncated. The generator does not re-truncate. */
  readme: z.string(),
});
export type ProjectAboutPreviewRequest = z.infer<typeof ProjectAboutPreviewRequestSchema>;

export const ProjectAboutPreviewResponseSchema = z.object({
  about: z.string(),
  missionObjectives: z.string(),
});
export type ProjectAboutPreviewResponse = z.infer<typeof ProjectAboutPreviewResponseSchema>;

/**
 * Peek at a local folder before it becomes a project, for the New Project
 * dialog's "from folder" flow. The service reads the folder's basename (the
 * suggested project name) and, when present, an agent doc at the root
 * (AGENTS.md / CLAUDE.md / agent.md) to pre-fill About.
 */
export const ProjectFolderPreviewRequestSchema = z.object({
  path: z.string().min(1),
});
export type ProjectFolderPreviewRequest = z.infer<typeof ProjectFolderPreviewRequestSchema>;

export const ProjectFolderPreviewResponseSchema = z.object({
  /** The folder's basename — suggested as the project name. */
  name: z.string(),
  /** Contents of the folder's agent doc (capped), when one was found. */
  about: z.string().optional(),
  /** The filename About was read from (e.g. "AGENTS.md"), when found. */
  source: z.string().optional(),
});
export type ProjectFolderPreviewResponse = z.infer<typeof ProjectFolderPreviewResponseSchema>;

// ── Workspace index (commands + files + token index) ─────────────────

/**
 * One runnable command discovered in a workspace. Sources we scan:
 *   - `npm-script`:        entries in package.json `scripts` block
 *   - `workspace-script`:  files in the project's `scripts/` folder
 *   - `vscode-launch`:     configurations in `.vscode/launch.json`
 *   - `bin`:               binaries in `node_modules/.bin/`
 *
 * `run` is the shell-paste form — what we copy to clipboard when the
 * user clicks the row in the Commands panel.
 */
export const DiscoveredCommandSchema = z.object({
  name: z.string(),
  kind: z.enum(['npm-script', 'workspace-script', 'vscode-launch', 'bin']),
  /** Relative path or origin file the command came from. */
  source: z.string(),
  /** Shell-paste form. e.g. `npm run test` or `./scripts/deploy.sh`. */
  run: z.string(),
  description: z.string().optional(),
});
export type DiscoveredCommand = z.infer<typeof DiscoveredCommandSchema>;

export const WorkspaceIndexMetaSchema = z.object({
  /** Bumped when the on-disk index shape changes — forces a re-scan. */
  version: z.number().int(),
  scannedAt: z.string(),
  /** Absolute path that was scanned (the resolved workspace dir). */
  root: z.string(),
  durationMs: z.number().int(),
  fileCount: z.number().int(),
  commandCount: z.number().int(),
  /** Number of commands for which the indexer extracted a typed shape
   *  (oclif manifests today; future help-parsed + AI-inferred sources
   *  later). Optional so legacy index files parse. */
  shapeCount: z.number().int().optional(),
});
export type WorkspaceIndexMeta = z.infer<typeof WorkspaceIndexMetaSchema>;

/** One CLI flag/option as captured by the shape extractor. */
export const FlagSpecSchema = z.object({
  name: z.string(),
  /** Short form, e.g. `'f'` for `-f`. */
  char: z.string().length(1).optional(),
  /** `'boolean'` for flags that take no value, `'option'` otherwise. */
  type: z.enum(['boolean', 'option']),
  description: z.string().optional(),
  required: z.boolean().optional(),
  /** Stringified default — oclif allows arbitrary types; we serialize. */
  default: z.string().optional(),
  /** Enum-style choices when the flag is constrained. */
  options: z.array(z.string()).optional(),
  multiple: z.boolean().optional(),
});
export type FlagSpec = z.infer<typeof FlagSpecSchema>;

/** One positional argument as captured by the shape extractor. */
export const ArgSpecSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  required: z.boolean().optional(),
  default: z.string().optional(),
  options: z.array(z.string()).optional(),
});
export type ArgSpec = z.infer<typeof ArgSpecSchema>;

/**
 * Structured shape for a runnable command — synopsis, flags, args,
 * direct-child subcommands. Keyed in `shapes.json` by the rendered
 * command name (e.g. `gh`, `gh pr`). Stored only when the indexer
 * extracted real data; rows without a shape entry render with the
 * stock single-line description.
 */
export const CommandShapeSchema = z.object({
  /** Where the shape came from. Future: `'help-parsed'`, `'ai-inferred'`. */
  source: z.literal('oclif'),
  /** Package name + version the shape was extracted from. */
  package: z.string(),
  packageVersion: z.string().optional(),
  /** Short one-line; oclif's `summary` when present, else first line of `description`. */
  summary: z.string().optional(),
  description: z.string().optional(),
  /** Direct children only — nested subcommands stay in the manifest, not promoted. */
  subcommands: z
    .array(
      z.object({
        name: z.string(),
        fullName: z.string(),
        summary: z.string().optional(),
      }),
    )
    .optional(),
  flags: z.array(FlagSpecSchema).optional(),
  args: z.array(ArgSpecSchema).optional(),
  /** Usage line as the manifest carries it (often a one-liner). */
  usage: z.string().optional(),
  /** Manifest examples, capped at 5 to keep payloads tight. */
  examples: z.array(z.string()).optional(),
});
export type CommandShape = z.infer<typeof CommandShapeSchema>;

export const WorkspaceCommandShapesSchema = z.object({
  shapes: z.record(z.string(), CommandShapeSchema),
});
export type WorkspaceCommandShapes = z.infer<typeof WorkspaceCommandShapesSchema>;

export const WorkspaceIndexStatusSchema = z.object({
  /**
   *   - `fresh`    — index exists and is younger than the staleness threshold
   *   - `stale`    — index exists but older than threshold; re-scan pending
   *   - `indexing` — a scan is in flight right now
   *   - `never`    — no index on disk yet
   *   - `disabled` — this project explicitly opted out of workspace indexing
   */
  state: z.enum(['fresh', 'stale', 'indexing', 'never', 'disabled']),
  /**
   * Semantic-search health, attached in EVERY state (unlike `enrichment`,
   * which needs a fresh index) — a dead embedder must be distinguishable
   * from an index that simply hasn't finished building.
   */
  embeddings: EmbeddingsHealthSchema.optional(),
  meta: WorkspaceIndexMetaSchema.optional(),
  /**
   * True when the structural index is fresh but the background AI scan
   * (content enrichment — per-file summaries + embeddings) still has files
   * left to process. Drives the "index up to date, AI scan pending" (amber)
   * pill state. Only meaningful when `state === 'fresh'`; omitted otherwise.
   */
  aiScanPending: z.boolean().optional(),
  /**
   * Present while an AI indexing drive is running for this project — `full`
   * occupies the local engine, `background` stays ambient behind live chat.
   * Server truth for "scan running" affordances: a drive may have been
   * started by another window, the night-shift catch-up, or the API.
   */
  aiDrive: z.enum(['background', 'full']).optional(),
  /**
   * Enrichment coverage. `summarized` counts real summaries (summaries
   * table), not the enrichment gate — the gate also carries failed-attempt
   * rows awaiting a capped retry. Present when a content index exists on
   * disk.
   */
  enrichment: z
    .object({
      eligible: z.number().int().nonnegative(),
      summarized: z.number().int().nonnegative(),
      embedded: z.number().int().nonnegative(),
      /**
       * Files reachable by semantic search through EITHER the full
       * enrichment pass or the always-on embed-only tier. The honest
       * numerator for "N of M files searchable" — `embedded` alone counts
       * only the roster-gated pass and under-reports unstaffed projects.
       */
      searchReady: z.number().int().nonnegative().optional(),
      pending: z.number().int().nonnegative(),
      /**
       * Files whose summarize failed MAX_ENRICH_ATTEMPTS times for the
       * current content hash — off the work list until the file changes.
       * Surfaced so `summarized` stalling short of `eligible` reads as
       * "skipped after repeated failures", not a scan that never finishes.
       */
      skipped: z.number().int().nonnegative().optional(),
      /**
       * The skipped files themselves (capped), so the status popover can name
       * what was dropped and why instead of showing a bare count the user
       * cannot act on. `reason` is the last recorded failure; absent for files
       * capped out before the reason was recorded.
       */
      skippedFiles: z
        .array(
          z.object({
            path: z.string(),
            attempts: z.number().int().nonnegative(),
            reason: z.string().optional(),
          }),
        )
        .optional(),
      /**
       * Images/audio still awaiting an AI shadow description. The drive works
       * this tier BEFORE summaries, so a fresh full scan can be busy here
       * while `summarized` sits still — surface it, or the scan looks stuck.
       */
      shadowsPending: z.number().int().nonnegative().optional(),
      /**
       * Files awaiting the always-on embed-only tier (vectors without any
       * LLM). Zero means semantic search is ready even with no Boekwachter
       * on the roster; the summarize/review counters above track the
       * roster-gated tiers separately.
       */
      embedOnlyPending: z.number().int().nonnegative().optional(),
      /** The embedding model that built these vectors (index `meta` stamp). */
      embedModel: z.string().optional(),
      /**
       * False when the sqlite-vec extension failed to load for this index —
       * vectors can't be stored and hybrid search silently runs keyword-only.
       * Distinct from the process-wide `embeddings` health below.
       */
      vectorsAvailable: z.boolean().optional(),
      /**
       * Review-pass coverage. Deliberately NOT folded into `aiScanPending`:
       * the amber pill means "search not ready", and reviews lag summaries by
       * design. `reviewed` counts any successful review on the current file
       * hash; `stale` are reviews whose rubric has since changed (still
       * served, lazily refreshed); `pending` excludes attempt-capped files.
       */
      reviews: z
        .object({
          eligible: z.number().int().nonnegative(),
          reviewed: z.number().int().nonnegative(),
          stale: z.number().int().nonnegative(),
          pending: z.number().int().nonnegative(),
        })
        .optional(),
    })
    .optional(),
});
export type WorkspaceIndexStatus = z.infer<typeof WorkspaceIndexStatusSchema>;

/**
 * One workspace file as recorded by the static index scan (`files.json`).
 * Mirrors the service-internal `WorkspaceFile` shape — core deliberately
 * re-declares the three fields rather than importing service types.
 */
export const WorkspaceIndexFileSchema = z.object({
  path: z.string(),
  size: z.number(),
  mtimeMs: z.number(),
});
export type WorkspaceIndexFile = z.infer<typeof WorkspaceIndexFileSchema>;

/**
 * Response for `GET /api/projects/:id/index/files?detail=1` — the complete
 * flat file list from the static index (up to the indexer's file cap), used
 * by the UI's flat "by last modified" workspace view. Empty when the project
 * has never been indexed or indexing is disabled; callers read
 * `/index/status` to tell those states apart.
 */
export const WorkspaceIndexFilesDetailResponseSchema = z.object({
  files: z.array(WorkspaceIndexFileSchema),
  total: z.number().int().nonnegative(),
});
export type WorkspaceIndexFilesDetailResponse = z.infer<
  typeof WorkspaceIndexFilesDetailResponseSchema
>;

/**
 * On-demand enrichment drive ("study now"). Two shapes:
 *   - legacy (no `intensity`): one bounded synchronous pass per request — the
 *     caller loops until `drained`.
 *   - `intensity` set: starts a server-side drive job (static refresh first,
 *     then every AI tier to drain) and returns immediately with
 *     `started: true`; progress flows over `index_progress` events and
 *     `/index/status` polling.
 * Both ensure the static index is current before AI work and respect the
 * boekwachter task's pause.
 */
export const DriveIndexEnrichmentRequestSchema = z.object({
  maxFiles: z.number().int().positive().max(25).optional(),
  budgetMs: z.number().int().positive().max(60_000).optional(),
  /** Run the folder/architecture rollup pass once the file tier drains. */
  areas: z.boolean().optional(),
  /** Run the review pass (cliffs notes + issues + health) once drained. */
  reviews: z.boolean().optional(),
  /**
   * Start a drive JOB instead of one bounded pass. `background` = start now
   * but stay polite (ambient one-shots the local engine holds behind live
   * chat, small batches). `full` = occupy the engine (non-ambient, night-size
   * batches, run to drain).
   */
  intensity: z.enum(['background', 'full']).optional(),
});
export type DriveIndexEnrichmentRequest = z.infer<typeof DriveIndexEnrichmentRequestSchema>;

export const DriveIndexEnrichmentResponseSchema = z.object({
  paused: z.boolean(),
  files: z.number().int().nonnegative(),
  summarized: z.number().int().nonnegative(),
  embedded: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  areasUpdated: z.number().int().nonnegative(),
  architectureUpdated: z.boolean(),
  /** Files reviewed by this pass (0 when `reviews` wasn't requested). */
  reviewed: z.number().int().nonnegative().optional(),
  /** Files still awaiting review at the end of this pass. */
  reviewPending: z.number().int().nonnegative().optional(),
  /** True when the file tier had no work left at the end of this pass. */
  drained: z.boolean(),
  /** Job mode only: a drive was started (or was already running). */
  started: z.boolean().optional(),
  alreadyRunning: z.boolean().optional(),
  /**
   * `embed-only`: no Boekwachter on the crew, so only the always-on local
   * embed tiers ran (semantic search still gets refreshed) — the LLM tiers
   * need the roster opt-in. Callers surface `hint` and the add-Boekwachter
   * affordance instead of treating this as a failure.
   */
  mode: z.enum(['background', 'full', 'embed-only']).optional(),
  hint: z.string().optional(),
});
export type DriveIndexEnrichmentResponse = z.infer<typeof DriveIndexEnrichmentResponseSchema>;

/**
 * A compact view of one night-shift task for the Night Shift status menu —
 * enough to tell the user what the shift is (or will be) working on without
 * loading the full task.
 */
export const NightShiftTaskBriefSchema = z.object({
  ref: z.string(),
  title: z.string(),
  projectName: z.string(),
  /** Name of the task's current (active) step, when it has one. */
  stepName: z.string().optional(),
  /** True when this task's next handoff is held by the cloud quota reserve. */
  quotaHeld: z.boolean().optional(),
  /** With `quotaHeld`: it waits for the person to set a spending limit, not for a reset. */
  needsSpendingLimit: z.boolean().optional(),
  /** With `quotaHeld`: it waits for the person to let night work use their API keys. */
  needsKeyPermission: z.boolean().optional(),
  /** Latest existing report belonging to this task, including an archived nightly review. */
  latestReport: z.object({ projectId: z.string(), path: z.string() }).optional(),
});
export type NightShiftTaskBrief = z.infer<typeof NightShiftTaskBriefSchema>;

/** Live service-owned work performed during Night Shift, outside TaskRunner. */
export const NightShiftBackgroundWorkBriefSchema = z.object({
  id: z.string(),
  title: z.string(),
  detail: z.string(),
  projectName: z.string().optional(),
});
export type NightShiftBackgroundWorkBrief = z.infer<typeof NightShiftBackgroundWorkBriefSchema>;

/**
 * What the night shift is doing right now: service-owned background work,
 * tasks with a turn in flight (`active`), and tasks genuinely present in the
 * runner queue (`upcoming`). All three are empty when no shift is running.
 */
export const NightShiftTasksResponseSchema = z.object({
  background: z.array(NightShiftBackgroundWorkBriefSchema),
  active: z.array(NightShiftTaskBriefSchema),
  upcoming: z.array(NightShiftTaskBriefSchema),
});
export type NightShiftTasksResponse = z.infer<typeof NightShiftTasksResponseSchema>;

/** One task last night's shift completed. */
export const NightShiftCompletedTaskSchema = z.object({
  ref: z.string(),
  title: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  completedAt: z.string().optional(),
});
export type NightShiftCompletedTask = z.infer<typeof NightShiftCompletedTaskSchema>;

/** One report the shift produced, with its embedded-action tally. */
export const NightShiftReportSchema = z.object({
  projectId: z.string(),
  projectName: z.string(),
  /** Artifacts-relative path. */
  path: z.string(),
  /** First H1, else the filename. */
  title: z.string(),
  writtenAt: z.string().optional(),
  actionCounts: z.object({
    total: z.number(),
    suggested: z.number(),
    fired: z.number(),
    applied: z.number(),
    dismissed: z.number(),
  }),
});
export type NightShiftReport = z.infer<typeof NightShiftReportSchema>;

/**
 * The morning review: what the most recent night window accomplished —
 * completed tasks and the reports they left, with per-report action
 * tallies. Powers the moon menu's "Done last night", the Home "Last
 * night" tab, and the synthesized morning question.
 */
export const NightShiftReviewResponseSchema = z.object({
  windowKey: z.string(),
  windowStart: z.string(),
  windowEnd: z.string(),
  tasksCompleted: z.array(NightShiftCompletedTaskSchema),
  reports: z.array(NightShiftReportSchema),
  /**
   * Change proposals the night drafted that are still waiting on the user.
   * Kept separate from `reports`: a report is something to read, a proposal
   * is something to decide about, and collapsing the two would bury the only
   * item in the review that needs an answer.
   */
  diffpacks: z.array(DiffpackSummarySchema),
});
export type NightShiftReviewResponse = z.infer<typeof NightShiftReviewResponseSchema>;

/** One provider-level reason night work is being held by the quota reserve. */
export const NightShiftQuotaHoldReasonSchema = z.object({
  provider: ProviderNameSchema,
  /** Provider bucket id that tripped the reserve (e.g. "premium_interactions"). */
  bucket: z.string(),
  /** Derived remaining, 0-100. */
  remainingPercent: z.number(),
  /** Effective floor that triggered the hold, 0-100. */
  floorPercent: z.number(),
  /**
   * `no-limit`: the key may spend without end, so the night waits for a limit.
   * `needs-permission`: Gezel cannot tell what an OpenAI or Anthropic API key
   * may spend, so the night waits for the person's OK.
   */
  rule: z.enum(['overall', 'per-day', 'no-limit', 'needs-permission']),
  resetDate: z.string().optional(),
});
export type NightShiftQuotaHoldReason = z.infer<typeof NightShiftQuotaHoldReasonSchema>;

/**
 * The scheduled window a status surface names: the one open right now, or
 * the next one due. `open` is what tells "started 22:00, ends 06:00" apart
 * from "next window 22:00 → 06:00".
 */
export const NightShiftWindowBoundsSchema = z.object({
  start: z.string(),
  end: z.string(),
  open: z.boolean(),
});
export type NightShiftWindowBounds = z.infer<typeof NightShiftWindowBoundsSchema>;

export const NightShiftStatusResponseSchema = z.object({
  active: z.boolean(),
  source: z.enum(['scheduled', 'manual']).nullable(),
  /** True while the shift has work but is standing down because the computer is on battery. */
  heldOnBattery: z.boolean().optional(),
  /** Present while >=1 pending night task is held by the quota reserve. */
  quotaHold: z
    .object({
      heldTaskCount: z.number(),
      reasons: z.array(NightShiftQuotaHoldReasonSchema),
    })
    .optional(),
  /**
   * The scheduled window this status is about — open now, else next due.
   * Null while the feature is switched off entirely (nothing is scheduled).
   */
  window: NightShiftWindowBoundsSchema.nullable().optional(),
  /**
   * When the running shift actually began — a manual shift starts on the
   * user's click, a scheduled one on the tick that turned it on (which can
   * be later than the window opening: the machine may have been asleep, or
   * the work may have arrived mid-window). Null when nothing is running.
   */
  startedAt: z.string().nullable().optional(),
});
export type NightShiftStatusResponse = z.infer<typeof NightShiftStatusResponseSchema>;

/**
 * What the shift has actually got done, counted over one period. Derived
 * from durable traces on every read — the audit log for the event-shaped
 * work, the per-project content index for the indexing tiers — so a daemon
 * restart mid-shift doesn't reset the count.
 *
 * Every counter is "since `since`", and every one of them can legitimately
 * be zero; surfaces render the non-zero ones rather than a wall of zeroes.
 */
export const NightShiftTallyResponseSchema = z.object({
  /** Start of the counted period: the running shift's start, else the window's. */
  since: z.string(),
  /** End of the period — now while a shift runs, else the window's close. */
  until: z.string(),
  /** True while this is the running shift, i.e. the counts are still climbing. */
  live: z.boolean(),
  tasksCompleted: z.number(),
  stepsCompleted: z.number(),
  /** Workspace files summarized + embedded by the indexing tiers. */
  filesIndexed: z.number(),
  /** Workspace files the boekwachter reviewed against the rubrics. */
  filesReviewed: z.number(),
  /** Images described / audio transcribed into shadow markdown. */
  mediaDescribed: z.number(),
  /** Workspace files written by gezels (MCP `write_file` and friends). */
  filesWritten: z.number(),
  /**
   * Shared-library documents created. Overwrites of an existing document
   * go to the library's own audit trail rather than the history log, so
   * this counts new documents only.
   */
  documentsCreated: z.number(),
  imagesRendered: z.number(),
  /** Questions raised for the user to answer in the morning. */
  questionsRaised: z.number(),
  toolCalls: z.number(),
});
export type NightShiftTallyResponse = z.infer<typeof NightShiftTallyResponseSchema>;

export const WorkspaceCommandIndexSchema = z.object({
  meta: WorkspaceIndexMetaSchema,
  commands: z.array(DiscoveredCommandSchema),
  /**
   * Typed shape per command, keyed by the rendered command name.
   * Absent on projects with no shape-bearing commands (most non-Node
   * projects). Older clients ignore unknown fields, so adding this is
   * backward compatible.
   */
  shapes: z.record(z.string(), CommandShapeSchema).optional(),
});
export type WorkspaceCommandIndex = z.infer<typeof WorkspaceCommandIndexSchema>;

/**
 * One skill discovered in a project workspace — a gstack-style SKILL.md
 * file under `.claude/skills/`, `.gstack/skills/`, or `agents/skills/`.
 * The scanner parses the YAML frontmatter and the body, surfacing the
 * skill as a per-project ephemeral craftbook the user can invoke from
 * the CommandsPanel. Bash code blocks in the body are flagged as
 * advisory; gezel doesn't execute them.
 */
export const DiscoveredSkillSchema = z.object({
  /** Skill name (from frontmatter `name` or the directory). */
  name: z.string(),
  /** Where the SKILL.md lives, relative to the workspace root. */
  source: z.string(),
  /** Which install convention matched. */
  origin: z.enum(['claude', 'gstack', 'agents', 'other']),
  /** Frontmatter description, if present. */
  description: z.string().optional(),
  /** User-speech triggers — phrases that route to this skill. */
  triggers: z.array(z.string()).optional(),
  /** Frontmatter version, if present. */
  version: z.string().optional(),
  /**
   * Markdown body with frontmatter stripped — and, for generated skills
   * (gstack's AUTO-GENERATED marker), the injected host preamble stripped
   * too, so the capped text is the authored procedure. Capped.
   */
  body: z.string(),
  /** True when the AUTO-GENERATED template marker was present. */
  generated: z.boolean().optional(),
  /** True when the body contains bash/shell code blocks we can't execute. */
  hasShellScripts: z.boolean(),
  /**
   * Companion files shipped next to the SKILL.md (one directory level of
   * sections/, references/, templates/, scripts/, bin/). Never copied —
   * converted books cite these paths.
   */
  files: z
    .array(
      z.object({
        relPath: z.string(),
        kind: z.enum(['section', 'reference', 'template', 'script', 'bin', 'other']),
        bytes: z.number().int().nonnegative(),
      }),
    )
    .optional(),
});
export type DiscoveredSkill = z.infer<typeof DiscoveredSkillSchema>;

export const WorkspaceSkillIndexSchema = z.object({
  skills: z.array(DiscoveredSkillSchema),
});
export type WorkspaceSkillIndex = z.infer<typeof WorkspaceSkillIndexSchema>;

/**
 * One workspace-root instruction file discovered by the indexer — the
 * conventions other AI harnesses drop in a repo: `AGENTS.md` (cross-harness
 * standard), `CLAUDE.md` (Claude Code), `.github/copilot-instructions.md`
 * (GitHub Copilot). The highest-precedence file present (AGENTS > CLAUDE >
 * copilot) becomes the project's `@project` gezel prompt. The `hash` lets
 * the sync engine skip re-derivation when nothing changed.
 */
export const DiscoveredInstructionSchema = z.object({
  /** Path relative to the workspace root, e.g. `AGENTS.md`. */
  source: z.string(),
  /** Which harness convention matched. */
  origin: z.enum(['agents', 'claude', 'copilot']),
  /** File contents, capped to keep the index small. */
  content: z.string(),
  /** sha256 of `content` — drives idempotent sync. */
  hash: z.string(),
  /** Last-modified time (ms) of the file, for cheap change detection. */
  mtimeMs: z.number(),
});
export type DiscoveredInstruction = z.infer<typeof DiscoveredInstructionSchema>;

export const WorkspaceInstructionIndexSchema = z.object({
  instructions: z.array(DiscoveredInstructionSchema),
});
export type WorkspaceInstructionIndex = z.infer<typeof WorkspaceInstructionIndexSchema>;

/**
 * Snapshot of everything the model would receive on the next turn for a
 * given session, plus the metadata that drove how the prompt was built.
 * Surfaced via `GET /api/sessions/:id/debug` and consumed by the UI's
 * debug-mode "copy debug bundle" button. Audience is engineers debugging
 * prompt issues; the shape is designed to be cheap to read after pasting
 * into another conversation.
 */
export const SessionDebugSnapshotSchema = z.object({
  sessionId: z.string(),
  providerName: z.string(),
  model: z.string().optional(),
  modelTier: z.enum(['tiny', 'small', 'medium', 'large', 'cloud']),
  parameterSize: z.string().optional(),
  /** True when the model id matches `MODEL_FAMILIES_LEAKING_REASONING`. */
  leaksUntaggedReasoning: z.boolean(),
  reasoningEffort: z.string().optional(),
  numCtx: z.number().optional(),
  /**
   * Native sessions: freshly computed prompt. External mirrors: the effective
   * system message captured from the caller's latest request.
   */
  systemPrompt: z.string(),
  /**
   * The volatile context layer — task/step/gate + other per-turn blocks
   * split out of the stable prompt prefix for cache reuse. For a
   * task-scoped session this is where `### Current task`, the step
   * procedure, and the phase-gate contract actually live; a bundle
   * without it shows a task session as if it had no task at all.
   */
  volatileContext: z.string().optional(),
  /**
   * True when this session's gezel has a non-empty `tools.md` that
   * fully replaced the auto-injected `## Tools available this turn`
   * block. Surfaced so the debug bundle can flag "this prompt's tool
   * listing is hand-authored — staleness is the gezel owner's
   * responsibility, not a runtime bug."
   */
  customToolsMd: z.boolean(),
  /**
   * Names of MCP tools currently registered on the session's bridge.
   * Disambiguates "salvage couldn't fire because no tools were known"
   * from "salvage didn't match" during prompt-debugging
   * investigations. Empty when no live session has been built (cold
   * snapshot pre-first-turn) or when the provider/session doesn't
   * expose a bridge (Copilot's SDK manages tools internally; cloud
   * providers without MCP). Populated for warm Ollama / llama-cpp /
   * MLX sessions whose MCP subprocess is up.
   */
  registeredTools: z.array(z.string()),
  /**
   * Where {@link registeredTools} came from, so an empty list can't be
   * misread as proof no tools were wired.
   *
   * `caller` — captured from an external app's `tools[]`. `live` — asked the
   * running session's bridge; an empty list here is
   * real evidence. `persisted` — no live session, so this is the
   * last-known project-type script tools off the record. `unavailable` —
   * no live session and nothing persisted, i.e. the bridge state is
   * simply unknown; the prompt's `## Tools available this turn` block is
   * the roster to read instead.
   *
   * Wild-caught: a bundle exported right after an aborted turn reported
   * "Registered tools: none" while the very same bundle's system prompt
   * listed ~80 wired tools, sending an investigation after a phantom
   * dropped bridge. Optional so older persisted snapshots still parse.
   */
  registeredToolsSource: z.enum(['live', 'persisted', 'unavailable', 'caller']).optional(),
  /**
   * Present for a conversation whose loop is owned by another application.
   * This is captured request evidence, unlike the native prompt reconstruction
   * used for ordinary Gezel sessions.
   */
  externalConversation: z
    .object({
      appId: z.string(),
      appName: z.string(),
      externalConversationId: z.string(),
      workingDirectory: z.string().optional(),
      request: ExternalRequestDiagnosticsSchema.optional(),
    })
    .optional(),
  /** Live session state at export time; prevents an unfinished turn looking like an empty reply. */
  turnStatus: z.enum(['idle', 'in-progress', 'queued']),
  /**
   * Recent messages in source order, sliced to the requested window.
   * Includes role + content + (optional) tool_calls — same shape used in
   * the chat transcript on disk, minus any provider-specific state.
   *
   * The window includes prior context up to and including the inspected
   * message AND any trailing assistant turns that ran before the next
   * user message — so a bundle copied from the empty-bubble symptom
   * still captures the 10-call cascade that ran in the next assistant
   * turn before the next user reply. Without that, the bundle reader
   * sees the symptom but not the cause.
   */
  recentMessages: z.array(
    z.object({
      role: z.enum(['user', 'assistant', 'system', 'tool']),
      content: z.string(),
      /**
       * Captured chain-of-thought (gpt-oss `<|channel|>analysis…<|end|>`,
       * Gemma channel-tagged blocks, `<think>…</think>`). Promoted off
       * the visible reply at commit time. Including it in the bundle is
       * essential when the visible content is empty / aborted —
       * otherwise the reader can't see what the model was actually
       * doing before it went silent or got killed.
       */
      reasoning: z.string().optional(),
      /**
       * Persistent warnings on the turn — fabrication detection, repeat-
       * tracker / failure-tracker abort messages ("`list_tasks` failed
       * 5 times in a row…"), context-loop halt notices. The screenshot's
       * red-banner copy lives here.
       */
      warnings: z.array(z.string()).optional(),
      /**
       * `'compaction-summary'` / `'context-loop-halt'` / `'turn-aborted'`
       * / `'growth-announcement'` / `'keurmeester-notice'` — marks the
       * turn as system-synthesized rather than a real model reply.
       * Useful so the bundle reader doesn't try to debug "why did the
       * model emit this" when the runtime emitted it. `'turn-aborted'`
       * is the catch-handler variant for when a provider threw mid-turn
       * (repeat-tracker, failure-tracker, etc). Keep in sync with
       * `ChatMessage.synthetic` in gezel.ts.
       */
      synthetic: z
        .enum([
          'compaction-summary',
          'context-loop-halt',
          'turn-aborted',
          'growth-announcement',
          'keurmeester-notice',
          'craftbook-launch',
          'task-wrapup',
          'crew-introduction',
        ])
        .optional(),
      /**
       * Tool-call bodies the salvage layer couldn't parse — surfaced
       * here so a "model attempted N tool calls but couldn't form them"
       * warning has the actual shapes the model emitted alongside it.
       * The bundle reader can then see whether the failure was
       * `<|tool_call|>start_project{...}<tool_call|>` (one missing
       * pipe — would be a salvage-pipeline bug to fix), prose code
       * `start_project({...})` (model treating the call as decoration
       * — system-prompt bug), or something else entirely.
       */
      attemptedToolCalls: z
        .array(
          z.object({
            body: z.string(),
            reason: z.string().optional(),
          }),
        )
        .optional(),
      toolCalls: z
        .array(
          z.object({
            name: z.string(),
            argsSummary: z.string().optional(),
            success: z.boolean(),
            /**
             * Error message returned by the tool. Critical diagnostic
             * data — without it, "list_tasks failed 5 times" looks like
             * a mystery instead of "the model kept passing a project
             * name that doesn't resolve." Cap at a few hundred chars in
             * the formatter so a long stack doesn't drown the bundle.
             */
            errorMessage: z.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
  /**
   * On-disk pointers for deeper investigation past what fits in the
   * bundle: the full session transcript JSON, the logs directory, and —
   * for local engine providers — the engine log filename glob. The
   * bundle renders these as a "Where to dig deeper" section with grep
   * hints. Absent for cold snapshots / providers without a home dir.
   */
  diagnostics: z
    .object({
      /** Full turn-by-turn session record (every message, tool call, reasoning). */
      sessionRecordPath: z.string(),
      /** Directory holding the daemon + engine logs (`<home>/logs`). */
      logsDir: z.string(),
      /** Engine-log filename glob for local providers, e.g. `mlx-server-*.log`. */
      engineLogGlob: z.string().optional(),
    })
    .optional(),
  generatedAt: z.string(),
});
export type SessionDebugSnapshot = z.infer<typeof SessionDebugSnapshotSchema>;

export type ListGezelsResponse = z.infer<typeof ListGezelsResponseSchema>;
export type CreateGezelRequest = z.infer<typeof CreateGezelRequestSchema>;
export type GezelResponse = z.infer<typeof GezelResponseSchema>;
export type UpdateGezelMarkdownRequest = z.infer<typeof UpdateGezelMarkdownRequestSchema>;
export type UpdateGezelAboutRequest = z.infer<typeof UpdateGezelAboutRequestSchema>;
export type ListProjectsResponse = z.infer<typeof ListProjectsResponseSchema>;
export type CreateProjectRequest = z.infer<typeof CreateProjectRequestSchema>;
export type ProjectResponse = z.infer<typeof ProjectResponseSchema>;
export type InstallPackageRequest = z.infer<typeof InstallPackageRequestSchema>;
export type InstallPackageResponse = z.infer<typeof InstallPackageResponseSchema>;

// ── Surgical edit tools (replace_in_file / apply_patch / insert_at_marker) ──
//
// Layer 4: complement `write_file` / `append_to_file` for files that have
// already been written once. Token cost per edit is proportional to the
// change, not the size of the file. Every endpoint returns a unified
// diff alongside `ok: true` so the UI can render an inline before/after
// view under the tool-call row.

/**
 * Maximum bytes of unified-diff text we attach to history / tool-call
 * records. Patches that produce a larger diff still apply cleanly —
 * we just truncate the stored representation. Tune if it shows up.
 */
export const TOOL_CALL_DIFF_MAX_BYTES = 100_000;

/**
 * Server-side copy of a file from the project's artifacts drawer to its
 * workspace, preserving exact bytes. Models reach for this instead of
 * `read_artifact` + `write_file` when they need to relocate a binary
 * (image, PDF, audio, …) — the read+write round-trip goes through a
 * JSON string and corrupts non-UTF-8 content. The petshop
 * eval failure (4-byte `logo.png`) is the canonical case this prevents.
 */
export const CopyArtifactToWorkspaceRequestSchema = z.object({
  /** Path in the artifacts drawer (e.g. `pet-shop-website/generated/image-X.png`). */
  source: z.string().min(1),
  /** Destination path in the workspace (e.g. `assets/logo.png`). */
  dest: z.string().min(1),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type CopyArtifactToWorkspaceRequest = z.infer<typeof CopyArtifactToWorkspaceRequestSchema>;

export const CopyArtifactToWorkspaceResponseSchema = z.object({
  ok: z.literal(true),
  source: z.string(),
  dest: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type CopyArtifactToWorkspaceResponse = z.infer<typeof CopyArtifactToWorkspaceResponseSchema>;

/**
 * Shallow-clone a remote git repo into the project workspace. Exposes the
 * existing `runGit` plumbing as a tool surface — the gezel can call this
 * to materialize source for a code-review or analysis task without us
 * having to expose raw `git clone` execution. The destination path is
 * resolved INSIDE the project workspace (safeJoin-gated), so a malicious
 * `dest` like `../../etc` can't escape.
 *
 * URL must be HTTP/HTTPS only (no `git@github.com:` SSH form) so the
 * service doesn't depend on the host's SSH agent setup. `--depth 1` is
 * implied by the route; the model doesn't see commit history.
 */
export const FetchRepoRequestSchema = z.object({
  /** Public HTTP(S) git URL, e.g. `https://github.com/bendyline/squisq`. */
  url: z.string().url(),
  /** Destination directory inside the workspace. Empty / omitted → clone at workspace root. */
  dest: z.string().optional(),
  /**
   * Optional branch / tag / commit ref to check out. Forwarded as
   * `git clone --branch <branch>`. When unset, the remote's default
   * branch is used (typically `main`). Use this to fetch a PR head, a
   * release tag, or a specific commit SHA for review work.
   */
  branch: z.string().min(1).optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type FetchRepoRequest = z.infer<typeof FetchRepoRequestSchema>;

export const FetchRepoResponseSchema = z.object({
  ok: z.literal(true),
  /** Workspace-relative path the repo landed at. */
  path: z.string(),
  /** Files copied (excludes `.git/`). */
  files: z.number().int().nonnegative(),
  /** Total bytes across those files. */
  bytes: z.number().int().nonnegative(),
});
export type FetchRepoResponse = z.infer<typeof FetchRepoResponseSchema>;

/**
 * Fetch a SHA-vs-SHA (or ref-vs-ref) diff from a public git repo into
 * the project workspace. The route does a `--filter=blob:none` partial
 * clone (full commit/tree metadata, blobs on demand), fetches both
 * refs, writes the unified diff at `workspace/<diffPath>`, and checks
 * out `headRef` in the working tree so reviewers have the "after"
 * source for context.
 *
 * `baseRef` / `headRef` accept anything `git fetch` understands —
 * branch names, tag names, or commit SHAs. GitHub allows fetching SHAs
 * that are reachable from any published ref; unpublished SHAs will fail
 * with a clear error.
 */
export const FetchDiffRequestSchema = z.object({
  url: z.string().url(),
  baseRef: z.string().min(1),
  headRef: z.string().min(1),
  /** Destination directory for the checked-out head source. Empty / omitted → workspace root. */
  dest: z.string().optional(),
  /** Workspace path for the unified diff file. Default `diff.patch`. */
  diffPath: z.string().min(1).optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type FetchDiffRequest = z.infer<typeof FetchDiffRequestSchema>;

export const FetchDiffResponseSchema = z.object({
  ok: z.literal(true),
  /** Workspace-relative path the head-revision source landed at. */
  path: z.string(),
  /** Workspace-relative path of the unified diff file. */
  diffPath: z.string(),
  /** Resolved commit SHAs for both refs (after fetch). */
  baseSha: z.string(),
  headSha: z.string(),
  /** Files counted in the checked-out head tree. */
  files: z.number().int().nonnegative(),
  /** Total bytes across those files. */
  bytes: z.number().int().nonnegative(),
  /** Bytes of the unified diff. */
  diffBytes: z.number().int().nonnegative(),
  /** Number of files changed in the diff (from `git diff --name-only`). */
  filesChanged: z.number().int().nonnegative(),
});
export type FetchDiffResponse = z.infer<typeof FetchDiffResponseSchema>;

export const ReplaceInProjectWorkspaceFileRequestSchema = z.object({
  path: z.string().min(1),
  find: z.string().min(1),
  replace: z.string(),
  /**
   * "exactlyOne" (default) — refuse if find matches zero or more than
   * one place. Pass a 1-based index to target a specific match, or
   * `"all"` to apply blanket renames.
   */
  occurrence: z.union([z.number().int().positive(), z.literal('all')]).optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type ReplaceInProjectWorkspaceFileRequest = z.infer<
  typeof ReplaceInProjectWorkspaceFileRequestSchema
>;

export const ApplyPatchToProjectWorkspaceFileRequestSchema = z.object({
  path: z.string().min(1),
  /**
   * Unified-diff body (git-style hunks with `@@ -L,N +L,N @@` headers
   * and `-`/`+`/` ` line prefixes). One file per call — multi-file
   * patches reject with a guidance error so models learn to issue one
   * call per touched file.
   */
  diff: z.string().min(1),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type ApplyPatchToProjectWorkspaceFileRequest = z.infer<
  typeof ApplyPatchToProjectWorkspaceFileRequestSchema
>;

export const InsertAtMarkerInProjectWorkspaceFileRequestSchema = z.object({
  path: z.string().min(1),
  /** Literal substring that must appear exactly once in the file. */
  marker: z.string().min(1),
  content: z.string(),
  /** Where the new content lands relative to the marker. Defaults to `'after'`. */
  where: z.enum(['before', 'after']).optional(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type InsertAtMarkerInProjectWorkspaceFileRequest = z.infer<
  typeof InsertAtMarkerInProjectWorkspaceFileRequestSchema
>;

export const ReplaceLinesInProjectWorkspaceFileRequestSchema = z.object({
  path: z.string().min(1),
  /** 1-based first line to replace (inclusive). Use the `N→` gutter from `read_file`. */
  startLine: z.number().int().positive(),
  /** 1-based last line to replace (inclusive). Equal to `startLine` to replace one line. */
  endLine: z.number().int().positive(),
  /**
   * Replacement text for the line range. May be empty (deletes the
   * range) or multi-line. Do NOT include the `N→` line-number gutter.
   */
  content: z.string(),
  gezelId: z.string().optional(),
  sessionId: z.string().optional(),
});
export type ReplaceLinesInProjectWorkspaceFileRequest = z.infer<
  typeof ReplaceLinesInProjectWorkspaceFileRequestSchema
>;

/**
 * Common response envelope for all three surgical-edit endpoints. The
 * unified diff is the same string the UI renders inline; the line
 * counts are pre-computed server-side so the chat bubble can show
 * `+12 −5` without re-parsing the diff. Capped at TOOL_CALL_DIFF_MAX_BYTES.
 */
export const WorkspaceEditResponseSchema = z.object({
  ok: z.literal(true),
  path: z.string(),
  diff: z.string(),
  addedLines: z.number().int().nonnegative(),
  removedLines: z.number().int().nonnegative(),
  /** True when the diff was clipped to TOOL_CALL_DIFF_MAX_BYTES. */
  diffTruncated: z.boolean().optional(),
});
export type WorkspaceEditResponse = z.infer<typeof WorkspaceEditResponseSchema>;

// ── CLI/TUI direct MCP tool surface ──
// List + invoke a session's MCP tools outside the model loop. Backs the
// TUI "CLI mode": the same merged toolset the model would see, callable by
// name. Mounted at /api/sessions/:id/tools (see http/routes/mcp-tools.ts).

/** One MCP tool as exposed to the TUI tool picker (OpenAI function shape). */
export const McpToolInfoSchema = z.object({
  name: z.string(),
  description: z.string(),
  /** JSON Schema for the tool's arguments. */
  parameters: z.record(z.string(), z.unknown()),
});
export type McpToolInfo = z.infer<typeof McpToolInfoSchema>;

export const ListSessionToolsResponseSchema = z.object({
  tools: z.array(McpToolInfoSchema),
});
export type ListSessionToolsResponse = z.infer<typeof ListSessionToolsResponseSchema>;

export const InvokeSessionToolRequestSchema = z.object({
  /** Tool arguments; validated against the tool's own schema by the bridge. */
  args: z.record(z.string(), z.unknown()).optional(),
});
export type InvokeSessionToolRequest = z.infer<typeof InvokeSessionToolRequestSchema>;

export const InvokeSessionToolResponseSchema = z.object({
  /** The tool's text result (wrapper-processed, output-capped). */
  text: z.string(),
  /** Any images the tool returned, as base64 + mime type. */
  images: z.array(z.object({ base64: z.string(), mimeType: z.string() })),
});
export type InvokeSessionToolResponse = z.infer<typeof InvokeSessionToolResponseSchema>;

// ── Deprecated aliases — Git/GitHub naming realignment ──
// Local-git wire shapes were renamed Github* → Git* (host-agnostic), and
// GitHub-web-service shapes Github* → GitHub* (capital H). These aliases keep
// the published surface compiling; removal is a future breaking release.

/** @deprecated Use {@link GitStatusResponseSchema}. */
export const GithubStatusResponseSchema = GitStatusResponseSchema;
/** @deprecated Use {@link GitStatusResponse}. */
export type GithubStatusResponse = GitStatusResponse;
/** @deprecated Use {@link GitCloneResponseSchema}. */
export const GithubCloneResponseSchema = GitCloneResponseSchema;
/** @deprecated Use {@link GitCloneResponse}. */
export type GithubCloneResponse = GitCloneResponse;
/** @deprecated Use {@link GitBranchSwitchRequestSchema}. */
export const GithubBranchSwitchRequestSchema = GitBranchSwitchRequestSchema;
/** @deprecated Use {@link GitBranchSwitchRequest}. */
export type GithubBranchSwitchRequest = GitBranchSwitchRequest;
/** @deprecated Use {@link GitBranchesResponseSchema}. */
export const GithubBranchesResponseSchema = GitBranchesResponseSchema;
/** @deprecated Use {@link GitBranchesResponse}. */
export type GithubBranchesResponse = GitBranchesResponse;
/** @deprecated Use {@link GitFetchResponseSchema}. */
export const GithubFetchResponseSchema = GitFetchResponseSchema;
/** @deprecated Use {@link GitFetchResponse}. */
export type GithubFetchResponse = GitFetchResponse;
/** @deprecated Use {@link GitCommitRequestSchema}. */
export const GithubCommitRequestSchema = GitCommitRequestSchema;
/** @deprecated Use {@link GitCommitRequest}. */
export type GithubCommitRequest = GitCommitRequest;
/** @deprecated Use {@link GitCommitResponseSchema}. */
export const GithubCommitResponseSchema = GitCommitResponseSchema;
/** @deprecated Use {@link GitCommitResponse}. */
export type GithubCommitResponse = GitCommitResponse;
/** @deprecated Use {@link GitPushResponseSchema}. */
export const GithubPushResponseSchema = GitPushResponseSchema;
/** @deprecated Use {@link GitPushResponse}. */
export type GithubPushResponse = GitPushResponse;
/** @deprecated Use {@link GitChangeKindSchema}. */
export const GithubChangeKindSchema = GitChangeKindSchema;
/** @deprecated Use {@link GitChangeKind}. */
export type GithubChangeKind = GitChangeKind;
/** @deprecated Use {@link GitWorkingChangeSchema}. */
export const GithubWorkingChangeSchema = GitWorkingChangeSchema;
/** @deprecated Use {@link GitWorkingChange}. */
export type GithubWorkingChange = GitWorkingChange;
/** @deprecated Use {@link GitChangesResponseSchema}. */
export const GithubChangesResponseSchema = GitChangesResponseSchema;
/** @deprecated Use {@link GitChangesResponse}. */
export type GithubChangesResponse = GitChangesResponse;
/** @deprecated Use {@link GitFileDiffResponseSchema}. */
export const GithubFileDiffResponseSchema = GitFileDiffResponseSchema;
/** @deprecated Use {@link GitFileDiffResponse}. */
export type GithubFileDiffResponse = GitFileDiffResponse;
/** @deprecated Use {@link GitDiscardRequestSchema}. */
export const GithubDiscardRequestSchema = GitDiscardRequestSchema;
/** @deprecated Use {@link GitDiscardRequest}. */
export type GithubDiscardRequest = GitDiscardRequest;
/** @deprecated Use {@link GitDiscardResponseSchema}. */
export const GithubDiscardResponseSchema = GitDiscardResponseSchema;
/** @deprecated Use {@link GitDiscardResponse}. */
export type GithubDiscardResponse = GitDiscardResponse;
/** @deprecated Use {@link GitLogEntrySchema}. */
export const GithubLogEntrySchema = GitLogEntrySchema;
/** @deprecated Use {@link GitLogEntry}. */
export type GithubLogEntry = GitLogEntry;
/** @deprecated Use {@link GitLogResponseSchema}. */
export const GithubLogResponseSchema = GitLogResponseSchema;
/** @deprecated Use {@link GitLogResponse}. */
export type GithubLogResponse = GitLogResponse;
/** @deprecated Use {@link GitCommitDetailResponseSchema}. */
export const GithubCommitDetailResponseSchema = GitCommitDetailResponseSchema;
/** @deprecated Use {@link GitCommitDetailResponse}. */
export type GithubCommitDetailResponse = GitCommitDetailResponse;
/** @deprecated Use {@link GitSyncStateSchema}. */
export const GithubSyncStateSchema = GitSyncStateSchema;
/** @deprecated Use {@link GitSyncState}. */
export type GithubSyncState = GitSyncState;
/** @deprecated Use {@link GitSyncResponseSchema}. */
export const GithubSyncResponseSchema = GitSyncResponseSchema;
/** @deprecated Use {@link GitSyncResponse}. */
export type GithubSyncResponse = GitSyncResponse;
/** @deprecated Use {@link GitConflictKindSchema}. */
export const GithubConflictKindSchema = GitConflictKindSchema;
/** @deprecated Use {@link GitConflictKind}. */
export type GithubConflictKind = GitConflictKind;
/** @deprecated Use {@link GitConflictFileSchema}. */
export const GithubConflictFileSchema = GitConflictFileSchema;
/** @deprecated Use {@link GitConflictFile}. */
export type GithubConflictFile = GitConflictFile;
/** @deprecated Use {@link GitMergeStateResponseSchema}. */
export const GithubMergeStateResponseSchema = GitMergeStateResponseSchema;
/** @deprecated Use {@link GitMergeStateResponse}. */
export type GithubMergeStateResponse = GitMergeStateResponse;
/** @deprecated Use {@link GitConflictVersionsResponseSchema}. */
export const GithubConflictVersionsResponseSchema = GitConflictVersionsResponseSchema;
/** @deprecated Use {@link GitConflictVersionsResponse}. */
export type GithubConflictVersionsResponse = GitConflictVersionsResponse;
/** @deprecated Use {@link GitResolveConflictRequestSchema}. */
export const GithubResolveConflictRequestSchema = GitResolveConflictRequestSchema;
/** @deprecated Use {@link GitResolveConflictRequest}. */
export type GithubResolveConflictRequest = GitResolveConflictRequest;
/** @deprecated Use {@link GitResolveConflictResponseSchema}. */
export const GithubResolveConflictResponseSchema = GitResolveConflictResponseSchema;
/** @deprecated Use {@link GitResolveConflictResponse}. */
export type GithubResolveConflictResponse = GitResolveConflictResponse;
/** @deprecated Use {@link GitCompleteMergeRequestSchema}. */
export const GithubCompleteMergeRequestSchema = GitCompleteMergeRequestSchema;
/** @deprecated Use {@link GitCompleteMergeRequest}. */
export type GithubCompleteMergeRequest = GitCompleteMergeRequest;
/** @deprecated Use {@link GitCompleteMergeResponseSchema}. */
export const GithubCompleteMergeResponseSchema = GitCompleteMergeResponseSchema;
/** @deprecated Use {@link GitCompleteMergeResponse}. */
export type GithubCompleteMergeResponse = GitCompleteMergeResponse;
/** @deprecated Use {@link GitAbandonMergeResponseSchema}. */
export const GithubAbandonMergeResponseSchema = GitAbandonMergeResponseSchema;
/** @deprecated Use {@link GitAbandonMergeResponse}. */
export type GithubAbandonMergeResponse = GitAbandonMergeResponse;
/** @deprecated Use {@link GitSuggestMessageResponseSchema}. */
export const GithubSuggestMessageResponseSchema = GitSuggestMessageResponseSchema;
/** @deprecated Use {@link GitSuggestMessageResponse}. */
export type GithubSuggestMessageResponse = GitSuggestMessageResponse;
/** @deprecated Use {@link GitAiMergeRequestSchema}. */
export const GithubAiMergeRequestSchema = GitAiMergeRequestSchema;
/** @deprecated Use {@link GitAiMergeRequest}. */
export type GithubAiMergeRequest = GitAiMergeRequest;
/** @deprecated Use {@link GitAiMergeResponseSchema}. */
export const GithubAiMergeResponseSchema = GitAiMergeResponseSchema;
/** @deprecated Use {@link GitAiMergeResponse}. */
export type GithubAiMergeResponse = GitAiMergeResponse;
/** @deprecated Use {@link GitHubAuthMetaSchema}. */
export const GithubAuthMetaSchema = GitHubAuthMetaSchema;
/** @deprecated Use {@link GitHubAuthMeta}. */
export type GithubAuthMeta = GitHubAuthMeta;
/** @deprecated Use {@link GitHubPullSummarySchema}. */
export const GithubPullSummarySchema = GitHubPullSummarySchema;
/** @deprecated Use {@link GitHubPullSummary}. */
export type GithubPullSummary = GitHubPullSummary;
/** @deprecated Use {@link GitHubPullDetailSchema}. */
export const GithubPullDetailSchema = GitHubPullDetailSchema;
/** @deprecated Use {@link GitHubPullDetail}. */
export type GithubPullDetail = GitHubPullDetail;
/** @deprecated Use {@link GitHubPullFileSchema}. */
export const GithubPullFileSchema = GitHubPullFileSchema;
/** @deprecated Use {@link GitHubPullFile}. */
export type GithubPullFile = GitHubPullFile;
/** @deprecated Use {@link GitHubPullCommentSchema}. */
export const GithubPullCommentSchema = GitHubPullCommentSchema;
/** @deprecated Use {@link GitHubPullComment}. */
export type GithubPullComment = GitHubPullComment;
/** @deprecated Use {@link GitHubPullDiffResponseSchema}. */
export const GithubPullDiffResponseSchema = GitHubPullDiffResponseSchema;
/** @deprecated Use {@link GitHubPullDiffResponse}. */
export type GithubPullDiffResponse = GitHubPullDiffResponse;
/** @deprecated Use {@link GitHubCreateCommentRequestSchema}. */
export const GithubCreateCommentRequestSchema = GitHubCreateCommentRequestSchema;
/** @deprecated Use {@link GitHubCreateCommentRequest}. */
export type GithubCreateCommentRequest = GitHubCreateCommentRequest;
/** @deprecated Use {@link GitHubCreateCommentResponseSchema}. */
export const GithubCreateCommentResponseSchema = GitHubCreateCommentResponseSchema;
/** @deprecated Use {@link GitHubCreateCommentResponse}. */
export type GithubCreateCommentResponse = GitHubCreateCommentResponse;
/** @deprecated Use {@link GitHubCreatePullRequestSchema}. */
export const GithubCreatePullRequestSchema = GitHubCreatePullRequestSchema;
/** @deprecated Use {@link GitHubCreatePullRequest}. */
export type GithubCreatePullRequest = GitHubCreatePullRequest;
/** @deprecated Use {@link GitHubCreatePullResponseSchema}. */
export const GithubCreatePullResponseSchema = GitHubCreatePullResponseSchema;
/** @deprecated Use {@link GitHubCreatePullResponse}. */
export type GithubCreatePullResponse = GitHubCreatePullResponse;
/** @deprecated Use {@link GitHubWorkflowRunSchema}. */
export const GithubWorkflowRunSchema = GitHubWorkflowRunSchema;
/** @deprecated Use {@link GitHubWorkflowRun}. */
export type GithubWorkflowRun = GitHubWorkflowRun;
/** @deprecated Use {@link GitHubCheckStatusResponseSchema}. */
export const GithubCheckStatusResponseSchema = GitHubCheckStatusResponseSchema;
/** @deprecated Use {@link GitHubCheckStatusResponse}. */
export type GithubCheckStatusResponse = GitHubCheckStatusResponse;
/** @deprecated Use {@link GitHubLoginStartResponseSchema}. */
export const GithubLoginStartResponseSchema = GitHubLoginStartResponseSchema;
/** @deprecated Use {@link GitHubLoginStartResponse}. */
export type GithubLoginStartResponse = GitHubLoginStartResponse;
/** @deprecated Use {@link GitHubIdentitySchema}. */
export const GithubIdentitySchema = GitHubIdentitySchema;
/** @deprecated Use {@link GitHubIdentity}. */
export type GithubIdentity = GitHubIdentity;
/** @deprecated Use {@link GitHubLoginPollRequestSchema}. */
export const GithubLoginPollRequestSchema = GitHubLoginPollRequestSchema;
/** @deprecated Use {@link GitHubLoginPollRequest}. */
export type GithubLoginPollRequest = GitHubLoginPollRequest;
/** @deprecated Use {@link GitHubLoginPollResponseSchema}. */
export const GithubLoginPollResponseSchema = GitHubLoginPollResponseSchema;
/** @deprecated Use {@link GitHubLoginPollResponse}. */
export type GithubLoginPollResponse = GitHubLoginPollResponse;
/** @deprecated Use {@link GitHubIdentityResponseSchema}. */
export const GithubIdentityResponseSchema = GitHubIdentityResponseSchema;
/** @deprecated Use {@link GitHubIdentityResponse}. */
export type GithubIdentityResponse = GitHubIdentityResponse;
/** @deprecated Use {@link GitHubRepoSummarySchema}. */
export const GithubRepoSummarySchema = GitHubRepoSummarySchema;
/** @deprecated Use {@link GitHubRepoSummary}. */
export type GithubRepoSummary = GitHubRepoSummary;
/** @deprecated Use {@link GitHubReposResponseSchema}. */
export const GithubReposResponseSchema = GitHubReposResponseSchema;
/** @deprecated Use {@link GitHubReposResponse}. */
export type GithubReposResponse = GitHubReposResponse;
/** @deprecated Use {@link GitHubRepoPreviewRequestSchema}. */
export const GithubRepoPreviewRequestSchema = GitHubRepoPreviewRequestSchema;
/** @deprecated Use {@link GitHubRepoPreviewRequest}. */
export type GithubRepoPreviewRequest = GitHubRepoPreviewRequest;
/** @deprecated Use {@link GitHubRepoPreviewResponseSchema}. */
export const GithubRepoPreviewResponseSchema = GitHubRepoPreviewResponseSchema;
/** @deprecated Use {@link GitHubRepoPreviewResponse}. */
export type GithubRepoPreviewResponse = GitHubRepoPreviewResponse;
/** @deprecated Use {@link ListGitHubPullsResponseSchema}. */
export const ListGithubPullsResponseSchema = ListGitHubPullsResponseSchema;
/** @deprecated Use {@link ListGitHubPullsResponse}. */
export type ListGithubPullsResponse = ListGitHubPullsResponse;
/** @deprecated Use {@link ListGitHubPullFilesResponseSchema}. */
export const ListGithubPullFilesResponseSchema = ListGitHubPullFilesResponseSchema;
/** @deprecated Use {@link ListGitHubPullFilesResponse}. */
export type ListGithubPullFilesResponse = ListGitHubPullFilesResponse;
/** @deprecated Use {@link ListGitHubPullCommentsResponseSchema}. */
export const ListGithubPullCommentsResponseSchema = ListGitHubPullCommentsResponseSchema;
/** @deprecated Use {@link ListGitHubPullCommentsResponse}. */
export type ListGithubPullCommentsResponse = ListGitHubPullCommentsResponse;
/** @deprecated Use {@link ListGitHubWorkflowRunsResponseSchema}. */
export const ListGithubWorkflowRunsResponseSchema = ListGitHubWorkflowRunsResponseSchema;
/** @deprecated Use {@link ListGitHubWorkflowRunsResponse}. */
export type ListGithubWorkflowRunsResponse = ListGitHubWorkflowRunsResponse;
/** @deprecated Use {@link GitHubCredentialSource}. */
export type GithubCredentialSource = GitHubCredentialSource;

/**
 * Whether a session's model would start with the memory free now, and one
 * model already on this computer that would. The failed-turn card reads it
 * after a capacity denial: it offers Retry only when the answer is yes, and
 * otherwise one key to the alternative.
 */
export const SessionModelFitSchema = z.object({
  provider: ProviderNameSchema,
  model: z.string().optional(),
  /** Null when the provider is not on-device or the catalog does not know the model. */
  startsNow: z.boolean().nullable(),
  /** The session follows the install's default model, so changing that default changes it. */
  followsDefault: z.boolean(),
  /** The best installed model that would start now, when the current one would not. */
  alternative: z.object({ model: z.string(), name: z.string() }).optional(),
});
export type SessionModelFit = z.infer<typeof SessionModelFitSchema>;

/**
 * Whether each installed on-device model would start with the memory free
 * now, by the arithmetic the launch check uses. Settings reads it so its
 * labels agree with what a chat turn will meet.
 */
export const ModelsFitNowResponseSchema = z.object({
  provider: ProviderNameSchema,
  /** What a launch could hold right now; see `RecoDevice.launchCapBytes`. */
  launchCapBytes: z.number().nonnegative(),
  /** A discrete card's free memory now; see `RecoDevice.freeGpuBytes`. */
  freeGpuBytes: z.number().nonnegative().optional(),
  models: z.array(
    z.object({
      id: z.string(),
      startsNow: z.boolean(),
      /** Weights plus the context-floor KV cache, inside the compute headroom. */
      launchBytes: z.number().nonnegative(),
    }),
  ),
});
export type ModelsFitNowResponse = z.infer<typeof ModelsFitNowResponseSchema>;
