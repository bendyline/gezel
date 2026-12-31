import {
  type ChatModelManifest,
  type RecoDevice,
  docbenchScoreFor,
  estimateManifestKvBytes,
  externalGezelModelId,
  isImportedChatModel,
  isRecommendedModel,
  localContextFloorTokens,
  modelRunsOnThisComputer,
  rateModelsForDevice,
  resolveDistributionProfile,
} from '@bendyline/gezel';
import {
  APP_TURN_MAX_TOOLS,
  type AppModel,
  type AppModelBuild,
  type AppModelDownload,
} from '@bendyline/gezel/app-models';

/**
 * A manifest's docbench result for the engine an entry runs on, in the shape
 * `/v1/models` lists it; undefined when unmeasured or stale.
 */
function docbenchEntry(manifest: ChatModelManifest, engine: string): AppModel['docbench'] {
  if (docbenchScoreFor(manifest, engine) === undefined) return undefined;
  const measured = manifest.benchmarks?.docbench?.[engine];
  if (!measured) return undefined;
  return {
    score: measured.score,
    band: measured.band,
    version: measured.version,
    families: measured.families,
  };
}

/** `{ docbench }` to spread into an entry, or nothing. */
function withDocbench(manifest: ChatModelManifest, engine: string): Pick<AppModel, 'docbench'> {
  const docbench = docbenchEntry(manifest, engine);
  return docbench ? { docbench } : {};
}
import { Hono } from 'hono';
import { KnownEnsureError, type ModelDownload, type ModelOnDisk } from '../../models/ensure.js';
import { CapacityBroker, EngineBusyError } from '../../providers/native/capacity-broker.js';
import type { AddedModel, TextClis } from '../../providers/text-cli/text-clis.js';
import { TEXT_CLI_COMPANIES, isTextCliName } from '../../providers/text-cli/types.js';
import type { ModelInfo, ProviderName } from '../../providers/types.js';
import { type MemoryProfile, detectMemoryProfileCached } from '../../system/memory.js';
import type { InferenceContext as ServiceContext } from '../inference-context.js';
import { appleSystemModel } from '../openai-compat/apple-model.js';
import { servesCallerOwnedTurns } from '../openai-compat/caller-providers.js';
import { resolveFallbackGezelId } from '../openai-compat/chat-target.js';
import { TOOL_LOOP_PROVIDERS } from '../openai-compat/tool-loop-providers.js';
import {
  type CatalogBackend,
  type CatalogBuild,
  catalogBuilds,
  catalogFacts,
  defaultBuild,
  thisBuildHost,
} from './model-builds.js';

/**
 * `/v1/models` — OpenAI-compatible model directory aggregated across
 * the user's gezels and every configured provider, plus the retrieve
 * form (`GET /v1/models/{id}`) OpenAI SDKs call after listing.
 *
 * Gezel entries use `gezel:<role>-<name>` ids and carry `name` +
 * `role` metadata for richer clients. Raw model entries use qualified
 * `<provider>:<model>` ids. Both shapes are accepted by
 * `/v1/chat/completions`; the effective fallback gezel leads the list.
 *
 * Providers that haven't been credentialed (e.g. `openai` without an
 * API key) throw on `listModels` — we swallow those silently and emit
 * what we can. The Settings UI is where users discover that a provider
 * needs setup.
 *
 * OpenRouter is left out here and in the chat route's model ids: an app would
 * see hundreds of models that spend the person's credit, and OpenRouter would
 * count the app's use as Gezel's. A gezel that runs on it still answers.
 */
const PROVIDERS_TO_ENUMERATE: readonly ProviderName[] = [
  'copilot',
  'openai',
  'anthropic',
  'anthropic-cli',
  'codex-cli',
  'ollama',
  'llama-cpp',
  'mlx',
  'ds4',
];
const LOCAL_PROVIDERS: readonly ProviderName[] = ['llama-cpp', 'mlx', 'ds4'];

/**
 * Providers whose listing runs the person's own programs: the Claude and
 * Codex command lines are executed to read their models, and Ollama's port
 * is probed (and its app possibly launched). An app listing models must not
 * set those off on a machine whose owner never chose them (2026-11-04 and
 * 2026-11-08 npm ship audits), so they are listed only once chosen.
 */
const OPT_IN_PROVIDERS: ReadonlySet<ProviderName> = new Set([
  'anthropic-cli',
  'codex-cli',
  'ollama',
]);

