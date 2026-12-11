/**
 * Test: find out what a model server supports, in stages, stopping at the
 * first that fails with a plain sentence. Many servers answer only part of
 * the API, so each stage asks for as little as it can.
 *
 * 1. Reach and certificate. A self-signed certificate is read without being
 *    trusted and shown for the person to confirm; no key is sent until it is.
 * 2. API root: `GET {root}/models`. A 404 on an address with no path tries
 *    `/v1` and offers the corrected address.
 * 3. Key: refused, accepted, or not needed.
 * 4. Models: what the server lists.
 * 5. Server type: a flavor suggested from what came back.
 *
 * Every request goes to the configured origin only (see `createModelServerFetch`).
 */
import type {
  ModelServer,
  ModelServerFlavor,
  ModelServerProbe,
  ModelServerProbeStage,
} from '@bendyline/gezel';
import type { ServerCertificateInfo } from '@bendyline/gezel-inference/internal/providers/openai-compatible/certificate';
import { suggestModelServerFlavor } from '@bendyline/gezel-inference/internal/providers/openai-compatible/flavors';
import type {
  ModelServerConnection,
  ModelServerListedModel,
} from '@bendyline/gezel-inference/internal/providers/openai-compatible/provider';
import {
  ModelServerRequestError,
  describeModelServerTransportError,
} from '@bendyline/gezel-inference/internal/providers/openai-compatible/server-fetch';
import { readSseEvents, tryParseContextOverflow } from '@bendyline/gezel/local-loop';
import type { ModelServerRegistry } from './registry.js';

export interface ModelServerCertificateView {
  trusted: boolean;
  untrustedReason?: string;
  fingerprint256: string;
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
}

export interface ModelServerTestResult {
  probe: ModelServerProbe;
  /** The certificate the server presented, when it uses https. */
  certificate?: ModelServerCertificateView;
  /** Set when the certificate must be confirmed before anything else is sent. */
  needsCertificateConfirmation?: boolean;
  /** A corrected API root, when the given one had no model list but `/v1` did. */
  suggestedBaseUrl?: string;
  models: Array<{ id: string; contextWindow?: number }>;
}

