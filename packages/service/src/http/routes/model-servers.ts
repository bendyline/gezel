/**
 * Settings → Model servers: OpenAI-compatible servers the person adds by
 * address. Every route is first-party only. A server's address is where its
 * key is sent and its switch decides what personal data it may see, so no
 * gezel, app or harness token may read or change one (the scope guard denies
 * session tokens outside `/api/projects`; `requireFirstParty` the rest).
 *
 * Keys go in and never come out: responses say `hasKey` only.
 */
import {
  MODEL_SERVER_FLAVORS as FLAVOR_IDS,
  type ModelServer,
  ModelServerFlavorSchema,
  ModelServerModelSettingsPatchSchema,
  modelServerIsOnThisComputer,
  modelServerRestrictsPersonalData,
  normalizeModelServerBaseUrl,
  resolveSecurityPolicy,
} from '@bendyline/gezel';
import type { CatalogService } from '@bendyline/gezel-catalog';
import { resolveSettingsCatalogEntry } from '@bendyline/gezel-inference/internal/providers/catalog-model-config';
import { readServerCertificate } from '@bendyline/gezel-inference/internal/providers/openai-compatible/certificate';
import { MODEL_SERVER_FLAVORS } from '@bendyline/gezel-inference/internal/providers/openai-compatible/flavors';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  findContextSize,
  testModelServer,
  tryShortReply,
} from '../../providers/openai-compatible/probe.js';
import {
  ModelServerConfigError,
  type ModelServerRegistry,
} from '../../providers/openai-compatible/registry.js';
import { requireFirstParty } from '../auth.js';
import type { ServiceContext } from '../context.js';

const ServerIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
const FingerprintSchema = z.string().regex(/^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/i);

const ServerFieldsSchema = z.object({
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().min(1).max(2048),
  flavor: ModelServerFlavorSchema.optional(),
  apiKey: z.string().max(4096).nullable().optional(),
  concurrency: z.number().int().min(1).max(16).nullable().optional(),
  restrictPersonalData: z.boolean().nullable().optional(),
  confirmCertificate: FingerprintSchema.nullable().optional(),
  models: z
    .record(z.string().min(1).max(512), ModelServerModelSettingsPatchSchema.nullable())
    .optional(),
});

const TestDraftSchema = z.object({
  name: z.string().trim().max(60).optional(),
  baseUrl: z.string().trim().min(1).max(2048),
  flavor: ModelServerFlavorSchema.optional(),
  apiKey: z.string().max(4096).optional(),
  confirmCertificate: FingerprintSchema.optional(),
});

/** A pressed stage runs one model. */
const PressedSchema = z.object({ model: z.string().min(1).max(512) });

const TestSavedSchema = z.object({
  /** Test with a key the person has typed but not saved yet. */
  apiKey: z.string().max(4096).optional(),
  confirmCertificate: FingerprintSchema.optional(),
});

/**
 * For each model the server lists or the person configured, the catalog entry
 * whose settings (sampling, reply length, reasoning) its sessions run with,
 * found the way a session finds it, or null when there is none and the
 * server's own defaults decide.
 */
async function modelSettingsSources(
  catalog: CatalogService | undefined,
  server: ModelServer,
): Promise<Record<string, { catalogId: string; name: string } | null>> {
  if (!catalog) return {};
  const ids = new Set([...(server.probe?.modelIds ?? []), ...Object.keys(server.models ?? {})]);
  const sources: Record<string, { catalogId: string; name: string } | null> = {};
  for (const modelId of ids) {
    const entry = await resolveSettingsCatalogEntry(
      catalog,
      'openai-compatible',
      `${server.id}/${modelId}`,
    );
    if (!entry) {
      sources[modelId] = null;
      continue;
    }
    const detail = await catalog.get('chat-model', entry.catalogId).catch(() => null);
    sources[modelId] = {
      catalogId: entry.catalogId,
      name: detail?.manifest.kind === 'chat-model' ? detail.manifest.name : entry.catalogId,
    };
  }
  return sources;
}

/** What Settings shows for one server. Never the key, never the certificate's PEM. */
export async function modelServerView(
  registry: ModelServerRegistry,
  server: ModelServer,
  allowExternalChat: boolean,
  catalog?: CatalogService,
) {
  const onThisComputer = modelServerIsOnThisComputer(server);
  return {
    id: server.id,
    name: server.name,
    baseUrl: server.baseUrl,
    flavor: server.flavor,
    ...(server.concurrency ? { concurrency: server.concurrency } : {}),
    ...(server.models ? { models: server.models } : {}),
    ...(server.probe ? { probe: server.probe } : {}),
    ...(server.tlsCertificate
      ? {
          certificate: {
            fingerprint256: server.tlsCertificate.fingerprint256,
            confirmedAt: server.tlsCertificate.confirmedAt,
          },
        }
      : {}),
    hasKey: await registry.hasKey(server.id),
    restrictsPersonalData: modelServerRestrictsPersonalData(server),
    /** Whether the person made the choice, rather than it following the address. */
    restrictPersonalDataChosen: server.restrictPersonalData !== undefined,
    onThisComputer,
    /** The strictest security level allows only servers on this computer. */
    allowedBySecurityLevel: allowExternalChat || onThisComputer,
    /** Whether Test may find a model's context size by sending an oversized prompt. */
    canFindContextSize: MODEL_SERVER_FLAVORS[server.flavor]?.refusesOversizedPrompt === true,
    modelSettingsFrom: await modelSettingsSources(catalog, server),
  };
}

function failure(c: { json: (body: unknown, status: 400 | 404 | 409) => Response }, err: unknown) {
  if (err instanceof ModelServerConfigError) return c.json({ error: err.message }, err.status);
  throw err;
}