/** The install's provider, a gezel's own provider, or that provider's own settings. */
export function providerChosen(
  provider: ProviderName,
  config: {
    provider?: string;
    anthropicCli?: object;
    codexCli?: object;
    ollamaBaseUrl?: string;
  } | null,
  gezels: ReadonlyArray<{ provider?: string }>,
): boolean {
  if (config?.provider === provider) return true;
  if (gezels.some((gezel) => gezel.provider === provider)) return true;
  if (provider === 'anthropic-cli') return config?.anthropicCli !== undefined;
  if (provider === 'codex-cli') return config?.codexCli !== undefined;
  if (provider === 'ollama') return config?.ollamaBaseUrl !== undefined;
  return true;
}

/**
 * Whether a model listing may enumerate `provider`. Every listing an app can
 * call goes through this: Ollama's `/tags` kept running the person's Claude
 * and Codex command lines after `/v1/models` stopped (1.26313.105 audit).
 */
export function providerListable(
  provider: ProviderName,
  config: Parameters<typeof providerChosen>[1],
  gezels: Parameters<typeof providerChosen>[2],
): boolean {
  return !OPT_IN_PROVIDERS.has(provider) || providerChosen(provider, config, gezels);
}

interface V1ModelsRouteOptions {
  /** List only on-device engines plus downloadable on-device catalog entries. */
  localOnly?: boolean;
  /**
   * This machine's memory, which downloadable entries are rated against.
   * Defaults to the cached probe `/api/system/memory` reads.
   */
  memoryProfile?: () => Promise<MemoryProfile>;
  /**
   * For a host that belongs to the app calling it: the app may remove models.
   * Never on the person's own Gezel, whose models are not an app's to delete.
   */
  manage?: {
    /** Let go of a model's files before they are deleted. Throws while it answers. */
    unload(provider: CatalogBackend, model: string): Promise<void>;
  };
  /**
   * Models of the command lines that the person added (ADR 0047). They are
   * listed without starting anything.
   */
  commandLines?: Pick<TextClis, 'added' | 'remove'>;
}

type OpenAIModelEntry = AppModel;

function commandLineEntry(model: AddedModel, created: number, canManage: boolean): AppModel {
  return {
    id: `${model.cli}:${model.id}`,
    object: 'model',
    created,
    owned_by: model.cli,
    name: model.name,
    availability: 'available',
    locality: 'network',
    preparation: 'none',
    source: 'cli',
    engine: model.cli,
    runs_on: 'cloud',
    company: TEXT_CLI_COMPANIES[model.cli],
    ...(model.contextWindow ? { context_window: model.contextWindow } : {}),
    capabilities: {
      text: true,
      tools: false,
      structuredOutput: true,
      images: false,
      foregroundOnly: false,
    },
    ...(canManage ? { removable: true } : {}),
  };
}

/**
 * Engines that enforce `response_format` with a grammar: llama-server's
 * `json_schema`, and the MLX sidecar's llguidance JSON grammar
 * (`providers/mlx/python/response_format.py`). ds4 shares llama.cpp's request
 * map, but nothing here shows its server enforces a schema, so it is not
 * advertised.
 */
function enforcesResponseFormat(provider: string): boolean {
  return provider === 'llama-cpp' || provider === 'mlx';
}

function catalogCapabilities(
  manifest: ChatModelManifest,
  provider: string,
): NonNullable<AppModel['capabilities']> {
  return {
    text: true,
    tools: manifest.supportsTools,
    structuredOutput: enforcesResponseFormat(provider),
    images: false,
    foregroundOnly: false,
  };
}

/**
 * Engines whose sessions run a whole tool loop for `/v1/turns`. Apple's model
 * is one, and its entry is built by `appleSystemModel` with a text transcript.
 */
function runsToolLoop(provider: string): boolean {
  return TOOL_LOOP_PROVIDERS.has(provider);
}

/**
 * Whether this host runs `/v1/turns` on that engine. The engine kind is not
 * enough: a daemon on a machine-engine install (the default packaged setup)
 * reaches its local models through a provider that cannot, and listing them
 * as `tool_loop.supported` sent apps to a turn that was always refused.
 */
function servesToolLoop(ctx: ServiceContext, provider: ProviderName): boolean {
  return runsToolLoop(provider) && (ctx.chat.runsAppToolLoop?.(provider) ?? true);
}

