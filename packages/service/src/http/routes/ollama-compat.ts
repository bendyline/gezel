import { createLogger, externalGezelModelId, toolCallBlockedHistoryEntry } from '@bendyline/gezel';
import { appendCallerOwnedActionLedger } from '@bendyline/gezel-inference/internal/http/openai-compat/action-ledger';
import { profileForCallerOwnedInference } from '@bendyline/gezel-inference/internal/http/openai-compat/caller-owned-profile';
import { callerOwnedTargetRefusal } from '@bendyline/gezel-inference/internal/http/openai-compat/caller-providers';
import type { ChatTarget } from '@bendyline/gezel-inference/internal/http/openai-compat/chat-target';
import { resolveChatTarget } from '@bendyline/gezel-inference/internal/http/openai-compat/chat-target';
import {
  MAX_EMBEDDING_INPUTS,
  createEmbeddings,
} from '@bendyline/gezel-inference/internal/http/openai-compat/embeddings';
import { engineFailure } from '@bendyline/gezel-inference/internal/http/openai-compat/engine-failure';
import {
  type OllamaRequestOptions,
  overlayOllamaRequestTuning,
} from '@bendyline/gezel-inference/internal/http/openai-compat/request-tuning';
import { inferFinishReason } from '@bendyline/gezel-inference/internal/http/openai-compat/streaming';
import { createToolCallScreen } from '@bendyline/gezel-inference/internal/http/openai-compat/tool-call-screen';
import {
  type ChatCompletionRequest,
  flattenTranscriptIntoPrompt,
  parseGezelModelRef,
  resolveModelTarget,
  translateMessagesWithPrefix,
} from '@bendyline/gezel-inference/internal/http/openai-compat/translate';
import {
  providerListable,
  servableGezelIds,
} from '@bendyline/gezel-inference/internal/http/routes/v1-models';
import { ModelNotInstalledError } from '@bendyline/gezel-inference/internal/providers/types';
import type {
  ExternalToolCall,
  ExternalToolSpec,
  ImageAttachment,
  LLMSession,
  ProviderName,
  TurnUsage,
} from '@bendyline/gezel-inference/internal/providers/types';
import { sniffImageMime } from '@bendyline/gezel/local-loop';
import { Hono } from 'hono';
import { stream as honoStream } from 'hono/streaming';
import { ZodError, z } from 'zod';
import type { ServiceContext } from '../context.js';

const log = createLogger('ollama-compat');

/**
 * `/ollama/v1/*` — Ollama-compatible facade.
 *
 * The narrative split for the casual reviewer:
 *
 *   - `/api/ollama/*` — gezel acts as an Ollama *client* (detect /
 *     start / pull / status of a local Ollama daemon).
 *   - `/v1/*`         — gezel acts as an OpenAI-compatible *server*.
 *   - `/ollama/v1/*`  — gezel acts as an Ollama-compatible *server*,
 *     so apps already targeting Ollama can swap their baseUrl to
 *     gezel and route their inference through every provider gezel
 *     knows about (not just the local Ollama daemon).
 *
 * The same router also backs the opt-in **Ollama emulation listener**
 * (loopback port 11434, unauthenticated — see
 * [ollama-emulation.ts](../ollama-emulation.ts)), mounted there under
 * `/api` so stock Ollama clients' `{host}/api/*` paths line up.
 *
 * Surface: `/tags`, `/chat` (NDJSON, tools + images + options/format),
 * `/generate` (single-turn), `/embed` + legacy `/embeddings`, `/show`,
 * `/ps`. Chat and generate share `/v1/chat/completions`' semantics:
 * `gezel:<ref>` targets and the serving-gezel fallback (persona +
 * per-gezel tuning), per-model tuning with the request's
 * `options`/`format` overlaid on top, the behavior profile gated by
 * the `supportingBehaviors` switch, and caller-executed tools. Pull,
 * copy, delete are out of scope — use gezel's own `/v1/models/ensure`
 * (download) and `/v1/models` (list).
 */
