import {
  type AppAiActivity,
  AppAiActivitySchema,
  AppChatProgressSchema,
  type AppCommandLine,
  AppCommandLineAddedSchema,
  AppCommandLineListSchema,
  AppEnsureEventSchema,
  AppEnsureResultSchema,
  AppModelListSchema,
} from '@bendyline/gezel-client/app-models';
import { GezelSdkError, errorFromResponse } from './errors.js';
import { type RequestScopesInput, requestScopes } from './grant-flow.js';
import { ImagesClient } from './images-client.js';
import { KnowledgeClient } from './knowledge-client.js';
import { readSseDataChunks } from './sse.js';
import { type RunTurnInput, type RunTurnOptions, type RunTurnResult, runTurn } from './turn.js';
import type {
  ChatCompletionChunk,
  ChatRequest,
  ChatResponseFor,
  ChatResponseFormat,
  ChatStreamFor,
  EmbeddingsRequest,
  EmbeddingsResponse,
  EnsureModelEvent,
  EnsureModelInput,
  EnsureModelResult,
  ModelListResponse,
  RequestOptions,
} from './types.js';

export interface GezelAppOptions<F extends ChatResponseFormat = 'openai'> {
  /** Opt into replies with optional usage and portable finish reasons. */
  responseFormat?: F;
  baseUrl: string;
  token: string;
  fetch: typeof fetch;
  /** Transport ownership supplied by connect/authorize; omitted for borrowed fetches. */
  close?: () => Promise<void>;
}

/**
 * A connected, scoped client for a third-party app to talk to gezel's
 * OpenAI-compatible `/v1/*` surface. Returned from {@link connect}; can
 * also be instantiated directly when the app has already stored a
 * baseUrl + token from a previous run.
 *
 * Call `close()` when finished, after consuming or cancelling response streams.
 * Only an SDK-owned transport is closed; an injected fetch remains caller-owned.
 */
export class GezelApp<F extends ChatResponseFormat = 'openai'> {
  readonly knowledge: KnowledgeClient;
  /** On-device image generation. Needs the `images` scope; see {@link requestScopes}. */
  readonly images: ImagesClient;
  private readonly baseUrl: string;
  private token: string;
  private readonly fetchFn: typeof fetch;
  private readonly closeTransport?: () => Promise<void>;
  private closing?: Promise<void>;