/**
 * What `/v1/turns` can do on one of those engines. `unverified` because this
 * host measures no tool round trip; the daemon reports what it measured.
 */
const LOCAL_TOOL_LOOP: NonNullable<AppModel['tool_loop']> = {
  supported: true,
  transcript: 'wire',
  max_tools: APP_TURN_MAX_TOOLS,
  reliability: 'unverified',
};

const LAUNCH_WINDOW_TTL_MS = 30_000;
const launchWindows = new Map<string, { at: number; window: number | undefined }>();

/**
 * The window a model runs with here. Asked per listed model, and apps list
 * models before most requests, so an answer is kept for a short while.
 */
async function launchWindow(
  ctx: ServiceContext,
  provider: ProviderName,
  model: string,
): Promise<number | undefined> {
  if (!ctx.chat.launchContextWindow) return undefined;
  const key = `${provider}:${model}`;
  const known = launchWindows.get(key);
  if (known && Date.now() - known.at < LAUNCH_WINDOW_TTL_MS) return known.window;
  const window = await ctx.chat.launchContextWindow(provider, model).catch(() => undefined);
  launchWindows.set(key, { at: Date.now(), window });
  return window;
}

/**
 * What loading a catalog model would hold, priced as the capacity broker
 * prices it: the catalog's measured pin when it has one, else the engine's
 * estimate, plus KV at the context floor this machine launches with. ds4's
 * figure already bounds its streamed working set, so it takes no extra KV.
 */
function footprintBytes(
  { manifest, provider, source }: Omit<DownloadCandidate, 'entry'>,
  memory: MemoryProfile,
): number {
  const mmprojBytes = provider === 'llama-cpp' ? manifest.llamaCpp?.mmproj?.sizeBytes : undefined;
  const weights =
    source.residentBytes ??
    CapacityBroker.estimateResidentBytes(
      provider,
      source.approxSizeBytes,
      mmprojBytes ? { mmprojBytes } : undefined,
    );
  if (provider === 'ds4') return weights;
  const ctxTokens = localContextFloorTokens({
    totalRamBytes: memory.totalRamBytes,
    gpuVramBytes: fastGpuBytes(memory),
  });
  // MLX keeps its cache in f16; llama.cpp's default q8_0 is the helper's default.
  return (
    weights +
    estimateManifestKvBytes(manifest, {
      ctxTokens,
      ...(provider === 'mlx' ? { cacheScale: 1 } : {}),
    })
  );
}

/**
 * An integrated adapter's advertised allocation is shared system RAM, not a
 * fast pool beside it, so fit treats that host as RAM-paced (as Settings does).
 */
function fastGpuBytes(memory: MemoryProfile): number | null {
  return memory.gpuMemoryKind === 'integrated' ? null : memory.gpuVramBytes;
}

function recoDevice(memory: MemoryProfile): RecoDevice {
  return {
    platform: memory.platform,
    gpuVramBytes: fastGpuBytes(memory),
    gpuMemoryKind: memory.gpuMemoryKind,
    totalRamBytes: memory.totalRamBytes,
    usableBytes: memory.usableBytes,
    budgetBytes: memory.budgetBytes,
  };
}

function isCatalogBackend(provider: string): provider is CatalogBackend {
  return provider === 'llama-cpp' || provider === 'mlx' || provider === 'ds4';
}

interface DownloadCandidate {
  entry: OpenAIModelEntry;
  manifest: ChatModelManifest;
  provider: CatalogBackend;
  /** The engine block this entry would download. */
  source: CatalogBuild['source'];
}

/** The memory a build needs, in the shape the rating takes. */
function rateable(candidate: Omit<DownloadCandidate, 'entry'>, id: string, memory: MemoryProfile) {
  const { manifest, source, provider } = candidate;
  const docbench = docbenchScoreFor(manifest, provider);
  return {
    id,
    residentBytes: footprintBytes(candidate, memory),
    tags: manifest.tags,
    supportsTools: manifest.supportsTools,
    ...(manifest.recoScore !== undefined ? { recoScore: manifest.recoScore } : {}),
    ...(manifest.licenseClass ? { licenseClass: manifest.licenseClass } : {}),
    ...(source.quantization ? { quantization: source.quantization } : {}),
    ...(docbench !== undefined ? { docbench } : {}),
  };
}