const OllamaToolCallSchema = z.object({
  function: z.object({
    name: z.string().min(1),
    // Ollama's native shape carries arguments as a JSON OBJECT (unlike
    // OpenAI's string). Tolerate a pre-encoded string too — clients
    // that round-trip our own output may re-send either.
    arguments: z.union([z.record(z.string(), z.unknown()), z.string()]).default({}),
  }),
});

const OllamaMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string().default(''),
  /**
   * Ollama's multimodal field: BARE base64 image bytes (no data-URI
   * prefix, no mime type — the mime is sniffed from magic bytes).
   * Same reach as `/v1`'s image_url parts: only the LAST message's
   * images ride the in-flight prompt; images on prior turns drop.
   */
  images: z.array(z.string().min(1)).optional(),
  tool_calls: z.array(OllamaToolCallSchema).optional(),
  /** Newer Ollama clients label tool results with the tool's name. Accepted, unused. */
  tool_name: z.string().optional(),
});

const OllamaToolSchema = z.object({
  type: z.literal('function'),
  function: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    parameters: z.record(z.string(), z.unknown()).default({ type: 'object', properties: {} }),
  }),
});

/**
 * Ollama's per-request `options`. Only sampling-shaped keys are typed
 * and honored (overlaid onto resolved tuning); engine-level knobs the
 * pool owns (`num_ctx`, `num_thread`, `num_gpu`, …) are stripped by
 * the schema and ignored.
 */
const OllamaOptionsSchema = z.object({
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  top_k: z.number().int().optional(),
  min_p: z.number().optional(),
  num_predict: z.number().int().optional(),
  seed: z.number().int().optional(),
  repeat_penalty: z.number().optional(),
  presence_penalty: z.number().optional(),
  frequency_penalty: z.number().optional(),
});

/** Ollama structured output: `'json'` or a bare JSON schema object. */
const OllamaFormatSchema = z.union([z.literal('json'), z.record(z.string(), z.unknown())]);

/**
 * A request that named an engine this computer can never run (MLX on
 * Windows). The caller has to pick another model, so it gets the provider's
 * own sentence as a 400. Rethrown, it became an opaque 500.
 */
function isCallersEngineChoice(err: unknown): err is Error {
  return err instanceof Error && engineFailure(err).code === 'engine_unsupported';
}

/**
 * Ollama's `think`: a boolean, or an effort word on models that take one.
 * `false` answers without the reasoning phase; anything else keeps the
 * model's own setting.
 */
const OllamaThinkSchema = z.union([z.boolean(), z.string().max(32)]);

const OllamaChatRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(OllamaMessageSchema).min(1),
  stream: z.boolean().optional(),
  tools: z.array(OllamaToolSchema).optional(),
  options: OllamaOptionsSchema.optional(),
  format: OllamaFormatSchema.optional(),
  think: OllamaThinkSchema.optional(),
});

const OllamaGenerateRequestSchema = z.object({
  model: z.string().min(1),
  prompt: z.string().min(1),
  system: z.string().optional(),
  images: z.array(z.string().min(1)).optional(),
  stream: z.boolean().optional(),
  options: OllamaOptionsSchema.optional(),
  format: OllamaFormatSchema.optional(),
  think: OllamaThinkSchema.optional(),
});

const OllamaEmbedRequestSchema = z.object({
  model: z.string().min(1),
  input: z.union([z.string(), z.array(z.string()).min(1).max(MAX_EMBEDDING_INPUTS)]),
});

const OllamaLegacyEmbeddingsRequestSchema = z.object({
  model: z.string().min(1),
  prompt: z.string().min(1),
});

const OllamaShowRequestSchema = z.object({
  model: z.string().optional(),
  name: z.string().optional(),
});

type OllamaMessages = z.infer<typeof OllamaChatRequestSchema>['messages'];

interface OllamaTagsModel {
  name: string;
  model: string;
  modified_at: string;
  size: number;
  digest: string;
  details: {
    parent_model: string;
    format: string;
    family: string;
    families: string[];
    parameter_size: string;
    quantization_level: string;
  };
}

