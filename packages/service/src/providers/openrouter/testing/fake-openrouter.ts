/**
 * A stateful fake of OpenRouter, served through `FakeHttp`: sign-in, the key's
 * figures, the model lists, chat, images, speech and transcription.
 *
 * It refuses what the real service documents refusing, because those are the
 * mistakes that would only show with a real key: a field the model does not
 * list while `require_parameters` is set, a sign-in code whose verifier does
 * not match, and a tool round that does not hand a model back its own
 * reasoning blocks unchanged.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  FakeHttp,
  type FakeRequest,
  bytes,
  json,
  status,
} from '../../../connectors/testing/fake-http.js';
import { OPENROUTER_API_ROOT } from '../attribution.js';

export const FAKE_KEY = 'sk-or-v1-0000000000000000000000000000000000000000000000000000000000000000';

const fixture = (name: string): { data: Array<Record<string, unknown>> } =>
  JSON.parse(readFileSync(new URL(`../__fixtures__/${name}.json`, import.meta.url), 'utf8'));

type Message = Record<string, unknown> & { role: string };
export type ChatBody = Record<string, unknown> & { model: string; messages: Message[] };

/** One scripted answer to a chat request. */
export interface FakeChatReply {
  /** `delta` objects, sent one chunk each. */
  deltas: Array<Record<string, unknown>>;
  finish?: string;
  cost?: number;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
  /** Fail partway through, on a 200, as OpenRouter does once a stream has begun. */
  streamError?: { code: number; message: string; metadata?: Record<string, unknown> };
}

export class FakeOpenRouter {
  readonly http = new FakeHttp();
  readonly chats: ChatBody[] = [];
  keys = new Set([FAKE_KEY]);
  /** `data` of `GET /key`. */
  key: Record<string, unknown> = {
    label: 'Gezel',
    limit: 10,
    limit_remaining: 7.5,
    limit_reset: 'monthly',
    usage: 12.5,
    usage_daily: 0.42,
    usage_weekly: 1.1,
    usage_monthly: 2.5,
    is_free_tier: false,
    free_model_daily_requests: { used: 3, limit: 1000, remaining: 997 },
    expires_at: null,
  };
  /** Speech: seconds of audio each request answers with, and how it labels it. */
  speech = { seconds: 0.5, contentType: 'audio/pcm;rate=24000;channels=1' };
  /** What each transcription request hears, in order; the last repeats. */
  heard: string[] = ['Hello there.'];
  private readonly replies: FakeChatReply[] = [];
  private readonly codes = new Map<string, { challenge: string; key: string }>();
  /** The reasoning blocks each finished answer carried, by its first tool call. */
  private readonly signed = new Map<string, unknown>();

  constructor() {
    this.http
      .on('GET', `${OPENROUTER_API_ROOT}/key`, (req) =>
        this.authed(req, () => json({ data: this.key })),
      )
      .on('GET', `${OPENROUTER_API_ROOT}/models/user`, (req) =>
        this.authed(req, () => json(fixture('models'))),
      )
      .on('GET', `${OPENROUTER_API_ROOT}/images/models`, (req) =>
        this.authed(req, () => json(fixture('images'))),
      )
      .on('GET', `${OPENROUTER_API_ROOT}/audio/speech/models`, (req) =>
        this.authed(req, () => json(fixture('speech'))),
      )
      .on('GET', `${OPENROUTER_API_ROOT}/audio/transcriptions/models`, (req) =>
        this.authed(req, () => json(fixture('stt'))),
      )
      .on('POST', `${OPENROUTER_API_ROOT}/auth/keys`, (req) => this.exchange(req))
      .on('POST', `${OPENROUTER_API_ROOT}/chat/completions`, (req) =>
        this.authed(req, () => this.chat(req)),
      )
      .on('GET', `${OPENROUTER_API_ROOT}/images/models/:author/:slug/endpoints`, (req, params) =>
        this.authed(req, () =>
          json({
            id: `${params.author}/${params.slug}`,
            endpoints: [
              {
                provider_name: 'Fake',
                pricing:
                  params.author === 'black-forest-labs'
                    ? [
                        {
                          billable: 'output_image',
                          unit: 'image',
                          cost_usd: 0.048,
                          variant: '1k',
                        },
                        { billable: 'output_image', unit: 'image', cost_usd: 0.1, variant: '2k' },
                      ]
                    : [{ billable: 'output_image', unit: 'token', cost_usd: 0.00003 }],
              },
            ],
          }),
        ),
      )
      .on('POST', `${OPENROUTER_API_ROOT}/images`, (req) =>
        this.authed(req, () =>
          json({
            created: 1,
            data: [{ b64_json: TINY_PNG, media_type: 'image/png' }],
            usage: { cost: 0.039 },
          }),
        ),
      )
      .on('POST', `${OPENROUTER_API_ROOT}/audio/speech`, (req) =>
        this.authed(req, () =>
          bytes(
            Buffer.alloc(Math.round(24_000 * this.speech.seconds) * 2, 1),
            this.speech.contentType,
          ),
        ),
      )
      .on('POST', `${OPENROUTER_API_ROOT}/audio/transcriptions`, (req) =>
        this.authed(req, () => {
          const text = this.heard.length > 1 ? this.heard.shift()! : (this.heard[0] ?? '');
          const verbose = req.json<{ response_format?: string }>().response_format;
          return json({
            text,
            ...(verbose === 'verbose_json'
              ? { language: 'en', segments: [{ start: 0.5, end: 2, text }] }
              : {}),
          });
        }),
      );
  }

