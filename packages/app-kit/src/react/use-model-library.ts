import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AiLibraryModel,
  CommandLineLibrary,
  ModelImportLibrary,
  ModelLibrary,
} from '../port/library.js';

export interface ModelLibraryState {
  /** Null until the first answer. */
  readonly models: readonly AiLibraryModel[] | null;
  /** Why the list could not be read, or the last thing asked for was refused. */
  readonly problem: string | null;
  /** Models from outside the catalog. Null where the app offers none. */
  readonly imports: ModelImportLibrary | null;
  /** Command lines as a source of models. Null where the app offers none. */
  readonly commandLines: CommandLineLibrary | null;
  refresh(): Promise<void>;
  /** Add a model or a build. Answers whether it started. */
  add(id: string): Promise<boolean>;
  cancel(id: string): Promise<boolean>;
  remove(id: string): Promise<boolean>;
}

/** A library's models, kept up to date, and what can be done with them. */
export function useModelLibrary(library: ModelLibrary): ModelLibraryState {
  const [models, setModels] = useState<readonly AiLibraryModel[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Only the latest of several overlapping reads may answer. */
  const reading = useRef(0);

  const refresh = useCallback(async () => {
    reading.current += 1;
    const turn = reading.current;
    const result = await library.list();
    if (turn !== reading.current) return;
    if (result.ok) setModels(result.value);
    else setProblem(result.error.message);
  }, [library]);

  useEffect(() => {
    setModels(null);
    setProblem(null);
    void refresh();
    const stop = library.onChange((change) => {
      if (change.kind === 'models') {
        void refresh();
        return;
      }
      const { id, transfer } = change;
      setModels(
        (current) =>
          current?.map((model) =>
            model.id === id && model.state !== 'ready'
              ? { ...model, state: 'downloading', problem: null, transfer }
              : model,
          ) ?? null,
      );
    });
    return () => {
      reading.current += 1;
      stop();
    };
  }, [library, refresh]);

  const act = useCallback(
    async (action: 'add' | 'cancel' | 'remove', id: string) => {
      setProblem(null);
      const result = await library[action](id);
      if (!result.ok) setProblem(result.error.message);
      return result.ok;
    },
    [library],
  );
  return {
    models,
    problem,
    imports: library.imports ?? null,
    commandLines: library.commandLines ?? null,
    refresh,
    add: useCallback((id) => act('add', id), [act]),
    cancel: useCallback((id) => act('cancel', id), [act]),
    remove: useCallback((id) => act('remove', id), [act]),
  };
}