  constructor(opts: GezelAppOptions<F>) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.token = opts.token;
    this.fetchFn = opts.fetch;
    this.closeTransport = opts.close;
    this.knowledge = new KnowledgeClient(this.baseUrl, () => this.token, this.fetchFn);
    this.images = new ImagesClient(this.baseUrl, () => this.token, this.fetchFn);
  }

  /**
   * Ask the person to add scopes to this app's grant without disconnecting
   * it. Until they approve, every call keeps using the current token; after,
   * this client and its sub-clients use the new one, which is also saved
   * through `tokenStorage`. See the standalone `requestScopes` for errors.
   */
  async requestScopes(input: RequestScopesInput): Promise<void> {
    this.token = await requestScopes(
      { baseUrl: this.baseUrl, token: this.token, fetch: this.fetchFn },
      input,
    );
  }

  close(): Promise<void> {
    this.closing ??= this.closeTransport?.() ?? Promise.resolve();
    return this.closing;
  }

  /**
   * One chat turn.
   *
   *   const resp = await app.chat({
   *     model: 'llama-cpp:gemma4-e2b-q4',
   *     messages: [{role: 'user', content: 'hi'}],
   *   });
   *   console.log(resp.choices[0].message.content);
   *
   * For streaming:
   *
   *   const stream = await app.chat({ ..., stream: true });
   *   for await (const chunk of stream) {
   *     process.stdout.write(chunk.choices[0]?.delta?.content ?? '');
   *   }
   */
  async chat(req: ChatRequest & { stream: true }, opts?: RequestOptions): Promise<ChatStreamFor<F>>;
  async chat(
    req: ChatRequest & { stream?: false | undefined },
    opts?: RequestOptions,
  ): Promise<ChatResponseFor<F>>;
  async chat(
    req: ChatRequest,
    opts?: RequestOptions,
  ): Promise<ChatResponseFor<F> | ChatStreamFor<F>>;
  async chat(
    req: ChatRequest,
    opts: RequestOptions = {},
  ): Promise<ChatResponseFor<F> | ChatStreamFor<F>> {
    const res = await this.fetchFn(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
        ...(req.stream ? { Accept: 'text/event-stream' } : {}),
      },
      body: JSON.stringify(req),
      // Aborting also tears down a streaming body, so a cancelled generation
      // stops the provider rather than only stopping us reading it.
      ...(opts.signal ? { signal: opts.signal } : {}),
    });

    if (!res.ok) {
      throw await errorFromResponse(res);
    }

    if (req.stream === true) {
      if (!res.body) {
        throw new GezelSdkError('streaming response had no body', {
          code: 'no_stream_body',
        });
      }
      return parseChatStream(res.body) as ChatStreamFor<F>;
    }

    return (await res.json()) as ChatResponseFor<F>;
  }

  /**
   * One turn the engine runs to its end, with your tools.
   *
   *   const turn = await app.runTurn({
   *     model: 'llama-cpp:gemma4-e4b-q4',
   *     instructions: 'You help with the person's notes.',
   *     messages: transcript,                       // what earlier turns returned
   *     input: 'What is on my list?',
   *     tools: [{
   *       name: 'read_note',
   *       description: 'Read a note by path.',
   *       inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
   *       handler: ({ path }) => readNote(String(path)),
   *     }],
   *   }, { onEvent: (event) => render(event) });
   *   transcript.push(...turn.transcript);
   *
   * The engine runs every round of the model and calls each handler here, in
   * your process, when the model asks. Check `tool_loop.supported` on the
   * model's `models()` entry first; other models answer
   * `tool_loop_not_supported`. See {@link runTurn}.
   */
  runTurn(input: RunTurnInput, opts: RunTurnOptions = {}): Promise<RunTurnResult> {
    return runTurn(
      { baseUrl: this.baseUrl, token: () => this.token, fetch: this.fetchFn },
      input,
      opts,
    );
  }

  /**
   * Generate embeddings for `input` (single string or batch). Returns
   * vectors in caller order plus token usage. Use `model: 'gezel:embeddings'`
   * for the on-device text embedder (the response's `model` names the
   * embedder that produced the vectors; store it with them). A
   * `<provider>:<model>` id whose provider has no embeddings fails with a
   * `GezelSdkError` carrying `code: 'embeddings_not_supported'`; an embedder
   * that is not installed fails with `code: 'embeddings_unavailable'`.
   */
  async embeddings(req: EmbeddingsRequest, opts: RequestOptions = {}): Promise<EmbeddingsResponse> {
    const res = await this.fetchFn(`${this.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(req),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw await errorFromResponse(res);
    return (await res.json()) as EmbeddingsResponse;
  }

  /** List selectable gezels plus models across every configured provider. */
  async models(opts: RequestOptions = {}): Promise<ModelListResponse> {
    opts.signal?.throwIfAborted();
    const res = await this.fetchFn(`${this.baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${this.token}` },
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw await errorFromResponse(res);
    return parseBoundary(AppModelListSchema, await res.json());
  }

  /**
   * What the models of a Gezel hosted inside your app do now, and the memory
   * they take: enough for a status light. Asking starts nothing, so it may be
   * polled. Null from a Gezel that does not say, such as the person's own,
   * which does not tell one app what another runs.
   */
  async activity(opts: RequestOptions = {}): Promise<AppAiActivity | null> {
    const res = await this.fetchFn(`${this.baseUrl}/v1/activity`, {
      headers: { Authorization: `Bearer ${this.token}` },
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    const isJson = res.headers.get('content-type')?.includes('json') ?? false;
    // A Gezel with a web interface answers an address it does not know with a page.
    if (res.status === 404 || (res.ok && !isJson)) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) throw await errorFromResponse(res);
    return parseBoundary(AppAiActivitySchema, await res.json());
  }

  /**
   * Make sure a local model is downloaded and ready. Returns
   * immediately on the `ready` branch; for downloads, returns a
   * `job_id` the caller can poll or stream events from.
   */
  async ensureModel(
    input: EnsureModelInput,
    opts: RequestOptions = {},
  ): Promise<EnsureModelResult> {
    opts.signal?.throwIfAborted();
    const res = await this.fetchFn(`${this.baseUrl}/v1/models/ensure`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify({ model: input.model }),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw await errorFromResponse(res);
    return parseBoundary(AppEnsureResultSchema, await res.json());
  }

  /**
   * Stop a download of a Gezel hosted inside your app. What it fetched stays,
   * so a later {@link ensureModel} continues. False when it had ended. The
   * person's own Gezel refuses: its downloads are not one app's to stop.
   */
  async cancelEnsureModel(jobId: string, opts: RequestOptions = {}): Promise<boolean> {
    const res = await this.fetchFn(
      `${this.baseUrl}/v1/models/ensure/${encodeURIComponent(jobId)}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${this.token}` },
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );
    if (!res.ok) throw await errorFromResponse(res);
    const body = (await res.json()) as { cancelled?: unknown };
    return body.cancelled === true;
  }

  /**
   * Delete a model's files, or what a stopped download left, from a Gezel
   * hosted inside your app. Fails with `shared_model` for one that belongs to
   * another Gezel, and `model_busy` while it answers. The person's own Gezel
   * refuses.
   */
  async removeModel(model: string, opts: RequestOptions = {}): Promise<void> {
    const res = await this.fetchFn(`${this.baseUrl}/v1/models/${encodeURIComponent(model)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${this.token}` },
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw await errorFromResponse(res);
    await res.body?.cancel();
  }

  /**
   * The command lines of AI companies, such as Claude Code and Codex, and
   * whether the person has them and is signed in. This starts those programs,
   * so call it when the person asks. Only on a Gezel hosted inside your app
   * with `host.commandLines`.
   */
  async commandLines(opts: RequestOptions = {}): Promise<AppCommandLine[]> {
    const res = await this.fetchFn(`${this.baseUrl}/api/command-lines`, {
      headers: { Authorization: `Bearer ${this.token}` },
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw await errorFromResponse(res);
    return AppCommandLineListSchema.parse(await res.json()).command_lines;
  }

  /**
   * Ask a command line's model one short question, and list it in
   * {@link models} if it answers. Answers with its id there.
   */
  async addCommandLineModel(
    commandLine: string,
    model: string,
    opts: RequestOptions = {},
  ): Promise<string> {
    const res = await this.fetchFn(`${this.baseUrl}/api/command-lines`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_line: commandLine, model }),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw await errorFromResponse(res);
    return AppCommandLineAddedSchema.parse(await res.json()).model_id;
  }

  /**
   * SSE companion to {@link ensureModel}. Yields every event the
   * orchestrator emits until the install hits a terminal `done` or
   * `error`.
   */
  async *streamEnsureEvents(
    jobId: string,
    opts: RequestOptions = {},
  ): AsyncIterable<EnsureModelEvent> {
    opts.signal?.throwIfAborted();
    const res = await this.fetchFn(
      `${this.baseUrl}/v1/models/ensure/${encodeURIComponent(jobId)}/events`,
      {
        headers: { Authorization: `Bearer ${this.token}` },
        ...(opts.signal ? { signal: opts.signal } : {}),
      },
    );
    if (!res.ok) throw await errorFromResponse(res);
    if (!res.body) {
      throw new GezelSdkError('ensure-events stream had no body', {
        code: 'no_stream_body',
      });
    }
    for await (const chunk of readSseDataChunks(res.body, opts.signal)) {
      // Keepalive frames carry `event: ping` and an empty data — our
      // SSE reader only yields `data:` payloads, so an empty string
      // is the ping signal. Skip.
      if (!chunk || chunk === '[DONE]') continue;
      let event: EnsureModelEvent;
      try {
        event = parseBoundary(AppEnsureEventSchema, JSON.parse(chunk));
        if (event.jobId !== jobId) throw new Error('Ensure event belongs to another job');
      } catch (cause) {
        throw new GezelSdkError('Invalid model preparation event', {
          code: 'invalid_response',
          cause,
        });
      }
      yield event;
      if (event.type === 'done' || event.type === 'error') return;
    }
    throw new GezelSdkError('Model preparation stream ended before completion', {
      code: 'incomplete_stream',
    });
  }

  /**
   * Self-revoke the app's token. After this returns, the app's stored
   * token will fail authorization. Call {@link connect} again to
   * re-register and get a fresh token (the user is prompted again).
   */
  async revokeMyToken(appId: string, opts: RequestOptions = {}): Promise<void> {
    const res = await this.fetchFn(`${this.baseUrl}/v1/apps/${encodeURIComponent(appId)}/token`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${this.token}` },
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) throw await errorFromResponse(res);
  }
}

