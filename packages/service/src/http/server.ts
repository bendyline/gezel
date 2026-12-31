import { errorToResponse } from '@bendyline/gezel/runtime';
import {
  type UnexpectedHttpErrorHandler,
  notifyUnexpectedHttpError,
  opaqueServerErrors,
} from './errors.js';
export {
  opaqueServerErrors,
  type UnexpectedHttpErrorHandler,
  type UnexpectedHttpErrorEvent,
} from './errors.js';
import { randomUUID } from 'node:crypto';
import {
  GEZEL_API_GENERATION,
  GEZEL_API_GENERATION_FLOOR,
  GEZEL_VERSION,
  createLogger,
  isSafeEntityId,
} from '@bendyline/gezel';
import { embeddingsHealth } from '@bendyline/gezel-inference/internal/memory/embeddings';
import { redactPathSecrets } from '@bendyline/gezel-inference/internal/perf/redact-path';
import { beginPerfRequest } from '@bendyline/gezel-inference/internal/perf/responsiveness';
import { Hono, type MiddlewareHandler } from 'hono';
import { daemonHost } from '../daemon-host.js';
import { staleStepSessionRefusal } from '../tasks/stale-step-session.js';
import {
  SESSION_BOOTSTRAP_PATH,
  bearerAuth,
  denyRemoteInferenceScope,
  requireInternalApiAccess,
  requireScope,
} from './auth.js';
import {
  type ContainerHostPolicy,
  containerRouteDenylist,
  containerTokenStore,
} from './container-listener.js';
import type { ServiceContext } from './context.js';
import { v1Cors } from './cors.js';
import { harnessRouteGuard } from './harness-route-guard.js';
import { hostGuard } from './host-guard.js';
import { classifyMalformedJsonBody } from './json-body.js';