type OllamaDoneReason = 'stop' | 'length';

interface OllamaChatStreamChunk {
  model: string;
  created_at: string;
  message?: {
    role: 'assistant';
    content: string;
    tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> } }>;
  };
  done: boolean;
  done_reason?: OllamaDoneReason;
  total_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
}

/**
 * Never an agent CLI: the chat routes refuse them (see caller-providers.ts).
 * Never OpenRouter: hundreds of models an app could spend the person's credit
 * on, and it would count that app's use as Gezel's.
 */
const PROVIDERS_FOR_TAGS: readonly ProviderName[] = [
  'copilot',
  'openai',
  'anthropic',
  'ollama',
  'llama-cpp',
  'mlx',
];

/** Bare-base64 (Ollama) → data-URI image_url part; data URIs pass through. */
function toImageUrlPart(image: string): { type: 'image_url'; image_url: { url: string } } {
  const url = image.startsWith('data:') ? image : `data:${sniffImageMime(image)};base64,${image}`;
  return { type: 'image_url', image_url: { url } };
}

/** Bare-base64 → ImageAttachment for the single-turn /generate path. */
function toAttachment(image: string, index: number): ImageAttachment {
  const mimeType = sniffImageMime(image);
  return {
    base64: image,
    mimeType,
    filename: `image-${index}.${mimeType.split('/').pop() ?? 'bin'}`,
  };
}

/**
 * Convert Ollama-wire messages into the OpenAI shape `translateMessages`
 * consumes. The impedance mismatches are small but real:
 *
 *   - Ollama tool calls have no ids and OBJECT arguments; OpenAI needs
 *     string ids + JSON-string arguments. Ids are synthesized in order
 *     (`call_0`, `call_1`, …) and each `role: 'tool'` result consumes
 *     the oldest unmatched id — Ollama's contract is positional.
 *   - Ollama images are bare base64 alongside the text; OpenAI wants
 *     multimodal content parts. User-message images become image_url
 *     parts (mime sniffed); the shared translate layer then applies
 *     its normal rule — last message's images attach, earlier ones
 *     drop.
 */
function toOpenAiMessages(messages: OllamaMessages): ChatCompletionRequest['messages'] {
  const out: ChatCompletionRequest['messages'] = [];
  const pendingToolCallIds: string[] = [];
  let counter = 0;
  for (const m of messages) {
    if (m.role === 'user' && m.images && m.images.length > 0) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'text' as const, text: m.content }] : []),
          ...m.images.map(toImageUrlPart),
        ],
      });
      continue;
    }
    if (m.role === 'assistant') {
      const toolCalls = (m.tool_calls ?? []).map((tc) => {
        const id = `call_${counter++}`;
        pendingToolCallIds.push(id);
        return {
          id,
          type: 'function' as const,
          function: {
            name: tc.function.name,
            arguments:
              typeof tc.function.arguments === 'string'
                ? tc.function.arguments
                : JSON.stringify(tc.function.arguments),
          },
        };
      });
      out.push({
        role: 'assistant',
        content: m.content,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        content: m.content,
        tool_call_id: pendingToolCallIds.shift() ?? `call_${counter++}`,
      });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

/** Captured external calls → Ollama's tool_calls shape (object arguments, no ids). */
function toOllamaToolCalls(
  calls: ExternalToolCall[],
): Array<{ function: { name: string; arguments: Record<string, unknown> } }> {
  return calls.map((call) => {
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(call.arguments);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      /* malformed arguments → empty object; the name still routes */
    }
    return { function: { name: call.name, arguments: args } };
  });
}

function usageFields(usage: TurnUsage | null): Record<string, number> {
  if (!usage) return {};
  return {
    prompt_eval_count: usage.inputTokens,
    eval_count: usage.outputTokens,
    total_duration: usage.durationMs * 1_000_000,
  };
}

/** `/v1`'s verdict in Ollama's words: a turn that ended on a tool call is a plain `stop`. */
function doneReason(
  session: Pick<LLMSession, 'lastTurnFinish'>,
  usage: TurnUsage | null,
  cap: number | undefined,
): OllamaDoneReason {
  const reason = inferFinishReason(false, usage, cap, session.lastTurnFinish);
  return reason === 'length' ? 'length' : 'stop';
}