async function* parseChatStream(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<ChatCompletionChunk> {
  for await (const chunk of readSseDataChunks(body)) {
    if (!chunk) continue;
    if (chunk === '[DONE]') return;
    let parsed: ChatCompletionChunk | { error: { message: string; code?: string } };
    try {
      parsed = JSON.parse(chunk) as
        | ChatCompletionChunk
        | {
            error: { message: string; code?: string };
          };
    } catch {
      continue;
    }
    // Errors mid-stream arrive as `data: {error: {...}}`. Surface as
    // an exception so the consumer's `for await` rejects, matching
    // the OpenAI SDK's behavior.
    if ('error' in parsed) {
      throw new GezelSdkError(parsed.error.message, {
        ...(parsed.error.code ? { code: parsed.error.code } : {}),
      });
    }
    if (parsed.gezel_progress !== undefined) {
      const { gezel_progress, ...content } = parsed;
      const checked = AppChatProgressSchema.safeParse(gezel_progress);
      // A malformed optional extension must not discard otherwise valid reply text.
      yield checked.success ? { ...content, gezel_progress: checked.data } : content;
    } else {
      yield parsed;
    }
  }
}

function parseBoundary<T>(schema: { parse(value: unknown): T }, value: unknown): T {
  try {
    return schema.parse(value);
  } catch (cause) {
    throw new GezelSdkError('Invalid model-management response', {
      code: 'invalid_response',
      cause,
    });
  }
}