/** Each engine's weights for a model, with how they fit this machine where that is known. */
function describeBuilds(
  manifest: ChatModelManifest,
  builds: readonly CatalogBuild[],
  memory: MemoryProfile | null,
): AppModelBuild[] {
  const idOf = ({ engine }: CatalogBuild) => `${engine}:${manifest.id}`;
  const ratings = memory
    ? rateModelsForDevice(
        builds.map((build) =>
          rateable({ manifest, provider: build.engine, source: build.source }, idOf(build), memory),
        ),
        recoDevice(memory),
      )
    : [];
  return builds.map((build) => {
    const fit = ratings.find(({ id }) => id === idOf(build))?.fit;
    const { quantization, approxSizeBytes } = build.source;
    return {
      id: idOf(build),
      engine: build.engine,
      ...(quantization ? { quantization: quantization.slice(0, 64) } : {}),
      ...(approxSizeBytes ? { download_bytes: approxSizeBytes } : {}),
      ...(fit ? { fit: { tier: fit.tier, label: fit.label, detail: fit.detail } } : {}),
      usable: build.unusable === null,
      ...(build.unusable ? { unusable_reason: build.unusable } : {}),
    };
  });
}

function describeDownload(download: ModelDownload, size: number | undefined): AppModelDownload {
  const total = download.totalBytes ?? size;
  return {
    state: download.state,
    bytes_written: download.bytesWritten,
    ...(total ? { total_bytes: total } : {}),
    ...(download.jobId ? { job_id: download.jobId } : {}),
  };
}

/** Curated order, for when this machine's memory could not be read. */
function byCuratedScore(a: DownloadCandidate, b: DownloadCandidate): number {
  const aRecommended = isRecommendedModel(a.manifest);
  const bRecommended = isRecommendedModel(b.manifest);
  if (aRecommended !== bRecommended) return aRecommended ? -1 : 1;
  const score = (b.manifest.recoScore ?? 0) - (a.manifest.recoScore ?? 0);
  return score || (a.entry.name ?? a.entry.id).localeCompare(b.entry.name ?? b.entry.id);
}

/**
 * Downloadable models, each rated against this machine (`fit`,
 * `recommendation`) and listed best first. A model too big to run here stays
 * listed with `fit.tier: 'too-big'` and a 0 score, so a client decides
 * whether to hide it.
 */
async function downloadableCatalogEntries(
  items: Awaited<ReturnType<ServiceContext['catalog']['list']>>,
  created: number,
  existingIds: ReadonlySet<string>,
  memory: MemoryProfile | null,
  toolLoop: (provider: ProviderName) => boolean,
  downloads: ReadonlyMap<string, ModelDownload>,
): Promise<OpenAIModelEntry[]> {
  const host = thisBuildHost();
  /** Builds somebody chose over the default one. Listed, but not rated against other models. */
  const chosen: OpenAIModelEntry[] = [];
  const candidates = items.flatMap<DownloadCandidate>((item) => {
    const manifest = item.manifest;
    if (manifest.kind !== 'chat-model') return [];
    const all = catalogBuilds(manifest, host);
    const suggested = defaultBuild(all, host);
    const builds = describeBuilds(manifest, all, memory);
    return all.flatMap<DownloadCandidate>(({ engine: provider, source }) => {
      const id = `${provider}:${manifest.id}`;
      const download = downloads.get(id);
      const isSuggested = provider === suggested?.engine;
      if (existingIds.has(id) || !(isSuggested || download)) return [];
      const bytes = source.approxSizeBytes ?? manifest.approxSizeBytes;
      const entry: OpenAIModelEntry = {
        id,
        object: 'model',
        created,
        owned_by: provider,
        name: manifest.name,
        availability: download && download.state !== 'paused' ? 'downloading' : 'download-required',
        preparation: 'app-download',
        reason_code: 'model_download_required',
        recovery_actions: ['prepare'],
        locality: 'on-device',
        download_bytes: bytes,
        ...(manifest.contextWindow ? { context_window: manifest.contextWindow } : {}),
        capabilities: catalogCapabilities(manifest, provider),
        ...(toolLoop(provider) ? { tool_loop: LOCAL_TOOL_LOOP } : {}),
        ...withDocbench(manifest, provider),
        ...catalogFacts(manifest),
        runs_on: 'this-computer',
        engine: provider,
        ...(source.quantization ? { quantization: source.quantization.slice(0, 64) } : {}),
        builds,
        ...(download ? { download: describeDownload(download, bytes) } : {}),
      };
      if (isSuggested) return [{ manifest, provider, source, entry }];
      const fit = builds.find((build) => build.id === id)?.fit;
      chosen.push({ ...entry, ...(fit ? { fit } : {}) });
      return [];
    });
  });
  if (candidates.length === 0) return chosen;
  if (!memory) return [...chosen, ...candidates.sort(byCuratedScore).map(({ entry }) => entry)];

  const rated = candidates.map((candidate) => rateable(candidate, candidate.entry.id, memory));
  const entries = new Map(candidates.map(({ entry }) => [entry.id, entry]));
  const device = recoDevice(memory);
  // A second ranking, for document work, only when anything is measured:
  // otherwise every model would tie and the field would say nothing.
  const forDocuments = rated.some((model) => model.docbench !== undefined)
    ? new Map(
        rateModelsForDevice(rated, device, { quality: 'docbench' }).map((rating) => [
          rating.id,
          { score: rating.score, recommended: rating.recommended },
        ]),
      )
    : null;
  const suggestions = rateModelsForDevice(rated, device).flatMap((rating) => {
    const entry = entries.get(rating.id);
    if (!entry) return [];
    const docbenchRecommendation = forDocuments?.get(rating.id);
    return [
      {
        ...entry,
        fit: { tier: rating.fit.tier, label: rating.fit.label, detail: rating.fit.detail },
        recommendation: { score: rating.score, recommended: rating.recommended },
        ...(docbenchRecommendation ? { docbench_recommendation: docbenchRecommendation } : {}),
      },
    ];
  });
  return [...chosen, ...suggestions];
}

