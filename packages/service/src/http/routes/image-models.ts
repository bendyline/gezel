import {
  ImageQualitySchema,
  type InstalledImageModel,
  chooseImageModel,
  imageModelDefaultSide,
} from '@bendyline/gezel';
import { machineEngineProxy } from '@bendyline/gezel-inference/internal/http/routes/machine-engine-proxy';
import {
  INVALID_MODEL_ID_CODE,
  INVALID_MODEL_ID_MESSAGE,
  isSafeModelId,
} from '@bendyline/gezel-inference/internal/models/model-id';
import { ReadOnlyModelError } from '@bendyline/gezel-inference/internal/models/storage-roots';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { SSEStreamingApi } from 'hono/streaming';
import { imageCatalogFits, imageModelFit, wontRunRefusal } from '../../models/media-fit.js';
import { resolveImageEditCapability } from '../../providers/image/img2img-support.js';
import {
  type ImageModelPullRegistry,
  UnknownImageModelError,
} from '../../providers/image/pull-registry.js';
import type { InstalledImageModelInfo } from '../../providers/image/types.js';
import type { EngineContext } from '../engine-context.js';
import { mediaFitContext } from './media-fit-context.js';

export function imageModelRoutes(ctx: EngineContext): Hono {
  const app = new Hono();
  const proxy = machineEngineProxy(ctx, '/api/image-gen', '/v1/remote/manage/image-gen', [], () =>
    ctx.imageProvider.usesMachineEngine(),
  );

  /** List installed image models (not the catalog — installed weights on disk). */
  app.get('/models', proxy, async (c) => {
    const provider = await ctx.imageProvider.current();
    const [installed, defaultModel] = await Promise.all([
      provider.listInstalledModels(),
      provider.resolveDefaultModelId?.().catch(() => undefined),
    ]);
    const kind = providerKind(provider.name);
    // Cloud providers can report account-specific edit support and edit by
    // instruction; local models resolve through the explicit-field →
    // assessment-map → weights-kind ladder so the UI and MCP callers can
    // tell which installed models can edit an image, and how.
    const models = installed.map((m) => ({ ...m, ...imageModelEditFacts(kind, m) }));
    const defaultEditModel = chooseImageModel(models, {
      defaultModelId: defaultModel,
      hasSources: true,
    });
    return c.json({
      ...(defaultModel ? { defaultModel } : {}),
      ...(defaultEditModel ? { defaultEditModel } : {}),
      models: await Promise.all(
        models.map(async (m) => ({
          ...m,
          kind,
          ...(kind === 'local' ? await localImageModelFacts(ctx, m.id) : {}),
        })),
      ),
    });
  });

  /**
   * Engine readiness probe + installed model count, in one round-trip.
   * The Settings UI uses this to render an honest "Ready" pill: "Ready"
   * means the engine is reachable AND at least one model is installed.
   * The distinction between `unreachable` and `not-configured` lets the
   * UI surface different guidance: "set GEZEL_SD_SERVER_URL" vs "your
   * sd-server isn't responding". `kind` and `provider` are injected at
   * the route layer so the UI can branch (cloud → hide pull/delete).
   */
  app.get('/engine-status', proxy, async (c) => {
    const provider = await ctx.imageProvider.current();
    const [engine, models] = await Promise.all([provider.health(), provider.listInstalledModels()]);
    return c.json({
      engine: {
        ...engine,
        kind: providerKind(provider.name),
        provider: provider.name,
      },
      modelCount: models.length,
    });
  });

  /**
   * Pull a catalog-resolved image model. `:id` must name an
   * `image-model` catalog entry; the manifest supplies downloadUrl +
   * sha256 + size. Cloud providers reject pull entirely.
   *
   * Backed by {@link ctx.imagePulls} — the registry owns the lifecycle
   * of the actual download so it survives the user navigating away from
   * Settings → Image generation. This SSE is just a subscriber: when
   * the client disconnects, the listener is detached but the pull
   * continues. Use `DELETE /pulls/:id` to actually abort. Idempotent —
   * a second `POST` for the same id while one is in flight returns the
   * same in-flight pull rather than starting a parallel one.
   */
  /**
   * Whether this machine can run each catalog image model on the local
   * engine, priced from the models' weight files against the capacity the
   * launch path admits. The download page hides `wont-run` entries; see
   * docs/media-model-memory.md.
   */
  app.get('/models/fit', proxy, async (c) => {
    const quality = ImageQualitySchema.safeParse(c.req.query('quality'));
    return c.json(
      await imageCatalogFits(mediaFitContext(ctx), quality.success ? quality.data : undefined),
    );
  });

  app.post('/models/:id/pull', proxy, async (c) => {
    const id = c.req.param('id');
    const refusal = await wontRunRefusal(() => imageModelFit(mediaFitContext(ctx), id));
    if (refusal) return c.json(refusal, 409);
    try {
      await ctx.imagePulls.start(id);
    } catch (err) {
      if (err instanceof UnknownImageModelError) {
        return c.json({ error: err.message }, 404);
      }
      throw err;
    }
    return streamSSE(c, (stream) => subscribeToPullSse(ctx.imagePulls, id, stream));
  });

  /**
   * Snapshot list of every in-flight (or recently-finished) pull. The
   * UI calls this on `ImageModelManager` mount so a returning user sees
   * an accurate progress bar without having to be the original kicker
   * of the pull. Finished pulls hang around briefly so the call
   * captures the terminal state.
   */
  app.get('/pulls', proxy, (c) => {
    return c.json({ pulls: ctx.imagePulls.list() });
  });

  /**
   * Subscribe to live events for an in-progress pull. The registry
   * replays the latest snapshot as a synthetic `progress` (and
   * `retrying` / `error` when applicable) on subscribe so the UI never
   * sees an empty bar while waiting for the next real event.
   *
   * Returns 404 when no pull exists for `:id` — the caller should fall
   * back to `POST /models/:id/pull` to start a new one.
   */
  app.get('/pulls/:id/events', proxy, (c) => {
    const id = c.req.param('id');
    if (!ctx.imagePulls.get(id)) {
      return c.json({ error: `no active pull for image-model: ${id}` }, 404);
    }
    return streamSSE(c, (stream) => subscribeToPullSse(ctx.imagePulls, id, stream));
  });

  /** Explicitly cancel an in-flight pull. Disconnect alone does not cancel. */
  app.delete('/pulls/:id', proxy, (c) => {
    const id = c.req.param('id');
    const aborted = ctx.imagePulls.cancel(id);
    return c.json({ aborted });
  });

  app.delete('/models/:id', proxy, async (c) => {
    const id = c.req.param('id');
    if (!isSafeModelId(id)) {
      return c.json({ error: INVALID_MODEL_ID_MESSAGE, code: INVALID_MODEL_ID_CODE }, 400);
    }
    const provider = await ctx.imageProvider.current();
    try {
      await provider.deleteModel(id);
    } catch (err) {
      if (err instanceof ReadOnlyModelError) {
        return c.json({ error: err.message, code: err.code }, 409);
      }
      throw err;
    }
    return c.json({ ok: true as const });
  });

  /**
   * Styles and fast mode: LoRAs installed beside the local engine's models.
   * Installs mirror model pulls, through their own registry. An engine that
   * predates them answers these routes with a 404, which the UI reads as
   * "update Gezel to add styles".
   */
  app.get('/loras', proxy, async (c) => {
    const provider = await ctx.imageProvider.localProvider();
    return c.json({ loras: (await provider.listLoras?.()) ?? [] });
  });

  app.post('/loras/:id/pull', proxy, async (c) => {
    const id = c.req.param('id');
    try {
      await ctx.imageLoraPulls.start(id);
    } catch (err) {
      if (err instanceof UnknownImageModelError) {
        return c.json({ error: err.message }, 404);
      }
      throw err;
    }
    return streamSSE(c, (stream) => subscribeToPullSse(ctx.imageLoraPulls, id, stream));
  });

  app.get('/lora-pulls', proxy, (c) => c.json({ pulls: ctx.imageLoraPulls.list() }));

  app.get('/lora-pulls/:id/events', proxy, (c) => {
    const id = c.req.param('id');
    if (!ctx.imageLoraPulls.get(id)) {
      return c.json({ error: `no active pull for image-lora: ${id}` }, 404);
    }
    return streamSSE(c, (stream) => subscribeToPullSse(ctx.imageLoraPulls, id, stream));
  });

  app.delete('/lora-pulls/:id', proxy, (c) => {
    return c.json({ aborted: ctx.imageLoraPulls.cancel(c.req.param('id')) });
  });

  app.delete('/loras/:id', proxy, async (c) => {
    const id = c.req.param('id');
    if (!isSafeModelId(id)) {
      return c.json({ error: INVALID_MODEL_ID_MESSAGE, code: INVALID_MODEL_ID_CODE }, 400);
    }
    const provider = await ctx.imageProvider.localProvider();
    if (!provider.deleteLora) {
      return c.json({ error: 'This image engine cannot add styles or fast mode.' }, 409);
    }
    try {
      await provider.deleteLora(id);
    } catch (err) {
      if (err instanceof ReadOnlyModelError) {
        return c.json({ error: err.message, code: err.code }, 409);
      }
      throw err;
    }
    return c.json({ ok: true as const });
  });
  return app;
}