export async function testModelServer(args: {
  registry: ModelServerRegistry;
  server: ModelServer;
  apiKey: string | undefined;
  /** A fingerprint the person just confirmed for a server not saved yet. */
  confirmedFingerprint?: string | undefined;
  readCertificate: (baseUrl: string) => Promise<ServerCertificateInfo | null>;
}): Promise<ModelServerTestResult> {
  const stages: ModelServerProbeStage[] = [];
  const result: Omit<ModelServerTestResult, 'probe'> = { models: [] };
  const finish = (extra: Partial<ModelServerProbe> = {}): ModelServerTestResult => ({
    ...result,
    probe: { at: new Date().toISOString(), stages, ...extra },
  });
  const { server } = args;
  const host = new URL(server.baseUrl).host;

  // 1. Reach and certificate.
  let pinnedPem: string | undefined;
  let certificate: ServerCertificateInfo | null;
  try {
    certificate = await args.readCertificate(server.baseUrl);
  } catch (err) {
    stages.push({
      id: 'reach',
      ok: false,
      detail: describeModelServerTransportError(err, {
        serverName: server.name,
        baseUrl: server.baseUrl,
        pinned: false,
      }).message,
    });
    return finish();
  }
  stages.push({ id: 'reach', ok: true, detail: `Reached ${host}.` });
  if (certificate) {
    result.certificate = {
      trusted: certificate.trusted,
      ...(certificate.untrustedReason ? { untrustedReason: certificate.untrustedReason } : {}),
      fingerprint256: certificate.fingerprint256,
      ...(certificate.subject ? { subject: certificate.subject } : {}),
      ...(certificate.issuer ? { issuer: certificate.issuer } : {}),
      ...(certificate.validFrom ? { validFrom: certificate.validFrom } : {}),
      ...(certificate.validTo ? { validTo: certificate.validTo } : {}),
    };
    const confirmed =
      server.tlsCertificate?.fingerprint256 === certificate.fingerprint256 ||
      args.confirmedFingerprint === certificate.fingerprint256;
    if (certificate.trusted) {
      stages.push({ id: 'certificate', ok: true, detail: 'The certificate is trusted.' });
    } else if (confirmed) {
      pinnedPem = certificate.pem;
      stages.push({
        id: 'certificate',
        ok: true,
        detail:
          'Self-signed certificate you confirmed; only this certificate is trusted for the server.',
      });
    } else {
      result.needsCertificateConfirmation = true;
      stages.push({
        id: 'certificate',
        ok: false,
        detail: server.tlsCertificate
          ? 'The server now presents a different certificate from the one you confirmed. Check it before trusting it.'
          : 'The server uses a self-signed certificate. Check its fingerprint and confirm it to continue.',
      });
      return finish();
    }
  }

  // 2–4. API root, key and models, from one model listing.
  const listWith = (baseUrl: string) =>
    args.registry
      .draftConnection(
        {
          ...server,
          baseUrl,
          ...(pinnedPem
            ? {
                tlsCertificate: {
                  pem: pinnedPem,
                  fingerprint256: certificate!.fingerprint256,
                  confirmedAt: new Date().toISOString(),
                },
              }
            : {}),
        },
        args.apiKey,
      )
      .listModels(undefined, { fresh: true });

  let listed: ModelServerListedModel[];
  try {
    listed = await listWith(server.baseUrl);
    stages.push({ id: 'api-root', ok: true, detail: `${server.baseUrl}/models answered.` });
  } catch (err) {
    const failure = err instanceof ModelServerRequestError ? err : null;
    if (failure?.failure === 'key-refused') {
      stages.push({ id: 'api-root', ok: true, detail: `${server.baseUrl}/models answered.` });
      stages.push({ id: 'key', ok: false, detail: failure.message });
      return finish();
    }
    const withV1 = failure?.status === 404 && new URL(server.baseUrl).pathname === '/';
    if (withV1) {
      const corrected = `${server.baseUrl.replace(/\/+$/, '')}/v1`;
      const retried = await listWith(corrected).catch(() => null);
      if (retried) {
        result.suggestedBaseUrl = corrected;
        stages.push({
          id: 'api-root',
          ok: false,
          detail: `The API is under ${corrected}. Use that address instead.`,
        });
        return finish();
      }
    }
    stages.push({
      id: 'api-root',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
    return finish();
  }
  stages.push({
    id: 'key',
    ok: true,
    detail: args.apiKey ? 'The key was accepted.' : 'The server answered without a key.',
  });
  result.models = listed.map((m) => ({
    id: m.id,
    ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
  }));
  stages.push({
    id: 'models',
    ok: listed.length > 0,
    detail:
      listed.length === 0
        ? 'The server lists no models. Load a model on it, then test again.'
        : `Found ${listed.length} model${listed.length === 1 ? '' : 's'}.`,
  });
  if (listed.length === 0)
    return finish({ modelIds: [], ...(args.apiKey ? {} : { keyOptional: true }) });

  // 5. Server type.
  const suggestedFlavor: ModelServerFlavor | undefined = suggestModelServerFlavor({
    ownedBy: listed.flatMap((m) => (m.ownedBy ? [m.ownedBy] : [])),
    maxModelLen: listed.some((m) => m.maxModelLen),
  });
  stages.push({
    id: 'server-type',
    ok: true,
    detail: suggestedFlavor
      ? `Looks like a ${FLAVOR_NAMES[suggestedFlavor]}.`
      : 'No particular server type recognized from its model list. "Any OpenAI-compatible server" works with all of them.',
  });
  const imageModelIds = listed.filter((m) => m.images === true).map((m) => m.id);
  return finish({
    modelIds: listed.map((m) => m.id),
    ...(imageModelIds.length > 0 ? { imageModelIds } : {}),
    ...(suggestedFlavor ? { suggestedFlavor } : {}),
    ...(args.apiKey ? {} : { keyOptional: true }),
  });
}

const FLAVOR_NAMES: Record<ModelServerFlavor, string> = {
  generic: 'OpenAI-compatible server',
  'llama-cpp': 'llama.cpp server',
  'lm-studio': 'LM Studio server',
  vllm: 'vLLM server',
};

/*
 * Pressed stages: they run a model, so Test runs them only when the person
 * asks, one model at a time, on a saved server.
 */

/** What a short reply showed about the server and model. */
export interface ShortReplyResult {
  stage: ModelServerProbeStage;
  firstTokenSeconds?: number;
  suggestedFlavor?: ModelServerFlavor;
}

const SHORT_REPLY_TOOL = {
  type: 'function',
  function: {
    name: 'get_time',
    description: 'Returns the current time.',
    parameters: { type: 'object', properties: {} },
  },
} as const;

/** A first reply slower than this is probably the server loading the model. */
const SLOW_FIRST_TOKEN_SECONDS = 20;

interface ProbeChunk {
  error?: { message?: string } | string;
  system_fingerprint?: string;
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: unknown[];
    };
  }>;
  usage?: { prompt_tokens_details?: { cached_tokens?: number } };
  timings?: unknown;
}