/** Who gets what a model of a hosted provider is asked. */
const COMPANIES: Partial<Record<ProviderName, string>> = {
  copilot: 'GitHub',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  ollama: 'Ollama',
};

/**
 * What an app must know to offer a model that Gezel reaches by account or on a
 * server: whose it is, its name, and what it can do. Its own company's name
 * for it, as nothing else names it. `tools` says that a caller's tools reach
 * it over `/v1/chat/completions`.
 */
function hostedFacts(
  provider: ProviderName,
  model: ModelInfo,
  runsOn: AppModel['runs_on'],
): Partial<AppModel> {
  const isHere = runsOn === 'this-computer';
  const company = runsOn === 'cloud' ? COMPANIES[provider] : undefined;
  return {
    name: model.name,
    availability: 'available',
    preparation: 'none',
    locality: isHere ? 'on-device' : 'network',
    ...(company ? { company } : {}),
    capabilities: {
      text: true,
      tools: provider === 'copilot' ? false : (model.supportsTools ?? provider !== 'ollama'),
      // Ollama's `format` is a grammar on its own engine. Its hosted models are not checked.
      structuredOutput: model.structuredOutput ?? (provider === 'ollama' && isHere),
      images: false,
      foregroundOnly: false,
    },
  };
}

/** Where an entry's model comes from and runs, so no app has to read that off its id. */
function origin(
  provider: ProviderName,
  model: string,
  config: { ollamaBaseUrl?: string } | null,
): Pick<AppModel, 'source' | 'runs_on' | 'engine'> {
  if (provider === 'llama-cpp' || provider === 'mlx' || provider === 'ds4')
    return { source: 'catalog', runs_on: 'this-computer', engine: provider };
  if (provider === 'ollama') {
    const ollamaBaseUrl = config?.ollamaBaseUrl;
    const isHere = modelRunsOnThisComputer(provider, model, ollamaBaseUrl ? { ollamaBaseUrl } : {});
    // A hosted Ollama model answers from its servers, through a local address.
    const isHosted =
      !isHere &&
      modelRunsOnThisComputer(provider, undefined, ollamaBaseUrl ? { ollamaBaseUrl } : {});
    return {
      source: 'server',
      runs_on: isHere ? 'this-computer' : isHosted ? 'cloud' : 'local-network',
    };
  }
  return { source: 'account', runs_on: 'cloud' };
}

/** What is known of an installed model beyond what its engine lists. */
function installedFacts(
  manifest: ChatModelManifest | undefined,
  onDisk: ModelOnDisk | undefined,
  memory: MemoryProfile | null,
  canManage: boolean,
): Partial<AppModel> {
  return {
    ...(manifest ? catalogFacts(manifest) : {}),
    ...(manifest && !isImportedChatModel(manifest)
      ? { builds: describeBuilds(manifest, catalogBuilds(manifest), memory) }
      : {}),
    ...(onDisk
      ? {
          size_bytes: onDisk.sizeBytes,
          shared: onDisk.shared,
          ...(onDisk.quantization ? { quantization: onDisk.quantization.slice(0, 64) } : {}),
          ...(canManage ? { removable: !onDisk.shared } : {}),
        }
      : {}),
  };
}