export function modelServerRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();
  const registry = ctx.modelServers;

  app.get('/', requireFirstParty(), async (c) => {
    const config = await ctx.store.readConfig();
    const allowExternalChat = resolveSecurityPolicy(config).allowExternalChat;
    const servers = await Promise.all(
      (config.modelServers ?? []).map((s) =>
        modelServerView(registry, s, allowExternalChat, ctx.catalog),
      ),
    );
    return c.json({
      servers,
      flavors: FLAVOR_IDS.map((id) => ({ id, label: MODEL_SERVER_FLAVORS[id].label })),
    });
  });

  app.post('/', requireFirstParty(), async (c) => {
    const body = ServerFieldsSchema.parse(await c.req.json());
    try {
      const server = await registry.add(body);
      const config = await ctx.store.readConfig();
      return c.json(
        await modelServerView(
          registry,
          server,
          resolveSecurityPolicy(config).allowExternalChat,
          ctx.catalog,
        ),
        201,
      );
    } catch (err) {
      return failure(c, err);
    }
  });

  app.put('/:id', requireFirstParty(), async (c) => {
    const id = ServerIdSchema.parse(c.req.param('id'));
    const body = ServerFieldsSchema.partial().parse(await c.req.json());
    try {
      const server = await registry.update(id, body);
      const config = await ctx.store.readConfig();
      return c.json(
        await modelServerView(
          registry,
          server,
          resolveSecurityPolicy(config).allowExternalChat,
          ctx.catalog,
        ),
      );
    } catch (err) {
      return failure(c, err);
    }
  });

  app.delete('/:id', requireFirstParty(), async (c) => {
    const id = ServerIdSchema.parse(c.req.param('id'));
    try {
      await registry.remove(id);
      return c.json({ ok: true });
    } catch (err) {
      return failure(c, err);
    }
  });

  /** Test an address before it is saved. The key in the body is used for this test only. */
  app.post('/test', requireFirstParty(), async (c) => {
    const body = TestDraftSchema.parse(await c.req.json());
    let baseUrl: string;
    try {
      baseUrl = normalizeModelServerBaseUrl(body.baseUrl);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'That address is not valid.' },
        400,
      );
    }
    const draft: ModelServer = {
      id: 'draft',
      name: body.name?.trim() || new URL(baseUrl).host,
      baseUrl,
      flavor: body.flavor ?? 'generic',
    };
    const result = await testModelServer({
      registry,
      server: draft,
      apiKey: body.apiKey || undefined,
      confirmedFingerprint: body.confirmCertificate,
      readCertificate: readServerCertificate,
    });
    return c.json(result);
  });

  /** Test a saved server, and record what was found. */
  app.post('/:id/test', requireFirstParty(), async (c) => {
    const id = ServerIdSchema.parse(c.req.param('id'));
    const body = TestSavedSchema.parse(await c.req.json().catch(() => ({})));
    const server = await registry.get(id);
    if (!server) return c.json({ error: `No model server "${id}".` }, 404);
    const storedKey = await ctx.secrets
      .get({ kind: 'modelServer', serverId: id })
      .catch(() => null);
    const result = await testModelServer({
      registry,
      server,
      apiKey: body.apiKey || storedKey || undefined,
      confirmedFingerprint: body.confirmCertificate,
      readCertificate: readServerCertificate,
    });
    await registry.saveProbe(id, result.probe).catch(() => {});
    return c.json(result);
  });

  /**
   * Test's pressed stages: each runs a model once, so only when the person
   * asks, on a saved server, under the same security level as a turn.
   */
  const pressedConnection = async (id: string) => {
    const server = await registry.get(id);
    if (!server) throw new ModelServerConfigError(`No model server "${id}".`, 404);
    const config = await ctx.store.readConfig();
    if (!registry.allowedByPolicy(config, server)) {
      throw new ModelServerConfigError(
        `Your security level keeps chats on this computer, and "${server.name}" is at another address.`,
        409,
      );
    }
    return registry.connectionFor(server);
  };

  /** A short reply with one tool: tool calling, reasoning, token counts, first-token time. */
  app.post('/:id/test/turn', requireFirstParty(), async (c) => {
    const id = ServerIdSchema.parse(c.req.param('id'));
    const { model } = PressedSchema.parse(await c.req.json());
    try {
      const result = await tryShortReply({
        connection: await pressedConnection(id),
        modelId: model,
      });
      await registry
        .recordPressedStage(id, result.stage, {
          ...(result.firstTokenSeconds !== undefined
            ? { firstTokenSeconds: result.firstTokenSeconds }
            : {}),
          ...(result.suggestedFlavor ? { suggestedFlavor: result.suggestedFlavor } : {}),
        })
        .catch(() => {});
      return c.json(result);
    } catch (err) {
      return failure(c, err);
    }
  });

  /** One oversized prompt; the window is read from the server's refusal and saved for the model. */
  app.post('/:id/test/context-size', requireFirstParty(), async (c) => {
    const id = ServerIdSchema.parse(c.req.param('id'));
    const { model } = PressedSchema.parse(await c.req.json());
    try {
      const result = await findContextSize({
        connection: await pressedConnection(id),
        modelId: model,
      });
      if (result.contextWindow) {
        await registry.update(id, {
          models: { [model]: { contextWindow: result.contextWindow, contextWindowSource: 'test' } },
        });
      }
      await registry.recordPressedStage(id, result.stage).catch(() => {});
      return c.json(result);
    } catch (err) {
      return failure(c, err);
    }
  });

  return app;
}