  get fetch(): typeof fetch {
    return this.http.fetch;
  }

  /** The person approved: the code OpenRouter would hand back for this page. */
  approve(authorizeUrl: string, key = FAKE_KEY): { code: string; state: string | null } {
    const url = new URL(authorizeUrl);
    const code = `code-${this.codes.size + 1}`;
    this.codes.set(code, { challenge: url.searchParams.get('code_challenge') ?? '', key });
    return { code, state: url.searchParams.get('state') };
  }

  reply(...replies: FakeChatReply[]): this {
    this.replies.push(...replies);
    return this;
  }

  private authed(req: FakeRequest, answer: () => Response): Response {
    return this.keys.has(req.bearer ?? '')
      ? answer()
      : status(401, { error: { code: 401, message: 'User not found.' } });
  }

  private exchange(req: FakeRequest): Response {
    const body = req.json<{ code?: string; code_verifier?: string }>();
    const found = this.codes.get(body.code ?? '');
    const challenge = createHash('sha256')
      .update(body.code_verifier ?? '')
      .digest('base64url');
    if (!found || found.challenge !== challenge) {
      return status(403, { error: { code: 403, message: 'Invalid code or code_verifier' } });
    }
    this.codes.delete(body.code ?? '');
    this.keys.add(found.key);
    return json({ key: found.key, user_id: 'user_fake' });
  }

  private chat(req: FakeRequest): Response {
    const body = req.json<ChatBody>();
    this.chats.push(body);
    const listed = fixture('models').data.find((model) => model.id === body.model);
    if (!listed) return status(404, { error: { code: 404, message: 'No endpoints found.' } });
    const takes = new Set(listed.supported_parameters as string[]);
    const routing = body.provider as { require_parameters?: boolean } | undefined;
    if (routing?.require_parameters) {
      const refused = Object.keys(body).filter(
        (field) => CHECKED_FIELDS.has(field) && !takes.has(field),
      );
      if (refused.length > 0) {
        return status(404, {
          error: {
            code: 404,
            message: `No endpoints found that can handle the requested parameters: ${refused.join(', ')}`,
          },
        });
      }
    }
    for (const message of body.messages) {
      const calls = message.tool_calls as Array<{ id: string }> | undefined;
      const signed = calls?.[0] ? this.signed.get(calls[0].id) : undefined;
      if (signed !== undefined && !isDeepStrictEqual(message.reasoning_details, signed)) {
        return status(400, {
          error: { code: 400, message: 'thinking blocks must be passed back unmodified' },
        });
      }
    }
    return this.stream(body.model, this.replies.shift() ?? { deltas: [{ content: 'Done.' }] });
  }

