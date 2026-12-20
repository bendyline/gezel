import {
  type AiCommandLine,
  type AiLibraryBuild,
  type AiLibraryChange,
  type AiLibraryFit,
  type AiLibraryModel,
  type AiLibraryState,
  type AiModelReview,
  type AiModelRunsOn,
  type AiModelSource,
  type AiModelTransfer,
  type CommandLineLibrary,
  type ModelImportLibrary,
  type ModelLibrary,
  isHuggingFacePage,
} from '../port/library.js';
import type { AiResult } from '../port/types.js';
import { AI_WIRE_LIMITS, isBoundedString } from '../port/wire.js';
import { AiHostError, type ErrorWording, createErrorTranslator } from './errors.js';
import type {
  KitModelCommandLines,
  KitModelImportReview,
  KitModelManager,
  KitModelProgress,
} from './kit-host.js';
import {
  type KitModelEntry,
  type ModelPolicy,
  boundText,
  docbenchOf,
  isSystemModel,
  labelFor,
  rankingOf,
  tokenWindow,
  toolTurnsOf,
  withoutNeverRecommended,
} from './models.js';

export interface ModelLibraryOptions {
  /** The models of a connection, which this may be the first to open. */
  readonly models: () => Promise<KitModelManager>;
  /** The app's rules for which models it recommends. */
  readonly policy?: ModelPolicy;
  readonly wording?: ErrorWording;
  /** A download was asked for and starts, such as for an app's log of them. */
  readonly onStart?: (model: AiLibraryModel) => void;
  /** A model this library added is ready, such as to choose it. */
  readonly onReady?: (model: AiLibraryModel) => void | Promise<void>;
  /** Offer models from outside the catalog, where the connection can add them. */
  readonly imports?: {
    /** Let the person choose GGUF files. Null when they cancel. */
    readonly pickFiles?: () => Promise<readonly string[] | null>;
  };
  /** Offer the command lines that the connection can ask. Their models are not on this computer. */
  readonly commandLines?: boolean;
  /** Progress reaches listeners at most this often for each model. */
  readonly progressIntervalMs?: number;
}

export interface HostModelLibrary extends ModelLibrary {
  /** Look at GGUF files that the person chose, for an app whose picker is in another process. */
  reviewFiles(paths: readonly string[]): Promise<AiResult<AiModelReview>>;
  /** Stops watching its downloads. Whoever owns the connection stops those. */
  close(): void;
}

const ENGINE_FIRST: AiModelTransfer = {
  phase: 'engine',
  bytesDone: null,
  bytesTotal: null,
  percent: null,
};

const bytesOf = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const oneOf = <T extends string>(value: unknown, known: readonly T[]): T | null =>
  known.find((candidate) => candidate === value) ?? null;
const textOf = (value: unknown, limit: number): string | null =>
  typeof value === 'string' ? boundText(value, limit) || null : null;
const word = (value: unknown) => textOf(value, AI_WIRE_LIMITS.identifierCharacters);

function transferOf(done: number | null, total: number | null): AiModelTransfer {
  return {
    phase: 'downloading',
    bytesDone: done,
    bytesTotal: total,
    percent: done !== null && total ? Math.min(100, (100 * done) / total) : null,
  };
}

function toTransfer(progress: KitModelProgress): AiModelTransfer {
  const { phase } = progress;
  const measured = transferOf(bytesOf(progress.bytesWritten), bytesOf(progress.totalBytes));
  return {
    ...measured,
    phase: phase === 'downloading' ? 'downloading' : phase === 'verifying' ? 'checking' : 'engine',
    percent:
      measured.percent ??
      (typeof progress.percent === 'number' ? Math.min(100, Math.max(0, progress.percent)) : null),
  };
}

function fitOf(value: unknown): AiLibraryFit | null {
  if (typeof value !== 'object' || value === null) return null;
  const { tier, label, detail } = value as Record<string, unknown>;
  const known = oneOf(tier, ['fits', 'fits-offload', 'tight', 'too-big']);
  const short = textOf(label, AI_WIRE_LIMITS.labelCharacters);
  if (!known || !short) return null;
  return {
    tier: known,
    label: short,
    detail: textOf(detail, AI_WIRE_LIMITS.messageCharacters) ?? '',
  };
}