function errorMessageOf(text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    const message =
      typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? parsed.message);
    if (message) return message.slice(0, 240);
  } catch {
    // Not JSON: an HTML error page or plain text.
  }
  return (
    text
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240) || 'no details'
  );
}

function seconds(ms: number): string {
  return ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}

/**
 * One short streamed request with one tool. Records whether the model calls
 * the tool natively, which field carries its reasoning, whether the server
 * reports token counts and cached tokens, and how long the first token took.
 */
export async function tryShortReply(args: {
  connection: ModelServerConnection;
  modelId: string;
  timeoutMs?: number;
}): Promise<ShortReplyResult> {
  const started = Date.now();
  const fail = (detail: string): ShortReplyResult => ({
    stage: { id: 'turn', ok: false, detail },
  });
  let res: Response;
  try {
    res = await args.connection.rawChat(
      {
        model: args.modelId,
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: 512,
        messages: [{ role: 'user', content: 'Call the get_time tool now. Do not reply in words.' }],
        tools: [SHORT_REPLY_TOOL],
      },
      AbortSignal.timeout(args.timeoutMs ?? 300_000),
    );
  } catch (err) {
    return fail(
      (err as Error)?.name === 'TimeoutError' || (err as Error)?.name === 'AbortError'
        ? `No reply within ${seconds(Date.now() - started)}.`
        : err instanceof Error
          ? err.message
          : String(err),
    );
  }
  if (!res.ok || !res.body) {
    return fail(
      `The server answered ${res.status}: ${errorMessageOf(await res.text().catch(() => ''))}`,
    );
  }

  let firstTokenAt: number | null = null;
  let nativeToolCall = false;
  let toolCallAsText = false;
  let reasoningField: 'reasoning_content' | 'reasoning' | null = null;
  let usage = false;
  let cachedTokens = false;
  let llamaTimings = false;
  let systemFingerprint: string | undefined;
  try {
    for await (const event of readSseEvents(res.body)) {
      if (event === '[DONE]' || !event || typeof event !== 'object') continue;
      const chunk = event as ProbeChunk;
      if (chunk.error) {
        return fail(
          `The server reported an error: ${typeof chunk.error === 'string' ? chunk.error : (chunk.error.message ?? 'no details')}`,
        );
      }
      systemFingerprint ??= chunk.system_fingerprint;
      const delta = chunk.choices?.[0]?.delta;
      if (delta) {
        const field =
          typeof delta.reasoning_content === 'string' && delta.reasoning_content
            ? 'reasoning_content'
            : typeof delta.reasoning === 'string' && delta.reasoning
              ? 'reasoning'
              : null;
        reasoningField ??= field;
        if (delta.tool_calls?.length) nativeToolCall = true;
        if (typeof delta.content === 'string' && delta.content.includes('get_time')) {
          toolCallAsText = true;
        }
        if (firstTokenAt === null && (field || delta.tool_calls?.length || delta.content)) {
          firstTokenAt = Date.now();
        }
      }
      if (chunk.usage) {
        usage = true;
        if (typeof chunk.usage.prompt_tokens_details?.cached_tokens === 'number')
          cachedTokens = true;
      }
      if (chunk.timings) llamaTimings = true;
    }
  } catch (err) {
    return fail(`The reply broke off: ${err instanceof Error ? err.message : String(err)}`);
  }

  const firstTokenSeconds =
    firstTokenAt === null ? undefined : Math.round((firstTokenAt - started) / 100) / 10;
  const parts: string[] = [];
  if (firstTokenSeconds === undefined) parts.push('The model answered with nothing.');
  else parts.push(`First token after ${seconds(firstTokenAt! - started)}.`);
  if (nativeToolCall) parts.push('It called the tool through tool calling.');
  else if (toolCallAsText) {
    parts.push(
      'It wrote the tool call as text instead of using tool calling; Gezel can still read such calls, but less reliably. Check that the server has tool calling turned on for this model.',
    );
  } else {
    parts.push(
      'It did not call the tool. Check that the server has tool calling turned on for this model.',
    );
  }
  if (reasoningField) parts.push(`Its reasoning arrives separately (${reasoningField}).`);
  parts.push(
    usage
      ? cachedTokens
        ? 'The server reports token counts, including reused prompt tokens.'
        : 'The server reports token counts.'
      : 'The server reports no token counts, so Gezel estimates prompt size.',
  );
  if (firstTokenSeconds !== undefined && firstTokenSeconds > SLOW_FIRST_TOKEN_SECONDS) {
    parts.push(
      'A first reply this slow is usually the server loading the model; later replies are faster.',
    );
  }
  const suggestedFlavor = suggestModelServerFlavor({
    ...(systemFingerprint ? { systemFingerprint } : {}),
    llamaTimings,
  });
  return {
    stage: {
      id: 'turn',
      ok: firstTokenSeconds !== undefined && (nativeToolCall || toolCallAsText),
      detail: parts.join(' '),
    },
    ...(firstTokenSeconds !== undefined ? { firstTokenSeconds } : {}),
    ...(suggestedFlavor ? { suggestedFlavor } : {}),
  };
}