interface EndpointsConfigSlice {
  servingGezelId?: string;
  supportingBehaviors?: boolean;
}

async function readEndpointsConfig(ctx: ServiceContext): Promise<EndpointsConfigSlice> {
  return ctx.store
    .readConfig()
    .then((cfg) => cfg.openaiEndpoints ?? {})
    .catch(() => ({}));
}

/**
 * Shared target resolution for chat + generate + show: `gezel:<ref>` →
 * that gezel; `<provider>:<model>` → the model; anything else → the
 * serving gezel when designated. Returns null for "model not found"
 * (caller 404s in Ollama's flat-error shape); throws on a bad gezel
 * ref (caller 404s with the message).
 */
async function resolveOllamaTarget(
  ctx: ServiceContext,
  model: string,
  endpointsConfig: EndpointsConfigSlice,
): Promise<ChatTarget | null> {
  const gezelRef = parseGezelModelRef(model);
  if (gezelRef !== null) return resolveChatTarget({ kind: 'gezel', ref: gezelRef }, ctx);
  const modelTarget = resolveModelTarget(model);
  if (modelTarget) {
    return { provider: modelTarget.provider, model: modelTarget.model, systemPrefix: '' };
  }
  if (endpointsConfig.servingGezelId) {
    return resolveChatTarget({ kind: 'gezel', ref: endpointsConfig.servingGezelId }, ctx);
  }
  return null;
}

