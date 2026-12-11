/**
 * Model servers: the configured OpenAI-compatible servers, their keys and
 * their live connections. The only writer of `config.modelServers`.
 *
 * - A connection is built per server and rebuilt when anything it was built
 *   from changes (address, server type, certificate, key, model settings);
 *   sessions on the old one rebind on their next send.
 * - The strictest security level refuses any server not on this computer,
 *   whatever its "Restrict personal or cloud data" switch says. These
 *   providers never pass through `ChatManager.ensureProvider`, so the check
 *   lives here.
 * - The key lives in the secret store (`{ kind: 'modelServer' }`), is never
 *   returned, and must be re-entered (or cleared) when the address moves to
 *   another origin.
 * - A list in config.json that no longer parses is never written over.
 */
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import {
  type GezelConfig,
  type ModelServer,
  type ModelServerFlavor,
  type ModelServerModelSettings,
  type ModelServerModelSettingsPatch,
  type ModelServerProbe,
  type ModelServerProbeStage,
  ModelServerSchema,
  createLogger,
  modelServerIdFromName,
  modelServerIsOnThisComputer,
  modelServerRestrictsPersonalData,
  normalizeModelServerBaseUrl,
  resolveSecurityPolicy,
  sameModelServerOrigin,
  splitModelServerModelId,
} from '@bendyline/gezel';
import { buildModelServerConnection } from '@bendyline/gezel-inference/internal/providers/openai-compatible/build-provider';
import type { ServerCertificateInfo } from '@bendyline/gezel-inference/internal/providers/openai-compatible/certificate';
import type {
  ModelServerConnection,
  OpenAICompatibleProvider,
} from '@bendyline/gezel-inference/internal/providers/openai-compatible/provider';
import type { SecretStore } from '@bendyline/gezel-inference/internal/secrets/types';
import { gezelPaths } from '@bendyline/gezel/paths';
import type { Store } from '../../fs/store.js';
import { neverReachableKind } from '../../utils/ssrf.js';

const log = createLogger('model-servers');

/** A failure the person can act on; routes answer it as 400/409 with the message. */
export class ModelServerConfigError extends Error {
  readonly isActionable = true;
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = 'ModelServerConfigError';
  }
}

export interface ModelServerInput {
  name: string;
  baseUrl: string;
  flavor?: ModelServerFlavor;
  /** A new key; `null` clears the stored one; absent leaves it. */
  apiKey?: string | null;
  concurrency?: number | null;
  /** The person's choice; `null` returns it to following the address. */
  restrictPersonalData?: boolean | null;
  /**
   * The SHA-256 fingerprint of a self-signed certificate the person confirmed
   * after Test showed it. The certificate itself is read from the server
   * again here, and stored only when it still matches.
   */
  confirmCertificate?: string | null;
  /**
   * Per-model settings, merged by model id and field: a `null` entry removes
   * the model's settings, a `null` field clears that field.
   */
  models?: Record<string, ModelServerModelSettingsPatch | null>;
}

export interface ModelServerDeps {
  store: Pick<Store, 'readConfig' | 'writeConfig' | 'historyManager'>;
  secrets: SecretStore;
  home: string;
  /** Test seams. */
  baseFetch?: typeof fetch;
  readCertificate?: (baseUrl: string) => Promise<ServerCertificateInfo | null>;
  resolveHost?: (host: string) => Promise<string[]>;
}