/** What finding the context size showed. */
export interface ContextSizeResult {
  stage: ModelServerProbeStage;
  /** The model's window as the server stated it. */
  contextWindow?: number;
}

/** Longer than any window a server is likely to be started with. */
const OVERSIZED_PROMPT_TOKENS = 300_000;
/** A server that refuses before processing answers within this. */
const REFUSAL_WAIT_MS = 15_000;

/**
 * Send one prompt longer than any likely window, with `max_tokens: 1`, and
 * read the window from the server's refusal. Only for server types known to
 * refuse such a prompt before processing it (`refusesOversizedPrompt`); a
 * server that accepts it instead is hung up on at once.
 */
export async function findContextSize(args: {
  connection: ModelServerConnection;
  modelId: string;
  refusalWaitMs?: number;
}): Promise<ContextSizeResult> {
  const fail = (detail: string): ContextSizeResult => ({
    stage: { id: 'context-size', ok: false, detail },
  });
  if (!args.connection.flavor.refusesOversizedPrompt) {
    return fail(
      `Finding the context size is offered only for server types that refuse an oversized prompt before working on it, which "${args.connection.flavor.label}" is not known to do. Set the size the server was started with by hand.`,
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), args.refusalWaitMs ?? REFUSAL_WAIT_MS);
  try {
    let res: Response;
    try {
      res = await args.connection.rawChat(
        {
          model: args.modelId,
          stream: true,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'word '.repeat(OVERSIZED_PROMPT_TOKENS) }],
        },
        controller.signal,
      );
    } catch (err) {
      if (controller.signal.aborted) {
        return fail(
          `The server neither refused nor answered within ${seconds(args.refusalWaitMs ?? REFUSAL_WAIT_MS)}, so Gezel stopped. Set the size by hand.`,
        );
      }
      return fail(err instanceof Error ? err.message : String(err));
    }
    if (res.ok) {
      controller.abort();
      await res.body?.cancel().catch(() => {});
      return fail(
        `The server started working on a ${OVERSIZED_PROMPT_TOKENS.toLocaleString('en-US')}-token prompt instead of refusing it, so its window is at least that large. Gezel stopped it; set the size by hand.`,
      );
    }
    const text = await res.text().catch(() => '');
    if (res.status === 413) {
      return fail(
        'The server refused a request that large (413) before reading it, so the size could not be found this way. Set it by hand.',
      );
    }
    const overflow = tryParseContextOverflow(text);
    if (!overflow) {
      return fail(
        `The server answered ${res.status} without saying its window: ${errorMessageOf(text)}`,
      );
    }
    return {
      stage: {
        id: 'context-size',
        ok: true,
        detail: `The server holds ${overflow.nCtx.toLocaleString('en-US')} tokens for this model.`,
      },
      contextWindow: overflow.nCtx,
    };
  } finally {
    clearTimeout(timer);
  }
}