/**
 * The gezels a caller-owned turn may run on: not one whose provider is an
 * agent CLI, which the chat routes refuse. A gezel whose provider cannot be
 * resolved stays listed; its request reports the real problem.
 */
export async function servableGezelIds(
  ctx: Pick<ServiceContext, 'chat'>,
  gezels: ReadonlyArray<{ id: string }>,
): Promise<Set<string>> {
  const resolve = ctx.chat.providerForGezel?.bind(ctx.chat);
  const verdicts = await Promise.all(
    gezels.map(async (gezel) => {
      const provider = resolve ? await resolve(gezel.id).catch(() => null) : null;
      return provider === null || servesCallerOwnedTurns(provider) ? gezel.id : null;
    }),
  );
  return new Set(verdicts.filter((id): id is string => id !== null));
}

async function buildModelEntries(
  ctx: ServiceContext,
  created: number,
  options: V1ModelsRouteOptions,
): Promise<OpenAIModelEntry[]> {
  // Advertise every gezel as a selectable OpenAI "model". Keep the
  // effective fallback first because a number of generic clients pick
  // the first entry by default. Role + name form the human-readable
  // routing id; `gezel_id` remains stable metadata for richer integrations.
  const config = options.localOnly ? null : await ctx.store.readConfig().catch(() => null);
  const gezels =
    options.localOnly || !ctx.store.listGezels ? [] : await ctx.store.listGezels().catch(() => []);
  let gezelEntries: OpenAIModelEntry[] = [];
  if (!options.localOnly && ctx.store.listGezels) {
    const fallbackGezelId = await resolveFallbackGezelId(
      ctx,
      config?.openaiEndpoints?.servingGezelId,
    );
    const servable = await servableGezelIds(ctx, gezels);
    gezelEntries = gezels
      .filter((gezel) => servable.has(gezel.id))
      .sort((a, b) => {
        if (a.id === fallbackGezelId) return -1;
        if (b.id === fallbackGezelId) return 1;
        return a.name.localeCompare(b.name);
      })
      .map<OpenAIModelEntry>((gezel) => ({
        id: externalGezelModelId(gezel),
        object: 'model',
        created,
        owned_by: 'gezel',
        gezel_id: gezel.id,
        name: gezel.name,
        ...(gezel.role ? { role: gezel.role } : {}),
        ...(gezel.id === fallbackGezelId ? { is_fallback: true } : {}),
      }));
  }

  const catalogItems = await ctx.catalog.list('chat-model').catch(() => []);
  // An installed model carries the capabilities its catalog entry
  // advertised before download; a model with no entry stays unflagged
  // rather than guessing its tools or images support.
  const manifests = new Map<string, ChatModelManifest>();
  for (const item of catalogItems)
    if (item.manifest.kind === 'chat-model') manifests.set(item.manifest.id, item.manifest);
  const providers = (options.localOnly ? LOCAL_PROVIDERS : PROVIDERS_TO_ENUMERATE).filter(
    (provider) =>
      (provider !== 'mlx' || resolveDistributionProfile().pythonProvisioning !== 'frozen-only') &&
      servesCallerOwnedTurns(provider) &&
      providerListable(provider, config, gezels),
  );
  const [memory, onDisk, downloads] = await Promise.all([
    (options.memoryProfile ?? (() => detectMemoryProfileCached()))().catch(() => null),
    ctx.ensureModel.installed().catch(() => []),
    ctx.ensureModel.downloads().catch(() => []),
  ]);
  const files = new Map(onDisk.map((model) => [model.modelId, model]));
  const canManage = options.manage !== undefined;
  const buckets = await Promise.all(
    providers.map(async (provider) => {
      try {
        const models = await ctx.chat.listModelsForProvider(provider);
        const windows = runsToolLoop(provider)
          ? await Promise.all(models.map((m) => launchWindow(ctx, provider, m.id)))
          : [];
        return models.map<OpenAIModelEntry>((m, index) => ({
          ...(isCatalogBackend(provider)
            ? {}
            : hostedFacts(provider, m, origin(provider, m.id, config).runs_on)),
          id: `${provider}:${m.id}`,
          object: 'model' as const,
          created,
          owned_by: provider,
          // The name the download list showed. Without it an app can only show
          // the id, so "Qwen 3.5 (0.8B, Q4)" turned into "qwen3.5-0.8b-q4" the
          // moment it finished downloading. The catalog's name, not the
          // provider's: a provider decorates its own with size and context.
          ...(manifests.has(m.id) ? { name: manifests.get(m.id)!.name } : {}),
          ...(isCatalogBackend(provider)
            ? {
                availability: 'available' as const,
                locality: 'on-device' as const,
                preparation: 'app-download' as const,
              }
            : {}),
          ...(m.contextWindow ? { context_window: m.contextWindow } : {}),
          ...(windows[index] ? { launch_context_window: windows[index] } : {}),
          ...(servesToolLoop(ctx, provider) ? { tool_loop: LOCAL_TOOL_LOOP } : {}),
          ...(m.supportsReasoning ? { supports_reasoning: true } : {}),
          ...(enforcesResponseFormat(provider) && manifests.has(m.id)
            ? { capabilities: catalogCapabilities(manifests.get(m.id)!, provider) }
            : {}),
          ...(manifests.has(m.id) ? withDocbench(manifests.get(m.id)!, provider) : {}),
          ...origin(provider, m.id, config),
          ...(isCatalogBackend(provider)
            ? installedFacts(
                manifests.get(m.id),
                files.get(`${provider}:${m.id}`),
                memory,
                canManage,
              )
            : {}),
        }));
      } catch {
        // Provider not configured / not available on this host —
        // skip silently rather than failing the whole listing.
        return [];
      }
    }),
  );
  const availableEntries = buckets.flat();
  const existingIds = new Set([...gezelEntries, ...availableEntries].map((entry) => entry.id));
  const downloadable = await downloadableCatalogEntries(
    catalogItems,
    created,
    existingIds,
    memory,
    (provider) => servesToolLoop(ctx, provider),
    new Map(downloads.map((download) => [download.modelId, download])),
  );
  const apple = await appleSystemModel(created);
  const commandLines = ((await options.commandLines?.added()) ?? []).map((model) =>
    commandLineEntry(model, created, canManage),
  );
  return [...gezelEntries, ...apple, ...availableEntries, ...commandLines, ...downloadable];
}