async function subscribeToPullSse(
  pulls: ImageModelPullRegistry,
  id: string,
  stream: SSEStreamingApi,
): Promise<void> {
  let done = false;
  const { promise, resolve } = withResolvers<void>();
  const unsubscribe = pulls.subscribe(id, (event) => {
    if (done) return;
    // A failed write means the socket is gone, which onAbort will also
    // fire — no need to surface it here.
    const write = stream.writeSSE({ data: JSON.stringify(event) }).catch(() => {});
    if (event.type === 'done' || event.type === 'error') {
      done = true;
      // Flush the terminal frame before resolving — resolving lets the
      // handler return and Hono close the response; without the await
      // the `done` bytes can be dropped and the UI's progress card stays
      // stuck at 100%.
      void write.then(() => resolve());
    }
  });
  if (!unsubscribe) {
    // Pull vanished between the route's existence check and the
    // subscribe — treat as a clean terminal so the client moves on.
    return;
  }
  stream.onAbort(() => {
    if (done) return;
    done = true;
    resolve();
  });
  await promise;
  unsubscribe();
}
function withResolvers<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
export function providerKind(name: string): 'local' | 'cloud' {
  return ['google-ai', 'openai', 'openrouter', 'copilot', 'codex-cli'].includes(name)
    ? 'cloud'
    : 'local';
}

