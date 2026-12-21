import type { AppToolLoopSupport, AppTurnEvent } from '@bendyline/gezel-client/app-models';
import { readAiActivity } from './ai-activity.js';
import type { GezelApp } from './client.js';
import type { DesktopEmbeddingConnection } from './desktop-embedding.js';
import { GezelSdkError } from './errors.js';
import type { GezelLink } from './gezel-link.js';
import {
  type ModelDescriptor,
  type ModelManager,
  type PrepareModelOptions,
  createModelManager,
  describeModel,
} from './model-manager.js';
import type { RunTurnInput, RunTurnOptions, RunTurnResult } from './turn.js';
import type {
  AppAiActivity,
  AppAiActivityModel,
  ChatRequest,
  ChatResponseFor,
  RequestOptions,
} from './types.js';

export interface LinkedEmbeddingOptions {
  /** The app's own engines. Asked for when something needs them, and not before. */
  own(): Promise<DesktopEmbeddingConnection>;
  /** Null for an app that runs without the person's Gezel now. */
  link: Pick<GezelLink, 'current' | 'resume'> | null;
  /** Leave a model to the app's own engines where Gezel gives it a smaller window than this. */
  minContextWindow?: number;
  /**
   * The app runs turns too. A model that Gezel can only chat with then stays with
   * the app's own engines for both, or it would be in memory twice.
   */
  usesTurns?: boolean;
  /**
   * A model that Gezel made ready, or answered with, is asked only there until
   * the app calls `prepare` again. When Gezel closes, it fails with `gezel_away`
   * as a cloud model does. For work that must not move without the person knowing.
   */
  staysInGezel?: boolean;
}

/**
 * One set of models from two places: the person's Gezel while the link to it is
 * open, and the engines the app has itself. A model on this computer runs in
 * Gezel when Gezel has it, and in the app otherwise, so the same id works
 * whether Gezel is open or not. A cloud model of the person's Gezel has nowhere
 * else to run: without Gezel it fails with the code `gezel_away`.
 *
 * Downloads, imports and command lines stay with the app's own engines.
 */
export interface LinkedEmbedding {
  /** Both lists as one. Starts the app's own engines. */
  models(): Promise<ModelManager>;
  /** As `models().prepare`, without starting the app's engines for a model in Gezel. */
  prepare(id: string, options?: PrepareModelOptions): Promise<void>;
  chat(
    request: ChatRequest & { stream?: false },
    options?: RequestOptions,
  ): Promise<ChatResponseFor<'openai'>>;
  runTurn(input: RunTurnInput, options?: RunTurnOptions): Promise<RunTurnResult>;
  /** Of the app's own engines, and what this app asks of the person's Gezel. */
  activity(): Promise<AppAiActivity | null>;
  /** Closes what `own` answered with. The link stays with whoever made it. */
  close(): Promise<void>;
}

/** Engines that can run inside an app. Every other id belongs to the person's Gezel. */
const OWN_ENGINE = /^(?:llama-cpp|mlx|ds4|apple-foundation-models|anthropic-cli|codex-cli):/;
const COMMAND_LINE = /^(?:anthropic|codex)-cli:/;
const LISTING_LASTS_MS = 30_000;
const NO_TURNS: AppToolLoopSupport = {
  supported: false,
  transcript: 'text',
  max_tools: 0,
  reliability: 'unverified',
};

interface Listing {
  app: GezelApp;
  readAt: number;
  models: Map<string, ModelDescriptor>;
}