function buildsOf(entry: KitModelEntry): AiLibraryBuild[] {
  if (!Array.isArray(entry.builds)) return [];
  return entry.builds.slice(0, 16).flatMap((value: unknown) => {
    const build = (value ?? {}) as Record<string, unknown>;
    const engine = word(build.engine);
    if (!isBoundedString(build.id, AI_WIRE_LIMITS.identifierCharacters, 1) || !engine) return [];
    return [
      {
        id: build.id,
        engine,
        quantization: word(build.quantization),
        downloadBytes: bytesOf(build.download_bytes),
        fit: fitOf(build.fit),
        usable: build.usable === true,
        problem: textOf(build.unusable_reason, AI_WIRE_LIMITS.messageCharacters),
      },
    ];
  });
}

function runsOnOf(entry: KitModelEntry): AiModelRunsOn | null {
  const said = oneOf(entry.runs_on, ['this-computer', 'local-network', 'cloud']);
  // A Gezel from before `runs_on` says this much.
  return said ?? (entry.locality === 'on-device' ? 'this-computer' : null);
}

function sourceOf(entry: KitModelEntry): AiModelSource {
  const said = oneOf(entry.source, [
    'catalog',
    'file',
    'server',
    'cli',
    'account',
    'system',
    'paired',
  ]);
  if (said) return said;
  if (isSystemModel(entry)) return 'system';
  return entry.locality === 'on-device' ? 'catalog' : 'account';
}

function stateOf(entry: KitModelEntry, isPaused: boolean): AiLibraryState {
  if (entry.availability === 'unavailable') return 'unavailable';
  if (entry.availability === 'downloading') return 'downloading';
  if (entry.availability === 'download-required') return isPaused ? 'paused' : 'offered';
  return 'ready';
}

/** A provider's listing as the library shows it, in the provider's order: best match first. */
export function toAiLibrary(
  entries: readonly KitModelEntry[],
  options: { readonly policy?: ModelPolicy } = {},
): AiLibraryModel[] {
  const policy = options.policy ?? {};
  const seen = new Set<string>();
  const models: AiLibraryModel[] = [];
  for (const entry of entries) {
    if (models.length >= AI_WIRE_LIMITS.modelEntries) break;
    if (!isBoundedString(entry.id, AI_WIRE_LIMITS.identifierCharacters, 1) || seen.has(entry.id))
      continue;
    const label = boundText(labelFor(entry), AI_WIRE_LIMITS.labelCharacters);
    if (!label) continue;
    seen.add(entry.id);
    const download = (entry.download ?? {}) as Record<string, unknown>;
    const state = stateOf(entry, download.state === 'paused');
    const total = bytesOf(download.total_bytes) ?? bytesOf(entry.download_bytes);
    const transfer = transferOf(bytesOf(download.bytes_written), total);
    const maker = textOf(entry.maker, AI_WIRE_LIMITS.labelCharacters);
    models.push({
      id: entry.id,
      label,
      state,
      problem:
        state === 'unavailable'
          ? textOf(entry.unavailable_reason, AI_WIRE_LIMITS.messageCharacters)
          : null,
      source: sourceOf(entry),
      runsOn: runsOnOf(entry),
      company: textOf(entry.company, AI_WIRE_LIMITS.labelCharacters),
      engine: word(entry.engine),
      quantization: word(entry.quantization),
      group: textOf(entry.group, AI_WIRE_LIMITS.labelCharacters) ?? entry.id,
      sizeBytes: bytesOf(entry.size_bytes) ?? bytesOf(entry.download_bytes),
      contextWindow: tokenWindow(entry.launch_context_window) ?? tokenWindow(entry.context_window),
      license: textOf(entry.license, AI_WIRE_LIMITS.labelCharacters),
      ...(isHuggingFacePage(entry.license_url) ? { licenseUrl: entry.license_url } : {}),
      ...(maker ? { maker } : {}),
      fit: fitOf(entry.fit),
      ...rankingOf(entry, policy),
      removable: entry.removable === true,
      shared: entry.shared === true,
      transfer:
        state === 'paused'
          ? transfer
          : state === 'downloading'
            ? { ...transfer, phase: download.state === 'verifying' ? 'checking' : 'downloading' }
            : null,
      builds: buildsOf(entry),
      ...docbenchOf(entry, policy),
      ...toolTurnsOf(entry),
    });
  }
  return withoutNeverRecommended(models, policy);
}

/** A build that was asked for before the provider lists it as a model of its own. */
function modelForBuild(models: readonly AiLibraryModel[], id: string): AiLibraryModel | null {
  for (const model of models) {
    const build = model.builds.find((candidate) => candidate.id === id);
    if (!build?.usable) continue;
    const { docbench: _docbench, ...rest } = model;
    return {
      ...rest,
      id,
      state: 'offered',
      problem: null,
      engine: build.engine,
      quantization: build.quantization,
      sizeBytes: build.downloadBytes,
      fit: build.fit,
      score: null,
      recommended: false,
      removable: false,
      shared: false,
      transfer: null,
    };
  }
  return null;
}

