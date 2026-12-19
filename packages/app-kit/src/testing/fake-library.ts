import type {
  AiCommandLine,
  AiLibraryChange,
  AiLibraryModel,
  AiModelReview,
  AiModelTransfer,
  ModelImportLibrary,
  ModelLibrary,
} from '../port/library.js';
import type { AiError } from '../port/types.js';

/** An in-memory {@link ModelLibrary} for an app's interface tests. */
export interface FakeModelLibrary extends ModelLibrary {
  /** What was asked for, such as `add llama-cpp:a`. */
  readonly calls: readonly string[];
  setModels(models: readonly AiLibraryModel[]): void;
  progress(id: string, transfer: AiModelTransfer): void;
  /** End a download: the model is ready, or `problem` says why not. */
  finish(id: string, problem?: string): void;
  /** Refuse the next call that changes something. */
  refuseNext(error: AiError): void;
}

/** An offered catalog model, with what a test does not care about filled in. */
export function fakeLibraryModel(model: Partial<AiLibraryModel> & { id: string }): AiLibraryModel {
  return {
    label: model.id,
    state: 'offered',
    problem: null,
    source: 'catalog',
    runsOn: 'this-computer',
    company: null,
    engine: 'llama-cpp',
    quantization: null,
    group: model.id,
    sizeBytes: null,
    contextWindow: null,
    license: null,
    fit: null,
    score: null,
    recommended: false,
    removable: model.state === 'ready',
    shared: false,
    transfer: null,
    builds: [],
    ...model,
  };
}

const NOTHING_YET: AiModelTransfer = {
  phase: 'downloading',
  bytesDone: null,
  bytesTotal: null,
  percent: null,
};

export interface FakeImports {
  /** Answers `review`. The picker answers with `files`, or cancels without it. */
  readonly review: (reference: string, choice?: string) => AiModelReview;
  readonly files?: AiModelReview | null;
}

export function createFakeModelLibrary(
  initial: readonly AiLibraryModel[] = [],
  imported?: FakeImports,
  commandLines?: readonly AiCommandLine[],
): FakeModelLibrary {
  let models = [...initial];
  let refusal: AiError | null = null;
  const calls: string[] = [];
  const listeners = new Set<(change: AiLibraryChange) => void>();
  const tell = (change: AiLibraryChange) => {
    for (const listener of [...listeners]) listener(change);
  };
  const change = (id: string, next: Partial<AiLibraryModel>) => {
    const known = models.some((model) => model.id === id);
    // A build becomes a model of its own once it is asked for.
    const parent = models.find(({ builds }) => builds.some((build) => build.id === id));
    const build = parent?.builds.find((candidate) => candidate.id === id);
    if (!known && parent && build) {
      const { engine, quantization, downloadBytes: sizeBytes } = build;
      models = [...models, { ...parent, id, engine, quantization, sizeBytes, recommended: false }];
    }
    models = models.map((model) => (model.id === id ? { ...model, ...next } : model));
    tell({ kind: 'models' });
  };
  const act = async (call: string, run: () => void) => {
    calls.push(call);
    if (refusal) {
      const error = refusal;
      refusal = null;
      return { ok: false as const, error };
    }
    run();
    return { ok: true as const, value: null };
  };
  return {
    calls,
    ...(imported
      ? {
          imports: {
            async review(reference, choice) {
              calls.push(['review', reference, choice].filter(Boolean).join(' '));
              return { ok: true, value: imported.review(reference, choice) };
            },
            ...(imported.files === undefined
              ? {}
              : {
                  async pickFiles() {
                    calls.push('pick files');
                    return { ok: true as const, value: imported.files ?? null };
                  },
                }),
            add: (id) => act(`accept ${id}`, () => {}),
            discard: (id) => act(`discard ${id}`, () => {}),
          } satisfies ModelImportLibrary,
        }
      : {}),
    ...(commandLines
      ? {
          commandLines: {
            async look() {
              calls.push('look for command lines');
              return { ok: true as const, value: commandLines };
            },
            add: (commandLine: string, id: string) =>
              act(`add ${commandLine} ${id}`, () => {
                const line = commandLines.find((candidate) => candidate.id === commandLine);
                const label = line?.models.find((model) => model.id === id)?.label ?? id;
                const added = fakeLibraryModel({
                  id: `${commandLine}:${id}`,
                  label,
                  state: 'ready',
                  source: 'cli',
                  runsOn: 'cloud',
                  company: line?.company ?? null,
                  engine: commandLine,
                });
                models = [...models, added];
                tell({ kind: 'models' });
              }),
          },
        }
      : {}),
    list: async () => ({ ok: true, value: models }),
    add: (id) =>
      act(`add ${id}`, () =>
        change(id, { state: 'downloading', problem: null, transfer: NOTHING_YET }),
      ),
    cancel: (id) => act(`cancel ${id}`, () => change(id, { state: 'paused' })),
    remove: (id) =>
      act(`remove ${id}`, () => change(id, { state: 'offered', transfer: null, removable: false })),
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setModels(next) {
      models = [...next];
      tell({ kind: 'models' });
    },
    progress: (id, transfer) => tell({ kind: 'progress', id, transfer }),
    finish: (id, problem) =>
      change(
        id,
        problem
          ? { state: 'paused', problem }
          : { state: 'ready', transfer: null, removable: true, recommended: false },
      ),
    refuseNext(error) {
      refusal = error;
    },
  };
}