export function ollamaCompatRoutes(ctx: ServiceContext): Hono {
  const app = new Hono();

  const logCompletion = (
    appId: string,
    model: string,
    provider: ProviderName,
    usage: TurnUsage | null,
    actionReceiptCount = 0,
  ): void => {
    void ctx.history
      .log({
        kind: 'v1.chat.completion',
        summary: `${appId} · chat completion (${model})`,
        details: {
          appId,
          surface: 'ollama',
          model,
          provider,
          actionReceiptCount,
          ...(usage ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : {}),
        },
      })
      .catch(() => {});
  };

  /**
   * `GET /tags` — Ollama's "what models are installed" endpoint.
   * Mapped to gezel's full provider roster. Each model is reported
   * with a backend-qualified name so the caller's later `model:` field
   * unambiguously routes to the same backend.
   */
  app.get('/tags', async (c) => {
    const now = new Date().toISOString();
    // Listing the Claude or Codex command line runs it, and listing Ollama
    // probes its port: only once the person chose them, as /v1/models does.
    const [config, gezels] = await Promise.all([
      ctx.store.readConfig().catch(() => null),
      ctx.store.listGezels().catch(() => []),
    ]);
    const providers = PROVIDERS_FOR_TAGS.filter((provider) =>
      providerListable(provider, config, gezels),
    );
    const buckets = await Promise.all(
      providers.map(async (provider) => {
        try {
          const models = await ctx.chat.listModelsForProvider(provider);
          return models.map<OllamaTagsModel>((m) => ({
            name: `${provider}:${m.id}`,
            model: `${provider}:${m.id}`,
            modified_at: now,
            // We don't know on-disk size for cloud models; surface 0
            // rather than fabricating one. Local-engine sizes could
            // come from LlamaCppModelManager.listInstalled() / mlx
            // equivalent — Phase 6.5 work.
            size: 0,
            digest: '',
            details: {
              parent_model: '',
              format: provider === 'llama-cpp' ? 'gguf' : '',
              family: '',
              families: [],
              parameter_size: m.parameterSize ?? '',
              quantization_level: '',
            },
          }));
        } catch {
          return [];
        }
      }),
    );
    // The serving gezel leads the listing, mirroring /v1/models — a
    // client that picks the first tag lands on the user's chosen
    // front-door gezel.
    const servingEntry: OllamaTagsModel[] = [];
    try {
      const config = await ctx.store.readConfig();
      const servingGezelId = config.openaiEndpoints?.servingGezelId;
      if (servingGezelId) {
        const gezel = await ctx.store.getGezel(servingGezelId).catch(() => null);
        if (gezel && (await servableGezelIds(ctx, [gezel])).has(gezel.id)) {
          servingEntry.push({
            name: externalGezelModelId(gezel),
            model: externalGezelModelId(gezel),
            modified_at: now,
            size: 0,
            digest: '',
            details: {
              parent_model: '',
              format: '',
              family: 'gezel',
              families: ['gezel'],
              parameter_size: '',
              quantization_level: '',
            },
          });
        }
      }
    } catch {
      /* config unreadable — serve the provider roster alone */
    }
    return c.json({ models: [...servingEntry, ...buckets.flat()] });
  });

  /** `GET /ps` — running models. Engine residency isn't surfaced yet; an empty list is valid. */
  app.get('/ps', (c) => c.json({ models: [] }));

  /**
   * `POST /show` — model metadata. Minimal but honest: enough shape
   * for clients that read `model_info.<arch>.context_length`
   * (LangChain's ChatOllama) and `capabilities`.
   */
  app.post('/show', async (c) => {
    let parsed: z.infer<typeof OllamaShowRequestSchema>;
    try {
      parsed = OllamaShowRequestSchema.parse(await c.req.json());
    } catch {
      return c.json({ error: 'invalid request body' }, 400);
    }
    const modelField = parsed.model ?? parsed.name;
    if (!modelField) return c.json({ error: 'model is required' }, 400);
    const endpointsConfig = await readEndpointsConfig(ctx);
    let target: ChatTarget | null;
    try {
      target = await resolveOllamaTarget(ctx, modelField, endpointsConfig);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
    if (!target) return c.json({ error: `model "${modelField}" not found` }, 404);
    const refusal = callerOwnedTargetRefusal(target);
    if (refusal) return c.json({ error: refusal }, 403);
    let contextWindow: number | undefined;
    try {
      const models = await ctx.chat.listModelsForProvider(target.provider);
      contextWindow = models.find((m) => m.id === target.model)?.contextWindow;
    } catch {
      /* provider unavailable — serve the generic shape */
    }
    return c.json({
      modelfile: '',
      parameters: '',
      template: '',
      details: {
        parent_model: '',
        format: '',
        family: 'gezel',
        families: ['gezel'],
        parameter_size: '',
        quantization_level: '',
      },
      model_info: {
        'general.architecture': 'gezel',
        ...(contextWindow ? { 'gezel.context_length': contextWindow } : {}),
      },
      capabilities: ['completion', 'tools'],
    });
  });

  /**
   * `POST /embed` (and the legacy `POST /embeddings` single-prompt
   * form) — Ollama's embeddings endpoints, served by the same
   * `createEmbeddings` as `/v1/embeddings` (the bare embedder name, e.g.
   * `bge-small-en-v1.5`, selects the on-device embedder).
   */
  app.post('/embed', async (c) => {
    let parsed: z.infer<typeof OllamaEmbedRequestSchema>;
    try {
      parsed = OllamaEmbedRequestSchema.parse(await c.req.json());
    } catch {
      return c.json({ error: 'invalid request body' }, 400);
    }
    const outcome = await createEmbeddings(ctx, parsed.model, parsed.input);
    if (!outcome.ok) return c.json({ error: outcome.message }, outcome.status);
    return c.json({ model: parsed.model, embeddings: outcome.vectors });
  });

  app.post('/embeddings', async (c) => {
    let parsed: z.infer<typeof OllamaLegacyEmbeddingsRequestSchema>;
    try {
      parsed = OllamaLegacyEmbeddingsRequestSchema.parse(await c.req.json());
    } catch {
      return c.json({ error: 'invalid request body' }, 400);
    }
    const outcome = await createEmbeddings(ctx, parsed.model, parsed.prompt);
    if (!outcome.ok) return c.json({ error: outcome.message }, outcome.status);
    return c.json({ embedding: outcome.vectors[0] ?? [] });
  });

  /**
   * `POST /generate` — Ollama's single-turn completion. Same target
   * resolution, tuning overlay, and observability as `/chat`; the
   * response text rides `response` instead of `message.content`.
   */
  app.post('/generate', async (c) => {
    let parsed: z.infer<typeof OllamaGenerateRequestSchema>;
    try {
      parsed = OllamaGenerateRequestSchema.parse(await c.req.json());
    } catch (err) {
      const message =
        err instanceof ZodError
          ? err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
          : 'invalid JSON body';
      return c.json({ error: message }, 400);
    }
    const endpointsConfig = await readEndpointsConfig(ctx);
    let target: ChatTarget | null;
    try {
      target = await resolveOllamaTarget(ctx, parsed.model, endpointsConfig);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
    if (!target) return c.json({ error: `model "${parsed.model}" not found` }, 404);
    const refusal = callerOwnedTargetRefusal(target);
    if (refusal) return c.json({ error: refusal }, 403);

    let provider: Awaited<ReturnType<typeof ctx.chat.getProviderForModel>>;
    try {
      provider = await ctx.chat.getProviderForModel(target.provider, target.model);
    } catch (err) {
      if (err instanceof ModelNotInstalledError) return c.json({ error: err.message }, 404);
      if (isCallersEngineChoice(err)) return c.json({ error: err.message }, 400);
      throw err;
    }

    const defaults = await ctx.chat
      .resolveModelSessionDefaults(target.provider, target.model, target.tuningOverrides ?? {})
      .catch(() => null);
    const tuning = defaults
      ? overlayOllamaRequestTuning(defaults.tuning, parsed.options, parsed.format, parsed.think)
      : null;
    const lengthCap = tuning?.sampling.maxTokens;

    const systemMessage = [target.systemPrefix, parsed.system ?? '']
      .filter((s) => s.trim().length > 0)
      .join('\n\n---\n\n');
    const session = await provider.createSession({
      systemMessage,
      ...(target.model ? { model: target.model } : {}),
      ...(tuning ? { tuning } : {}),
      ...(defaults && endpointsConfig.supportingBehaviors !== false
        ? { profile: profileForCallerOwnedInference(defaults.profile) }
        : {}),
    });
    const usageRef: { value: TurnUsage | null } = { value: null };
    session.onUsage((u) => {
      usageRef.value = u;
      ctx.chat.recordExternalUsage(target.provider, u);
    });
    const appId = c.get('auth')?.appId ?? 'unauthenticated';
    const attachments = (parsed.images ?? []).map(toAttachment);
    const sendOpts = attachments.length > 0 ? { attachments } : undefined;

    if (parsed.stream === false) {
      try {
        const response = await session.sendAndWait(parsed.prompt, sendOpts);
        logCompletion(appId, parsed.model, target.provider, usageRef.value);
        return c.json({
          model: parsed.model,
          created_at: new Date().toISOString(),
          response,
          done: true,
          done_reason: doneReason(session, usageRef.value, lengthCap),
          ...usageFields(usageRef.value),
        });
      } finally {
        await session.disconnect().catch(() => {});
      }
    }

    return honoStream(c, async (writer) => {
      writer.onAbort(async () => {
        await session.disconnect().catch(() => {});
      });
      c.res.headers.set('content-type', 'application/x-ndjson');
      const unsubDelta = session.onDelta((chunk) => {
        if (!chunk) return;
        void writer
          .write(
            `${JSON.stringify({
              model: parsed.model,
              created_at: new Date().toISOString(),
              response: chunk,
              done: false,
            })}\n`,
          )
          .catch(() => {});
      });
      try {
        await session.sendAndWait(parsed.prompt, sendOpts);
        logCompletion(appId, parsed.model, target.provider, usageRef.value);
        await writer.write(
          `${JSON.stringify({
            model: parsed.model,
            created_at: new Date().toISOString(),
            response: '',
            done: true,
            done_reason: doneReason(session, usageRef.value, lengthCap),
            ...usageFields(usageRef.value),
          })}\n`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await writer.write(`${JSON.stringify({ error: message })}\n`).catch(() => {});
      } finally {
        unsubDelta();
        await session.disconnect().catch(() => {});
      }
    });
  });

  /**
   * `POST /chat` — Ollama-style chat. NDJSON streaming when `stream`
   * is unset or true (Ollama's default is streaming); single-shot when
   * explicitly `stream: false`. Tool calling follows Ollama's native
   * contract: caller sends `tools`, captured calls come back as
   * `message.tool_calls` with OBJECT arguments, and the caller posts
   * results back as `role: 'tool'` messages.
   */
  app.post('/chat', async (c) => {
    let parsed: z.infer<typeof OllamaChatRequestSchema>;
    try {
      parsed = OllamaChatRequestSchema.parse(await c.req.json());
    } catch (err) {
      // Ollama's error envelope is a flat string; 400 for caller
      // mistakes (malformed JSON or schema mismatch) rather than the
      // internal 422/500 shapes.
      const message =
        err instanceof ZodError
          ? err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
          : 'invalid JSON body';
      return c.json({ error: message }, 400);
    }

    const endpointsConfig = await readEndpointsConfig(ctx);

    let target: ChatTarget | null;
    try {
      target = await resolveOllamaTarget(ctx, parsed.model, endpointsConfig);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
    if (!target) return c.json({ error: `model "${parsed.model}" not found` }, 404);
    const refusal = callerOwnedTargetRefusal(target);
    if (refusal) return c.json({ error: refusal }, 403);

    let translated: ReturnType<typeof translateMessagesWithPrefix>;
    let actionReceiptCount = 0;
    try {
      translated = translateMessagesWithPrefix(
        toOpenAiMessages(parsed.messages),
        target.systemPrefix,
      );
      const actionLedger = appendCallerOwnedActionLedger(translated);
      translated = actionLedger.input;
      actionReceiptCount = actionLedger.receiptCount;
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }

    // Model-aware resolve — local providers route through the engine
    // pool so any installed local model can be named per request.
    let provider: Awaited<ReturnType<typeof ctx.chat.getProviderForModel>>;
    try {
      provider = await ctx.chat.getProviderForModel(target.provider, target.model);
    } catch (err) {
      if (err instanceof ModelNotInstalledError) {
        // Ollama's own envelope shape for an unknown model.
        return c.json({ error: err.message }, 404);
      }
      if (isCallersEngineChoice(err)) return c.json({ error: err.message }, 400);
      throw err;
    }

    const externalTools: ExternalToolSpec[] | undefined = parsed.tools?.map((t) => ({
      name: t.function.name,
      ...(t.function.description ? { description: t.function.description } : {}),
      parameters: t.function.parameters,
    }));
    if (externalTools && externalTools.length > 0 && provider.supportsExternalTools !== true) {
      return c.json(
        {
          error: `provider "${provider.name}" does not support tools — omit them or pick another model`,
        },
        400,
      );
    }

    // Same stateless-history guard as /v1/chat/completions: providers
    // that ignore SessionOpts.priorMessages (Copilot, CLI providers)
    // get the transcript folded into the prompt instead of losing it.
    if (provider.supportsPriorMessages !== true) {
      translated = flattenTranscriptIntoPrompt(translated);
    }
    const { systemMessage, prompt, priorMessages, attachments } = translated;
    const sendOpts = attachments.length > 0 ? { attachments } : undefined;

    // Same session defaults as /v1/chat/completions: tuning always
    // (with the request's options/format overlaid on top), behavior
    // profile gated by the Integrations switch. Caller-owned inference
    // keeps compatibility behaviors without Gezel action-loop enforcement.
    const defaults = await ctx.chat
      .resolveModelSessionDefaults(target.provider, target.model, target.tuningOverrides ?? {})
      .catch(() => null);
    const tuning = defaults
      ? overlayOllamaRequestTuning(defaults.tuning, parsed.options, parsed.format, parsed.think)
      : null;
    const lengthCap = tuning?.sampling.maxTokens;

    const session = await provider.createSession({
      systemMessage,
      ...(target.model ? { model: target.model } : {}),
      ...(priorMessages.length > 0 ? { priorMessages } : {}),
      ...(externalTools && externalTools.length > 0 ? { externalTools } : {}),
      ...(tuning ? { tuning } : {}),
      ...(defaults && endpointsConfig.supportingBehaviors !== false
        ? { profile: profileForCallerOwnedInference(defaults.profile) }
        : {}),
    });

    const usageRef: { value: TurnUsage | null } = { value: null };
    session.onUsage((u) => {
      usageRef.value = u;
      ctx.chat.recordExternalUsage(target.provider, u);
    });
    const appId = c.get('auth')?.appId ?? 'unauthenticated';
    const toolCallScreen = createToolCallScreen((tool, indicators) => {
      const entry = toolCallBlockedHistoryEntry({ tool, surface: 'ollama', indicators, appId });
      log.warn(`${entry.summary} (app ${appId})`);
      void ctx.history?.log(entry).catch(() => {});
    });

    const streamingRequested = parsed.stream !== false;

    if (!streamingRequested) {
      try {
        const reply = await session.sendAndWait(prompt, sendOpts);
        const captured = toolCallScreen.admit(session.capturedToolCalls?.() ?? []);
        const content = `${reply}${toolCallScreen.notice() ?? ''}`;
        logCompletion(appId, parsed.model, target.provider, usageRef.value, actionReceiptCount);
        return c.json({
          model: parsed.model,
          created_at: new Date().toISOString(),
          message: {
            role: 'assistant',
            content,
            ...(captured.length > 0 ? { tool_calls: toOllamaToolCalls(captured) } : {}),
          },
          done: true,
          done_reason: doneReason(session, usageRef.value, lengthCap),
          ...usageFields(usageRef.value),
        });
      } finally {
        await session.disconnect().catch(() => {});
      }
    }

    // Streaming branch — emit NDJSON line per delta.
    return honoStream(c, async (writer) => {
      writer.onAbort(async () => {
        await session.disconnect().catch(() => {});
      });
      c.res.headers.set('content-type', 'application/x-ndjson');

      const unsubDelta = session.onDelta((chunk) => {
        if (!chunk) return;
        const line: OllamaChatStreamChunk = {
          model: parsed.model,
          created_at: new Date().toISOString(),
          message: { role: 'assistant', content: chunk },
          done: false,
        };
        void writer.write(`${JSON.stringify(line)}\n`).catch(() => {});
      });

      try {
        await session.sendAndWait(prompt, sendOpts);
        const captured = toolCallScreen.admit(session.capturedToolCalls?.() ?? []);
        logCompletion(appId, parsed.model, target.provider, usageRef.value, actionReceiptCount);
        const notice = toolCallScreen.notice();
        if (notice) {
          const noticeLine: OllamaChatStreamChunk = {
            model: parsed.model,
            created_at: new Date().toISOString(),
            message: { role: 'assistant', content: notice },
            done: false,
          };
          await writer.write(`${JSON.stringify(noticeLine)}\n`);
        }
        if (captured.length > 0) {
          const toolLine: OllamaChatStreamChunk = {
            model: parsed.model,
            created_at: new Date().toISOString(),
            message: {
              role: 'assistant',
              content: '',
              tool_calls: toOllamaToolCalls(captured),
            },
            done: false,
          };
          await writer.write(`${JSON.stringify(toolLine)}\n`);
        }
        // Final chunk carries the empty assistant message + done_reason
        // real Ollama emits — clients like LangChain's ChatOllama read
        // done_reason to close out the turn.
        const tail: OllamaChatStreamChunk = {
          model: parsed.model,
          created_at: new Date().toISOString(),
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: doneReason(session, usageRef.value, lengthCap),
          ...usageFields(usageRef.value),
        };
        await writer.write(`${JSON.stringify(tail)}\n`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await writer.write(`${JSON.stringify({ error: message })}\n`).catch(() => {});
      } finally {
        unsubDelta();
        await session.disconnect().catch(() => {});
      }
    });
  });

  return app;
}