/** More reviews than anybody has open at once. Older ones have to be asked for again. */
const MAX_REVIEWS = 16;

function toReview(id: string, review: KitModelImportReview): AiModelReview {
  const limit = AI_WIRE_LIMITS.labelCharacters;
  const { catalogMatch } = review;
  return {
    id,
    label: textOf(review.name, limit) ?? review.engine,
    source: review.source.kind === 'local-file' ? 'file' : 'huggingface',
    author: textOf(review.author, limit),
    license: textOf(review.license, limit),
    engine: review.engine,
    choices: review.choices.slice(0, 100).map((choice) => ({
      id: choice.key,
      quantization: word(choice.quant),
      bytes: choice.sizeBytes,
      fit: fitOf(choice.fit),
    })),
    choice: review.selectedFile,
    downloadBytes: review.downloadBytes,
    checks: review.checks.map(({ status, title, detail }) => ({
      status,
      title: boundText(title, limit),
      detail: boundText(detail, AI_WIRE_LIMITS.messageCharacters),
    })),
    blocked: review.blocked,
    isHere: review.alreadyInstalled,
    catalogModel: catalogMatch
      ? {
          id: `${review.engine}:${catalogMatch.id}`,
          label: textOf(catalogMatch.name, limit) ?? catalogMatch.id,
        }
      : null,
  };
}

type KitCommandLine = Awaited<ReturnType<KitModelCommandLines['look']>>[number];

function toCommandLine({
  id,
  name,
  company,
  state,
  reason,
  models,
}: KitCommandLine): AiCommandLine {
  const limit = AI_WIRE_LIMITS.labelCharacters;
  return {
    id,
    label: boundText(name, limit),
    company: boundText(company, limit),
    state,
    problem: state === 'ready' ? null : textOf(reason, AI_WIRE_LIMITS.messageCharacters),
    models: models.map((model) => ({
      id: model.id,
      label: boundText(model.name, limit),
      contextWindow: tokenWindow(model.context_window),
      isHere: model.added,
    })),
  };
}