  private stream(model: string, reply: FakeChatReply): Response {
    const lines = [': OPENROUTER PROCESSING'];
    const chunk = (over: Record<string, unknown>) =>
      `data: ${JSON.stringify({ id: 'gen-1', object: 'chat.completion.chunk', model, provider: 'Fake', ...over })}`;
    for (const delta of reply.deltas) {
      lines.push(chunk({ choices: [{ index: 0, delta, finish_reason: null }] }));
    }
    if (reply.streamError) {
      lines.push(
        chunk({
          error: reply.streamError,
          choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }],
        }),
      );
    } else {
      const calls = reply.deltas.some((delta) => delta.tool_calls);
      lines.push(
        chunk({
          choices: [
            { index: 0, delta: {}, finish_reason: reply.finish ?? (calls ? 'tool_calls' : 'stop') },
          ],
        }),
        chunk({
          choices: [],
          usage: {
            prompt_tokens: reply.promptTokens ?? 1_000,
            completion_tokens: reply.completionTokens ?? 50,
            cost: reply.cost ?? 0.001,
            prompt_tokens_details: { cached_tokens: reply.cachedTokens ?? 0 },
          },
        }),
      );
      const id = (reply.deltas.flatMap((delta) => delta.tool_calls ?? [])[0] as { id?: string })
        ?.id;
      const blocks = joinBlocks(reply.deltas);
      if (id && blocks) this.signed.set(id, blocks);
    }
    lines.push('data: [DONE]');
    return bytes(`${lines.join('\n\n')}\n\n`, 'text/event-stream');
  }
}

/** What the caller must send back: each block whole, in order. */
function joinBlocks(deltas: FakeChatReply['deltas']): Array<Record<string, unknown>> | null {
  const blocks: Array<Record<string, unknown>> = [];
  for (const piece of deltas.flatMap(
    (delta) => (delta.reasoning_details ?? []) as Array<Record<string, unknown>>,
  )) {
    const open = blocks.at(-1);
    const joins =
      open?.type === piece.type &&
      open?.index === piece.index &&
      (piece.type === 'reasoning.text' || piece.type === 'reasoning.summary');
    if (!open || !joins) {
      blocks.push({ ...piece });
      continue;
    }
    const field = piece.type === 'reasoning.text' ? 'text' : 'summary';
    if (typeof piece[field] === 'string') open[field] = `${open[field] ?? ''}${piece[field]}`;
    if (piece.signature) open.signature = piece.signature;
  }
  return blocks.length > 0 ? blocks : null;
}

const CHECKED_FIELDS: ReadonlySet<string> = new Set([
  'temperature',
  'top_p',
  'top_k',
  'min_p',
  'seed',
  'stop',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'reasoning',
  'response_format',
  'max_tokens',
  'max_completion_tokens',
  'frequency_penalty',
  'presence_penalty',
  'repetition_penalty',
]);

/** A tool call in the two pieces a stream delivers it in. */
export function toolCall(id: string, name: string, args: unknown): Array<Record<string, unknown>> {
  return [
    {
      tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '' } }],
    },
    { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] },
  ];
}

/** How each family sends the reasoning it wants back, from OpenRouter's documentation. */
export const REASONING = {
  /** Claude: text in pieces, then a signature over all of it. */
  claude: [
    {
      reasoning: 'I should ',
      reasoning_details: [
        {
          type: 'reasoning.text',
          text: 'I should ',
          signature: null,
          format: 'anthropic-claude-v1',
          index: 0,
        },
      ],
    },
    {
      reasoning: 'read the file.',
      reasoning_details: [
        { type: 'reasoning.text', text: 'read the file.', format: 'anthropic-claude-v1', index: 0 },
      ],
    },
    {
      reasoning_details: [
        {
          type: 'reasoning.text',
          signature: 'c2lnbmVkLWJ5LWNsYXVkZQ==',
          format: 'anthropic-claude-v1',
          index: 0,
        },
      ],
    },
  ],
  /** Gemini: the call itself is signed, in a block named after it. */
  gemini: [
    {
      reasoning_details: [
        {
          type: 'reasoning.encrypted',
          data: 'c2lnbmVkLWJ5LWdlbWluaQ==',
          id: 'call_1',
          format: 'google-gemini-v1',
          index: 0,
        },
      ],
    },
  ],
  /** GPT: a readable summary, then the encrypted reasoning. */
  gpt: [
    {
      reasoning_details: [
        { type: 'reasoning.summary', summary: 'Reading ', format: 'openai-responses-v1', index: 0 },
      ],
    },
    {
      reasoning_details: [
        {
          type: 'reasoning.summary',
          summary: 'the file.',
          format: 'openai-responses-v1',
          index: 0,
        },
      ],
    },
    {
      reasoning_details: [
        {
          type: 'reasoning.encrypted',
          data: 'ZW5jcnlwdGVkLWJ5LWdwdA==',
          id: 'rs_1',
          format: 'openai-responses-v1',
          index: 1,
        },
      ],
    },
  ],
} satisfies Record<string, Array<Record<string, unknown>>>;

/** 1×1 transparent PNG. */
export const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