/**
 * Whether and how a listed model edits a picture. Cloud models edit by
 * instruction, as the account allows. A local engine reports its own
 * resolution; one that predates it (an older machine broker or paired
 * server) is resolved here through the same ladder.
 */
export function imageModelEditFacts(
  kind: 'local' | 'cloud',
  m: InstalledImageModelInfo,
): Pick<InstalledImageModel, 'supportsImg2Img' | 'editMode' | 'maxSourceImages' | 'editOnly'> {
  if (kind === 'cloud') {
    const edits = m.supportsImg2Img ?? true;
    return { supportsImg2Img: edits, ...(edits ? { editMode: 'reference' as const } : {}) };
  }
  const capability = m.editMode
    ? { editMode: m.editMode, maxSourceImages: m.maxSourceImages, editOnly: m.editOnly ?? false }
    : resolveImageEditCapability({
        modelId: m.id,
        explicit: m.supportsImg2Img,
        weightsKind: m.weightsKind,
        editOnly: m.editOnly,
      });
  return {
    supportsImg2Img: capability.editMode !== undefined,
    ...(capability.editMode
      ? {
          editMode: capability.editMode,
          ...(capability.maxSourceImages ? { maxSourceImages: capability.maxSourceImages } : {}),
        }
      : {}),
    ...(capability.editOnly ? { editOnly: true } : {}),
  };
}

/** Size and prompting facts a client needs to describe a local model's render. */
async function localImageModelFacts(ctx: EngineContext, modelId: string) {
  const item = await ctx.catalog.get('image-model', modelId).catch(() => null);
  const manifest = item?.manifest.kind === 'image-model' ? item.manifest : undefined;
  return {
    defaultSidePx: imageModelDefaultSide(modelId),
    ...(manifest?.widthRange ? { widthRange: manifest.widthRange } : {}),
    ...(manifest?.heightRange ? { heightRange: manifest.heightRange } : {}),
    ...(manifest?.promptStyle ? { promptStyle: manifest.promptStyle } : {}),
    ...(manifest?.rendersText !== undefined ? { rendersText: manifest.rendersText } : {}),
  };
}