/** A {@link ModelLibrary} over the SDK's model manager. */
export function createModelLibrary(options: ModelLibraryOptions): HostModelLibrary {
  const translate = createErrorTranslator(options.wording);
  const interval = options.progressIntervalMs ?? 250;
  const listeners = new Set<(change: AiLibraryChange) => void>();
  const running = new Map<
    string,
    { transfer: AiModelTransfer; stop: AbortController; toldAt: number }
  >();
  /** Why the last try to add a model ended. Kept until the next one. */
  const problems = new Map<string, string>();
  let closed = false;

  const tell = (change: AiLibraryChange) => {
    for (const listener of [...listeners]) listener(change);
  };
  const settled = async <T>(act: () => Promise<T>): Promise<AiResult<T>> => {
    try {
      return { ok: true, value: await act() };
    } catch (error) {
      return { ok: false, error: translate.from(error) };
    }
  };

  const listed = async (): Promise<AiLibraryModel[]> => {
    const manager = await options.models();
    const models = toAiLibrary(
      await manager.list(),
      options.policy ? { policy: options.policy } : {},
    );
    const known = new Set(models.map(({ id }) => id));
    const asked = [...running.keys(), ...problems.keys()].filter((id) => !known.has(id));
    const builds = [...new Set(asked)].flatMap((id) => modelForBuild(models, id) ?? []);
    return [...builds, ...models].map((model) => {
      const own = running.get(model.id);
      // An engine that is prepared for a model already here is not a download to show.
      if (own && model.state !== 'ready')
        return { ...model, state: 'downloading', problem: null, transfer: own.transfer };
      const problem = problems.get(model.id);
      return problem && model.state !== 'ready' && model.state !== 'downloading'
        ? { ...model, problem }
        : model;
    });
  };

  const run = async (model: AiLibraryModel, stop: AbortController) => {
    const { id } = model;
    try {
      const manager = await options.models();
      await manager.prepare(id, {
        allowDownload: true,
        signal: stop.signal,
        onProgress(progress) {
          const own = running.get(id);
          if (!own || own.stop !== stop) return;
          own.transfer = toTransfer(progress);
          if (Date.now() - own.toldAt < interval) return;
          own.toldAt = Date.now();
          tell({ kind: 'progress', id, transfer: own.transfer });
        },
      });
      running.delete(id);
      await options.onReady?.({ ...model, state: 'ready', problem: null, transfer: null });
    } catch (error) {
      const { code, message } = translate.from(error);
      // Stopped by the person, or with the connection: neither is a problem to show.
      if (!stop.signal.aborted && code !== 'cancelled') problems.set(id, message);
    } finally {
      running.delete(id);
      if (!closed) tell({ kind: 'models' });
    }
  };

  const reviews = new Map<string, KitModelImportReview>();
  let reviewed = 0;
  const importer = async () => {
    const { imports } = await options.models();
    if (!imports)
      throw new AiHostError('unsupported', 'Models from elsewhere are added in Gezel itself.');
    return imports;
  };
  const keep = (review: KitModelImportReview): AiModelReview => {
    reviewed += 1;
    const id = `review-${reviewed}`;
    reviews.set(id, review);
    const oldest = reviews.keys().next().value;
    if (reviews.size > MAX_REVIEWS && oldest) reviews.delete(oldest);
    return toReview(id, review);
  };
  const reviewFiles = (paths: readonly string[]) =>
    settled(async () => keep(await (await importer()).reviewFiles(paths)));

  const add = (id: string) =>
    settled(async () => {
      if (running.has(id)) return null;
      const models = await listed();
      const offered = models.find((candidate) => candidate.id === id) ?? modelForBuild(models, id);
      if (!offered) throw new AiHostError('model-unavailable', 'This model is no longer offered.');
      if (running.has(id) || offered.state === 'ready') return null;
      const stop = new AbortController();
      running.set(id, { transfer: ENGINE_FIRST, stop, toldAt: 0 });
      problems.delete(id);
      options.onStart?.(offered);
      tell({ kind: 'models' });
      void run(offered, stop);
      return null;
    });

  /** Tell the app that a model which needed no download is there, and everyone else. */
  const arrived = async (id: string) => {
    const model = (await listed()).find((candidate) => candidate.id === id);
    if (model) await options.onReady?.(model);
    tell({ kind: 'models' });
  };

  const source = async () => {
    const { commandLines } = await options.models();
    if (!commandLines) throw new AiHostError('unsupported', 'Command lines cannot be used here.');
    return commandLines;
  };
  const commandLines: CommandLineLibrary = {
    look: () => settled(async () => (await (await source()).look()).map(toCommandLine)),
    add: (commandLine, model) =>
      settled(async () => {
        await arrived(await (await source()).add(commandLine, model));
        return null;
      }),
  };

  const pickFiles = options.imports?.pickFiles;
  const imports: ModelImportLibrary = {
    review: (reference, choice) =>
      settled(async () =>
        keep(await (await importer()).review(reference, choice ? { file: choice } : {})),
      ),
    ...(pickFiles
      ? {
          async pickFiles() {
            const paths = await settled(pickFiles);
            if (!paths.ok) return paths;
            return paths.value?.length ? reviewFiles(paths.value) : { ok: true, value: null };
          },
        }
      : {}),
    async add(reviewId) {
      const accepted = await settled(async () => {
        const review = reviews.get(reviewId);
        if (!review) throw new AiHostError('invalid-request', 'Look at this model again first.');
        const id = await (await importer()).confirm(review);
        reviews.delete(reviewId);
        return { id, isFile: review.source.kind === 'local-file' };
      });
      if (!accepted.ok) return accepted;
      const { id, isFile } = accepted.value;
      if (!isFile) return add(id);
      return settled(async () => {
        await arrived(id);
        return null;
      });
    },
    discard: (reviewId) =>
      settled(async () => {
        const review = reviews.get(reviewId);
        reviews.delete(reviewId);
        if (review) await (await importer()).discard(review);
        return null;
      }),
  };

  return {
    list: () => settled(listed),
    add,
    reviewFiles,
    ...(options.imports ? { imports } : {}),
    ...(options.commandLines ? { commandLines } : {}),

    cancel: (id) =>
      settled(async () => {
        const manager = await options.models();
        // Aborting first marks this as the person's own doing, not a failure.
        running.get(id)?.stop.abort();
        await manager.cancelDownload?.(id);
        return null;
      }),

    remove: (id) =>
      settled(async () => {
        const manager = await options.models();
        if (!manager.remove)
          throw new AiHostError('unsupported', 'These models are managed in Gezel itself.');
        running.get(id)?.stop.abort();
        await manager.remove(id);
        problems.delete(id);
        tell({ kind: 'models' });
        return null;
      }),

    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    close() {
      closed = true;
      for (const { stop } of running.values()) stop.abort();
      listeners.clear();
    },
  };
}