export class ModelServerRegistry {
  private readonly connections = new Map<
    string,
    { fingerprint: string; connection: ModelServerConnection }
  >();
  private mutations: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: ModelServerDeps) {}

  /** Called after every change, so caches of listed models can drop. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async list(): Promise<ModelServer[]> {
    return (await this.deps.store.readConfig()).modelServers ?? [];
  }

  async get(id: string): Promise<ModelServer | undefined> {
    return (await this.list()).find((server) => server.id === id);
  }

  async hasKey(id: string): Promise<boolean> {
    const key = await this.deps.secrets
      .get({ kind: 'modelServer', serverId: id })
      .catch(() => null);
    return typeof key === 'string' && key.length > 0;
  }

  /** The size the person gave a server's model ("27B"), for its tier. */
  async parameterSizeFor(fullModelId: string | undefined): Promise<string | undefined> {
    const ref = splitModelServerModelId(fullModelId);
    if (!ref) return undefined;
    return (await this.get(ref.serverId))?.models?.[ref.modelId]?.parameterSize;
  }

  /** Whether the strictest security level lets this server answer. */
  allowedByPolicy(config: GezelConfig, server: ModelServer): boolean {
    return resolveSecurityPolicy(config).allowExternalChat || modelServerIsOnThisComputer(server);
  }

  /** The provider for a `<serverId>/<model>` id. Throws an error a person can act on. */
  async providerFor(fullModelId: string | undefined): Promise<OpenAICompatibleProvider> {
    const ref = splitModelServerModelId(fullModelId);
    if (!ref) {
      throw new ModelServerConfigError(
        'No model server model is chosen. Pick one in Settings, or in the gezel’s model setting.',
      );
    }
    const config = await this.deps.store.readConfig();
    const server = config.modelServers?.find((s) => s.id === ref.serverId);
    if (!server) {
      throw new ModelServerConfigError(
        `The model server "${ref.serverId}" is no longer set up. Choose another model, or add the server again in Settings → Model servers.`,
        404,
      );
    }
    if (!this.allowedByPolicy(config, server)) {
      throw new ModelServerConfigError(
        `Security policy: only model servers on this computer may be used at this security level ("${server.name}" is at another address). Raise the level in Settings → Security & compliance, or choose another model.`,
        409,
      );
    }
    const connection = await this.connectionFor(server);
    return connection.provider(ref.modelId);
  }

  /** Every usable server's models, for pickers. A server that cannot answer adds none. */
  async listModelInfos(signal?: AbortSignal) {
    const config = await this.deps.store.readConfig();
    const servers = (config.modelServers ?? []).filter((s) => this.allowedByPolicy(config, s));
    const listed = await Promise.all(
      servers.map(async (server) => {
        try {
          return await (await this.connectionFor(server)).listModelInfos(signal);
        } catch (err) {
          log.info(
            `${server.id}: model list unavailable: ${err instanceof Error ? err.message : String(err)}`,
          );
          return [];
        }
      }),
    );
    return listed.flat();
  }

  /** The live connection for a saved server, rebuilt when its settings or key changed. */
  async connectionFor(server: ModelServer): Promise<ModelServerConnection> {
    const apiKey =
      (await this.deps.secrets
        .get({ kind: 'modelServer', serverId: server.id })
        .catch(() => null)) ?? undefined;
    const fingerprint = connectionFingerprint(server, apiKey);
    const cached = this.connections.get(server.id);
    if (cached?.fingerprint === fingerprint && !cached.connection.isDisposed) {
      return cached.connection;
    }
    if (cached) void cached.connection.dispose();
    const connection = buildModelServerConnection({
      server,
      apiKey,
      onLearnedContextWindow: (modelId, tokens) => {
        void this.learnContextWindow(server.id, modelId, tokens).catch((err) =>
          log.warn(`${server.id}: could not save the context window of ${modelId}: ${String(err)}`),
        );
      },
      ...(this.deps.baseFetch ? { baseFetch: this.deps.baseFetch } : {}),
    });
    this.connections.set(server.id, { fingerprint, connection });
    return connection;
  }

  /** A connection for a server that is not saved yet (Test before Save). Never cached. */
  draftConnection(server: ModelServer, apiKey: string | undefined): ModelServerConnection {
    return buildModelServerConnection({
      server,
      apiKey,
      ...(this.deps.baseFetch ? { baseFetch: this.deps.baseFetch } : {}),
    });
  }

  async add(input: ModelServerInput): Promise<ModelServer> {
    return this.mutate(async (servers) => {
      const baseUrl = await this.checkedAddress(input.baseUrl);
      const id = modelServerIdFromName(
        input.name,
        servers.map((s) => s.id),
      );
      const server = ModelServerSchema.parse({
        id,
        name: input.name.trim(),
        baseUrl,
        flavor: input.flavor ?? 'generic',
        ...(typeof input.restrictPersonalData === 'boolean'
          ? { restrictPersonalData: input.restrictPersonalData }
          : {}),
        ...(typeof input.concurrency === 'number' ? { concurrency: input.concurrency } : {}),
        ...(input.models ? { models: mergeModels(undefined, input.models) } : {}),
      });
      if (input.confirmCertificate) {
        server.tlsCertificate = await this.confirmedCertificate(baseUrl, input.confirmCertificate);
      }
      if (input.apiKey) {
        await this.deps.secrets.set({ kind: 'modelServer', serverId: id }, input.apiKey);
      }
      await this.logChange(
        'model-server.added',
        server,
        [],
        `Added the model server ${server.name}`,
      );
      return { servers: [...servers, server], result: server };
    });
  }

  async update(id: string, input: Partial<ModelServerInput>): Promise<ModelServer> {
    return this.mutate(async (servers) => {
      const index = servers.findIndex((s) => s.id === id);
      const current = servers[index];
      if (!current) throw new ModelServerConfigError(`No model server "${id}".`, 404);
      const next: ModelServer = { ...current };
      const changed: string[] = [];
      if (input.name !== undefined && input.name.trim() !== current.name) {
        next.name = input.name.trim();
        changed.push('name');
      }
      if (input.baseUrl !== undefined) {
        const baseUrl = await this.checkedAddress(input.baseUrl);
        if (baseUrl !== current.baseUrl) {
          next.baseUrl = baseUrl;
          changed.push('baseUrl');
          if (!sameModelServerOrigin(baseUrl, current.baseUrl)) {
            // The key would follow the address to a computer the person has
            // not vouched for with it; so would a choice made for the old one.
            if (input.apiKey === undefined && (await this.hasKey(id))) {
              throw new ModelServerConfigError(
                'The address now points at a different server. Enter the API key again for it, or clear the key.',
                409,
              );
            }
            delete next.restrictPersonalData;
            delete next.tlsCertificate;
            delete next.probe;
          }
        }
      }
      if (input.flavor !== undefined && input.flavor !== current.flavor) {
        next.flavor = input.flavor;
        changed.push('flavor');
      }
      if (input.concurrency !== undefined) {
        if (input.concurrency === null) delete next.concurrency;
        else next.concurrency = input.concurrency;
        changed.push('concurrency');
      }
      if (input.restrictPersonalData !== undefined) {
        const before = modelServerRestrictsPersonalData(next);
        if (input.restrictPersonalData === null) delete next.restrictPersonalData;
        else next.restrictPersonalData = input.restrictPersonalData;
        if (modelServerRestrictsPersonalData(next) !== before) changed.push('restrictPersonalData');
      }
      if (input.confirmCertificate !== undefined) {
        if (input.confirmCertificate === null) delete next.tlsCertificate;
        else
          next.tlsCertificate = await this.confirmedCertificate(
            next.baseUrl,
            input.confirmCertificate,
          );
        changed.push('certificate');
      }
      if (input.models) {
        next.models = mergeModels(next.models, input.models);
        changed.push('models');
      }
      if (input.apiKey !== undefined) {
        if (input.apiKey === null || input.apiKey === '') {
          await this.deps.secrets.delete({ kind: 'modelServer', serverId: id });
        } else {
          await this.deps.secrets.set({ kind: 'modelServer', serverId: id }, input.apiKey);
        }
        changed.push('apiKey');
      }
      const saved = ModelServerSchema.parse(next);
      if (changed.length > 0) {
        const restriction = changed.includes('restrictPersonalData')
          ? modelServerRestrictsPersonalData(saved)
            ? ` Personal and cloud data is now kept from ${saved.name}.`
            : ` ${saved.name} may now be sent personal and cloud data.`
          : '';
        await this.logChange(
          'model-server.changed',
          saved,
          changed,
          `Changed the model server ${saved.name}.${restriction}`,
        );
      }
      const out = [...servers];
      out[index] = saved;
      return { servers: out, result: saved };
    });
  }

  async remove(id: string): Promise<void> {
    await this.mutate(async (servers) => {
      const current = servers.find((s) => s.id === id);
      if (!current) throw new ModelServerConfigError(`No model server "${id}".`, 404);
      await this.deps.secrets.delete({ kind: 'modelServer', serverId: id }).catch(() => {});
      await this.logChange(
        'model-server.removed',
        current,
        [],
        `Removed the model server ${current.name}`,
      );
      return {
        servers: servers.filter((s) => s.id !== id),
        result: undefined,
        extra: (config: GezelConfig) => prunedReferences(config, id),
      };
    });
    const cached = this.connections.get(id);
    this.connections.delete(id);
    if (cached) await cached.connection.dispose();
  }

  /** Record what Test found. */
  async saveProbe(id: string, probe: ModelServerProbe): Promise<void> {
    await this.mutate(async (servers) => {
      const index = servers.findIndex((s) => s.id === id);
      if (index < 0) throw new ModelServerConfigError(`No model server "${id}".`, 404);
      const out = [...servers];
      out[index] = { ...servers[index]!, probe };
      return { servers: out, result: undefined };
    });
  }

  /**
   * Record one of Test's pressed stages (a short reply, finding the context
   * size) beside the stored result, replacing its earlier run.
   */
  async recordPressedStage(
    id: string,
    stage: ModelServerProbeStage,
    extra: { firstTokenSeconds?: number; suggestedFlavor?: ModelServerFlavor } = {},
  ): Promise<void> {
    await this.mutate(async (servers) => {
      const index = servers.findIndex((s) => s.id === id);
      const server = servers[index];
      if (!server) throw new ModelServerConfigError(`No model server "${id}".`, 404);
      const probe: ModelServerProbe = server.probe ?? { at: new Date().toISOString(), stages: [] };
      const out = [...servers];
      out[index] = {
        ...server,
        probe: {
          ...probe,
          at: new Date().toISOString(),
          stages: [...probe.stages.filter((s) => s.id !== stage.id), stage],
          ...(extra.firstTokenSeconds !== undefined
            ? { firstTokenSeconds: extra.firstTokenSeconds }
            : {}),
          ...(extra.suggestedFlavor ? { suggestedFlavor: extra.suggestedFlavor } : {}),
        },
      };
      return { servers: out, result: undefined };
    });
  }

  async shutdown(): Promise<void> {
    const all = [...this.connections.values()];
    this.connections.clear();
    await Promise.all(all.map(({ connection }) => connection.dispose()));
  }

  /**
   * A refusal for size states the model's real window. It replaces a larger
   * value (even the person's: the server enforces its own), never a smaller one.
   */
  private async learnContextWindow(
    serverId: string,
    modelId: string,
    tokens: number,
  ): Promise<void> {
    await this.mutate(async (servers) => {
      const index = servers.findIndex((s) => s.id === serverId);
      const server = servers[index];
      if (!server) return { servers, result: undefined, unchanged: true };
      const known = server.models?.[modelId]?.contextWindow;
      if (known !== undefined && known <= tokens)
        return { servers, result: undefined, unchanged: true };
      const out = [...servers];
      out[index] = {
        ...server,
        models: mergeModels(server.models, {
          [modelId]: { contextWindow: tokens, contextWindowSource: 'overflow' },
        }),
      };
      log.info(`${serverId}: ${modelId} refused a prompt over ${tokens} tokens; using that window`);
      return { servers: out, result: undefined };
    });
  }

  private async mutate<T>(
    apply: (servers: ModelServer[]) => Promise<{
      servers: ModelServer[];
      result: T;
      unchanged?: boolean;
      extra?: (config: GezelConfig) => Partial<Record<keyof GezelConfig, unknown>>;
    }>,
  ): Promise<T> {
    const run = this.mutations.then(async () => {
      await this.assertListReadable();
      const config = await this.deps.store.readConfig();
      const outcome = await apply(config.modelServers ?? []);
      if (outcome.unchanged) return outcome.result;
      await this.deps.store.writeConfig({
        modelServers: outcome.servers.length > 0 ? outcome.servers : null,
        ...(outcome.extra ? outcome.extra(config) : {}),
      });
      for (const listener of this.listeners) listener();
      return outcome.result;
    });
    this.mutations = run.catch(() => undefined);
    return run;
  }

  /** Refuse to write over a hand-edited list the schema could not read. */
  private async assertListReadable(): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(gezelPaths(this.deps.home).config, 'utf8'));
    } catch {
      return;
    }
    const list = (raw as { modelServers?: unknown } | null)?.modelServers;
    if (list === undefined || list === null) return;
    const config = await this.deps.store.readConfig();
    if (!config.modelServers) {
      throw new ModelServerConfigError(
        'The model servers in config.json could not be read, so Gezel will not change them. Fix or remove the "modelServers" entry by hand, then try again.',
        409,
      );
    }
  }

  private async checkedAddress(raw: string): Promise<string> {
    let baseUrl: string;
    try {
      baseUrl = normalizeModelServerBaseUrl(raw);
    } catch (err) {
      throw new ModelServerConfigError(
        err instanceof Error ? err.message : 'That address is not valid.',
      );
    }
    const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '');
    const resolveHost =
      this.deps.resolveHost ??
      (async (name: string) => (await lookup(name, { all: true })).map((a) => a.address));
    const addresses = await resolveHost(host).catch(() => [] as string[]);
    if (addresses.some((address) => neverReachableKind(address) === 'metadata')) {
      throw new ModelServerConfigError(
        'That address belongs to the network itself (cloud instance metadata or link-local), not a model server.',
      );
    }
    return baseUrl;
  }

  private async confirmedCertificate(baseUrl: string, fingerprint256: string) {
    const read =
      this.deps.readCertificate ??
      (await import('@bendyline/gezel-inference/internal/providers/openai-compatible/certificate'))
        .readServerCertificate;
    const certificate = await read(baseUrl).catch((err: unknown) => {
      throw new ModelServerConfigError(
        `Could not read the server's certificate again: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    if (!certificate) {
      throw new ModelServerConfigError('An http:// address has no certificate to confirm.');
    }
    if (certificate.fingerprint256 !== fingerprint256) {
      throw new ModelServerConfigError(
        'The server now presents a different certificate from the one you confirmed. Test it again and check the new one.',
        409,
      );
    }
    return {
      pem: certificate.pem,
      fingerprint256: certificate.fingerprint256,
      confirmedAt: new Date().toISOString(),
    };
  }

  private async logChange(
    kind: 'model-server.added' | 'model-server.changed' | 'model-server.removed',
    server: ModelServer,
    changed: string[],
    summary: string,
  ): Promise<void> {
    await this.deps.store.historyManager
      ?.log({
        kind,
        summary,
        details: { serverId: server.id, ...(changed.length > 0 ? { changed } : {}) },
      })
      .catch(() => {});
  }
}

function connectionFingerprint(server: ModelServer, apiKey: string | undefined): string {
  return JSON.stringify([
    server.name,
    server.baseUrl,
    server.flavor,
    server.concurrency ?? null,
    server.tlsCertificate?.fingerprint256 ?? null,
    server.models ?? null,
    apiKey ? createHash('sha256').update(apiKey).digest('hex') : null,
  ]);
}

function mergeModels(
  current: ModelServer['models'],
  patch: Record<string, ModelServerModelSettingsPatch | null>,
): ModelServer['models'] {
  const out: Record<string, ModelServerModelSettings> = { ...(current ?? {}) };
  for (const [modelId, settings] of Object.entries(patch)) {
    if (settings === null) {
      delete out[modelId];
      continue;
    }
    const merged: Record<string, unknown> = { ...(out[modelId] ?? {}) };
    for (const [field, value] of Object.entries(settings)) {
      if (value === null) delete merged[field];
      else if (value !== undefined) merged[field] = value;
    }
    if (Object.keys(merged).length > 0) out[modelId] = merged as ModelServerModelSettings;
    else delete out[modelId];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** What else in config named a removed server: the default model and its tuning entries. */
function prunedReferences(
  config: GezelConfig,
  serverId: string,
): Partial<Record<keyof GezelConfig, unknown>> {
  const prefix = `${serverId}/`;
  const patch: Partial<Record<keyof GezelConfig, unknown>> = {};
  if (config.defaultModel?.['openai-compatible']?.startsWith(prefix)) {
    const { 'openai-compatible': _gone, ...rest } = config.defaultModel;
    patch.defaultModel = rest;
  }
  if (config.modelTuning && Object.keys(config.modelTuning).some((k) => k.startsWith(prefix))) {
    patch.modelTuning = Object.fromEntries(
      Object.entries(config.modelTuning).filter(([k]) => !k.startsWith(prefix)),
    );
  }
  return patch;
}
