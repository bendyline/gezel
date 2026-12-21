import { basename, delimiter, dirname, join } from 'node:path';
import {
  DEFAULT_LOCAL_ENGINE_IDLE_TIMEOUT_MS,
  type GezelConfig,
  createLogger,
  estimateLlamaCppResidentBytes,
  llamaCppBackendExclusion,
  llamaCppBackendLabel,
  llamaCppDraftResidentBytes,
  llamaCppSpecNeedsDraftModel,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import type { LlamaBackend, StartupCrashVerdict } from '@bendyline/gezel/native';
import {
  LLAMA_QUARANTINE_STRIKES,
  clearLlamaStartupStrikes,
  recordLlamaStartupCrash,
  rocmLaunchEnv,
  unrunnableBuildExit,
} from '@bendyline/gezel/native';
import { gezelPaths } from '@bendyline/gezel/paths';
import { mmprojBudgetBytes, nativeVisionEnabledFor } from '../../chat/vision-capability.js';
import { effectiveEngineRelease, isEnginePinned } from '../../engines/native-manifest.js';
import { engineInstallPhase } from '../../engines/registry.js';
import { llamaDownloadVariant } from '../../engines/resolver.js';
import { availableCpuCount, containerCpuLimit } from '../../system/host-memory.js';
import {
  localDeviceSettingsLabel,
  noModelYetMessage,
  notReadyError,
} from '../active-install-message.js';
import {
  resolveCatalogLlamaCppEngineConfig,
  resolveCatalogReasoningBudget,
} from '../catalog-model-config.js';
import {
  CapacityDeniedError,
  NOT_ENOUGH_MEMORY_MESSAGE,
  availableSystemRamBytes,
  formatContextCapacityDenial,
  hostAutomaticContextCeilingTokens,
  minViableLocalContextTokens,
  planAdaptiveContextGrowth,
  pressureIdleGraceMs,
  resolveLlamaCppContextRequirement,
} from '../native/capacity-broker.js';
import { measureAvailableGpuBytes } from '../native/device-capacity.js';
import { engineApiKey, withEngineApiKey } from '../native/engine-api-key.js';
import { makeEngineKey } from '../native/engine-key.js';
import { pickFreePort } from '../native/port.js';
import { NativeEngineSupervisor } from '../native/supervisor.js';
import { patientFetch } from '../patient-fetch.js';
import { currentLlamaCppBackend, noteGpuStartup, noteHostOutOfMemory } from './backend-health.js';
import { adoptLlamaFallback } from './backend-quarantine.js';
import { lastArgValue, readLlamaCppBuildMetadata } from './build-metadata.js';
import {
  matchNvidiaRuntimeDevice,
  maxGpuVramBytes,
  pickBestGpuDevice,
  probeLlamaDevices,
  probeNvidiaRuntimeDevices,
} from './devices.js';
import { type PlannerOffloadDecision, buildLlamaCppEngineArgs } from './engine-flags.js';
import { readGgufSummaryAsync } from './gguf-metadata-async.js';
import {
  type GgufSummary,
  type LlamaCppLazyHost,
  effectiveLazyTensorBytes,
  ggufRequiresUnifiedKv,
  resolveLlamaCppLazyMode,
} from './gguf-metadata.js';
import { GpuStartupWatch } from './gpu-startup-watch.js';
import { imageMaxTokensArgs } from './image-max-tokens.js';
import {
  type LlamaCppKvCacheType,
  isGemmaModel,
  planLlamaCppKv,
  resolveLlamaCppKvCacheType,
} from './kv-cache-type.js';
import {
  type MoeOffloadDecision,
  degradeDenseFfnOffloadDecision,
  degradeMoeOffloadDecision,
  estimateExactPerSlotKvBytesF16,
  estimateKvReserveBytes,
  estimateWindowedKvLinearization,
  planDenseFfnOffload,
  planMoeOffload,
  planWeightLoadMode,
  shedSlotsForGpuResidency,
} from './offload-planner.js';
import { LlamaCppProvider } from './provider.js';
import { reasoningLaunchOverridesFromEnv } from './reasoning-launch.js';
import {
  brokenDrafters,
  drafterCostsContext,
  drafterCostsGpuResidency,
  llamaCppSidecarLoads,
  resolveSpecDraft,
} from './spec-draft.js';

const log = createLogger('chat');

/** What the engine-resolver hook reports for a turn that found no engine binary. */
export interface EngineStatus {
  detail: string;
  /** The download failed: a fault, not a wait. */
  failed?: boolean;
}

function activeLlamaInstall(models: import('./index.js').LlamaCppModelManager | undefined) {
  return models?.getActiveInstalls().find((i) => i.phase !== undefined) ?? null;
}

/**
 * Lazy on-device engine-resolver hook for {@link buildLlamaCppProvider}.
 * Kicks (or attaches to) a background download of llama-server for the
 * detected/overridden GPU backend and returns an actionable status to
 * surface this turn. Returns `undefined` when auto-download is disabled —
 * the caller then falls through to the plain "install the engine" error.
 */
export function ensureLlamaEngineStatus(
  registry: import('../../engines/registry.js').EngineBinaryRegistry,
  config: GezelConfig,
): EngineStatus | undefined {
  if (config.autoDownloadEngines === false) return undefined;
  // No release pinned (and no dev override) → auto-download can't succeed;
  // stay dormant so the caller shows the existing "install / external
  // engine" guidance instead of a download that immediately fails.
  if (!isEnginePinned()) return undefined;
  const override = config.llamaCppBackendOverride;
  const backend =
    override && override !== 'auto'
      ? override
      : llamaDownloadVariant(process.env.GEZEL_LLAMA_DETECTED_BACKEND || undefined);
  const { snapshot } = registry.ensure('llama-server', backend);
  if (snapshot.error) {
    return { detail: `On-device engine couldn't be downloaded: ${snapshot.error}`, failed: true };
  }
  const where = backend ? `, ${backend}` : '';
  return {
    detail: `On-device engine (llama-server${where}) ${engineInstallPhase(snapshot)}. It'll be ready shortly — try again in a moment.`,
  };
}

/**
 * Build the llama.cpp provider for either an externally managed server or a
 * supervised local engine. The supervised path resolves the installed model,
 * plans context/KV/offload against available capacity, and owns the engine's
 * lifecycle through {@link NativeEngineSupervisor}.
 */
export async function buildLlamaCppProvider(opts: {
  config: GezelConfig;
  affinity: boolean | undefined;
  home: string;
  llamaCppModels?: import('./index.js').LlamaCppModelManager;
  arbiter?: import('../gpu-arbiter.js').GpuArbiter;
  /**
   * Optional catalog service — used to read per-model launch-time
   * tuning that can't be expressed per-request, like
   * `tuning.reasoning.thinkingBudget` → `--reasoning-budget` CLI flag.
   * When absent (CLI/external boots), the server starts with its
   * defaults.
   */
  catalog?: CatalogService;
  /**
   * Pool-driven multi-engine routing. When set, the build resolves
   * `modelId` from the catalog (ignoring `config.defaultModel` /
   * `config.llamaCppModelPath` / `GEZEL_LLAMA_CPP_MODEL`), and uses
   * `replicaIdx` to isolate the slot-save-path so concurrent
   * replicas don't collide. Unset = today's singleton behavior.
   */
  modelOverride?: { modelId: string; replicaIdx: number };
  /**
   * Lazy engine-resolver hook. When the on-device binary is missing (and
   * no external URL is configured), this is consulted before erroring: it
   * may kick a background download and return an actionable status to
   * surface this turn. Absent → the plain "install the engine" error.
   */
  ensureEngine?: () => EngineStatus | undefined;
  /**
   * Capacity broker (pool path only). When present, the supervised slot
   * ceiling subtracts already-committed co-resident model reservations
   * from the budget so a second resident model doesn't over-slot into
   * memory the first one already holds. The pool reserves THIS model only
   * after this builder returns, so its committed total is purely the other
   * residents. Absent on the singleton path → the ceiling uses the full
   * auto-detected budget.
   */
  broker?: import('../native/capacity-broker.js').CapacityBroker;
}): Promise<LlamaCppProvider> {
  const { config, affinity, home } = opts;
  const externalBaseUrl = opts.modelOverride
    ? undefined
    : (process.env.GEZEL_LLAMA_SERVER_URL ?? config.llamaCppBaseUrl);
  const binary = process.env.GEZEL_LLAMA_SERVER_BIN;
  // Read together with the binary: after a quarantine the env points at the
  // fallback build, and a crash of THIS build must be charged to its own
  // backend, not to whatever the env names by then.
  const binaryBackend = process.env.GEZEL_LLAMA_SERVER_BACKEND as LlamaBackend | undefined;
  // What the latest startup crash did to this build's standing, for the error
  // the failed start raises. `onExit` runs before `ensureRunning` rejects.
  let lastStartupCrash: { incidentId: string; verdict: StartupCrashVerdict } | null = null;
  // Fresh for each launch: whether this start of a GPU build got its GPU.
  let gpuWatch: GpuStartupWatch | null = null;
  // Preservation is a two-sided contract: launch llama-server with the
  // explicit preserve/no-preserve flag AND replay captured
  // `reasoning_content` only in the preserve case. v0.4.0 changed the server
  // default to enabled, so omission would leave Gezel and the template on
  // opposite policies. The env lever remains highest-precedence for evals.
  const reasoningLaunchOverrides = reasoningLaunchOverridesFromEnv();
  const reasoningPreserve =
    process.env.GEZEL_LLAMA_REASONING_PRESERVE !== undefined
      ? reasoningLaunchOverrides.preserve
      : (config.llamaCppReasoningPreserve ?? false);

  const defaultModelId = opts.modelOverride?.modelId ?? config.defaultModel?.['llama-cpp'];
  // Slot count (`--parallel N`) is the single source of truth — drives the
  // queue `concurrency`, `--ctx-size × slots`, and the cache adapter's
  // `slotCount` (read back from `provider.queue.concurrency`). For a
  // SUPERVISED engine the final `slots` is auto-sized below — fast-memory
  // demand default, clamped by a per-model KV memory ceiling — once the
  // model + context window are known; an explicit
  // `providerConcurrency['llama-cpp']` overrides verbatim. The EXTERNAL-
  // baseUrl path keeps the conservative default 2 (we don't control that
  // server's `--parallel`).
  const configuredSlots = config.providerConcurrency?.['llama-cpp'];
  // `config.llamaCppNumCtx` is the user-facing setting; `GEZEL_LLAMA_NUM_CTX`
  // is the env override (eval runs, headless scripted experiments). Env
  // wins when set so an experiment can lift the cap without touching
  // config on disk. KV cache memory grows ~linearly with this — bumping
  // a 120B MoE from 64K → 128K adds ~5-10 GB resident, so the override
  // is most useful on the unified-memory boxes that also lift the
  // capacity broker.
  const envNumCtx = (() => {
    const env = process.env.GEZEL_LLAMA_NUM_CTX;
    if (env) {
      const n = Number.parseInt(env, 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return undefined;
  })();
  const numCtx = envNumCtx ?? config.llamaCppNumCtx;
  // Per-model context override (Settings → Local models → Context size…).
  // More specific than the machine-wide llamaCppNumCtx, still below the env
  // escape hatch. Consumed by the supervised context resolution below — an
  // external llama-server owns its own --ctx-size, so the external path
  // keeps reading `numCtx`.
  const perModelCtxOverride = defaultModelId
    ? config.modelContextOverrides?.[`llama-cpp:${defaultModelId}`]
    : undefined;
  const baseProviderOpts = {
    fetchImpl: patientFetch(),
    ...(defaultModelId ? { defaultModel: defaultModelId } : {}),
    // llama-server only sends its final `usage` chunk (and the `timings`
    // block that rides with it, carrying decode/prefill rate + cache_n) when
    // the request opts in. Without this the usage tracker stayed empty for
    // every llama-cpp turn, so the product could not show tokens or a decode
    // rate for its own default engine — throughput was reachable only by
    // scraping stdout from the eval harness.
    includeUsageInStream: true,
    replayReasoningContent: reasoningPreserve,
    // External-baseUrl default; the supervised path overrides this with the
    // auto-sized `slots` computed below (after the model resolves).
    concurrency: configuredSlots ?? 2,
    ...(affinity !== undefined ? { affinity } : {}),
    ...(numCtx ? { numCtx } : {}),
    // User-overridable idle-stream watchdogs. Default 5 min on each is
    // set inside the provider; we forward only when the config carries
    // an explicit override so the provider's defaults stay the source
    // of truth. Mirrors the same pattern Ollama uses.
    ...(config.llamaCppStreamingIdleSec
      ? { streamingIdleMs: config.llamaCppStreamingIdleSec * 1000 }
      : {}),
    // Pre-first-byte cap: `config.llamaCppPreFirstByteIdleSec` is the
    // user-facing knob; `GEZEL_LLAMA_PRE_FIRST_BYTE_TIMEOUT_MS` is the
    // env override (headless eval runs). Wild-caught (
    // nemotron-super-120b chat-stalled trials): cold-loading the 86 GB
    // GGUF + a 20K-token meester prompt prefill takes 6-10 minutes on
    // unified-memory hardware; the provider's 300s default trips and
    // aborts the meester's first turn before the model has emitted
    // anything, leaving the trial wedged with no completed turn.
    // Honor env first when set so eval runs can lift the ceiling
    // without touching `~/.gezel/config.json`.
    ...(() => {
      const envMs = process.env.GEZEL_LLAMA_PRE_FIRST_BYTE_TIMEOUT_MS;
      if (envMs) {
        const n = Number.parseInt(envMs, 10);
        if (Number.isFinite(n) && n > 0) {
          return { preFirstByteIdleMs: n };
        }
      }
      return config.llamaCppPreFirstByteIdleSec
        ? { preFirstByteIdleMs: config.llamaCppPreFirstByteIdleSec * 1000 }
        : {};
    })(),
  };

  if (externalBaseUrl) {
    // External engine — no supervised process, no stdout to capture.
    // Log file + phase events apply only to the supervised path.
    return new LlamaCppProvider({
      baseUrl: externalBaseUrl,
      ...baseProviderOpts,
    });
  }

  if (!binary) {
    // Lazy resolve: kick (or attach to) a background engine download and
    // surface its progress as an actionable error this turn. A later turn
    // — once the resolver stamps GEZEL_LLAMA_SERVER_BIN — skips this branch.
    const ensured = opts.ensureEngine?.();
    // With no model on disk the turn has nothing to answer with while the
    // engine downloads. Saying "the engine will be ready shortly" sent a
    // first-run person to retry into the same failure; the download above is
    // under way, so the engine is in place by the time the model is. An engine
    // that failed or cannot be fetched is the real problem: naming the model
    // instead sent people to a multi-GB download that could never run.
    const pinnedPath = process.env.GEZEL_LLAMA_CPP_MODEL ?? config.llamaCppModelPath;
    const engineOnItsWay = ensured !== undefined && !ensured.failed;
    if (engineOnItsWay && !opts.modelOverride && !pinnedPath && opts.llamaCppModels) {
      const installed = await opts.llamaCppModels.listInstalled().catch(() => null);
      if (installed?.length === 0) {
        throw notReadyError(
          noModelYetMessage('Local model', activeLlamaInstall(opts.llamaCppModels)),
          'model-not-ready',
        );
      }
    }
    if (ensured) {
      if (!ensured.failed) throw notReadyError(ensured.detail, 'engine-not-ready');
      const dErr = new Error(ensured.detail);
      (dErr as Error & { isActionable: boolean }).isActionable = true;
      throw dErr;
    }
    const err = new Error(
      'On-device provider: no local engine is available on this machine. Open Settings → On-device → Advanced and point the External engine URL at a running llama-server, or install a Gezel build that bundles the engine. (Developers: drop a llama-server binary into native/build/<platform>/ and restart the app.)',
    );
    (err as Error & { isActionable: boolean }).isActionable = true;
    throw err;
  }

  // Model path: explicit env / config wins; otherwise pick the
  // first catalog-installed model. Whenever we resolve through the
  // catalog, we also capture the full summary so we can read the
  // advertised `contextWindow` below.
  //
  // Pool-driven path (`modelOverride` set): skip the env/config
  // override entirely — the pool's caller already decided which
  // modelId to load. Falls back to `resolveModel(modelId)`; on
  // miss this throws so the broker sees a clean failure rather
  // than silently loading some other model.
  const explicitPath = opts.modelOverride
    ? undefined
    : (process.env.GEZEL_LLAMA_CPP_MODEL ?? config.llamaCppModelPath);
  let modelPath = explicitPath;
  let modelCatalogInfo: import('./index.js').InstalledLlamaCppModel | null = null;
  if (!modelPath && opts.llamaCppModels) {
    if (defaultModelId) {
      modelCatalogInfo = await opts.llamaCppModels.resolveModel(defaultModelId);
    }
    if (!modelCatalogInfo && !opts.modelOverride) {
      modelCatalogInfo = await opts.llamaCppModels.resolveDefaultModel();
    }
    if (modelCatalogInfo) modelPath = modelCatalogInfo.weightsPath;
  }

  // Resolved HERE, above the memory planning, because the two must agree: if
  // the launch will pass `--mmproj` the projector is resident and has to be
  // budgeted, and if it will not, budgeting for it silently shrinks the
  // context window this model could otherwise have been granted. Turning
  // vision off is a deliberate trade of modality for context — a night-shift
  // model that will never see a screenshot should get the memory back.
  const nativeVisionEnabled =
    !!modelCatalogInfo?.mmprojPath &&
    nativeVisionEnabledFor(config.nativeVision, modelCatalogInfo.id);
  const visionBudgetBytes = mmprojBudgetBytes(
    modelCatalogInfo?.mmprojSizeBytes,
    nativeVisionEnabled,
  );

  // KV-cache precision. Gemma 3/4 are unusually sensitive to a quantized
  // KV cache: large attention head dims (key/value_length = 512), a final
  // logit softcap, and sliding-window attention mean an 8-bit KV cache
  // corrupts the *stored prompt tokens* — the model reasons fine but
  // recalls cached source/text as garbled multilingual tokens. Wild-caught
  // (gemma4-12b): quoted source lines came back as Korean
  // glyphs + emoji with `K/V = q8_0`. Default the Gemma family to f16 KV;
  // every other family keeps the q8_0 default. An explicit
  // `config.llamaCppKvCacheType` always wins. f16 KV costs ~2x the cache
  // memory on Gemma — the slot-ceiling math below reads THIS value so slot
  // sizing stays consistent with what the engine actually allocates.
  let kvCacheType = resolveLlamaCppKvCacheType({
    architecture: modelCatalogInfo?.architecture,
    modelId: defaultModelId ?? undefined,
    override: config.llamaCppKvCacheType,
  });
  if (!modelPath) {
    // See the MLX path for the rationale: a configured/pinned model ID that
    // no longer resolves is a stale selection, not an empty install — name
    // it so the user knows which saved selection to fix.
    // A first run pins a model and downloads it; the user then tries to chat
    // while they wait. Consult the live install so the failure can say what is
    // actually happening instead of telling them to start the download that is
    // already running.
    if (defaultModelId && !modelCatalogInfo) {
      const installed = opts.llamaCppModels ? await opts.llamaCppModels.listInstalled() : [];
      if (installed.length > 0) {
        const err = new Error(
          `Local model: the selected model "${defaultModelId}" is no longer available. ` +
            `Pick a local model in Settings → ${localDeviceSettingsLabel()} (${installed
              .map((m) => m.id)
              .join(', ')}), or download "${defaultModelId}" again.`,
        );
        (err as Error & { isActionable: boolean }).isActionable = true;
        throw err;
      }
    }
    throw notReadyError(
      noModelYetMessage('Local model', activeLlamaInstall(opts.llamaCppModels)),
      'model-not-ready',
    );
  }
  // Install refuses an excluded backend; this catches a model installed
  // before the exclusion was authored, or copied in by hand.
  let catalogDraftResidentBytes: number | undefined;
  if (modelCatalogInfo && opts.catalog) {
    const engineBackend = binaryBackend ?? currentLlamaCppBackend();
    const detail = await opts.catalog.get('chat-model', modelCatalogInfo.id).catch(() => null);
    const catalogSource =
      detail?.manifest.kind === 'chat-model' ? detail.manifest.llamaCpp : undefined;
    catalogDraftResidentBytes = llamaCppDraftResidentBytes(
      catalogSource?.draftModel,
      modelCatalogInfo.draftModelPath,
    );
    const excluded = llamaCppBackendExclusion(catalogSource, engineBackend);
    if (excluded && engineBackend) {
      const err = new Error(
        `Local model: ${modelCatalogInfo.name} cannot run on the ${llamaCppBackendLabel(engineBackend)} llama.cpp engine. ${excluded} Pick another local model in Settings → ${localDeviceSettingsLabel()}.`,
      );
      (err as Error & { isActionable: boolean }).isActionable = true;
      throw err;
    }
  }

  // Per Phase 0 measurements on a cold Mac: Metal library compile is
  // ~14s and model load adds model-size-dependent time. Default
  // startupTimeoutMs is 60s which squeaks through for a 7B on a warm
  // machine but fails the first-ever run. 180s gives headroom for
  // the full first-launch cost.

  // ── Effective context-size resolution ──
  // We want a generous working window without allocating a full 128K
  // slot on a 2B model where most of it would sit empty and eat VRAM.
  //
  //   adaptive target       — per-model manifest
  //                           `tuning.engine.llamaCpp.contextSize`, else
  //                           the 65K global default (see below).
  //   model maximum         — advertised native context from the GGUF
  //                           metadata captured on install.
  //   effectiveNumCtx       — the selected policy's target, clamped to the
  //                           native max and then admitted against memory.
  //                           Semantics: PER SLOT (i.e. per concurrent turn),
  //                           not the total KV cache.
  //
  // The launch passes `--ctx-size ${effectiveNumCtx * slots}` because
  // llama-server divides total ctx evenly across `--parallel`, so the
  // multiplication is what makes `effectiveNumCtx` actually land as
  // the per-turn budget. The session reports `numCtx = effectiveNumCtx`
  // (per-slot) so `ChatManager.checkContextPressure` and the MCP
  // bridge's adaptive tool-output cap both work on a single turn's
  // budget — see `capToolOutput` / Layer 2.
  //
  // Why 65K (after 32K and 49K): matrix #3 petshop
  // OOM'd at `tokens=67924/49152` — 138% over the 49K ceiling. The
  // Voorman + Designer + Image-gen team's iteration depth, combined
  // with 4× read_artifact bringing full file contents back into
  // context per call, produces a working set in the 60-70K range.
  // 65K leaves a small safety margin below 70K; combined with the
  // compaction threshold drop to 0.70, sessions should compact at
  // ~45K and have headroom for 2-3 more tool round-trips. KV cache
  // at 65K on a 26B Q4_K_M Gemma is ~2 GB resident — well under
  // the 32+ GB hosts this size model already requires.
  // Per-model engine-launch defaults from the catalog manifest
  // (`tuning.engine.llamaCpp`). Resolved here (stable catalog data) so
  // `contextSize` can feed the Adaptive target below; also consumed later by
  // specDraft / MTP resolution and merged UNDER the user's global
  // `config.llamaCpp*` overrides by `buildLlamaCppEngineArgs`.
  const manifestEngineConfig = opts.catalog
    ? await resolveCatalogLlamaCppEngineConfig(
        opts.catalog,
        opts.modelOverride?.modelId ?? defaultModelId,
      )
    : undefined;

  // Speculative-decoding resolution — the catalog's per-backend overlay, and
  // whether the drafter it names is on disk. Settled here, above the memory
  // planning, for the same reason as vision: the launch and the budget must
  // agree on whether a drafter is resident. See providers/llama-cpp/spec-draft.ts.
  const llamaBuildMetadata = binary ? await readLlamaCppBuildMetadata(binary) : null;
  const llamaBackend = llamaBuildMetadata?.backend ?? process.env.GEZEL_LLAMA_SERVER_BACKEND;
  const resolveSpec = (installedDraftModelPath: string | undefined) =>
    resolveSpecDraft({
      perModel: manifestEngineConfig,
      backend: llamaBackend,
      configSpecType: config.llamaCppSpecType,
      configDraftModelPath: config.llamaCppDraftModelPath,
      installedDraftModelPath,
      resolveDraftPath: (id) =>
        opts.llamaCppModels ? opts.llamaCppModels.resolveModelPath(id) : Promise.resolve(null),
    });
  const brokenDrafterKey = `${binary ?? ''}|${modelCatalogInfo?.draftModelPath ?? ''}`;
  let drafterInUse = brokenDrafters.has(brokenDrafterKey)
    ? undefined
    : modelCatalogInfo?.draftModelPath;
  let specDraft = await resolveSpec(drafterInUse);
  if (specDraft.log) log[specDraft.log.level](specDraft.log.message);
  let resolvedManifestEngineConfig = specDraft.perModel;
  const specTypeNow = () => config.llamaCppSpecType ?? resolvedManifestEngineConfig?.spec?.type;
  const draftBudgetBytes = () => (drafterInUse ? (modelCatalogInfo?.draftModelSizeBytes ?? 0) : 0);
  // A drafter the catalog chose, which this launch can run without. One someone
  // forced stays theirs to answer for.
  const catalogDrafterLoaded = () =>
    !!drafterInUse &&
    !config.llamaCppSpecType &&
    !config.llamaCppDraftModelPath &&
    llamaCppSpecNeedsDraftModel(resolvedManifestEngineConfig?.spec?.type);
  const leaveDrafterOut = async () => {
    drafterInUse = undefined;
    specDraft = await resolveSpec(undefined);
    resolvedManifestEngineConfig = specDraft.perModel;
  };

  const PREFERRED_CTX_DEFAULT = 65_536;
  // Explicit numeric values win: env, then the per-model override, then the
  // machine-wide config. Otherwise Adaptive uses the per-model manifest
  // recommendation (or the 64K practical default) and may GROW toward the
  // native window after admission settles, while Model maximum requests the
  // GGUF's native window and makes it the strict admission floor. Every
  // path still clamps to the native train context.
  const explicitCtx = envNumCtx ?? perModelCtxOverride ?? config.llamaCppNumCtx;
  const hostFloorTokens = minViableLocalContextTokens();
  const { measuredCapacityBudget } = await import('../native/measured-budget.js');
  // Measured, not the ambient probe: the singleton path has no broker to read
  // pools from, and a launch that plans against a card this process has not
  // measured yet sizes its slots and its KV rung off system RAM alone — and
  // would hold a small laptop's real graphics card to the no-card 64K ceiling.
  const hostCapacity = await measuredCapacityBudget();
  const contextRequirement = resolveLlamaCppContextRequirement({
    modelContextWindow: modelCatalogInfo?.contextWindow,
    ...(explicitCtx !== undefined ? { explicitContextWindow: explicitCtx } : {}),
    adaptiveContextWindow: manifestEngineConfig?.contextSize ?? PREFERRED_CTX_DEFAULT,
    ...(manifestEngineConfig?.contextSize !== undefined
      ? { manifestContextSize: manifestEngineConfig.contextSize }
      : {}),
    contextSizing: config.llamaCppContextSizing ?? 'adaptive',
    minViableContextTokens: hostFloorTokens,
    automaticCeilingTokens: hostAutomaticContextCeilingTokens({ budget: hostCapacity }),
  });
  // `let`: RAM-aware admission below may lower this (but never below the
  // model-aware minimum) before anything launch-visible consumes it.
  let effectiveNumCtx = contextRequirement.requestedPerTurnCtxTokens;

  // Auto-size supervised slots now that the model + context window are
  // known: a fast-memory demand default, clamped by a per-model KV memory
  // ceiling so a big model on a small machine can't OOM by over-slotting.
  // Explicit `providerConcurrency['llama-cpp']` overrides verbatim.
  // (Co-resident pool models aren't subtracted here — the broker still
  // denies an over-commit at spawn; threading committed bytes is a TODO.)
  const {
    defaultLocalEngineSlots,
    llamaCppSlotCeiling,
    computeCapacityBudget,
    estimatePerSlotKvBytes,
    planCtxTokensForMemory,
    plannedLocalEngineSlots,
  } = await import('../native/capacity-broker.js');
  // Subtract co-resident model reservations from the budget when the pool
  // broker is wired (multi-model path), using its actual (possibly config-
  // overridden) budget. Caveat: the broker tracks each model's resident
  // WEIGHTS, not its slot KV, so co-resident KV isn't fully captured — a
  // broader broker improvement. Singleton path has no broker → full budget.
  //
  // Slots are sized against FAST memory, not the admission budget. On a
  // discrete card those differ: the budget also covers the system RAM an
  // offloaded MoE streams experts from, and KV that follows that number
  // instead of the card's own capacity is how a GPU runs out of memory.
  // Unified and CPU-only hosts have one pool, so the two are the same there.
  const brokerSnap = opts.broker?.committed();
  const budgetBytes = brokerSnap?.enforced
    ? (opts.broker?.fastBudgetBytes() ?? brokerSnap.pools.fastBytes)
    : hostCapacity.fastBytes;
  const committedOtherBytes = brokerSnap?.enforced ? brokerSnap.committedBytes : 0;
  // Gemma f16-KV vs a second slot: when memory alone forces single-slot,
  // trade to q8_0 KV if that buys ≥2 slots — SWA models get no rescue
  // from llama-server's prompt cache, so single-slot session alternation
  // re-prefills the other session's whole context (~41K tok ≈ 79s,
  // wild-caught). Policy + evidence in planLlamaCppKv; explicit
  // kvCacheType or slot config disables the trade.
  // Header-exact per-slot KV for the slot ceiling (M2); the weights
  // heuristic only when no readable GGUF is at hand (external base URL,
  // manual model path). The tensor-size walk is cached and reused by the
  // offload planner below; doing it here is what exposes lazy sibling shards
  // soon enough for slot and KV admission.
  let headerSummary: GgufSummary | null = null;
  if (modelPath) {
    try {
      // Include exact tensor sizes here as well as below. Split GGUFs can put
      // Qwen's 51B-parameter per-layer embedding table in a dedicated sibling
      // shard (~26.8 GiB in the IQ4 build); pricing only shard 1 (often
      // metadata-only) makes a lazy-loadable model look far larger in RAM than
      // the engine actually runs it.
      headerSummary = await readGgufSummaryAsync(modelPath, { includeTensorSizes: true });
    } catch {
      headerSummary = null;
    }
  }
  if (
    !llamaCppSidecarLoads({
      specType: specTypeNow(),
      targetHasMtp: (headerSummary?.nextnPredictLayers ?? 0) > 0,
      perBackend: !!manifestEngineConfig?.spec?.byBackend,
    })
  ) {
    drafterInUse = undefined;
  }
  const exactPerSlotKvF16 = headerSummary
    ? estimateExactPerSlotKvBytesF16(
        {
          blockCount: headerSummary.blockCount,
          embeddingLength: headerSummary.embeddingLength,
          headCount: headerSummary.headCount,
          headCountKv: headerSummary.headCountKv,
          headCountKvPerLayer: headerSummary.headCountKvPerLayer,
          slidingWindow: headerSummary.slidingWindow,
          slidingWindowPattern: headerSummary.slidingWindowPattern,
          sharedKvLayers: headerSummary.sharedKvLayers,
          loopCount: headerSummary.loopCount,
          loopSpan: headerSummary.loopSpan,
          keyLength: headerSummary.keyLength,
          valueLength: headerSummary.valueLength,
          keyLengthSwa: headerSummary.keyLengthSwa,
          valueLengthSwa: headerSummary.valueLengthSwa,
        },
        effectiveNumCtx,
      )
    : undefined;
  // Context-aware so the KV plan can probe "does f16 fit at 64k" without
  // committing the launch to it. The exact header-derived per-slot bytes
  // were measured at the plan-time window; scale linearly for other
  // windows — right for full-attention layers, conservative for the fixed
  // SSM/SWA component (over-reserving is the safe direction, and Gemma
  // never takes the cap ladder anyway).
  const planTimeCtx = effectiveNumCtx;
  const lazyHost: LlamaCppLazyHost = {
    backend: llamaBackend,
    gpuMemoryKind: await (async () => {
      try {
        const { detectMemoryProfileCached } = await import('../../system/memory.js');
        return (await detectMemoryProfileCached()).gpuMemoryKind;
      } catch {
        return null;
      }
    })(),
    platform: process.platform,
  };
  const effectiveLazyMode = resolveLlamaCppLazyMode(
    config.llamaCppLazyMode,
    manifestEngineConfig?.lazyMode,
    headerSummary,
    lazyHost,
  );
  const planApproxWeightsBytes =
    modelCatalogInfo?.approxSizeBytes ?? headerSummary?.fileSizeBytes ?? 8 * 1024 ** 3;
  const planLazyBytes = headerSummary
    ? effectiveLazyTensorBytes(headerSummary, effectiveLazyMode, lazyHost)
    : 0;
  const planWeightsBytes = Math.max(0, planApproxWeightsBytes - planLazyBytes);
  const ceilingFor = (kv: LlamaCppKvCacheType, ctxTokens: number) =>
    llamaCppSlotCeiling({
      budgetBytes,
      sizingBudgetBytes: brokerSnap?.enforced
        ? brokerSnap.pools.concurrencySizingBytes
        : hostCapacity.concurrencySizingBytes,
      weightsBytes: planWeightsBytes,
      perTurnCtxTokens: ctxTokens,
      kvCacheType: kv,
      committedOtherBytes,
      ...(exactPerSlotKvF16 !== undefined
        ? { exactPerSlotKvBytesF16: (exactPerSlotKvF16 * ctxTokens) / planTimeCtx }
        : {}),
    });
  // The admission this launch is held to further down, asked here at plan
  // time so the ladder can tell "does not fit at all" from "fits in exactly
  // one slot" — `ceilingFor` is floored at 1 and cannot. See the `fitsAt`
  // contract in planLlamaCppKv. Priced from the cached exact GGUF walk above,
  // including any v0.4 lazy-tensor deduction.
  const PLAN_REFERENCE_CTX = 4096;
  const planResidentBytes = () =>
    estimateLlamaCppResidentBytes(planWeightsBytes, {
      mmprojBytes: visionBudgetBytes,
      draftBytes: draftBudgetBytes(),
      draftResidentBytes: catalogDraftResidentBytes,
    });
  const planCapacity = hostCapacity;
  const planKvBytesPerToken = (kv: LlamaCppKvCacheType) => {
    const exact = headerSummary
      ? estimateKvReserveBytes({
          blockCount: headerSummary.blockCount,
          embeddingLength: headerSummary.embeddingLength,
          headCount: headerSummary.headCount,
          headCountKv: headerSummary.headCountKv,
          headCountKvPerLayer: headerSummary.headCountKvPerLayer,
          slidingWindowPattern: headerSummary.slidingWindowPattern,
          sharedKvLayers: headerSummary.sharedKvLayers,
          loopCount: headerSummary.loopCount,
          loopSpan: headerSummary.loopSpan,
          keyLength: headerSummary.keyLength,
          valueLength: headerSummary.valueLength,
          keyLengthSwa: headerSummary.keyLengthSwa,
          valueLengthSwa: headerSummary.valueLengthSwa,
          fullAttentionInterval: headerSummary.fullAttentionInterval,
          ssmInnerSize: headerSummary.ssmInnerSize,
          ssmStateSize: headerSummary.ssmStateSize,
          ssmConvKernel: headerSummary.ssmConvKernel,
          ctxTokens: PLAN_REFERENCE_CTX,
          kvCacheType: kv,
        })
      : undefined;
    return exact !== undefined
      ? exact / PLAN_REFERENCE_CTX
      : estimatePerSlotKvBytes({
          perTurnCtxTokens: PLAN_REFERENCE_CTX,
          weightsBytes: planWeightsBytes,
          kvCacheType: kv,
        }) / PLAN_REFERENCE_CTX;
  };
  const planFitsAt = (kv: LlamaCppKvCacheType, ctxTokens: number, slotCount: number) => {
    // Asking for the whole window as the minimum: a plan admission would
    // only accept by clamping is not a fit, and clamping is precisely what
    // the q8_0 rung exists to avoid.
    const probe = planCtxTokensForMemory({
      requestedPerTurnCtxTokens: ctxTokens,
      slots: slotCount,
      minimumPerTurnCtxTokens: ctxTokens,
      kvBytesPerToken: planKvBytesPerToken(kv),
      weightsResidentBytes: planResidentBytes(),
      budgetBytes: brokerSnap?.enforced ? brokerSnap.budgetBytes : planCapacity.budgetBytes,
      committedOtherBytes,
      freeSystemRamBytes: availableSystemRamBytes(),
      vramBytes: brokerSnap?.enforced ? brokerSnap.pools.vramBytes : planCapacity.vramBytes,
    });
    return probe.minimumSatisfied && probe.slots >= slotCount;
  };
  // One slot's KV at `ctxTokens`, priced the way the launch reservation
  // prices it below: the windowed cache unless `--swa-full` is pinned.
  const planSlotKvReserveBytes = (kv: LlamaCppKvCacheType, ctxTokens: number): number => {
    if (!headerSummary) return planKvBytesPerToken(kv) * ctxTokens;
    const geometry = {
      blockCount: headerSummary.blockCount,
      embeddingLength: headerSummary.embeddingLength,
      headCount: headerSummary.headCount,
      headCountKv: headerSummary.headCountKv,
      headCountKvPerLayer: headerSummary.headCountKvPerLayer,
      slidingWindowPattern: headerSummary.slidingWindowPattern,
      sharedKvLayers: headerSummary.sharedKvLayers,
      loopCount: headerSummary.loopCount,
      loopSpan: headerSummary.loopSpan,
      keyLength: headerSummary.keyLength,
      valueLength: headerSummary.valueLength,
      keyLengthSwa: headerSummary.keyLengthSwa,
      valueLengthSwa: headerSummary.valueLengthSwa,
      fullAttentionInterval: headerSummary.fullAttentionInterval,
      ssmInnerSize: headerSummary.ssmInnerSize,
      ssmStateSize: headerSummary.ssmStateSize,
      ssmConvKernel: headerSummary.ssmConvKernel,
      kvCacheType: kv,
    };
    const windowed =
      (config.llamaCppSwaFull ?? manifestEngineConfig?.swaFull ?? false)
        ? undefined
        : estimateWindowedKvLinearization({
            ...geometry,
            slidingWindow: headerSummary.slidingWindow,
          });
    return windowed
      ? windowed.fixedBytes + windowed.bytesPerToken * ctxTokens
      : (estimateKvReserveBytes({ ...geometry, ctxTokens }) ?? planKvBytesPerToken(kv) * ctxTokens);
  };
  // What a discrete card leaves this launch now: free graphics memory as
  // device admission measures it, within the card's usable share. Undefined
  // off discrete cards, where there is no separate pool to run out of.
  const planGpuPoolBytes = async (): Promise<number | undefined> => {
    const kind = brokerSnap?.enforced ? brokerSnap.pools.kind : hostCapacity.kind;
    if (kind !== 'discrete-gpu') return undefined;
    const freeGpu = await measureAvailableGpuBytes().catch(() => undefined);
    return Math.max(
      0,
      Math.min(budgetBytes - committedOtherBytes, freeGpu ?? Number.POSITIVE_INFINITY),
    );
  };
  // Whether a plan keeps the model in graphics memory, priced as the drafter
  // check below prices it, from one measurement, so the KV choice and the
  // drafter cannot disagree about whether the model stays on the card.
  const kvGpuPoolBytes = await planGpuPoolBytes();
  const planFitsGpu =
    kvGpuPoolBytes === undefined
      ? undefined
      : (kv: LlamaCppKvCacheType, ctxTokens: number, slotCount: number) =>
          planResidentBytes() + slotCount * planSlotKvReserveBytes(kv, ctxTokens) <= kvGpuPoolBytes;
  const planKv = () =>
    planLlamaCppKv({
      architecture: modelCatalogInfo?.architecture,
      modelId: defaultModelId ?? undefined,
      override: config.llamaCppKvCacheType,
      slotsConfigured: configuredSlots !== undefined,
      ...(configuredSlots !== undefined ? { configuredSlots } : {}),
      requestedCtxTokens: effectiveNumCtx,
      minimumCtxTokens: contextRequirement.minimumPerTurnCtxTokens,
      ctxConfigured:
        explicitCtx !== undefined || (config.llamaCppContextSizing ?? 'adaptive') === 'model-max',
      ceilingFor,
      fitsAt: planFitsAt,
      ...(planFitsGpu ? { fitsGpu: planFitsGpu } : {}),
      maxSlots: defaultLocalEngineSlots(budgetBytes),
    });
  let kvPlan = planKv();
  // A drafter buys speed; context is what a session runs out of. When a
  // drafter the catalog chose would cap the target window or cost its KV
  // precision, it goes and the model decodes the way it does without one.
  // Growth above the target, sized later, simply has less room. On a
  // discrete card it must also leave the model wholly on the GPU in the
  // memory free now, which is what device admission charges the launch.
  if (draftBudgetBytes() > 0 && !config.llamaCppSpecType && !config.llamaCppDraftModelPath) {
    const targetCtx = kvPlan.ctxCapTokens ?? effectiveNumCtx;
    const fitsWithDrafter = planFitsAt(kvPlan.kvCacheType, targetCtx, 1);
    const drafter = drafterInUse;
    drafterInUse = undefined;
    const withoutDrafter = planKv();
    drafterInUse = drafter;
    let drafterCost: string | undefined;
    if (drafterCostsContext(kvPlan, withoutDrafter, fitsWithDrafter)) {
      drafterCost = `beside it the ${effectiveNumCtx}-token window would not keep its size and KV precision`;
    } else {
      const gpuPoolBytes = kvGpuPoolBytes;
      const withDrafterBytes =
        planResidentBytes() + planSlotKvReserveBytes(kvPlan.kvCacheType, targetCtx);
      if (drafterCostsGpuResidency(withDrafterBytes, gpuPoolBytes)) {
        drafterCost = `beside it the model needs ${(withDrafterBytes / 1024 ** 3).toFixed(1)} GiB of graphics memory and ${((gpuPoolBytes ?? 0) / 1024 ** 3).toFixed(1)} GiB is available`;
      }
    }
    if (drafterCost) {
      log.info(
        `[llama-cpp] ${modelCatalogInfo?.id ?? defaultModelId ?? 'model'}: leaving the speculative drafter out; ${drafterCost}`,
      );
      await leaveDrafterOut();
      kvPlan = withoutDrafter;
    }
  }
  // What a loaded drafter holds on the GPU, as the resident estimate prices it.
  const drafterGpuBytes = () =>
    estimateLlamaCppResidentBytes(0, {
      draftBytes: draftBudgetBytes(),
      draftResidentBytes: catalogDraftResidentBytes,
    }) - estimateLlamaCppResidentBytes(0);
  kvCacheType = kvPlan.kvCacheType;
  if (kvPlan.upgraded) {
    log.info(
      `[llama-cpp] ${modelCatalogInfo?.id ?? defaultModelId ?? 'model'}: trading f16 KV for q8_0 to fit a second engine slot (single-slot SWA session alternation re-prefills wholesale; KV A/B 2026-08-03 showed no measurable q8_0 fidelity cost)`,
    );
  } else if (kvPlan.ctxCapTokens !== undefined && kvPlan.ctxCapTokens < effectiveNumCtx) {
    log.info(
      `[llama-cpp] ${modelCatalogInfo?.id ?? defaultModelId ?? 'model'}: keeping f16 KV by capping context ${effectiveNumCtx} -> ${kvPlan.ctxCapTokens} (f16 prefill is up to ~17% faster at long context than q8_0; reports/llama-kv-q8-longctx-20260828.md)`,
    );
    effectiveNumCtx = kvPlan.ctxCapTokens;
  } else if (kvCacheType === 'f16' || kvCacheType === 'q8_0') {
    log.info(
      `[llama-cpp] ${modelCatalogInfo?.id ?? defaultModelId ?? 'model'}: kv=${kvCacheType} (${kvPlan.reason})`,
    );
  }
  let slots = plannedLocalEngineSlots({
    configuredSlots,
    ceiling: ceilingFor(kvCacheType, effectiveNumCtx),
    tierDefault: defaultLocalEngineSlots(budgetBytes),
  });
  // An explicitly chosen draft-mtp once clamped this to one slot, after
  // multi-slot MTP allocation failures in an older llama.cpp line. The
  // default-on MTP path (engine-flags.ts) passes the same `--spec-type
  // draft-mtp` and was never clamped, so only people who asked for MTP lost
  // their parallel slots. Native 0.1.65 served pull-request-review at
  // `--parallel 4` and `--parallel 2` with MTP for 82 and 94 minutes: 51
  // drafted requests across all four slots, ~97% acceptance, no engine fault
  // (2026-11-29; build 10621 had passed a two-slot probe before that).
  const selectedSpecType = specTypeNow();
  // `slots` is the only width. llama-server serves its `--parallel N` slots
  // with continuous batching on by default, so a slot we reserved KV for is a
  // slot that can generate — there is no second switch that makes some of them
  // dispatch-only. `providerConcurrency['llama-cpp'] = 1` is how you ask for a
  // serial engine, and it shrinks the reservation to match.

  // Rolling log file at ~/.gezel/logs/llama-server-YYYY-MM-DD.log.
  // Captures raw stdout/stderr so users (and bug reports) have a
  // durable record of what the engine was doing. Tee with the
  // default console.log path so dev iteration still sees output live.
  const { LlamaCppLogFile, LlamaProgressLogThrottle } = await import('./log.js');
  const logFile = new LlamaCppLogFile(gezelPaths(home).logs);
  const progressLogThrottle = new LlamaProgressLogThrottle();

  // ── Slot-cache persistence (Phase 1.2) ──
  // Per-model directory passed to llama-server's --slot-save-path.
  // The adapter writes `sess-<sessionId>.bin` and
  // `prefix-<gezelHash>.bin` files we read back on session resume.
  // Per-model fingerprint segmentation prevents wrong-shape cache
  // loads if the user swaps models behind the same path.
  const llamaCacheRoot = join(home, 'engines', 'llama-cpp', 'slots');
  const { createHash: createLlamaHash } = await import('node:crypto');
  const { mkdir: mkdirAsync } = await import('node:fs/promises');
  const llamaFingerprint = createLlamaHash('sha256')
    .update(
      [
        modelCatalogInfo?.id ?? defaultModelId ?? modelPath,
        modelCatalogInfo?.installedAt ?? '',
        modelPath,
      ].join('::'),
      'utf8',
    )
    .digest('hex')
    .slice(0, 24);
  // Replica isolation: replica 0 keeps the canonical path so an
  // upgrade from singleton to pool reuses the old slot files; 1+
  // get a `replica-N` subdir so concurrent llama-server instances
  // don't trample one another's slot writes.
  const replicaSuffix =
    opts.modelOverride && opts.modelOverride.replicaIdx > 0
      ? `replica-${opts.modelOverride.replicaIdx}`
      : '';
  const slotSavePath = replicaSuffix
    ? join(llamaCacheRoot, llamaFingerprint, replicaSuffix)
    : join(llamaCacheRoot, llamaFingerprint);
  // Pre-create the directory so llama-server's save endpoint doesn't
  // fail on first save (it doesn't recursively create paths).
  await mkdirAsync(slotSavePath, { recursive: true }).catch(() => {});

  // `--reasoning-budget N` from the catalog's `tuning.reasoning.thinkingBudget`.
  // llama-server's default is -1 (unrestricted). For qwen3-family models
  // that can think for ~15K tokens then emit nothing, capping the
  // budget at the manifest's recommended value is the difference
  // between "Builder produces code" and "Builder hangs the trial."
  // See `resolveCatalogReasoningBudget` for the lookup rationale.
  const catalogReasoningBudgetTokens = opts.catalog
    ? await resolveCatalogReasoningBudget(
        opts.catalog,
        opts.modelOverride?.modelId ?? defaultModelId,
      )
    : undefined;
  const reasoningBudgetTokens =
    reasoningLaunchOverrides.budgetTokens ?? catalogReasoningBudgetTokens;
  const reasoningBudgetSource =
    reasoningLaunchOverrides.budgetTokens !== undefined
      ? 'env'
      : catalogReasoningBudgetTokens !== undefined
        ? 'catalog'
        : 'unbounded';

  // Phase v4 — hardware-aware structured-weight offload. Probe device VRAM (cached to
  // `engines/llama-cpp/devices.json` via `--list-devices`) and read the
  // model's MoE metadata from its GGUF header; the planner decides
  // whether to stream MoE experts (`--cpu-moe` / `--n-cpu-moe`) or a
  // dense model's first N FFN blocks (`--n-cpu-ffn`) from system RAM on
  // a constrained-VRAM GPU. This is the LOWEST-precedence input to
  // `buildLlamaCppEngineArgs` (an explicit global config or manifest
  // value still wins), and we log the rationale so the operator can see
  // WHY a model was — or wasn't — split. Best-effort: any failure falls
  // back to the engine's own `--fit` / `-ngl auto`.
  let offloadDecision: PlannerOffloadDecision | undefined;
  let offloadBlockCount: number | undefined;
  // Per-block bytes the offload plan can leave in system RAM, kept so each
  // launch (including an OOM-degraded one) can price pinning them.
  let offloadExpertBytesByLayer: number[] | undefined;
  let offloadFfnBytesByLayer: number[] | undefined;
  // The `--load-mode` the planner chose for the current launch, and whether
  // a start with one has failed (later launches then keep llama.cpp's mmap).
  let plannerLoadModeInUse: 'none' | 'dio' | undefined;
  let plannerLoadModeFailed = false;
  // Broker-ledger reservation for this launch: resident weights + the KV
  // the engine will actually allocate at the granted window and cache
  // mode. Undefined when the GGUF is unreadable — the pool builder then
  // falls back to the legacy weights-multiplier reservation.
  let plannedReservationBytes: number | undefined;
  // What prices that reservation, kept for the out-of-memory ladder: when it
  // drops a slot, the relaunch is charged for the KV it actually allocates.
  let reservationKvFor: ((slotCount: number) => number | undefined) | undefined;
  let reservationResidentBytes: number | undefined;
  // Graphics memory the MoE offload plan puts on the card. Device admission
  // charges this rather than the whole card; undefined keeps the old charge.
  let plannedGpuBytes: number | undefined;
  // Whether the model's GGUF ships MTP (`nextn`) layers — a safety
  // cross-check for an explicit draft-mtp request.
  let ggufHasMtp = false;
  // Whether the model's attention needs one unified KV cache across slots.
  let ggufNeedsUnifiedKv = false;
  let mtpLayerCount = 0;
  let llamaGpuDevice: import('./devices.js').LlamaDevice | null = null;
  let nvidiaRuntimeDevice: import('./devices.js').NvidiaRuntimeDevice | undefined;
  let llamaDevices: import('./devices.js').LlamaDevice[] = [];
  if (binary) {
    const [probe, nvidiaDevices] = await Promise.all([
      probeLlamaDevices({ binaryPath: binary, home }),
      probeNvidiaRuntimeDevices(),
    ]);
    llamaDevices = probe.devices;
    llamaGpuDevice = pickBestGpuDevice(probe.devices);
    nvidiaRuntimeDevice = matchNvidiaRuntimeDevice(llamaGpuDevice, nvidiaDevices);
  }
  if (binary && modelPath) {
    try {
      // `includeTensorSizes` walks the tensor table (~5 MB read on a 100 GB
      // GGUF, <500 ms) so the planner can budget the exact expert/non-expert
      // byte split instead of a flat resident estimate.
      const summary = await readGgufSummaryAsync(modelPath, { includeTensorSizes: true });
      const isMoE = (summary.expertCount ?? 0) > 1;
      offloadBlockCount = summary.blockCount;
      mtpLayerCount = summary.nextnPredictLayers ?? 0;
      ggufHasMtp = mtpLayerCount > 0;
      ggufNeedsUnifiedKv = ggufRequiresUnifiedKv(summary);
      // Only a companion this launch loads can supply the head: one left out
      // for memory would turn MTP on with nothing to run it.
      if (!ggufHasMtp && drafterInUse) {
        const draftSummary = await readGgufSummaryAsync(drafterInUse);
        mtpLayerCount = draftSummary.nextnPredictLayers ?? 0;
        ggufHasMtp = mtpLayerCount > 0;
      }
      const approxBytes = modelCatalogInfo?.approxSizeBytes ?? summary.fileSizeBytes;
      const lazyTensorBytes = effectiveLazyTensorBytes(summary, effectiveLazyMode, lazyHost);
      const residentWeightBytes = Math.max(0, approxBytes - lazyTensorBytes);
      const heldInRamBytes = effectiveLazyTensorBytes(summary, effectiveLazyMode) - lazyTensorBytes;
      if (heldInRamBytes > 0) {
        log.info(
          `[llama-cpp] ${modelCatalogInfo?.id ?? defaultModelId ?? 'model'}: budgeting ${(heldInRamBytes / 1024 ** 3).toFixed(1)} GiB of row-addressable embeddings as resident — lazy-mode auto reads from disk only where every GPU maps files, and this ${lazyHost.gpuMemoryKind} ${lazyHost.backend ?? 'GPU'} device does not`,
        );
      }
      const residentBytes = estimateLlamaCppResidentBytes(residentWeightBytes, {
        mmprojBytes: visionBudgetBytes,
        draftBytes: draftBudgetBytes(),
        draftResidentBytes: catalogDraftResidentBytes,
      });
      if (lazyTensorBytes > 0) {
        log.info(
          `[llama-cpp] ${modelCatalogInfo?.id ?? defaultModelId ?? 'model'}: lazy-reading ${(lazyTensorBytes / 1024 ** 3).toFixed(1)} GiB of row-addressable embeddings from the GGUF; budgeting ${(residentWeightBytes / 1024 ** 3).toFixed(1)} GiB as resident model weights`,
        );
      }
      const vramBytes = maxGpuVramBytes(llamaDevices);
      const split =
        summary.nonExpertBytes !== undefined &&
        summary.expertBytesByLayer !== undefined &&
        summary.expertBytesByLayer.length > 0
          ? {
              nonExpertBytes: Math.max(0, summary.nonExpertBytes - lazyTensorBytes),
              expertBytesByLayer: summary.expertBytesByLayer,
            }
          : undefined;
      const denseFfnSplit =
        summary.nonDenseFfnBytes !== undefined &&
        summary.denseFfnBytesByLayer !== undefined &&
        summary.denseFfnBytesByLayer.length > 0
          ? {
              nonFfnBytes: Math.max(0, summary.nonDenseFfnBytes - lazyTensorBytes),
              ffnBytesByLayer: summary.denseFfnBytesByLayer,
            }
          : undefined;
      offloadExpertBytesByLayer = split?.expertBytesByLayer;
      offloadFfnBytesByLayer = denseFfnSplit?.ffnBytesByLayer;
      // ── RAM-aware context admission ──
      // The slot ceiling sizes the slot COUNT and the broker admits
      // WEIGHTS; neither asks whether one slot at the requested context
      // fits at all. On models with outsized attention geometry that gap
      // is enormous — gemma4-12b at f16 KV is ~380 KB/token, so a 64K
      // default projects ~25 GB of KV and turned a 6.7 GB model into a
      // ~25 GB process that paged a 32 GB machine to a standstill
      // (2026-08-03, two daemons × one model each). Clamp the per-turn
      // context so weights + total KV + compute headroom fit both the
      // capacity budget and live free memory. Exact per-token KV from the
      // GGUF header; the weights-scaled heuristic only as fallback.
      // The admission ladder (deny → reduce slots → clamp) is skipped
      // under GEZEL_LLAMA_NUM_CTX — eval runs lift ceilings deliberately
      // and accept the memory consequences.
      //
      // A sliding-window model runs llama.cpp's windowed cache unless
      // `swaFull` is pinned, and admission prices what runs: it re-plans
      // with the windowed-KV linearization (SWA layers = fixed window-capped
      // bytes, global layers = the only per-token cost), so a host too small
      // even for the windowed cache still denies or clamps honestly instead
      // of OOMing one machine class below the 2026-08-05 incident.
      // Shared-KV layers and SWA-specific head dimensions are load-bearing
      // in that math — E4B owns only 24 KV caches for 42 logical layers, and
      // pricing all 42 at global dimensions overstated its two-slot 64K KV
      // allocation as 21 GiB instead of llama.cpp's actual 7 GiB.
      {
        const REFERENCE_CTX = 4096;
        const exactKvAtReference = estimateKvReserveBytes({
          blockCount: summary.blockCount,
          embeddingLength: summary.embeddingLength,
          headCount: summary.headCount,
          headCountKv: summary.headCountKv,
          headCountKvPerLayer: summary.headCountKvPerLayer,
          slidingWindowPattern: summary.slidingWindowPattern,
          sharedKvLayers: summary.sharedKvLayers,
          loopCount: summary.loopCount,
          loopSpan: summary.loopSpan,
          keyLength: summary.keyLength,
          valueLength: summary.valueLength,
          keyLengthSwa: summary.keyLengthSwa,
          valueLengthSwa: summary.valueLengthSwa,
          fullAttentionInterval: summary.fullAttentionInterval,
          ssmInnerSize: summary.ssmInnerSize,
          ssmStateSize: summary.ssmStateSize,
          ssmConvKernel: summary.ssmConvKernel,
          ctxTokens: REFERENCE_CTX,
          kvCacheType,
        });
        const kvBytesPerToken =
          exactKvAtReference !== undefined
            ? exactKvAtReference / REFERENCE_CTX
            : estimatePerSlotKvBytes({
                perTurnCtxTokens: REFERENCE_CTX,
                weightsBytes: approxBytes,
                kvCacheType,
              }) / REFERENCE_CTX;
        const liveMemory = await (async () => {
          try {
            const { detectMemoryProfileCached } = await import('../../system/memory.js');
            return await detectMemoryProfileCached();
          } catch {
            return null;
          }
        })();
        const liveBudget = computeCapacityBudget({
          ...(liveMemory ? { systemRamBytes: liveMemory.totalRamBytes } : {}),
          gpuVramBytes: (liveMemory?.gpuVramBytes ?? vramBytes) || null,
          ...(liveMemory
            ? {
                unifiedMemory:
                  liveMemory.gpuMemoryKind === 'integrated' ||
                  liveMemory.gpuMemoryKind === 'unified',
                reservedGpuBytes: liveMemory.gpuReservedBytes ?? null,
                gpuAddressableBytes: liveMemory.gpuAddressableBytes ?? null,
              }
            : {}),
        });
        const fastBudgetBytes = brokerSnap?.enforced
          ? (opts.broker?.fastBudgetBytes() ?? liveBudget.fastBytes)
          : liveBudget.fastBytes;
        const admission = planCtxTokensForMemory({
          requestedPerTurnCtxTokens: effectiveNumCtx,
          slots,
          minimumPerTurnCtxTokens: contextRequirement.minimumPerTurnCtxTokens,
          kvBytesPerToken,
          weightsResidentBytes: residentBytes,
          budgetBytes: brokerSnap?.enforced ? brokerSnap.budgetBytes : liveBudget.budgetBytes,
          committedOtherBytes,
          freeSystemRamBytes: availableSystemRamBytes(),
          vramBytes: liveBudget.vramBytes,
        });
        // `--swa-full` runs only when pinned; every other launch of a
        // sliding-window model gets llama.cpp's windowed cache.
        const explicitSwaFull = config.llamaCppSwaFull ?? manifestEngineConfig?.swaFull;
        const fullKvOverBudget =
          !admission.minimumSatisfied || admission.slots < slots || admission.clamped;
        // The plan whose ladder (deny → shed slots → clamp) is enforced
        // below. Defaults to the full-attention plan; the windowed-cache
        // branch replaces it with windowed math or — only when the GGUF
        // hides its SWA layout — null (no safe estimate; launch untouched,
        // the pre-windowed-admission behavior).
        let ladderPlan: typeof admission | null = admission;
        // The per-slot KV linearization the accepted plan priced with, so
        // the growth pass below cannot disagree with admission about the
        // same launch. Windowed branch swaps in its slope + fixed block;
        // the no-safe-estimate branch nulls it (no growth either).
        let ladderKvLinearization: { bytesPerToken: number; fixedPerSlotBytes: number } | null = {
          bytesPerToken: kvBytesPerToken,
          fixedPerSlotBytes: 0,
        };
        // Strict model-max deliberately does NOT gate this: for SWA models
        // the windowed cache is the only layout whose native-window KV can
        // fit real machines (gemma4-12b at 256K: 4.8 GB windowed vs 164 GB
        // full-attention), and the strict minimum rides inside
        // `contextRequirement.minimumPerTurnCtxTokens`, so the windowed
        // re-plan below sheds slots or denies but never shortens the window.
        if (explicitSwaFull !== true) {
          // The admission above is full-attention KV math, which overstates
          // the windowed cache's real allocation (Gemma 4: global layers are
          // both fewer AND cheaper per token than SWA layers — ~11× on 31b
          // at 64K). Re-plan with the windowed linearization: SWA layers
          // become a fixed, context-independent reservation; only global
          // layers scale. Without it a 31b-class Gemma on a ~32 GB host
          // would launch with NO context admission at all — the same
          // lazy-Metal-wiring OOM this gate exists to prevent, one machine
          // class down — and growth would price every token at the full
          // slope.
          const windowed = estimateWindowedKvLinearization({
            blockCount: summary.blockCount,
            embeddingLength: summary.embeddingLength,
            headCount: summary.headCount,
            headCountKv: summary.headCountKv,
            headCountKvPerLayer: summary.headCountKvPerLayer,
            slidingWindow: summary.slidingWindow,
            slidingWindowPattern: summary.slidingWindowPattern,
            sharedKvLayers: summary.sharedKvLayers,
            loopCount: summary.loopCount,
            loopSpan: summary.loopSpan,
            keyLength: summary.keyLength,
            valueLength: summary.valueLength,
            keyLengthSwa: summary.keyLengthSwa,
            valueLengthSwa: summary.valueLengthSwa,
            fullAttentionInterval: summary.fullAttentionInterval,
            ssmInnerSize: summary.ssmInnerSize,
            ssmStateSize: summary.ssmStateSize,
            ssmConvKernel: summary.ssmConvKernel,
            kvCacheType,
          });
          if (windowed) {
            ladderPlan = planCtxTokensForMemory({
              requestedPerTurnCtxTokens: effectiveNumCtx,
              slots,
              minimumPerTurnCtxTokens: contextRequirement.minimumPerTurnCtxTokens,
              kvBytesPerToken: windowed.bytesPerToken,
              weightsResidentBytes: residentBytes + windowed.fixedBytes * slots,
              budgetBytes: brokerSnap?.enforced ? brokerSnap.budgetBytes : liveBudget.budgetBytes,
              committedOtherBytes,
              freeSystemRamBytes: availableSystemRamBytes(),
              vramBytes: liveBudget.vramBytes,
            });
            ladderKvLinearization = {
              bytesPerToken: windowed.bytesPerToken,
              fixedPerSlotBytes: windowed.fixedBytes,
            };
          } else if (
            fullKvOverBudget &&
            (explicitSwaFull === false
              ? (summary.slidingWindow ?? 0) > 0
              : isGemmaModel({
                  architecture: modelCatalogInfo?.architecture,
                  modelId: defaultModelId ?? undefined,
                }))
          ) {
            // A sliding-window model whose GGUF hides the layer layout,
            // over budget on full math: that math over-states the real cache
            // and there is no exact substitute — leave the launch alone
            // rather than over-clamp.
            ladderPlan = null;
            ladderKvLinearization = null;
          }
          // else: no SWA layers at all, or a layout-less model that fits on
          // full math — the full-attention plan stands (it IS the real
          // allocation, or safely above it).
        }
        if (ladderPlan !== null && envNumCtx === undefined) {
          const windowedNote = ladderPlan === admission ? '' : ' (windowed KV admission)';
          if (!ladderPlan.minimumSatisfied) {
            log.warn(
              `[llama-cpp] ${formatContextCapacityDenial({
                modelLabel: modelCatalogInfo?.name ?? defaultModelId ?? 'this local model',
                plan: ladderPlan,
              })}`,
            );
            throw new CapacityDeniedError(NOT_ENOUGH_MEMORY_MESSAGE, {
              neededBytes: ladderPlan.neededBytes,
            });
          }
          if (ladderPlan.slots < slots) {
            log.info(
              `[llama-cpp] ${modelCatalogInfo?.id ?? 'model'}${windowedNote}: reducing engine slots ${slots} -> ${ladderPlan.slots} to preserve at least ${contextRequirement.minimumPerTurnCtxTokens} context tokens per turn`,
            );
            slots = ladderPlan.slots;
          }
          if (ladderPlan.clamped) {
            log.warn(
              `[llama-cpp] ${modelCatalogInfo?.id ?? 'model'}${windowedNote}: ${ladderPlan.reason}`,
            );
            effectiveNumCtx = ladderPlan.perTurnCtxTokens;
          }
          // ── Adaptive context growth ──
          // Slots and the base grant are settled; spend whatever FAST
          // memory is left on a longer window, up to the resolver's target
          // (native window ∧ authored tuning ceiling ∧ operator env cap).
          // Exact GGUF geometry only: the weights-scaled heuristic
          // misprices KV by up to ~10× in both directions, and growth on a
          // mispriced slope is how a safe launch becomes a paging one.
          if (
            contextRequirement.growthTargetTokens !== undefined &&
            ladderKvLinearization !== null &&
            exactKvAtReference !== undefined
          ) {
            const growthBudgetKind = brokerSnap?.enforced ? brokerSnap.pools.kind : liveBudget.kind;
            // Fail open: without a reading, growth keeps the card-sized cap
            // and admission still has the final word.
            const measuredFreeVramBytes =
              growthBudgetKind === 'discrete-gpu'
                ? await measureAvailableGpuBytes().catch(() => undefined)
                : undefined;
            const growth = planAdaptiveContextGrowth({
              basePerTurnCtxTokens: effectiveNumCtx,
              targetPerTurnCtxTokens: contextRequirement.growthTargetTokens,
              slots,
              kvBytesPerToken: ladderKvLinearization.bytesPerToken,
              kvFixedPerSlotBytes: ladderKvLinearization.fixedPerSlotBytes,
              weightsResidentBytes: residentBytes,
              fastBudgetBytes,
              committedOtherBytes,
              budgetKind: growthBudgetKind,
              vramBytes: brokerSnap?.enforced ? brokerSnap.pools.vramBytes : liveBudget.vramBytes,
              ...(measuredFreeVramBytes !== undefined ? { measuredFreeVramBytes } : {}),
              freeSystemRamBytes: availableSystemRamBytes(),
              isMoE,
              // A user-chosen lane count is not growth's to spend.
              allowSlotTrade: configuredSlots === undefined,
            });
            if (growth.grown) {
              log.info(
                `[llama-cpp] ${modelCatalogInfo?.id ?? defaultModelId ?? 'model'}: ${growth.reason}`,
              );
              effectiveNumCtx = growth.perTurnCtxTokens;
              if (growth.slots < slots) {
                slots = growth.slots;
              }
            }
          }
        }
      }

      // Price the KV the engine will ACTUALLY allocate. Mirrors the
      // opt-in `--swa-full` in buildLlamaCppEngineArgs: an SWA model on the
      // default windowed cache carries only its global layers per token
      // plus a fixed window block per slot. Feeding the offload planner
      // full-attention math for a windowed launch over-biased Gemma experts
      // into system RAM for a cache that never materializes.
      const effectiveSwaFull = config.llamaCppSwaFull ?? manifestEngineConfig?.swaFull ?? false;
      const windowedKvPlan = effectiveSwaFull
        ? undefined
        : estimateWindowedKvLinearization({
            blockCount: summary.blockCount,
            embeddingLength: summary.embeddingLength,
            headCount: summary.headCount,
            headCountKv: summary.headCountKv,
            headCountKvPerLayer: summary.headCountKvPerLayer,
            slidingWindow: summary.slidingWindow,
            slidingWindowPattern: summary.slidingWindowPattern,
            sharedKvLayers: summary.sharedKvLayers,
            loopCount: summary.loopCount,
            loopSpan: summary.loopSpan,
            keyLength: summary.keyLength,
            valueLength: summary.valueLength,
            keyLengthSwa: summary.keyLengthSwa,
            valueLengthSwa: summary.valueLengthSwa,
            fullAttentionInterval: summary.fullAttentionInterval,
            ssmInnerSize: summary.ssmInnerSize,
            ssmStateSize: summary.ssmStateSize,
            ssmConvKernel: summary.ssmConvKernel,
            kvCacheType,
          });
      const kvReserveFor = (slotCount: number): number | undefined =>
        windowedKvPlan
          ? Math.round(
              windowedKvPlan.fixedBytes * slotCount +
                windowedKvPlan.bytesPerToken * effectiveNumCtx * slotCount,
            )
          : estimateKvReserveBytes({
              blockCount: summary.blockCount,
              embeddingLength: summary.embeddingLength,
              headCount: summary.headCount,
              headCountKv: summary.headCountKv,
              headCountKvPerLayer: summary.headCountKvPerLayer,
              slidingWindowPattern: summary.slidingWindowPattern,
              sharedKvLayers: summary.sharedKvLayers,
              loopCount: summary.loopCount,
              loopSpan: summary.loopSpan,
              keyLength: summary.keyLength,
              valueLength: summary.valueLength,
              keyLengthSwa: summary.keyLengthSwa,
              valueLengthSwa: summary.valueLengthSwa,
              fullAttentionInterval: summary.fullAttentionInterval,
              ssmInnerSize: summary.ssmInnerSize,
              ssmStateSize: summary.ssmStateSize,
              ssmConvKernel: summary.ssmConvKernel,
              ctxTokens: effectiveNumCtx * slotCount,
              kvCacheType,
            });
      // Plan against the card as it is now. Sized to the whole card, a plan
      // counts memory other programs hold: MoE admission then charged the
      // model the whole card and refused it (2026-10-11), and a dense
      // 31B planned into 30.3 GiB of a 32 GB card that the desktop and its
      // apps were already holding ~5 GB of died with a Vulkan out-of-memory
      // (2026-10-19).
      const freeGpuBytes =
        vramBytes > 0 ? await measureAvailableGpuBytes().catch(() => undefined) : undefined;
      // A lane count the person chose is not the planner's to spend, and
      // eval runs under GEZEL_LLAMA_NUM_CTX accept the memory consequences.
      const mayShedSlots = configuredSlots === undefined && envNumCtx === undefined;
      const placeSlots = (
        gpuBytes: number,
        plan: (slotCount: number, gpuBytes: number) => MoeOffloadDecision,
      ) =>
        mayShedSlots
          ? shedSlotsForGpuResidency({ slots, vramBytes: gpuBytes, plan })
          : { slots, decision: plan(slots, gpuBytes), shed: false };
      let placement: ReturnType<typeof placeSlots> | undefined;
      if (isMoE) {
        placement = placeSlots(
          freeGpuBytes !== undefined ? Math.min(vramBytes, freeGpuBytes) : vramBytes,
          (slotCount, gpuBytes) => {
            const kvReserveBytes = kvReserveFor(slotCount);
            return planMoeOffload({
              isMoE,
              residentBytes,
              vramBytes: gpuBytes,
              ...(split
                ? {
                    split,
                    ...(summary.blockCount !== undefined ? { blockCount: summary.blockCount } : {}),
                    ...(kvReserveBytes !== undefined ? { kvReserveBytes } : {}),
                    additionalGpuBytes: drafterGpuBytes(),
                  }
                : {}),
            });
          },
        );
        offloadDecision = placement.decision;
        // An explicit offload setting shadows the planner's flags, so its
        // footprint would describe a launch that is not the one made.
        const plannerPlacesExperts =
          (config.llamaCppCpuMoe ?? resolvedManifestEngineConfig?.cpuMoe) === undefined &&
          (config.llamaCppNCpuMoe ?? resolvedManifestEngineConfig?.nCpuMoe) === undefined &&
          (config.llamaCppNGpuLayers ?? resolvedManifestEngineConfig?.nGpuLayers) === undefined;
        if (plannerPlacesExperts) plannedGpuBytes = placement.decision.gpuBytes;
      } else {
        const explicitNCpuFfn = config.llamaCppNCpuFfn ?? resolvedManifestEngineConfig?.nCpuFfn;
        const explicitNGpuLayers =
          config.llamaCppNGpuLayers ?? resolvedManifestEngineConfig?.nGpuLayers;
        // A positive/zero nCpuFfn is already the user's/model's decision.
        // A finite whole-layer GPU count is a different placement strategy;
        // don't layer an automatic tensor override on top of it. `-1` means
        // all and is compatible with the planner's own attention-on-GPU plan.
        if (
          explicitNCpuFfn === undefined &&
          (explicitNGpuLayers === undefined || explicitNGpuLayers === -1)
        ) {
          placement = placeSlots(
            // Respect the usable accelerator pool, any explicit capacity
            // ceiling, co-resident reservations, and what other programs
            // hold on the card now. The raw probe still gates this to a real
            // discrete-GPU build rather than treating a CPU/unified fast pool
            // as VRAM.
            vramBytes > 0
              ? Math.max(
                  0,
                  Math.min(
                    budgetBytes - committedOtherBytes,
                    freeGpuBytes ?? Number.POSITIVE_INFINITY,
                  ),
                )
              : 0,
            (slotCount, gpuBytes) => {
              const kvReserveBytes = kvReserveFor(slotCount);
              return planDenseFfnOffload({
                isMoE,
                vramBytes: gpuBytes,
                ...(denseFfnSplit ? { split: denseFfnSplit } : {}),
                ...(summary.blockCount !== undefined ? { blockCount: summary.blockCount } : {}),
                ...(kvReserveBytes !== undefined ? { kvReserveBytes } : {}),
                additionalGpuBytes: visionBudgetBytes + drafterGpuBytes(),
                ramBudgetBytes: brokerSnap?.enforced
                  ? brokerSnap.pools.ramShareBytes
                  : hostCapacity.ramShareBytes,
                freeSystemRamBytes: availableSystemRamBytes(),
              });
            },
          );
          offloadDecision = placement.decision;
        } else {
          offloadDecision = undefined;
        }
      }
      if (placement?.shed) {
        log.info(
          `[llama-cpp] ${modelCatalogInfo?.id ?? 'model'}: reducing engine slots ${slots} -> 1 to keep the model on the GPU with room to spare (other programs' graphics memory moves)`,
        );
        slots = 1;
      }
      // The broker-ledger reservation for this launch: resident weights
      // plus the KV the engine will allocate at the granted window (M1 —
      // the weights-only ledger under-reserved dense models whose KV
      // rivals their weights: qwen3.5-4b at 64K carries more KV than
      // parameters). Consumed by the pool builder via
      // `plannedReservationBytes` so co-residency admission can see it.
      const kvReserveBytes = kvReserveFor(slots);
      if (kvReserveBytes !== undefined) {
        plannedReservationBytes = residentBytes + kvReserveBytes;
      }
      reservationKvFor = kvReserveFor;
      reservationResidentBytes = residentBytes;
      if (offloadDecision?.reason) {
        log.info(
          `[llama-cpp] offload plan (${modelCatalogInfo?.id ?? 'model'}): ${offloadDecision.reason}`,
        );
      }
      // Surface the capability-gated MTP decision. `--spec-type draft-mtp`
      // on a model llama.cpp can't build an MTP context for is fatal, so the
      // metadata gate remains load-bearing even though supported GGUFs are
      // now default-on.
      if (ggufHasMtp) {
        log.info(
          `[llama-cpp] ${modelCatalogInfo?.id ?? 'model'} ships an MTP head (nextn_predict_layers=${mtpLayerCount}); speculative decoding ${
            specTypeNow()
              ? `runs ${specTypeNow()} (${config.llamaCppSpecType ? 'Settings' : 'catalog'})`
              : 'is ON by default (+4-19% decode; disable with llamaCppSpecType: "none")'
          }.`,
        );
      }
    } catch (err) {
      if (err instanceof CapacityDeniedError) throw err;
      log.warn(
        `[llama-cpp] offload planning skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  if (selectedSpecType === 'draft-mtp' && !ggufHasMtp) {
    log.warn(
      `[llama-cpp] draft-mtp was requested for ${modelCatalogInfo?.id ?? 'model'}, but its installed target/companion GGUF does not confirm MTP tensors; starting without speculative decoding.`,
    );
  }

  // Forward-declared provider reference — the supervisor's onRawLine
  // callback needs it, but the provider itself needs the supervisor.
  // One is built, then the other; `providerRef` bridges the cycle.
  const providerHolder: { current: LlamaCppProvider | null } = { current: null };

  let cachedPort: number | undefined;
  // Two-stage idle (Phase 2.5): freeze at half the idle budget,
  // SIGTERM at the full budget. The freeze hook flushes slot caches
  // to disk while the engine is still healthy — so a SIGKILL during
  // the freeze→stop window doesn't lose them. The busy guard below is the
  // provider's physical request gate, so a long generation is protected while
  // a tool loop parked between requests can release the GPU normally.
  const llamaIdleMs = config.localEngineIdleTimeoutMs ?? DEFAULT_LOCAL_ENGINE_IDLE_TIMEOUT_MS;
  const llamaFreezeMs = Math.floor(llamaIdleMs / 2);
  // Startup timeout: 180s covers a 7B–30B model's CUDA warmup on
  // typical hardware. Frontier-tier 100B+ MoE models on unified-memory
  // boxes (DGX Spark, M-series Macs) routinely take 4–6 minutes for
  // the first KV-cache init; honor `GEZEL_LLAMA_STARTUP_TIMEOUT_MS`
  // so the user can lift the ceiling without recompiling.
  const llamaStartupTimeoutMs = (() => {
    const env = process.env.GEZEL_LLAMA_STARTUP_TIMEOUT_MS;
    if (env) {
      const n = Number.parseInt(env, 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 180_000;
  })();
  const supervisor = new NativeEngineSupervisor({
    capacity: {
      home,
      priority: () =>
        (providerHolder.current?.queue.describe().runningInteractive ?? 0) > 0
          ? 'interactive'
          : 'background',
      requirement: () =>
        plannedReservationBytes !== undefined
          ? {
              bytes: plannedReservationBytes,
              ...(plannedGpuBytes !== undefined
                ? { gpuBytes: Math.min(plannedGpuBytes, plannedReservationBytes) }
                : {}),
            }
          : undefined,
    },
    logPrefix: '[llama-server]',
    startupTimeoutMs: llamaStartupTimeoutMs,
    idleTimeoutMs: llamaIdleMs,
    freezeTimeoutMs: llamaFreezeMs,
    isBusy: () => providerHolder.current?.isEngineBusy() ?? false,
    ...(opts.arbiter
      ? {
          memoryPressure: () => opts.arbiter!.getMemoryPressureStatus(),
          pressureIdleTimeoutMs: pressureIdleGraceMs(),
        }
      : {}),
    onFreeze: async () => {
      // flushAll is best-effort and handles its own try/catch — but
      // we await so the supervisor's freeze log line aligns with
      // disk-write completion (the operator log reads as one event).
      await providerHolder.current?.getCacheAdapter()?.flushAll();
    },
    onLog: (line) => {
      for (const retainedLine of progressLogThrottle.accept(line)) {
        log.info(retainedLine);
        logFile.write(retainedLine);
      }
    },
    onExit: (snapshot) => {
      providerHolder.current?.getCacheAdapter()?.resetEngineState();
      if (snapshot.expected) return;
      if (catalogDrafterLoaded()) brokenDrafters.add(brokenDrafterKey);
      logFile.writeIncident(snapshot);
      if (snapshot.panicKind === 'host-out-of-memory') {
        noteHostOutOfMemory({
          model: modelCatalogInfo?.id ?? defaultModelId,
          whileStarting: !snapshot.reachedReady,
        });
        log.warn(
          `[llama-server] Linux's out-of-memory killer stopped the engine (${modelCatalogInfo?.id ?? 'model'}, incident=${snapshot.incidentId}, ${snapshot.reachedReady ? 'while serving' : 'while loading'})`,
        );
        return;
      }
      // A build that dies before it ever answers /health, without saying
      // why, may not be able to run here at all — and relaunching it on every
      // request just reproduces the crash while a working lower-tier build
      // sits in the next directory. Count it; a few in a row write it down so
      // the next launch routes around it. Which exits qualify (a silent
      // SIGILL; a GPU build's silent crash status on Windows or signal on
      // Linux; a CUDA build with no code for this GPU) is decided in
      // unrunnable-build.ts, how many in llama-quarantine.ts.
      const backend = binaryBackend;
      const unrunnable = unrunnableBuildExit(snapshot, backend);
      if (!backend || !unrunnable) return;
      const { strikes, entry } = recordLlamaStartupCrash(home, {
        backend,
        binaryPath: binary,
        signal: unrunnable.signal,
        reason: unrunnable.reason,
      });
      if (!entry) {
        if (strikes === 0) return;
        lastStartupCrash = {
          incidentId: snapshot.incidentId,
          verdict: { kind: 'strike', strikes, threshold: LLAMA_QUARANTINE_STRIKES },
        };
        log.warn(
          `[llama-server] the ${backend} build crashed before it was ready (${unrunnable.signal}, incident=${snapshot.incidentId}); ${strikes} of ${LLAMA_QUARANTINE_STRIKES} in a row switch it off`,
        );
        return;
      }
      log.warn(
        `[llama-server] quarantined the ${backend} build after ${strikes} crashes in a row (${unrunnable.signal}, incident=${snapshot.incidentId}); the next launch will fall back to another backend`,
      );
      // Discovery reads the quarantine only at startup. Point the env at the
      // fallback now, so the pool's rebuild of this failed engine on the next
      // request launches it instead of the build just written down. A pinned
      // backend is a decision, and discovery never routes around one either;
      // an env that has already moved on belongs to someone else's fallback.
      const pinned =
        config.llamaCppBackendOverride !== undefined && config.llamaCppBackendOverride !== 'auto';
      const fallback =
        pinned || process.env.GEZEL_LLAMA_SERVER_BIN !== binary
          ? null
          : adoptLlamaFallback(home, binary, backend);
      lastStartupCrash = {
        incidentId: snapshot.incidentId,
        verdict: { kind: 'quarantined', ...(fallback ? { switchedTo: fallback.backend } : {}) },
      };
      if (fallback) {
        log.warn(
          `[llama-server] the next launch uses the ${fallback.backend} build: ${fallback.path}`,
        );
      }
    },
    // Any start that reaches readiness proves the build runs here, so the
    // crashes before it were not in a row. It does not prove the build got
    // its GPU: a GPU backend that cannot load or initialize leaves the engine
    // on the CPU without crashing (gpu-startup-watch.ts).
    onReady: () => {
      if (binaryBackend) clearLlamaStartupStrikes(home, binaryBackend);
      const unused = gpuWatch?.verdict() ?? null;
      noteGpuStartup(unused);
      if (unused) {
        log.warn(
          `[llama-server] the ${unused.backend} build started without its GPU (${unused.reason}${unused.detail ? `: ${unused.detail}` : ''}); every token runs on the CPU`,
        );
      }
    },
    onRawLine: (line) => {
      gpuWatch?.observe(line);
      providerHolder.current?.onStdoutLine(line);
    },
    // GPU-OOM recovery ladder: when a start dies of VRAM exhaustion, first
    // give back the extra slots' KV (every weight stays on the GPU), then, if
    // the planner's offload decision was in play, degrade it one step
    // (partial split → all expert/FFN weights to RAM → engine-owned fit) and
    // let the supervisor retry — `resolveLaunch` below re-reads `slots` and
    // `offloadDecision` on every spawn. The degraded plan sticks for later
    // restarts of this provider, so a recovered engine doesn't re-OOM on its
    // next boot.
    recoverStartup: ({ panicKind }) => {
      // The drafter is the one part of this launch it can do without, and
      // drafters have changed format between engine releases. Without this a
      // bad one reads as a build that cannot run, and three of those quarantine
      // the whole GPU backend; `resolveLaunch` drops it from the retry.
      if (catalogDrafterLoaded()) {
        brokenDrafters.add(brokenDrafterKey);
        log.warn(
          `[llama-cpp] ${panicKind ?? 'failed start'} while starting ${modelCatalogInfo?.id ?? 'model'} with its speculative drafter — retrying without it`,
        );
        return true;
      }
      // The planner's load mode is a speed choice, not something the launch
      // needs, and the unbuffered reader is new in llama.cpp v1.0.0. A start
      // that fails with it retries on the engine's mmap. A GPU out-of-memory
      // is not about how the weights were read, so it keeps the ladder below.
      const gpuOutOfMemory =
        panicKind === 'cuda-out-of-memory' || panicKind === 'vulkan-out-of-memory';
      if (plannerLoadModeInUse && !gpuOutOfMemory) {
        plannerLoadModeFailed = true;
        log.warn(
          `[llama-cpp] ${panicKind ?? 'failed start'} while starting ${modelCatalogInfo?.id ?? 'model'} with --load-mode ${plannerLoadModeInUse} — retrying memory-mapped`,
        );
        return true;
      }
      if (!gpuOutOfMemory) {
        return false;
      }
      // A full-residency plan has no offload rung below it, so before this a
      // two-slot launch that missed by one KV allocation failed outright
      // (2026-10-19, Gemma 4 31B on a 32 GB card). This rung spends one of
      // the supervisor's two retries; an offload rung still has the other.
      if (slots > 1 && configuredSlots === undefined) {
        const from = slots;
        if (providerHolder.current?.narrowEngineSlots(1)) {
          slots = 1;
          const kvReserveBytes = reservationKvFor?.(1);
          if (kvReserveBytes !== undefined && reservationResidentBytes !== undefined) {
            plannedReservationBytes = reservationResidentBytes + kvReserveBytes;
          }
          log.warn(
            `[llama-cpp] ${panicKind} while starting ${modelCatalogInfo?.id ?? 'model'} — retrying with one engine slot instead of ${from}`,
          );
          return true;
        }
      }
      // Explicit config/manifest offload settings shadow the planner
      // per-field (see `buildLlamaCppEngineArgs`); when every field the
      // ladder would change is pinned, a retry replays the same argv.
      const pinned = (globalValue: unknown, manifestValue: unknown) =>
        globalValue !== undefined || manifestValue !== undefined;
      const densePlan = typeof offloadDecision?.nCpuFfn === 'number';
      if (densePlan) {
        if (
          pinned(config.llamaCppNGpuLayers, resolvedManifestEngineConfig?.nGpuLayers) &&
          pinned(config.llamaCppNCpuFfn, resolvedManifestEngineConfig?.nCpuFfn)
        ) {
          return false;
        }
      } else if (
        pinned(config.llamaCppNGpuLayers, resolvedManifestEngineConfig?.nGpuLayers) &&
        pinned(config.llamaCppCpuMoe, resolvedManifestEngineConfig?.cpuMoe) &&
        pinned(config.llamaCppNCpuMoe, resolvedManifestEngineConfig?.nCpuMoe)
      ) {
        return false;
      }
      const degraded = densePlan
        ? degradeDenseFfnOffloadDecision(offloadDecision, offloadBlockCount)
        : degradeMoeOffloadDecision(offloadDecision);
      if (!degraded) return false;
      // The dense ladder's last rung removes the planner's `-ngl all`.
      // If an explicit global/manifest layer count shadows that removal,
      // retrying would replay byte-identical argv.
      if (
        densePlan &&
        degraded.nGpuLayers === undefined &&
        degraded.nCpuFfn === offloadDecision?.nCpuFfn &&
        pinned(config.llamaCppNGpuLayers, resolvedManifestEngineConfig?.nGpuLayers)
      ) {
        return false;
      }
      log.warn(
        `[llama-cpp] ${panicKind} while starting ${modelCatalogInfo?.id ?? 'model'} — ${degraded.reason}`,
      );
      offloadDecision = degraded;
      return true;
    },
    resolveLaunch: async () => {
      if (catalogDrafterLoaded() && brokenDrafters.has(brokenDrafterKey)) {
        await leaveDrafterOut();
      }
      gpuWatch = new GpuStartupWatch(binaryBackend);
      // Again at every launch, not only at build: llama.cpp from the 0.1.51
      // release refuses a --slot-save-path that does not exist ("not a
      // directory") and exits before ready, and an eval preflight lost its
      // build-time directory during a 50 s capacity wait (2026-10-18). The
      // person saw "no model is installed yet".
      await mkdirAsync(slotSavePath, { recursive: true }).catch(() => {});
      const port = cachedPort ?? (await pickFreePort());
      cachedPort = port;
      // Prepend the binary's own directory to PATH so the OS finds the
      // bundled CUDA / GGML peer DLLs at process startup, even when the
      // inherited PATH is sparse. Electron's PATH on Windows can omit
      // CUDA_PATH\bin entirely (the user's shell PATH doesn't propagate
      // when launched via VS Code / Start menu / shortcut), and
      // cublasLt's static dep on nvJitLink would otherwise exit
      // 0xC0000135 BEFORE main() runs. The bundle ships every required
      // DLL alongside the exe; this PATH tweak is what makes the
      // exe-dir-search-then-PATH-search resolve them all.
      const binDir = dirname(binary);
      const inheritedPath = process.env.PATH ?? '';
      // Choose a load mode only for a placement the planner actually makes:
      // an explicit offload setting shadows its flags, so its byte split
      // would describe a different launch. A load mode someone set wins too.
      const plannerPlacesWeights =
        (config.llamaCppCpuMoe ?? resolvedManifestEngineConfig?.cpuMoe) === undefined &&
        (config.llamaCppNCpuMoe ?? resolvedManifestEngineConfig?.nCpuMoe) === undefined &&
        (config.llamaCppNGpuLayers ?? resolvedManifestEngineConfig?.nGpuLayers) === undefined;
      const loadModeIsOpen =
        config.llamaCppLoadMode === undefined &&
        !config.llamaCppMlock &&
        (resolvedManifestEngineConfig?.loadMode ?? 'auto') === 'auto';
      const loadModePlan =
        plannerPlacesWeights && loadModeIsOpen && !plannerLoadModeFailed
          ? planWeightLoadMode({
              decision: offloadDecision,
              backend: llamaBackend,
              platform: process.platform,
              expertBytesByLayer: offloadExpertBytesByLayer,
              ffnBytesByLayer: offloadFfnBytesByLayer,
              ramBudgetBytes: brokerSnap?.enforced
                ? brokerSnap.pools.ramShareBytes
                : hostCapacity.ramShareBytes,
              freeSystemRamBytes: availableSystemRamBytes(),
            })
          : undefined;
      plannerLoadModeInUse = loadModePlan?.loadMode;
      if (loadModePlan?.loadMode || loadModePlan?.hostBytes) {
        log.info(
          `[llama-cpp] weight loading (${modelCatalogInfo?.id ?? 'model'}): ${loadModePlan.reason}`,
        );
      }
      const resolvedAdvancedArgs = buildLlamaCppEngineArgs({
        config,
        // The budget assumed the lazy mode resolveLlamaCppLazyMode chose; a
        // mode only gezel picked must reach the engine too.
        perModel:
          effectiveLazyMode === 'on' && config.llamaCppLazyMode === undefined
            ? { ...resolvedManifestEngineConfig, lazyMode: 'on' }
            : resolvedManifestEngineConfig,
        planner:
          offloadDecision && plannerLoadModeInUse
            ? { ...offloadDecision, loadMode: plannerLoadModeInUse }
            : offloadDecision,
        kvCacheType,
        slots,
        ggufHasMtp,
        ggufRequiresUnifiedKv: ggufNeedsUnifiedKv,
        installedDraftModelPath: drafterInUse,
        // Opt-in A/B lever: `GEZEL_LLAMA_REASONING_FORMAT=none`
        // disables llama-server's chat-template output parsing so mangled
        // model output reaches `delta.content` for provider-side salvage.
        reasoningFormat: process.env.GEZEL_LLAMA_REASONING_FORMAT?.trim() || undefined,
        reasoningPreserve,
        backend: llamaBackend,
        hostCpuCount: availableCpuCount(),
        containerCpuLimit: containerCpuLimit() ?? undefined,
      });
      const visionArgs =
        nativeVisionEnabled && modelCatalogInfo?.mmprojPath
          ? [
              '--mmproj',
              modelCatalogInfo.mmprojPath,
              ...(await imageMaxTokensArgs(modelCatalogInfo.mmprojPath, resolvedAdvancedArgs)),
            ]
          : [];
      return {
        command: binary,
        args: [
          '--model',
          modelPath,
          '--host',
          '127.0.0.1',
          '--port',
          String(port),
          // Loopback binding is not a closed door. llama.cpp defaults
          // `--cors-origins` to `*` with credentials enabled, so it echoes
          // back whatever Origin it is handed — meaning any web page the user
          // has open can drive this engine and read the answer, given the
          // port. The `localhost` special value closes it: since v1.0.0 the
          // server answers 403 to any cross-origin request (other localhost
          // ports included) and to a loopback request whose Host is not a
          // loopback name (DNS rebinding). `--no-ui` drops the built-in chat
          // page; nothing in Gezel uses it (`--no-webui` is its deprecated
          // alias). The matching bearer token goes in through the environment
          // below — CORS is a browser policy and does nothing about a native
          // process opening the port directly.
          '--cors-origins',
          'localhost',
          '--no-ui',
          // --jinja: use the chat template embedded in the GGUF (or
          // an override via --chat-template). Without it, llama-server
          // falls back to a generic template that doesn't match most
          // modern models — the "silent fallback to Llama-2 format"
          // footgun we surfaced in Phase 0.
          '--jinja',
          // `--ctx-size` is the TOTAL KV cache, divided evenly across
          // `--parallel` slots — so a naive `--ctx-size N` with two
          // slots gives each turn N/2 tokens of working window. We
          // want `effectiveNumCtx` to mean "per-turn budget" (matches
          // what every doc + warning + pressure-check assumes), so
          // multiply by the slot count here. llama-server prints
          // `n_ctx_seq (X) < n_ctx_train (Y)` as a hint when the
          // per-slot value falls below the model's native max — pre-
          // fix, every multi-slot install was tripping that warning
          // and quietly running with half the context the user
          // configured. The session-level `numCtx` reported back to
          // ChatManager.checkContextPressure stays at the per-slot
          // value (it's the working window for one turn), so pressure
          // math doesn't double-count.
          '--ctx-size',
          String(effectiveNumCtx * slots),
          // v0.4.0 can use one shared KV pool when `--kv-unified` is
          // enabled (including through the raw advanced escape hatch).
          // Keep one busy slot from consuming another's promised window;
          // on the default partitioned cache this equals the partition size
          // and is intentionally a no-op.
          '--kv-unified-per-slot',
          String(effectiveNumCtx),
          // --parallel matches the ProviderQueue's `concurrency` so the
          // engine has one KV slot per request lane. Without this,
          // llama-server stays at its default 1 slot and the 2nd
          // request just blocks server-side until the 1st finishes —
          // making our lane-aware queue useless.
          '--parallel',
          String(slots),
          // --slot-save-path enables per-slot KV state save/restore via
          // POST /slots/{id}?action={save|restore}. Without this flag
          // the endpoint returns 501 and the adapter's persistence
          // calls all silently fail. Files written here are read back
          // on supervisor restart / new session for the same gezel.
          '--slot-save-path',
          slotSavePath,
          // KV-cache quantization (`kvCacheType`, computed above). Default
          // q8_0 — ~50% memory savings with essentially zero quality
          // impact — EXCEPT the Gemma family, which defaults to f16
          // because q8_0 corrupts its KV cache (see the computation site).
          // Operators override either default via `config.llamaCppKvCacheType`.
          // Both K and V get the same type; asymmetric quant is rarely
          // worth the complexity.
          '--cache-type-k',
          kvCacheType,
          '--cache-type-v',
          kvCacheType,
          // Advanced engine-launch flags: flash-attn (tri-state, forced
          // `on` under quantized KV), `--ubatch-size`, GPU/MoE/dense offload
          // (`--n-gpu-layers` / `--cpu-moe` / `--n-cpu-moe` / `--n-cpu-ffn`),
          // v0.4.0 load/lazy modes,
          // `--cache-reuse` (auto-on prefix reuse), speculative decoding,
          // and the `llamaCppExtraArgs` escape hatch. Resolved from
          // global `config` ⊕ the model's manifest `tuning.engine.llamaCpp`.
          // Computed inside the closure so a settings change is picked up
          // on the next spawn.
          ...resolvedAdvancedArgs,
          // Multimodal projector sidecar. Present only when the catalog
          // source declared `mmproj`, the installer fetched it, AND the user
          // opted this model into native vision.
          //
          // The opt-in exists because loading a projector makes llama-server
          // return 501 on slot save/restore, which latches disk-KV prefix
          // caching off for the whole process (see cache-adapter's
          // `slotActionsUnsupported`). That costs cached session resume on
          // every text turn, image or not — so it has to be a choice, not a
          // side effect of installing a model that happens to ship one.
          // `--image-max-tokens` restores the projector's own image size,
          // which llama.cpp v1.2.0 caps by default (image-max-tokens.ts).
          ...visionArgs,
          // Cap chain-of-thought length per the catalog's tuning.
          // Without this, llama-server runs `reasoning-budget=-1`
          // (Int32.MAX) and some models think themselves into silence.
          ...(reasoningBudgetTokens ? ['--reasoning-budget', String(reasoningBudgetTokens)] : []),
        ],
        diagnostics: {
          nativeRelease: effectiveEngineRelease(),
          model: modelCatalogInfo?.id ?? defaultModelId ?? 'manual-path',
          backend:
            llamaBuildMetadata?.backend ?? process.env.GEZEL_LLAMA_SERVER_BACKEND ?? 'unknown',
          upstreamRevision: llamaBuildMetadata?.revision ?? 'unknown',
          cudaArchitectures: llamaBuildMetadata?.cudaArchitectures?.join(';') ?? 'unknown',
          ...(llamaBuildMetadata?.cudaToolkit
            ? { cudaToolkit: llamaBuildMetadata.cudaToolkit }
            : {}),
          ...(llamaGpuDevice ? { gpu: llamaGpuDevice.name } : {}),
          ...(nvidiaRuntimeDevice
            ? {
                computeCapability: nvidiaRuntimeDevice.computeCapability,
                driverVersion: nvidiaRuntimeDevice.driverVersion,
              }
            : {}),
          contextPerSlot: effectiveNumCtx,
          contextTotal: effectiveNumCtx * slots,
          slots,
          kvCacheType,
          batchSize: lastArgValue(resolvedAdvancedArgs, '--batch-size') ?? 'default',
          ubatchSize: lastArgValue(resolvedAdvancedArgs, '--ubatch-size') ?? 'default',
          flashAttention: lastArgValue(resolvedAdvancedArgs, '--flash-attn') ?? 'default',
          threads: lastArgValue(resolvedAdvancedArgs, '--threads') ?? 'default',
          loadMode: lastArgValue(resolvedAdvancedArgs, '--load-mode') ?? 'default',
          specType: lastArgValue(resolvedAdvancedArgs, '--spec-type') ?? 'default',
          specDraftModel: basename(
            lastArgValue(resolvedAdvancedArgs, '--spec-draft-model') ?? 'none',
          ),
          reasoningBudgetTokens: reasoningBudgetTokens ?? 'unbounded',
          reasoningBudgetSource,
          reasoningPreserve,
          cudaGraphs: process.env.GGML_CUDA_DISABLE_GRAPHS ? 'disabled-by-env' : 'default',
        },
        env: {
          PATH: inheritedPath ? `${binDir}${delimiter}${inheritedPath}` : binDir,
          // Equivalent to `--api-key`, but out of `argv` so it does not show
          // up in `ps` on a shared machine.
          LLAMA_API_KEY: engineApiKey(),
          // A ROCm build's kernel packs, rocBLAS routing, and the AMD GPUs it
          // has no code for kept out of sight (rocm-devices.ts).
          ...rocmLaunchEnv(home, binary, llamaBuildMetadata?.backend ?? binaryBackend),
        },
        baseUrl: `http://127.0.0.1:${port}`,
      };
    },
  });

  const provider = new LlamaCppProvider({
    supervisor,
    logFile,
    slotSavePath,
    startupCrashVerdict: (incidentId) =>
      lastStartupCrash?.incidentId === incidentId ? lastStartupCrash.verdict : undefined,
    // Lets `listModels()` enumerate every installed model (not just
    // the resident one) so `/v1/models` + pickers see the full set
    // the engine pool can serve.
    ...(opts.llamaCppModels ? { modelManager: opts.llamaCppModels } : {}),
    ...(opts.arbiter ? { arbiter: opts.arbiter } : {}),
    // Pool replicas register their GPU evictor under their engine key
    // so concurrently-resident models don't clobber each other's
    // registration (and unregister cleanly on eviction). The singleton
    // path keeps the arbiter's 'default' owner.
    ...(opts.modelOverride
      ? {
          evictorOwnerId: makeEngineKey(
            'llama-cpp',
            opts.modelOverride.modelId,
            opts.modelOverride.replicaIdx,
          ),
        }
      : {}),
    ...baseProviderOpts,
    // MUST come after the spread: baseProviderOpts carries the bare
    // `patientFetch()` used by the external-baseUrl path, and later keys win.
    // Only engines WE launch get the bearer token — an external llama-server
    // is the user's, and we neither set its flags nor assume a credential.
    fetchImpl: withEngineApiKey(patientFetch(), engineApiKey()),
    // The RAM-aware admission pass may have lowered the launch from the
    // configured/default ceiling. Keep the session-side pressure checks,
    // tool budgets, and user-facing diagnostics on the exact per-slot value
    // passed to llama-server instead of falling back to the pre-clamp 65K.
    numCtx: effectiveNumCtx,
    // Weights + KV at the granted window/cache mode — the broker-ledger
    // reservation the pool should hold for this replica (M1).
    ...(plannedReservationBytes !== undefined ? { plannedReservationBytes } : {}),
    ...(plannedReservationBytes !== undefined && plannedGpuBytes !== undefined
      ? { plannedGpuBytes: Math.min(plannedGpuBytes, plannedReservationBytes) }
      : {}),
    // Same value that decides `--mmproj` above, so the wire shape and the
    // launch flag can never disagree: typed image parts are only emitted for
    // a server that was actually started with a projector.
    visionEnabled: nativeVisionEnabled,
    // Supervised slot count (RAM/KV-sized above) overrides the external
    // default; drives the queue, `--parallel`, and (via
    // `provider.queue.concurrency`) the cache adapter's slotCount.
    concurrency: slots,
    // The same number, deliberately: what we reserved KV for is what can
    // generate. Passed only on the SUPERVISED path — an external llama-server
    // owns its own `--parallel` and may be single-slot, so that path leaves
    // the width at its conservative default.
    batchMaxConcurrency: slots,
    // Catalog id surfaced via `getEffectiveModelId()` so the chat
    // manager can recover a tier-classifiable model id when neither
    // `record.model` nor `config.defaultModel['llama-cpp']` was set —
    // without this the user's session uses an auto-picked model and
    // lands in `tier:tiny`. Falls back to `defaultModelId` when the
    // catalog lookup didn't fire (explicit `llamaCppModelPath` env
    // override). Mirrors the symmetric block in `buildMlxProvider`.
    ...(modelCatalogInfo
      ? { catalogModelId: modelCatalogInfo.id }
      : defaultModelId
        ? { catalogModelId: defaultModelId }
        : {}),
  });
  providerHolder.current = provider;
  return provider;
}
