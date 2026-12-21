/**
 * What `<EnginePill>` shows: the models an app has in memory, what they work
 * on, and the memory they take.
 *
 * It is apart from {@link AiHost}, so an app that talks to models in a way of
 * its own can show it too. The shapes are those that `GezelApp.activity()` in
 * the app SDK returns, so its answer can be passed on as it stands.
 */

export interface AiActivityModel {
  readonly id: string;
  /**
   * Without one, the id is shown. It may be undefined as well as absent, as in
   * the SDK's answer, so that apps built with `exactOptionalPropertyTypes` can
   * pass that answer on too.
   */
  readonly name?: string | undefined;
  readonly state: 'loading' | 'working' | 'idle';
  /** Requests it answers now. */
  readonly running: number;
  /** Requests that wait for their turn. */
  readonly waiting: number;
  /** Requests it can answer at once. 0 while that is not known yet. */
  readonly slots: number;
  /** Set aside for it. 0 while that is not known yet. */
  readonly reservedBytes: number;
  /** When it leaves memory if nothing asks for it, in milliseconds since 1970. */
  readonly unloadsAt: number | null;
}

export interface AiActivityMemory {
  /** `vram` is a graphics card's own memory. `unified` is shared by processor and graphics. */
  readonly kind: 'vram' | 'ram' | 'unified';
  /** Held by this app's models. */
  readonly aiBytes: number;
  readonly approximate: boolean;
  /** Everything else in use. Null where the system does not say. */
  readonly otherBytes: number | null;
  readonly totalBytes: number;
}

export interface AiActivity {
  /** Only models in memory, or on their way there. */
  readonly models: readonly AiActivityModel[];
  /** Null where the system does not say. Without a model in memory, it is all other programs'. */
  readonly memory: AiActivityMemory | null;
}

/** Null when the app cannot know. Asked every few seconds, so it must not start anything. */
export type ReadAiActivity = () => Promise<AiActivity | null>;
