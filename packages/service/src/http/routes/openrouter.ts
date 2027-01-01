/**
 * Settings → OpenRouter: signing in, the one question asked after it, and what
 * the key has spent. Every route is first-party only: a key spends the
 * person's money, so no gezel, app or harness token may add, read or change
 * one (the scope guard denies session tokens outside `/api/projects`;
 * `requireFirstParty` the rest).
 *
 * Keys go in and never come out: responses say what a key has done, not what
 * it is.
 */
import {
  type GezelConfig,
  OpenRouterKeyRequestSchema,
  OpenRouterSignInCompleteRequestSchema,
  OpenRouterSignInStartRequestSchema,
  type OpenRouterStart,
  OpenRouterStartRequestSchema,
  createLogger,
} from '@bendyline/gezel';
import { Hono } from 'hono';
import { defaultProviderCanAnswer } from '../../first-run/indexing-hold.js';
import { resolveCopilotAvailability } from '../../providers/copilot-availability.js';
import { resolveDefaultProviderName } from '../../providers/default-provider.js';
import { openRouterAudioModels } from '../../providers/openrouter/audio-models.js';
import { OpenRouterRequestError } from '../../providers/openrouter/errors.js';
import {
  defaultOpenRouterModel,
  isFreeOpenRouterModel,
} from '../../providers/openrouter/models.js';
import { OpenRouterProvider } from '../../providers/openrouter/provider.js';
import { OpenRouterSignIn, OpenRouterSignInError } from '../../providers/openrouter/sign-in.js';
import { requireFirstParty } from '../auth.js';
import type { ServiceContext } from '../context.js';
import { invalidateModelsCache } from './models.js';

const log = createLogger('openrouter');

function failure(c: { json: (body: unknown, status: 400 | 409 | 502) => Response }, err: unknown) {
  if (err instanceof OpenRouterSignInError) {
    return c.json({ error: err.message }, err.status);
  }
  if (err instanceof OpenRouterRequestError) {
    const theirs = err.kind === 'unreachable' || err.kind === 'unavailable';
    return c.json({ error: err.message, kind: err.kind }, theirs ? 502 : 400);
  }
  throw err;
}

export function openRouterRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();
  const account = ctx.openRouterAccount;
  const signIn = new OpenRouterSignIn({
    account,
    ...(account.baseFetch ? { baseFetch: account.baseFetch } : {}),
  });

  const status = async (fresh = false) => {
    const [current, config] = await Promise.all([
      account.status({ fresh }),
      ctx.store.readConfig(),
    ]);
    const model = config.defaultModel?.openrouter;
    return model ? { ...current, model } : current;
  };

  app.get('/', requireFirstParty(), async (c) =>
    c.json(await status(c.req.query('fresh') === '1')),
  );

  app.post('/sign-in', requireFirstParty(), async (c) => {
    const body = OpenRouterSignInStartRequestSchema.parse(await c.req.json());
    try {
      await account.assertAllowed();
      return c.json(signIn.start(body));
    } catch (err) {
      return failure(c, err);
    }
  });

  app.post('/sign-in/complete', requireFirstParty(), async (c) => {
    const body = OpenRouterSignInCompleteRequestSchema.parse(await c.req.json());
    try {
      await signIn.complete(body);
      return c.json(await status());
    } catch (err) {
      return failure(c, err);
    }
  });

  app.post('/key', requireFirstParty(), async (c) => {
    const { apiKey } = OpenRouterKeyRequestSchema.parse(await c.req.json());
    try {
      await account.saveKey(apiKey);
      return c.json(await status());
    } catch (err) {
      return failure(c, err);
    }
  });

  app.delete('/key', requireFirstParty(), async (c) => {
    await account.removeKey();
    // Speech and transcription have a working engine here to go back to.
    await ctx.store.writeConfig({ transcriptionEngine: 'local', speechEngine: 'local' });
    return c.json(await status());
  });

  /** "Start free" or "Use credits": picks a tested model. Neither ever loosens the person's privacy. */
  app.post('/start', requireFirstParty(), async (c) => {
    const { start } = OpenRouterStartRequestSchema.parse(await c.req.json());
    if (!(await account.readKey())) {
      return c.json({ error: 'Sign in to OpenRouter first.' }, 409);
    }
    const config = await ctx.store.readConfig();
    const model = await startingModel(ctx, config, start);
    // Someone whose Gezel has no working model signed in to get one. Everyone
    // else keeps the default they chose.
    const makeDefault = !(await defaultProviderCanAnswer({
      config,
      listInstalledModels: (provider) => ctx.chat.listModelsForProvider(provider),
      hasCredential: async (name) =>
        (await ctx.secrets.get({ kind: 'providerCredential', name })) !== null,
      copilotAvailable: async () => (await resolveCopilotAvailability(ctx.home)).available,
    }).catch(() => true));
    await ctx.store.writeConfig({
      openrouter: {
        ...config.openrouter,
        start,
        ...(start === 'credits' ? { allowTrainingOnFreeModels: false } : {}),
      },
      defaultModel: { ...config.defaultModel, openrouter: model },
      ...(makeDefault ? { provider: 'openrouter' as const } : {}),
    });
    await ctx.chat.evictProvider('openrouter');
    if (makeDefault && resolveDefaultProviderName(config) !== 'openrouter') {
      await ctx.chat.resetClient({ deferBusy: true });
    }
    invalidateModelsCache();
    log.info(
      `[openrouter] started with ${start}: ${model}${makeDefault ? ' (now the default)' : ''}`,
    );
    return c.json({ ...(await status()), madeDefault: makeDefault });
  });

  app.get('/audio-models', requireFirstParty(), async (c) => {
    try {
      const media = await account.media();
      if (!media) return c.json({ error: 'Sign in to OpenRouter first.' }, 409);
      return c.json(await openRouterAudioModels(media));
    } catch (err) {
      return failure(c, err);
    }
  });

  return app;
}

/**
 * The tested model for this choice, from the list this key may use. A person
 * who already picked one that fits the choice keeps it.
 */
async function startingModel(
  ctx: ServiceContext,
  config: GezelConfig,
  start: OpenRouterStart,
): Promise<string> {
  const chosen = config.defaultModel?.openrouter;
  if (chosen && isFreeOpenRouterModel(chosen) === (start === 'free')) return chosen;
  const provider = await ctx.chat.getProvider('openrouter');
  if (!(provider instanceof OpenRouterProvider)) return defaultOpenRouterModel(start, new Map());
  const models = await provider.connection.loadModels().catch((err: unknown) => {
    log.warn(`[openrouter] choosing a model without the list: ${String(err)}`);
    return provider.connection.knownModels;
  });
  return defaultOpenRouterModel(start, models, config.openrouter?.allowTrainingOnFreeModels);
}