export function createLinkedEmbedding(options: LinkedEmbeddingOptions): LinkedEmbedding {
  const { link, minContextWindow = 0, usesTurns = false, staysInGezel = false } = options;
  let listing: Listing | null = null;
  let own: Promise<DesktopEmbeddingConnection> | null = null;
  let joined: { of: DesktopEmbeddingConnection; manager: ModelManager } | null = null;
  const asked = new Map<string, AppAiActivityModel>();
  /** Models left to Gezel, and what makes one ready here once Gezel has gone. */
  const left = new Map<string, Promise<unknown> | null>();

  const openOwn = () => {
    own ??= options.own().catch((error) => {
      own = null;
      throw error;
    });
    return own;
  };

  const isOffered = (model: ModelDescriptor) =>
    model.availability === 'available' &&
    // The app counts on these running here. Gezel can have one on a paired computer.
    !(OWN_ENGINE.test(model.id) && (model.runs_on ?? 'this-computer') !== 'this-computer') &&
    // Gezel lists its personas as models too.
    model.owned_by !== 'gezel' &&
    !COMMAND_LINE.test(model.id) &&
    !(usesTurns && OWN_ENGINE.test(model.id) && !model.tool_loop?.supported) &&
    (model.launch_context_window ?? minContextWindow) >= minContextWindow;

  /** What the person's Gezel can run now, or null while it is away. */
  const inGezel = async (isFresh = false): Promise<Listing | null> => {
    const app = (await link?.current()) ?? null;
    if (!app) return null;
    const isOld = !listing || Date.now() - listing.readAt > LISTING_LASTS_MS;
    if (listing?.app === app && !isFresh && !isOld) return listing;
    try {
      const { data } = await app.models();
      const models = data.map(describeModel).filter(isOffered);
      listing = { app, readAt: Date.now(), models: new Map(models.map((m) => [m.id, m])) };
      return listing;
    } catch {
      listing = null;
      await link?.resume();
      return null;
    }
  };

  /** The app prepared its model while Gezel had it, so here nothing was. */
  const takeBack = async (id: string, models: ModelManager) => {
    if (!left.has(id)) return;
    const ready = left.get(id) ?? models.prepare(id);
    left.set(id, ready);
    try {
      await ready;
    } catch (error) {
      left.set(id, null);
      throw error;
    }
  };

  const nowhere = (id: string, isAway: boolean) =>
    new GezelSdkError(
      isAway
        ? `${id} runs through the Gezel app, which cannot be reached now`
        : `Gezel does not offer ${id}`,
      { code: isAway ? 'gezel_away' : 'model_unavailable' },
    );

  const showing = async <T>({ id, name }: ModelDescriptor, work: () => Promise<T>): Promise<T> => {
    const entry = asked.get(id) ?? {
      id,
      name,
      state: 'working' as const,
      running: 0,
      waiting: 0,
      slots: 0,
      reservedBytes: 0,
      unloadsAt: null,
    };
    asked.set(id, entry);
    entry.running += 1;
    try {
      return await work();
    } finally {
      entry.running -= 1;
      if (entry.running === 0) asked.delete(id);
    }
  };

  /**
   * Ask Gezel, or the app's own engines. `mayRepeat` says whether a request that
   * Gezel left unanswered can be put again: a turn cannot once its tools ran.
   */
  const run = async <T>(
    id: string,
    suits: (model: ModelDescriptor) => boolean,
    ask: (app: GezelApp) => Promise<T>,
    signal: AbortSignal | undefined,
    mayRepeat: () => boolean,
  ): Promise<T> => {
    const isOwn = OWN_ENGINE.test(id);
    for (let isAgain = false; ; isAgain = true) {
      const theirs = await inGezel();
      const model = theirs?.models.get(id);
      if (!theirs || !model || !suits(model)) {
        const isLost = staysInGezel && !model && left.has(id);
        if (!isOwn || isLost) throw nowhere(id, theirs === null);
        const { app, models } = await openOwn();
        await takeBack(id, models);
        signal?.throwIfAborted();
        return ask(app);
      }
      left.set(id, null);
      try {
        return await showing(model, () => ask(theirs.app));
      } catch (error) {
        if (isAgain || signal?.aborted || !isUnanswered(error) || !mayRepeat()) throw error;
        await link?.resume();
        // Gezel is still there, so that was its answer.
        if ((await link?.current()) === theirs.app) throw error;
      }
    }
  };

  return {
    async models() {
      const mine = await openOwn();
      if (joined?.of === mine) return joined.manager;
      const { models } = mine;
      const { cancelDownload, remove, imports, commandLines } = models;
      const manager = createModelManager({
        cancellation: models.cancellation,
        prepareAvailable: true,
        preparesSeveral: true,
        async list(request) {
          const [here, theirs] = await Promise.all([models.list(request), inGezel(true)]);
          return joinModels(here, [...(theirs?.models.values() ?? [])]);
        },
        async prepare(id, request) {
          if ((await inGezel())?.models.has(id)) {
            left.set(id, null);
            return id;
          }
          const { id: ready } = await models.prepare(id, request);
          left.delete(id);
          return ready;
        },
        ...(imports ? { imports } : {}),
        ...(commandLines ? { commandLines } : {}),
        ...(cancelDownload
          ? { cancelDownload: ({ id }, request) => cancelDownload(id, request) }
          : {}),
        ...(remove ? { remove } : {}),
      });
      joined = { of: mine, manager };
      return manager;
    },

    async prepare(id, request) {
      const theirs = await inGezel();
      if (theirs?.models.has(id)) {
        left.set(id, null);
        return;
      }
      if (!OWN_ENGINE.test(id)) throw nowhere(id, theirs === null);
      await (await openOwn()).models.prepare(id, request);
      left.delete(id);
    },

    chat(request, chatOptions) {
      return run(
        request.model,
        () => true,
        (app) => app.chat(request, chatOptions),
        chatOptions?.signal,
        () => true,
      );
    },

    runTurn(input, turnOptions = {}) {
      let hasStarted = false;
      const onEvent = (event: AppTurnEvent) => {
        hasStarted = true;
        turnOptions.onEvent?.(event);
      };
      return run(
        input.model,
        ({ tool_loop }) => tool_loop?.supported === true,
        (app) => app.runTurn(input, { ...turnOptions, onEvent }),
        turnOptions.signal,
        () => !hasStarted,
      );
    },

    async activity() {
      const mine = await own?.catch(() => null);
      const answer = await readAiActivity(mine?.app ?? null);
      if (asked.size === 0) return answer;
      const inUse = [...asked.values()].map((model) => ({ ...model }));
      return { models: [...inUse, ...(answer?.models ?? [])], memory: answer?.memory ?? null };
    },

    async close() {
      const mine = await own?.catch(() => null);
      own = null;
      await joined?.manager.close();
      joined = null;
      await mine?.close();
    },
  };
}

/** No answer at all, or a permission that is no longer good. Anything else is Gezel's answer. */
function isUnanswered(error: unknown): boolean {
  const { name, status } = (error ?? {}) as { name?: unknown; status?: unknown };
  return name !== 'GezelTurnError' && (typeof status !== 'number' || status === 401);
}

function joinModels(own: ModelDescriptor[], theirs: ModelDescriptor[]): ModelDescriptor[] {
  const ready = new Map(theirs.map((model) => [model.id, inOtherHands(model)]));
  const joined = own.map((model) => {
    const other = ready.get(model.id);
    ready.delete(model.id);
    // Already in Gezel, so there is nothing to download.
    return other && model.availability !== 'available' ? other : model;
  });
  return [...joined, ...ready.values()];
}

/**
 * As the app sees it: the person removes it in Gezel, and where Gezel does not
 * say that it runs turns, nothing else of the app can.
 */
function inOtherHands(model: ModelDescriptor): ModelDescriptor {
  return { tool_loop: NO_TURNS, ...model, removable: false };
}