import { enginesRoutes } from '@bendyline/gezel-inference/internal/http/routes/engines';
import { machineEngineProxy } from '@bendyline/gezel-inference/internal/http/routes/machine-engine-proxy';
import { modelBundleRoutes } from '@bendyline/gezel-inference/internal/http/routes/model-bundles';
import { v1ImagesRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-images';
import { v1KnowledgeRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-knowledge';
import { openAiErrorEnvelope } from './openai-compat/error-envelope.js';
import { requireOpenAiEndpointsEnabled } from './openai-endpoints-gate.js';
import { PreviewCapabilityStore } from './preview-capability.js';
import { activityRoutes } from './routes/activity.js';
import { aiAppRoutes } from './routes/ai-apps.js';
import { aiRoutes } from './routes/ai.js';
import { ambientDashboardRoutes } from './routes/ambient-dashboard.js';
import { appServeRoutes } from './routes/app-serve.js';
import { appToolRoutes } from './routes/app-tools.js';
import { askRoutes } from './routes/asks.js';
import { audioRoutes } from './routes/audio.js';
import { cacheRoutes } from './routes/cache.js';
import { catalogRoutes } from './routes/catalog.js';
import { channelRoutes } from './routes/channels.js';
import { chatEventsRoutes } from './routes/chat-events.js';
import { chatRoutes } from './routes/chats.js';
import { codexSetupRoutes } from './routes/codex-setup.js';
import { completionRoutes } from './routes/completions.js';
import { configRoutes } from './routes/config.js';
import { connectorRoutes } from './routes/connectors.js';
import { craftbookRoutes } from './routes/craftbooks.js';
import { credentialRoutes } from './routes/credentials.js';
import { deviceRoutes } from './routes/devices.js';
import { diffpackRoutes } from './routes/diffpacks.js';
import { documentMediaExportRoutes } from './routes/document-media-export.js';
import { documentRoutes } from './routes/documents.js';
import { ds4Routes } from './routes/ds4.js';
import { evalRoutes } from './routes/eval.js';
import { folderRoutes } from './routes/folders.js';
import { gezelRoutes } from './routes/gezels.js';
import { gildeUpdateRoutes } from './routes/gilde-updates.js';
import { gitRoutes } from './routes/git.js';
import { githubRoutes } from './routes/github.js';
import { growthRoutes } from './routes/growth.js';
import { handboekRoutes } from './routes/handboek.js';
import { harnessConnectRoutes } from './routes/harness-connect.js';
import { harnessToolsRoutes } from './routes/harness-tools.js';
import { historyRoutes } from './routes/history.js';
import { imageGenRoutes } from './routes/image-gen.js';
import { imagesRoutes } from './routes/images.js';
import { knowledgeRoutes } from './routes/knowledge.js';
import { llamaCppRoutes } from './routes/llama-cpp.js';
import { lookoutRoutes, projectLookoutRoutes } from './routes/lookouts.js';
import { machineServingRoutes } from './routes/machine-serving.js';
import { mcpToolRoutes } from './routes/mcp-tools.js';
import { meesterStatusRoutes } from './routes/meester-status.js';
import { memoryRoutes } from './routes/memory.js';
import { mlxRoutes } from './routes/mlx.js';
import { modelFitnessRoutes } from './routes/model-fitness.js';
import { modelImportRoutes } from './routes/model-imports.js';
import { modelMigrationRoutes } from './routes/model-migrations.js';
import { modelServerRoutes } from './routes/model-servers.js';
import { modelsRoutes } from './routes/models.js';
import { molenRoutes } from './routes/molen.js';
import { nightShiftRoutes } from './routes/night-shift.js';
import { oauthClientRoutes } from './routes/oauth-clients.js';
import { ollamaCompatRoutes } from './routes/ollama-compat.js';
import { ollamaRoutes } from './routes/ollama.js';
import { opencodeSetupRoutes } from './routes/opencode-setup.js';
import { openRouterRoutes } from './routes/openrouter.js';
import { pageCheckRoutes } from './routes/page-check.js';
import { pageImportRoutes } from './routes/page-imports.js';
import { pageInvokeRoutes } from './routes/page-invoke.js';
import {
  pageLibraryRoutes,
  projectPageExportRoutes,
  projectPageLibraryRoutes,
} from './routes/page-libraries.js';
import { pageReadRoutes } from './routes/page-read.js';
import { pageTableRoutes } from './routes/page-tables.js';
import { peopleWipeRoutes, projectPeopleRoutes } from './routes/people.js';
import { permissionRoutes } from './routes/permissions.js';
import { piSetupRoutes } from './routes/pi-setup.js';
import { previewCapabilityRoutes } from './routes/preview-capabilities.js';
import { previewLogRoutes } from './routes/preview-log.js';
import { previewRoutes } from './routes/preview.js';
import { projectContinuationRoutes } from './routes/project-continuation.js';
import { projectGezelRoutes } from './routes/project-gezels.js';
import { projectIconRoutes } from './routes/project-icon.js';
import { projectIndexViewRoutes } from './routes/project-index-views.js';
import { projectReportRoutes } from './routes/project-reports.js';
import { globalTaskRoutes, projectTaskRoutes } from './routes/project-tasks.js';
import { projectRoutes } from './routes/projects.js';
import { promptAssistRoutes } from './routes/prompt-assist.js';
import { promptConnectorRoutes } from './routes/prompt-connectors.js';
import { promptDraftRoutes } from './routes/prompt-drafts.js';
import { questionRoutes } from './routes/questions.js';
import { queueRoutes } from './routes/queues.js';
import { recognitionRoutes } from './routes/recognition.js';
import { referencePreviewRoutes } from './routes/reference-preview.js';
import { reminderRoutes } from './routes/reminders.js';
import { requestRoutes } from './routes/requests.js';
import { taskInputRoutes } from './routes/task-inputs.js';
import { webPageRoutes } from './routes/web-pages.js';

import { v1ChatRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-chat';
import { v1EmbeddingsRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-embeddings';
import { accountRoutes } from './routes/accounts.js';
import { appTokenRoutes } from './routes/app-tokens.js';
import { pairingCodeRoutes } from './routes/pairing-code.js';
import { remotesRoutes } from './routes/remotes.js';
import { renderRoutes } from './routes/render.js';
import { reportActionRoutes } from './routes/report-actions.js';
import { globalScriptRoutes } from './routes/scripts-global.js';
import { scriptRoutes } from './routes/scripts.js';
import { sdkTypesRoutes } from './routes/sdk-types.js';
import { searchRoutes } from './routes/search.js';
import { sessionRoutes } from './routes/sessions.js';
import { storageRoutes } from './routes/storage.js';
import { suggestedWorkRoutes } from './routes/suggested-work.js';
import { systemToolsetRoutes } from './routes/system-toolsets.js';
import { systemRoutes } from './routes/system.js';
import { terminalRoutes } from './routes/terminals.js';
import { timelineRoutes } from './routes/timeline.js';
import { toolRoutes } from './routes/tools.js';
import { toolsetConfigRoutes } from './routes/toolset-config.js';
import { usageRoutes } from './routes/usage.js';
import { v1AppsRoutes } from './routes/v1-apps.js';
import { v1GezelsRoutes } from './routes/v1-gezels.js';
import { v1IdentityRoutes } from './routes/v1-identity.js';
import { v1SignInRoutes } from './routes/v1-signin.js';
import { workOptionRoutes } from './routes/work-options.js';

import { v1ModelsRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-models';
import { v1ModelsEnsureRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-models-ensure';
import { v1ResponsesRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-responses';
import { v1TurnsRoutes } from '@bendyline/gezel-inference/internal/http/routes/v1-turns';
import {
  OFFICE_PANE_CSP,
  isOfficeListenerRequest,
  officeStaticRoutes,
} from '../office-host/static-routes.js';
import { mediaSearchRoutes } from './routes/media-search.js';
import { libreofficeSetupRoutes, officeSetupRoutes } from './routes/office-setup.js';
import { relevanceModelRoutes } from './routes/relevance-model.js';
import { retrievalPreviewRoutes } from './routes/retrieval-preview.js';
import { v1OpenApiRoutes } from './routes/v1-openapi.js';
import { v1RemoteRoutes } from './routes/v1-remote.js';
import { videoGenRoutes } from './routes/video-gen.js';
import { vscodeSetupRoutes } from './routes/vscode-setup.js';
import {
  gezelScopeGuard,
  projectScopeGuard,
  resolveIdentityScopeMode,
  resolveTeamScopeMode,
  resolveTokenScopeMode,
  sessionRouteGuard,
  teamRouteGuard,
} from './scope-guard.js';
import {
  SQUISQ_FONTS_PATH,
  squisqFontRoutes,
  squisqFormatsFontsDir,
  staticUiRoutes,
} from './static-ui.js';

interface BuildAppOptions {
  onUnexpectedHttpError?: UnexpectedHttpErrorHandler;
  /**
   * Preview-capability store to share with a separate plain-HTTP preview
   * listener (see `buildPreviewApp`). Both the minting endpoint (here) and
   * the serving route (there) must read the same store. Defaults to a fresh
   * private store when the caller doesn't split the two apps.
   */
  previewCapabilities?: PreviewCapabilityStore;
  /**
   * Origin of the plain-HTTP preview listener, so the mint endpoint can hand
   * back an external-browser URL that dodges the loopback-TLS cert warning.
   * Read lazily — the preview listener binds after this app is built.
   */
  previewBrowserOrigin?: () => string | null;
  /**
   * `container` builds the network-facing container listener's app (ADR
   * 0029): its own host policy, a route denylist, and only account sessions
   * and approved app grants as credentials. See container-listener.ts.
   */
  listener?: 'loopback' | 'container';
  containerHosts?: ContainerHostPolicy;
}

export function buildApp(baseCtx: ServiceContext, options: BuildAppOptions = {}): Hono {
  const container = options.listener === 'container';
  // Every bearerAuth mount below, and every router that checks a token
  // itself, reads ctx.tokenStore: narrowing it here covers them all.
  const ctx: ServiceContext = container
    ? new Proxy(baseCtx, {
        get(target, key, receiver) {
          if (key === 'tokenStore') return containerTokenStore(target.tokenStore);
          return Reflect.get(target, key, receiver);
        },
      })
    : baseCtx;
  const app = new Hono();
  const previewCapabilities = options.previewCapabilities ?? new PreviewCapabilityStore();
  const httpLog = createLogger('http');

  // Outermost, so the time covers every other middleware. `Server-Timing`
  // lets the renderer tell daemon time from time spent waiting to be served.
  app.use('*', async (c, next) => {
    const started = performance.now();
    const done = beginPerfRequest(c.req.method, c.req.path);
    try {
      await next();
    } finally {
      const ms = performance.now() - started;
      try {
        c.res.headers.set('server-timing', `app;dur=${ms.toFixed(1)}`);
      } catch {
        /* immutable or absent response on a thrown request */
      }
      done(c.res?.status ?? 500);
    }
  });

  app.use('*', async (c, next) => {
    await next();
    // The Office task pane shows the chat by framing this UI's embedded page
    // from its own origin. Only that page, only same-origin, and only on the
    // Office listener: every other response keeps frame-ancestors 'none'.
    const embeddedInOfficePane =
      c.req.path === '/' &&
      c.req.query('embedded') === 'chat' &&
      isOfficeListenerRequest(
        // HTTP/2 carries the authority in `c.req.url`, not a Host header (see host-guard.ts).
        c.req.header('host') ?? urlAuthority(c.req.url),
        ctx.officeHostOrigin?.() ?? null,
      );
    if (c.req.path.startsWith('/office/')) {
      c.res.headers.set('content-security-policy', OFFICE_PANE_CSP);
      c.res.headers.set('x-frame-options', 'DENY');
    } else if (!c.req.path.startsWith('/preview/')) {
      c.res.headers.set(
        'content-security-policy',
        [
          "default-src 'self'",
          // 'wasm-unsafe-eval' is required to compile WebAssembly at all.
          // The UI's proofing (harper.js) and spreadsheet calculation
          // (IronCalc) engines are served same-origin; without this Chromium
          // refuses their compilation. Harper is instantiated in a blob worker.
          // It permits WASM compilation only, NOT eval() of JavaScript.
          "script-src 'self' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          "media-src 'self' blob: data:",
          "worker-src 'self' blob:",
          // blob: is in-memory bytes the page already holds, never the
          // network. Chromium does not count it as 'self', and the squisq
          // data card fetches the blob: URL its media provider resolves.
          "connect-src 'self' blob:",
          "object-src 'none'",
          "base-uri 'none'",
          "frame-src 'self'",
          embeddedInOfficePane ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
          "form-action 'self'",
          // Chromium does not yet implement the draft CSP `webrtc` directive.
          // An unknown directive only produces console noise; it is not a guard.
        ].join('; '),
      );
      c.res.headers.set('x-frame-options', embeddedInOfficePane ? 'SAMEORIGIN' : 'DENY');
    }
    c.res.headers.set('x-content-type-options', 'nosniff');
    c.res.headers.set('referrer-policy', 'no-referrer');
    c.res.headers.set('x-dns-prefetch-control', 'off');
  });

  // Strip HTTP/2-illegal hop-by-hop headers from every response BEFORE
  // it's serialized. `hono/streaming`'s `streamSSE` unconditionally sets
  // `Connection: keep-alive`, which Node's http2 layer rejects with
  // ERR_HTTP2_INVALID_CONNECTION_HEADERS — that's the gotcha we hit
  // when the daemon serves SSE over h2. Cheaper than forking Hono. The
  // strip is harmless under HTTP/1.1 (Node manages the connection on
  // its own when no header is sent), so we do it unconditionally rather
  // than gating on the negotiated protocol.
  app.use('*', async (c, next) => {
    await next();
    c.res.headers.delete('connection');
    c.res.headers.delete('keep-alive');
    c.res.headers.delete('upgrade');
    c.res.headers.delete('proxy-connection');
    c.res.headers.delete('transfer-encoding');
  });

  // Route-local catch blocks historically reflected exception messages in
  // JSON 500s, bypassing app.onError. Normalize every server error at the
  // outer boundary while retaining the full detail in correlated logs. This
  // belongs inside the security-header middleware so replacement responses
  // receive the same browser protections as successful responses.
  app.use('*', opaqueServerErrors(httpLog, options.onUnexpectedHttpError));

  // DNS-rebinding guard. Runs before auth and the static UI so a page on
  // an attacker-controlled hostname rebound to 127.0.0.1 can't reach any
  // surface. Loopback Host literals only; see host-guard.ts for why this
  // doesn't break legitimate cross-origin /v1 apps.
  app.use('*', hostGuard(container ? (options.containerHosts ?? {}) : {}));
  if (container) app.use('*', containerRouteDenylist());
  app.use('*', classifyMalformedJsonBody());

  // Gate only the API and event stream. The static UI bundle is public —
  // it's just HTML/JS/CSS, and the token needs to be injected by the UI
  // script anyway to hit the API. Loopback + bearer is still the real fence.
  // `/api/*` is the internal product API, gated by the per-launch root token,
  // scoped UI/session credentials, or an explicitly user-approved CLI token.
  // `/v1/*` is the public OpenAI-compatible facade aimed at third-party
  // local apps. Auth is selective: `/v1/apps/register` and the grant
  // polling endpoints must be reachable WITHOUT a token (the app
  // doesn't have one yet), so `/v1/apps` declares auth per-route inside
  // its router rather than at the mount.
  app.use('/api/*', bearerAuth(ctx.tokenStore));
  app.use('/api/*', requireInternalApiAccess());
  // A paired-device (`remote-inference`) token can ONLY run inference — confine
  // it to `/v1/remote/*` so it never reaches this host's projects/fs/sessions.
  app.use('/api/*', denyRemoteInferenceScope());
  // Entity ids are opaque path segments, never path fragments. Validate at
  // the shared HTTP boundary before any of the many project/gezel routers can
  // decode and forward a traversal-shaped parameter into filesystem helpers.
  const requireSafeEntityId: MiddlewareHandler = async (c, next) => {
    const id = c.req.param('id');
    if (!isSafeEntityId(id)) {
      return c.json({ error: 'invalid entity id', code: 'invalid_entity_id' }, 400);
    }
    await next();
  };
  app.use('/api/projects/:id', requireSafeEntityId);
  app.use('/api/projects/:id/*', requireSafeEntityId);
  app.use('/api/gezels/:id', requireSafeEntityId);
  app.use('/api/gezels/:id/*', requireSafeEntityId);
  app.use(
    '/events/*',
    bearerAuth(ctx.tokenStore, {
      allowQueryToken: (method, path) =>
        method === 'GET' &&
        ['/events/chat', '/events/chat/project', '/events/chat/all'].includes(path),
    }),
  );
  app.use('/events/*', requireInternalApiAccess());
  app.use('/events/*', denyRemoteInferenceScope());
  // A session's MCP bearer is not a renderer/admin credential. Admit only the
  // own-project/own-gezel and explicitly shared MCP routes classified by the
  // deny-by-default guard. Root/UI callers bypass it.
  const sessionRouteLog = createLogger('session-route');
  const isProjectLinked = (sourceProjectId: string, targetProjectId: string) =>
    ctx.store.projectLinksTo(sourceProjectId, targetProjectId);
  const scopedSessionRoutes = sessionRouteGuard({
    log: (m) => sessionRouteLog.warn(m),
    logRoutine: (m) => sessionRouteLog.debug(m),
    isProjectLinked,
    isUserDirectedTurn: (sessionId) => ctx.chat.isUserDirectedTurn(sessionId),
    isCheckInTurn: (sessionId) => ctx.chat.isCheckInTurn(sessionId),
    taskStatus: async (projectId, num) =>
      (await ctx.store.readTask(projectId, num))?.status ?? null,
    staleStepSession: async (sessionId, projectId, num) =>
      staleStepSessionRefusal(
        await ctx.chat.getSessionRecord(sessionId),
        await ctx.store.readTask(projectId, num),
      ),
  });
  app.use('/api/*', scopedSessionRoutes);
  app.use('/events/*', scopedSessionRoutes);
  // An outside AI app's `harness` token (Gezel's tools in Claude Code, Codex,
  // …): its own, smaller deny-by-default allowlist. Root/UI/session callers
  // bypass it.
  const harnessRouteLog = createLogger('harness-route');
  const scopedHarnessRoutes = harnessRouteGuard({
    readConfig: () => ctx.store.readConfig(),
    log: (m) => harnessRouteLog.warn(m),
  });
  app.use('/api/*', scopedHarnessRoutes);
  app.use('/events/*', scopedHarnessRoutes);
  // Per-session token scope (#10): confine a session-scoped MCP token to
  // `/api/projects/<its project>/*`. Runs after bearerAuth (which populates
  // `c.var.auth`) and before the project routers below. Mode is set by
  // GEZEL_TOKEN_SCOPE (enforce [default] | audit | off); denials are logged.
  const scopeLog = createLogger('token-scope');
  app.use(
    '/api/projects/*',
    projectScopeGuard({
      mode: resolveTokenScopeMode(process.env.GEZEL_TOKEN_SCOPE),
      log: (m) => scopeLog.warn(m),
      isProjectLinked,
    }),
  );
  // Team-route gating (#10 increment 2): deny a NON-coordinator session
  // token the team/orchestration routes (create/message gezels, create
  // projects + tasks, cross-gezel asks). Runs across all of `/api/*` (team
  // routes span /api/gezels, /api/asks, /api/tasks, …). Enforced by default
  // (GEZEL_TEAM_SCOPE), with an explicit audit escape hatch for rollout
  // diagnostics.
  const teamLog = createLogger('team-scope');
  app.use(
    '/api/*',
    teamRouteGuard({
      mode: resolveTeamScopeMode(process.env.GEZEL_TEAM_SCOPE),
      log: (m) => teamLog.warn(m),
    }),
  );
  // Gezel-identity gating (#10 increment 3): confine a non-coordinator
  // session to its OWN gezel's identity/private state (path/query/body
  // gezelId). Coordinators bypass. Enforced by default
  // (GEZEL_IDENTITY_SCOPE), with an explicit audit escape hatch.
  const identityLog = createLogger('gezel-scope');
  app.use(
    '/api/*',
    gezelScopeGuard({
      mode: resolveIdentityScopeMode(process.env.GEZEL_IDENTITY_SCOPE),
      log: (m) => identityLog.warn(m),
    }),
  );
  // CORS for the public `/v1/*` surface so browser-resident apps (and
  // any localhost dev server) can hit the daemon. The middleware
  // attaches headers AFTER auth has run, so a 401 / 403 still carries
  // the CORS headers required for the browser to read the error.
  const corsOptions = { officeHostOrigin: () => ctx.officeHostOrigin?.() ?? null };
  app.use('/v1/*', v1Cors(corsOptions));

  // Global error handler. Without this, a ZodError thrown from a route's
  // inline `Schema.parse(await c.req.json())` becomes a generic Hono 500
  // with no body content the client can use, and `GezelApiError` ends
  // up wrapping it as "Gezel API error 500 on POST …" — the model sees
  // no actionable message. The MCP-bridge layer surfaces the wrapped
  // message verbatim to the model, so a Zod schema mismatch (missing
  // `craftbookId`/`steps` on `create_task`, etc.) currently looks like
  // "API down" rather than "you need to supply this field".
  //
  // Translate ZodError → 422 + a flat one-line message that names the
  // path and the issue, e.g. `craftbookId: exactly one of craftbookId or
  // steps must be provided for the main craftbook`. Multiple issues join
  // with a semicolon so the model sees every constraint at once. Unexpected
  // exceptions are logged with a correlation id; their internal details are
  // never reflected to HTTP clients.
  app.onError((err, c) => {
    const requestId = randomUUID();
    // The shared mapper gives validation failures and typed errors their
    // status on both hosts; on the network nothing else is reflected.
    const reply = errorToResponse(err, { exposeUnknown: false, requestId });
    if (reply.status === 500) {
      const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
      // A preview URL carries its capability token in the path.
      const path = redactPathSecrets(c.req.path);
      httpLog.error(
        `[http] unhandled request error id=${requestId} method=${c.req.method} path=${path}: ${detail}`,
      );
      notifyUnexpectedHttpError(
        options.onUnexpectedHttpError,
        {
          kind: 'unhandled_exception',
          requestId,
          method: c.req.method,
          path,
          status: 500,
          detail,
        },
        httpLog,
      );
    }
    return c.json(reply.body, reply.status as 422);
  });

  // The container listener faces a network: answer liveness and the
  // compatibility handshake, never the pid, host or engine details.
  if (container) {
    app.get('/api/health', (c) =>
      c.json({
        ok: true as const,
        version: GEZEL_VERSION,
        apiCompat: { floor: GEZEL_API_GENERATION_FLOOR, current: GEZEL_API_GENERATION },
        serviceRole: ctx.serviceRole,
      }),
    );
  }
  // A gezel MCP server started by a CLI agent trades its short-lived code for
  // its session token. Loopback only: the container listener faces a network.
  if (!container) {
    app.post(SESSION_BOOTSTRAP_PATH, async (c) => {
      const body = (await c.req.json().catch(() => null)) as { code?: unknown } | null;
      const record =
        typeof body?.code === 'string' && body.code.length > 0
          ? ctx.tokenStore.redeemSessionBootstrap(body.code)
          : null;
      if (!record) return c.json({ error: 'unauthorized' }, 401);
      return c.json({ token: record.token });
    });
  }
  app.get('/api/health', (c) => {
    // The supervisor sets three env vars about the llama-server backend:
    //   GEZEL_LLAMA_SERVER_BACKEND   — what's actually configured this
    //                                  launch (override-applied; may be
    //                                  undefined if no binary matched).
    //   GEZEL_LLAMA_DETECTED_BACKEND — what the hardware probe found,
    //                                  independent of any override.
    //   GEZEL_LLAMA_DETECTED_VENDOR  — best-effort GPU vendor (amd /
    //                                  nvidia / intel), independent of
    //                                  the chosen backend. Lets the
    //                                  Home tab label "AMD GPU" instead
    //                                  of generic "GPU" for Radeon
    //                                  users on the Vulkan backend.
    // Forward all three so the Home tab can label what's running AND
    // the Settings dropdown can offer the full set of hardware-supported
    // choices regardless of any user pin.
    const known = ['cuda', 'rocm', 'vulkan', 'metal', 'cpu'] as const;
    const knownVendors = ['amd', 'nvidia', 'intel'] as const;
    const backendRaw = process.env.GEZEL_LLAMA_SERVER_BACKEND;
    const detectedRaw = process.env.GEZEL_LLAMA_DETECTED_BACKEND;
    const vendorRaw = process.env.GEZEL_LLAMA_DETECTED_VENDOR;
    const llamaCppBackend = known.find((b) => b === backendRaw);
    const llamaCppDetectedBackend = known.find((b) => b === detectedRaw);
    const llamaCppDetectedVendor = knownVendors.find((v) => v === vendorRaw);
    // A fourth: backends whose bundled build crashed on this machine and
    // were routed around. Without it the UI can see that the resolved and
    // detected backends differ but not why, which reads identically to a
    // user pin — and leaves someone silently on a slow engine.
    const llamaCppQuarantinedBackends = (process.env.GEZEL_LLAMA_QUARANTINED ?? '')
      .split(',')
      .map((v) => v.trim())
      .filter((v): v is (typeof known)[number] => known.some((b) => b === v));
    return c.json({
      ok: true as const,
      version: GEZEL_VERSION,
      // Sent unconditionally for the same reason as `ds4ServerBundled` below:
      // a client must be able to tell this daemon's answer apart from a
      // daemon too old to have one.
      apiCompat: { floor: GEZEL_API_GENERATION_FLOOR, current: GEZEL_API_GENERATION },
      serviceRole: ctx.serviceRole,
      ...(ctx.machineEngine ? { machineEngineConnected: ctx.machineEngine.isConnected() } : {}),
      // Its presence tells an app this daemon grants the `images` scope.
      images: {
        available: ctx.imageProvider.localAvailable() || ctx.imageProvider.appsUseMachineEngine(),
      },
      startedAt: ctx.startedAt,
      nodeVersion: process.versions.node,
      platform: process.platform,
      // `gezel stop` checks these before it kills the pid in runtime/pid.
      pid: process.pid,
      hostedBy: daemonHost(),
      ...(llamaCppBackend ? { llamaCppBackend } : {}),
      ...(llamaCppDetectedBackend ? { llamaCppDetectedBackend } : {}),
      ...(llamaCppDetectedVendor ? { llamaCppDetectedVendor } : {}),
      ...(llamaCppQuarantinedBackends.length > 0 ? { llamaCppQuarantinedBackends } : {}),
      // Sent unconditionally, unlike the fields above: `false` is a verdict
      // ("no ds4 build for this platform") the ds4 panel needs to tell apart
      // from a daemon too old to report it. `discoverNativeBinaries` stamps
      // this env var only when the binary is on disk, so its presence is the
      // same fact the provider itself launches from.
      ds4ServerBundled: Boolean(process.env.GEZEL_DS4_SERVER_BIN),
      // Process-wide semantic-search health. Sent unconditionally: 'cold'
      // is itself information (nothing has needed the embedder yet), and a
      // sticky 'disabled' here is the only place the failure is visible at
      // the daemon level.
      embeddings: embeddingsHealth(),
      // Boot probe rather than an env var: this one is a property of the
      // running process's own token, not something a supervisor could have
      // told us. `null` (non-Windows) is omitted, not sent as a value —
      // there is nothing to report where the condition cannot occur.
      ...(ctx.childProcessSpawn ? { childProcessSpawn: ctx.childProcessSpawn } : {}),
      ...(ctx.scriptSandbox ? { scriptSandbox: ctx.scriptSandbox() } : {}),
    });
  });

  app.route('/api/gezels', gezelRoutes(ctx));
  // Chat sub-routes (history/send/reset) are mounted under /api/agents too
  // so they hang off the agent they belong to.
  app.route('/api/gezels', chatRoutes(ctx));
  // Growth (XP / level-ups / traits) at /api/gezels/:id/growth/*
  app.route('/api/gezels', growthRoutes(ctx));
  app.route('/api/config', configRoutes(ctx));
  app.route('/api/accounts', accountRoutes(ctx));
  app.route('/api/app-tokens', appTokenRoutes(ctx));
  app.route('/api/credentials', credentialRoutes(ctx));
  // Bring-your-own OAuth apps (per-provider client id + keychain secret).
  app.route('/api/oauth-clients', oauthClientRoutes(ctx));
  app.route('/api/model-servers', modelServerRoutes(ctx));
  app.route('/api/openrouter', openRouterRoutes(ctx));
  app.route('/api/memory', memoryRoutes(ctx));
  app.route(
    '/api/projects',
    previewCapabilityRoutes(ctx, previewCapabilities, options.previewBrowserOrigin ?? (() => null)),
  );
  app.route('/api/projects', pageCheckRoutes(ctx, previewCapabilities));
  app.route('/api/projects', molenRoutes(ctx));
  app.route('/api/projects', projectPageLibraryRoutes(ctx));
  app.route('/api/projects', projectPageExportRoutes(ctx));
  app.route('/api/projects', previewLogRoutes(ctx));
  // Interactive type pages: the first-party bridge relaying page tool
  // invokes at /api/projects/:id/page-invoke (see routes/page-invoke.ts).
  app.route('/api/projects', pageInvokeRoutes(ctx));
  // The read half of the same bridge at /api/projects/:id/page-read.
  app.route('/api/projects', pageReadRoutes(ctx));
  app.route('/api/projects', pageTableRoutes(ctx));
  app.route('/api/projects', pageImportRoutes(ctx));
  app.route('/api/projects', referencePreviewRoutes(ctx));
  app.route('/api/projects', retrievalPreviewRoutes(ctx));
  app.route('/api/projects', projectRoutes(ctx));
  // Per-project gezels + import review queue at /api/projects/:id/gezels|imports/*
  app.route('/api/projects', projectGezelRoutes(ctx));
  // Suggested night work toggles at /api/projects/:id/suggested-work/*
  app.route('/api/projects', suggestedWorkRoutes(ctx));
  // The ranked routing options behind suggest_work at /api/projects/:id/work-options
  app.route('/api/projects', workOptionRoutes(ctx));
  // Report-embedded action requests at /api/projects/:id/report-actions/*
  app.route('/api/projects', reportActionRoutes(ctx));
  app.route('/api/projects', diffpackRoutes(ctx));
  // The Reports view's list and write-now at /api/projects/:id/reports*
  app.route('/api/projects', projectReportRoutes(ctx));
  // A project's own icon art at /api/projects/:id/icon*
  app.route('/api/projects', projectIconRoutes(ctx));
  app.route('/api/projects', projectIndexViewRoutes(ctx));
  app.route('/api/projects', promptDraftRoutes(ctx));
  // Per-project GitHub operations live at /api/projects/:id/github/*
  app.route('/api/projects', gitRoutes(ctx, 'git'));
  // Legacy alias: the same local-git routes under the old /github segment,
  // kept so older HTTP clients (e.g. a stale VSCode extension talking to a
  // newer machine daemon) keep working. Removal is a deliberate breaking
  // release, not a cleanup.
  app.route('/api/projects', gitRoutes(ctx, 'github'));
  app.route('/api/projects', githubRoutes(ctx));
  // Per-project mail operations live at /api/projects/:id/mail/*
  // Per-project connector operations live at /api/projects/:id/connectors/*
  app.route('/api/projects', connectorRoutes(ctx));
  app.route('/api/projects', webPageRoutes(ctx));
  app.route('/api/projects', promptConnectorRoutes(ctx));
  // Per-project lookouts live at /api/projects/:id/lookouts/*
  app.route('/api/projects', projectLookoutRoutes(ctx));
  // Per-project tasks live at /api/projects/:id/tasks/*
  // Before the task routes: `/tasks/input-preview` must not read as a task number.
  app.route('/api/projects', taskInputRoutes(ctx));
  app.route('/api/projects', projectTaskRoutes(ctx));
  app.route('/api/projects', projectContinuationRoutes(ctx));
  app.route('/api/projects', scriptRoutes(ctx));
  app.route('/api/scripts', globalScriptRoutes(ctx));
  app.route('/api/sdk', sdkTypesRoutes());
  // Per-session pasted/uploaded images live at
  // /api/projects/:pid/sessions/:sid/images[/:filename]
  app.route('/api/projects', imagesRoutes(ctx));
  // Per-project tool endpoints backing new MCP tools (fetch_url,
  // grep_files, find_files, diff_files, read_image_as_base64,
  // list/extract_archive, run_git). Live at /api/projects/:id/tools/*.
  app.route('/api/projects', toolRoutes(ctx));
  // Bounded one-shot model calls for repository workflow drivers.
  app.route('/api/projects', completionRoutes(ctx));
  app.route('/api/projects', promptAssistRoutes(ctx));
  // Per-project terminal threads live at /api/projects/:id/terminals/*
  app.route('/api/projects', terminalRoutes(ctx));
  // People (face lane): /api/projects/:id/people[...] + the global
  // disable-and-erase endpoint at /api/people/wipe.
  app.route('/api/projects', projectPeopleRoutes(ctx));
  app.route('/api/people', peopleWipeRoutes(ctx));
  app.route('/api/tasks', globalTaskRoutes(ctx));
  app.route('/api/craftbooks', craftbookRoutes(ctx));
  app.route('/api/usage', usageRoutes(ctx));
  app.route('/api/queues', queueRoutes(ctx));
  app.route('/api/activity', activityRoutes(ctx));
  app.route('/api/requests', requestRoutes(ctx));
  app.route('/api/cache', cacheRoutes(ctx));
  app.route('/api/ai', aiRoutes(ctx));
  app.route('/api/documents', documentRoutes(ctx));
  app.route('/api/document-media-export', documentMediaExportRoutes(ctx));
  app.route('/api/search', searchRoutes(ctx));
  app.route('/api/folders', folderRoutes(ctx));
  app.route('/api/storage', storageRoutes(ctx));
  app.route('/api/models', modelsRoutes(ctx));
  // Remote model execution: A's paired-server admin surface (list/pair/unpair).
  app.route('/api/remotes', remotesRoutes(ctx));
  // This daemon's connect code, while it owns the LAN listener.
  app.route('/api/remote-serving/pairing-code', pairingCodeRoutes(ctx));
  // Machine-broker LAN-serving administration, proxied to
  // /v1/remote/manage/serving with the bridge credential; 503 without a broker.
  app.route('/api/machine-serving', machineServingRoutes(ctx));
  app.route('/api/ollama', ollamaRoutes(ctx));
  app.route('/api/llama-cpp', llamaCppRoutes(ctx));
  app.route('/api/model-imports', modelImportRoutes(ctx));
  app.route('/api/model-fitness', modelFitnessRoutes(ctx));
  app.route('/api/ds4', ds4Routes(ctx));
  app.route('/api/mlx', mlxRoutes(ctx));
  app.route('/api/model-bundles', modelBundleRoutes(ctx));
  app.route('/api/model-migrations', modelMigrationRoutes(ctx));
  app.route('/api/engines', enginesRoutes(ctx));
  app.route('/api/eval', evalRoutes(ctx));
  app.route('/api/image-gen', imageGenRoutes(ctx));
  app.route('/api/video-gen', videoGenRoutes(ctx));
  app.route('/api/audio', audioRoutes(ctx));
  app.route('/api/recognition', recognitionRoutes(ctx));
  app.route('/api/devices', deviceRoutes(ctx));
  app.route('/api/lookouts', lookoutRoutes(ctx));
  app.route('/api/catalog', catalogRoutes(ctx));
  app.route('/api/toolset', toolsetConfigRoutes(ctx));
  app.route('/api/sessions', sessionRoutes(ctx));
  // Direct MCP tool list/invoke for CLI/TUI "CLI mode" — also under
  // /api/sessions/:id/tools/*.
  app.route('/api/sessions', mcpToolRoutes(ctx));
  app.route('/api/questions', questionRoutes(ctx));
  app.route('/api/reminders', reminderRoutes(ctx));
  app.route('/api/permissions', permissionRoutes(ctx));
  app.route('/api/asks', askRoutes(ctx));
  app.route('/api/system', systemRoutes(ctx));
  app.route('/api/night-shift', nightShiftRoutes(ctx));
  app.route('/api/meester-status', meesterStatusRoutes(ctx));
  app.route('/api/ambient-dashboard', ambientDashboardRoutes(ctx));
  app.route('/api/system-toolsets', systemToolsetRoutes(ctx));
  app.route('/api/gilde-updates', gildeUpdateRoutes(ctx));
  app.route('/api/page-libraries', pageLibraryRoutes(ctx));
  app.route('/api/knowledge', knowledgeRoutes(ctx));
  app.route('/api/relevance-model', relevanceModelRoutes(ctx));
  app.route('/api/media-search', mediaSearchRoutes(ctx));
  app.route('/api/ai-apps', aiAppRoutes(ctx));
  app.route('/api/app-tools', appToolRoutes(ctx));
  app.route('/api/app-serve', appServeRoutes(ctx));
  app.route('/api/codex-setup', codexSetupRoutes(ctx));
  app.route('/api/harness-tools', harnessToolsRoutes(ctx));
  app.route('/api/opencode-setup', opencodeSetupRoutes(ctx));
  app.route('/api/pi-setup', piSetupRoutes(ctx));
  app.route('/api/vscode-setup', vscodeSetupRoutes(ctx));
  app.route('/api/office-setup', officeSetupRoutes(ctx));
  app.route('/api/libreoffice-setup', libreofficeSetupRoutes(ctx));
  app.route('/api/history', historyRoutes(ctx));
  app.route('/api/handboek', handboekRoutes(ctx));
  app.route('/api/channels', channelRoutes(ctx));
  app.route('/api/render', renderRoutes(ctx));
  app.route('/api/timeline', timelineRoutes(ctx));
  app.route('/events/chat', chatEventsRoutes(ctx));

  // Master switch for the OpenAI-compatible facade (Settings →
  // Integrations). Registration remains reachable because non-OpenAI
  // first-party clients (notably the CLI) use the same consent router; the
  // register route itself rejects only requests that include `openai`.
  const openaiEndpointsGate = requireOpenAiEndpointsEnabled(ctx);

  // `/v1/apps/*` is the public registration + consent surface. Routes
  // inside declare their own auth (some unauth, some root-only, some
  // per-app); see `routes/v1-apps.ts` for the per-endpoint matrix.
  // Gezel's tools in other AI apps: the owner credential, read from this
  // account's `runtime/`, is traded for a project-bound `harness` token.
  // Registered before the consent router, which owns the rest of `/v1/apps`.
  app.route('/v1/apps/harness-connect', harnessConnectRoutes(ctx));
  // Account sign-in (ADR 0029), ahead of the consent router like the above.
  app.route('/v1/apps/signin', v1SignInRoutes(ctx));
  app.route('/v1/apps', v1AppsRoutes(ctx));
  app.use('/v1/knowledge/*', openaiEndpointsGate);
  app.use('/v1/knowledge/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/knowledge/*', denyRemoteInferenceScope());
  app.use('/v1/knowledge/*', requireScope('knowledge'));
  app.route('/v1/knowledge', v1KnowledgeRoutes(ctx));

  // Local image generation for apps. Consent to the `images` scope is the
  // gate, not the Integrations switch: nothing OpenAI-compatible is served.
  // Apps get on-device models only, on the machine broker once one is
  // adopted, whatever provider the person renders with themselves.
  app.use('/v1/images/*', openAiErrorEnvelope());
  app.use('/v1/images/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/images/*', denyRemoteInferenceScope());
  app.use('/v1/images/*', requireScope('images'));
  app.use(
    '/v1/images/*',
    machineEngineProxy(ctx, '/v1/images', '/v1/remote/manage/images', [], () =>
      ctx.imageProvider.appsUseMachineEngine(),
    ),
  );
  app.route(
    '/v1/images',
    v1ImagesRoutes({
      home: ctx.home,
      catalog: ctx.catalog,
      store: ctx.store,
      images: {
        available: () => ctx.imageProvider.localAvailable(),
        current: () => ctx.imageProvider.localProvider(),
        reset: () => ctx.imageProvider.reset(),
        pulls: ctx.imagePulls,
        loraPulls: ctx.imageLoraPulls,
      },
    }),
  );

  // `/v1/openapi.json` describes the public contract — served unauth
  // so app authors browsing the schema don't need a token first.
  app.route('/v1/openapi.json', v1OpenApiRoutes());

  // `/v1/identity` — unauth device-identity handshake for remote model
  // execution pairing (public material only; no token exists yet at pairing).
  app.route('/v1/identity', v1IdentityRoutes(ctx));

  // `/ollama/v1/*` — Ollama-compatible facade (tags + chat). Auth +
  // openai scope match `/v1/*`. CORS is also enabled so browser apps
  // targeting Ollama can swap baseUrl without origin grief.
  app.use('/ollama/v1/*', v1Cors(corsOptions));
  app.use('/ollama/v1/*', openaiEndpointsGate);
  app.use('/ollama/v1/*', bearerAuth(ctx.tokenStore));
  app.use('/ollama/v1/*', requireScope('openai'));
  app.route('/ollama/v1', ollamaCompatRoutes(ctx));

  // `/v1/chat/*`, `/v1/responses`, and `/v1/models/*` are the
  // OpenAI-compatible inference
  // surface. Gated by bearer auth + the `openai` scope (root passes
  // any scope check). Third-party apps acquire a token through
  // `/v1/apps/register`; the desktop discovery credential explicitly carries
  // `openai`. Session/MCP tokens do not reach this facade, while the
  // process-local root remains the deliberate wildcard.
  app.use('/v1/chat/*', openAiErrorEnvelope());
  app.use('/v1/chat/*', openaiEndpointsGate);
  app.use('/v1/chat/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/chat/*', requireScope('openai'));
  // A connected app that supplies Gezel's stable conversation header gets a
  // read-only transcript mirror under the selected gezel. Requests without the
  // header remain the ordinary stateless inference surface.
  app.route('/v1/chat', v1ChatRoutes(ctx, { externalConversation: { sourceFromAuth: true } }));

  // Codex custom model providers use the Responses wire protocol. Keep this
  // on the authenticated per-user listener: the response facade is inference
  // only, but it must never expose a user's installed models to an arbitrary
  // local process through the unauthenticated fixed-port emulation listener.
  app.use('/v1/responses', openAiErrorEnvelope());
  app.use('/v1/responses', openaiEndpointsGate);
  app.use('/v1/responses', bearerAuth(ctx.tokenStore));
  app.use('/v1/responses', requireScope('openai'));
  app.use('/v1/responses/*', openAiErrorEnvelope());
  app.use('/v1/responses/*', openaiEndpointsGate);
  app.use('/v1/responses/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/responses/*', requireScope('openai'));
  app.route('/v1/responses', v1ResponsesRoutes(ctx));

  // `/v1/turns` — one chat turn this daemon runs to its end while the calling
  // app runs the tools (core `schemas/app-turn.ts`). Inference only, like the
  // routes above: the app supplies the conversation and keeps it, so nothing
  // here reads or writes a project, a gezel or a session.
  app.use('/v1/turns', openAiErrorEnvelope());
  app.use('/v1/turns', openaiEndpointsGate);
  app.use('/v1/turns', bearerAuth(ctx.tokenStore));
  app.use('/v1/turns', requireScope('openai'));
  app.use('/v1/turns/*', openAiErrorEnvelope());
  app.use('/v1/turns/*', openaiEndpointsGate);
  app.use('/v1/turns/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/turns/*', requireScope('openai'));
  app.route('/v1/turns', v1TurnsRoutes(ctx));

  // `/v1/remote/*` — inference-only surface for paired client devices. Gated by
  // the `remote-inference` scope, so a remote token reaches ONLY inference and
  // gets 403 on every project/fs `/api/*` route.
  app.use('/v1/remote/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/remote/*', requireScope('remote-inference'));
  app.route('/v1/remote', v1RemoteRoutes(ctx));

  app.use('/v1/embeddings', openAiErrorEnvelope());
  app.use('/v1/embeddings', openaiEndpointsGate);
  app.use('/v1/embeddings', bearerAuth(ctx.tokenStore));
  app.use('/v1/embeddings', requireScope('openai'));
  app.use('/v1/embeddings/*', openAiErrorEnvelope());
  app.use('/v1/embeddings/*', openaiEndpointsGate);
  app.use('/v1/embeddings/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/embeddings/*', requireScope('openai'));
  app.route('/v1/embeddings', v1EmbeddingsRoutes(ctx));

  app.use('/v1/gezels', openAiErrorEnvelope());
  app.use('/v1/gezels', openaiEndpointsGate);
  app.use('/v1/gezels', bearerAuth(ctx.tokenStore));
  app.use('/v1/gezels', requireScope('openai'));
  app.use('/v1/gezels/*', openAiErrorEnvelope());
  app.use('/v1/gezels/*', openaiEndpointsGate);
  app.use('/v1/gezels/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/gezels/*', requireScope('openai'));
  app.route('/v1/gezels', v1GezelsRoutes(ctx));

  app.use('/v1/models', openAiErrorEnvelope());
  app.use('/v1/models', openaiEndpointsGate);
  app.use('/v1/models', bearerAuth(ctx.tokenStore));
  app.use('/v1/models', requireScope('openai'));
  app.use('/v1/models/*', openAiErrorEnvelope());
  app.use('/v1/models/*', openaiEndpointsGate);
  app.use('/v1/models/*', bearerAuth(ctx.tokenStore));
  app.use('/v1/models/*', requireScope('openai'));
  app.use(
    '/v1/models/ensure',
    machineEngineProxy(ctx, '/v1/models/ensure', '/v1/remote/models/ensure'),
  );
  app.use(
    '/v1/models/ensure/*',
    machineEngineProxy(ctx, '/v1/models/ensure', '/v1/remote/models/ensure'),
  );
  // `/v1/models/ensure*` MUST mount BEFORE the bare `/v1/models` route
  // so its more specific paths win — Hono's nested routers don't
  // intercept extensions otherwise.
  app.route('/v1/models/ensure', v1ModelsEnsureRoutes(ctx));
  app.route('/v1/models', v1ModelsRoutes(ctx));
  // Header-less iframe requests authenticate with a short-lived capability
  // minted by the first-party project endpoint. A path segment carries it so
  // relative assets inherit authority without exposing a UI/root credential.
  app.route('/preview', previewRoutes(ctx, previewCapabilities));

  // Office task-pane pages. Mounted before the UI catch-all, which would
  // otherwise answer `/office/...` with the SPA shell.
  if (ctx.officeDir) app.route('/office', officeStaticRoutes(ctx.officeDir));

  // Static UI. If the service was built with a bundled @bendyline/gezel-ui bundle,
  // serve it at `/`. Otherwise return a friendly placeholder so browsers
  // hitting the daemon directly see something sensible.
  if (ctx.uiDir) {
    const squisqFonts = squisqFormatsFontsDir();
    if (squisqFonts) app.route(SQUISQ_FONTS_PATH, squisqFontRoutes(squisqFonts));
    else httpLog.warn('@bendyline/squisq-formats fonts not found; PDF export in the app will fail');
    app.route('/', staticUiRoutes(ctx.uiDir));
  } else {
    app.get('/', (c) =>
      c.html(
        `<!doctype html><html><body style="font-family:system-ui;padding:2rem"><h1>Gezel daemon</h1><p>Version ${GEZEL_VERSION}. The web UI bundle was not included with this build. Use the CLI or a client to interact.</p></body></html>`,
      ),
    );
  }

  return app;
}

/**
 * A minimal Hono app that serves ONLY the `/preview/*` route, meant to run on
 * a separate plain-HTTP loopback listener alongside the main HTTPS app.
 *
 * Why a second app and not just the main one over HTTP: the whole point of
 * loopback TLS is to keep the bearer-gated `/api` surface off a plain-HTTP
 * port. Preview is the one surface that doesn't rely on that transport — it's
 * authenticated by an in-path capability token and sandboxed with its own CSP
 * — so it's safe to expose over HTTP, letting an external browser open a
 * preview without the self-signed-cert warning. The capability store is shared
 * with the main app (which mints the tokens); this app only serves them.
 */
export function buildPreviewApp(
  ctx: ServiceContext,
  previewCapabilities: PreviewCapabilityStore,
  options: BuildAppOptions = {},
): Hono {
  const app = new Hono();
  const httpLog = createLogger('http-preview');

  app.use('*', async (c, next) => {
    await next();
    c.res.headers.delete('connection');
    c.res.headers.delete('keep-alive');
    c.res.headers.delete('upgrade');
    c.res.headers.delete('proxy-connection');
    c.res.headers.delete('transfer-encoding');
  });
  app.use('*', opaqueServerErrors(httpLog, options.onUnexpectedHttpError));
  app.use('*', hostGuard());
  app.route('/preview', previewRoutes(ctx, previewCapabilities));
  app.get('/*', (c) => c.json({ error: 'not found' }, 404));

  return app;
}

function urlAuthority(url: string): string | undefined {
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
  }
}
