import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  MODEL_SERVER_FLAVORS,
  type ModelServerFlavor,
  joinModelServerModelId,
} from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client';

/**
 * `gezel run --model/--server/--effort/--trajectory`: run one request on a
 * model the caller names, and keep a record of every turn. A benchmark
 * harness (Harbor, the Harness Leaderboard) runs Gezel this way: the model
 * sits behind an OpenAI-compatible endpoint the harness meters, and the run
 * must leave an ATIF `trajectory.json` behind, even when it is cut off.
 */

/** The server's API key comes from the environment, never the command line. */
export const RUN_SERVER_KEY_ENV = 'GEZEL_SERVER_KEY';

export interface RunModelOptions {
  model?: string;
  server?: string;
  effort?: string;
  contextWindow?: string;
  serverType?: string;
  /** `--images` / `--no-images`; absent follows what the server reports. */
  images?: boolean;
}

export type RunModelPlan =
  | { kind: 'default' }
  /** `<provider>:<model>`, as the session create route takes it. */
  | { kind: 'chosen'; model: string }
  | {
      kind: 'server';
      baseUrl: string;
      modelId: string;
      contextWindow?: number;
      apiKey?: string;
      /** What the server is, so Gezel sends the fields it understands. */
      flavor?: ModelServerFlavor;
      /** Whether the model is sent images; absent follows the server's model list. */
      images?: boolean;
    };

/** What the options ask for. Throws with a sentence the person can act on. */
export function planRunModel(opts: RunModelOptions, env: NodeJS.ProcessEnv): RunModelPlan {
  const model = opts.model?.trim();
  if (opts.contextWindow !== undefined && !opts.server) {
    throw new Error("--context-window is the model's window on --server; add --server <url>.");
  }
  if (opts.serverType !== undefined && !opts.server) {
    throw new Error('--server-type says what --server is; add --server <url>.');
  }
  if (opts.images !== undefined && !opts.server) {
    throw new Error('--images and --no-images are for the model on --server; add --server <url>.');
  }
  if (opts.server !== undefined) {
    if (!model) throw new Error('--server needs --model <id>: the model id the server serves.');
    let url: URL;
    try {
      url = new URL(opts.server);
    } catch {
      throw new Error(`--server ${JSON.stringify(opts.server)} is not an address.`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('--server must be an http:// or https:// address.');
    }
    if (url.username || url.password) {
      throw new Error(`--server must not carry a password; set ${RUN_SERVER_KEY_ENV} instead.`);
    }
    let contextWindow: number | undefined;
    if (opts.contextWindow !== undefined) {
      contextWindow = Number(opts.contextWindow);
      if (!Number.isInteger(contextWindow) || contextWindow < 1024) {
        throw new Error('--context-window must be a whole number of tokens, at least 1024.');
      }
    }
    let flavor: ModelServerFlavor | undefined;
    if (opts.serverType !== undefined) {
      flavor = MODEL_SERVER_FLAVORS.find((id) => id === opts.serverType?.trim());
      if (!flavor) {
        throw new Error(`--server-type must be one of ${MODEL_SERVER_FLAVORS.join(', ')}.`);
      }
    }
    const apiKey = env[RUN_SERVER_KEY_ENV]?.trim();
    return {
      kind: 'server',
      baseUrl: url.toString().replace(/\/+$/, ''),
      modelId: model,
      ...(contextWindow ? { contextWindow } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(flavor ? { flavor } : {}),
      ...(opts.images !== undefined ? { images: opts.images } : {}),
    };
  }
  if (!model) return { kind: 'default' };
  if (model.indexOf(':') <= 0) {
    throw new Error(
      `--model ${JSON.stringify(model)} needs a provider, as in llama-cpp:<model>, or add --server <url> for a model on a server.`,
    );
  }
  return { kind: 'chosen', model };
}

export type RunServerClient = Pick<
  GezelClient,
  'listModelServers' | 'addModelServer' | 'updateModelServer'
>;

function sameAddress(a: string, b: string): boolean {
  return a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
}

/**
 * The session model for a server plan: the server is added as a model server
 * (or the one already at that address reused, with the key and window this
 * run gave), and the model is named `openai-compatible:<serverId>/<model>`.
 */
export async function ensureRunServerModel(
  client: RunServerClient,
  plan: Extract<RunModelPlan, { kind: 'server' }>,
): Promise<string> {
  const settings = {
    ...(plan.contextWindow
      ? { contextWindow: plan.contextWindow, contextWindowSource: 'person' as const }
      : {}),
    ...(plan.images !== undefined ? { images: plan.images } : {}),
  };
  const models = Object.keys(settings).length > 0 ? { [plan.modelId]: settings } : undefined;
  const { servers } = await client.listModelServers();
  const existing = servers.find((server) => sameAddress(server.baseUrl, plan.baseUrl));
  let serverId: string;
  if (existing) {
    serverId = existing.id;
    const flavor = plan.flavor && plan.flavor !== existing.flavor ? plan.flavor : undefined;
    if (plan.apiKey || models || flavor) {
      await client.updateModelServer(existing.id, {
        ...(plan.apiKey ? { apiKey: plan.apiKey } : {}),
        ...(models ? { models } : {}),
        ...(flavor ? { flavor } : {}),
      });
    }
  } else {
    const added = await client.addModelServer({
      name: new URL(plan.baseUrl).host,
      baseUrl: plan.baseUrl,
      ...(plan.apiKey ? { apiKey: plan.apiKey } : {}),
      ...(models ? { models } : {}),
      ...(plan.flavor ? { flavor: plan.flavor } : {}),
    });
    serverId = added.id;
  }
  return `openai-compatible:${joinModelServerModelId(serverId, plan.modelId)}`;
}

/**
 * Keeps `--trajectory <path>` up to date while the run goes: rewritten at
 * most every `intervalMs` as events arrive, and once more at the end. Each
 * write replaces the file whole (write, then rename), so a reader never sees
 * half of one. A write that fails is reported once and never fails the run.
 */
export class RunTrajectoryWriter {
  private readonly path: string;
  private lastWriteAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private finalWrite: Promise<void> | null = null;
  private warned = false;

  constructor(
    path: string,
    private readonly read: (settle: boolean) => Promise<unknown>,
    private readonly warn: (text: string) => void,
    private readonly intervalMs = 2000,
  ) {
    this.path = resolve(path);
  }

  /** Something happened in the run; write soon. */
  poke(): void {
    if (this.finalWrite || this.timer) return;
    const wait = Math.max(0, this.lastWriteAt + this.intervalMs - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.queueWrite(false);
    }, wait);
    this.timer.unref?.();
  }

  /**
   * The last write. `settle` waits for the turn to finish recording; a run
   * being stopped writes what it has. Later calls share the first one.
   */
  final(settle: boolean): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.finalWrite ??= this.queueWrite(settle);
    return this.finalWrite;
  }

  private queueWrite(settle: boolean): Promise<void> {
    this.writing = this.writing.then(() => this.writeOnce(settle));
    return this.writing;
  }

  private async writeOnce(settle: boolean): Promise<void> {
    this.lastWriteAt = Date.now();
    const temp = `${this.path}.${process.pid}.tmp`;
    try {
      const trajectory = await this.read(settle);
      await mkdir(dirname(this.path), { recursive: true });
      await writeFile(temp, `${JSON.stringify(trajectory, null, 2)}\n`, 'utf8');
      await rename(temp, this.path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      if (this.warned) return;
      this.warned = true;
      this.warn(
        `Could not write the trajectory to ${this.path}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  }
}