export function v1ModelsRoutes(ctx: ServiceContext, options: V1ModelsRouteOptions = {}): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const created = Math.floor(Date.now() / 1000);
    const data = await buildModelEntries(ctx, created, options);
    return c.json({ object: 'list', data });
  });

  // Retrieve form. The `{.+}` pattern keeps colons and slashes inside
  // the id (model ids like `ollama:llama3.1:8b` carry both).
  app.get('/:id{.+}', async (c) => {
    const id = c.req.param('id');
    const created = Math.floor(Date.now() / 1000);
    const entries = await buildModelEntries(ctx, created, options);
    const found = entries.find((m) => m.id === id);
    if (!found) {
      return c.json(
        {
          error: {
            message: `Model "${id}" not found — see GET /v1/models for the available ids.`,
            type: 'invalid_request_error',
            code: 'model_not_found',
          },
        },
        404,
      );
    }
    return c.json(found);
  });

  const { manage } = options;
  if (manage) {
    app.delete('/:id{.+}', async (c) => {
      const id = c.req.param('id');
      const failed = (status: 400 | 404 | 409, code: string, message: string) =>
        c.json({ error: { message, type: 'invalid_request_error', code } }, status);
      const [provider = '', ...rest] = id.split(':');
      const model = rest.join(':');
      if (isTextCliName(provider) && (await options.commandLines?.remove(provider, model)))
        return c.body(null, 204);
      if (!isCatalogBackend(provider) || !model)
        return failed(404, 'unknown_model', `"${id}" is not a model Gezel keeps files for.`);
      try {
        await manage.unload(provider, model);
        await ctx.ensureModel.remove(id);
      } catch (error) {
        if (error instanceof EngineBusyError)
          return failed(409, 'model_busy', 'This model is answering. Try again when it is done.');
        if (error instanceof KnownEnsureError)
          return failed(error.code === 'unknown_model' ? 404 : 409, error.code, error.message);
        throw error;
      }
      return c.body(null, 204);
    });
  }

  return app;
}
