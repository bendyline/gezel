import type Anthropic from '@anthropic-ai/sdk';
import {
  AwakeBudget,
  type PromptTokenAnchor,
  createLogger,
  estimatePromptTokens,
  promptTokenAnchor,
} from '@bendyline/gezel';
import type { ResolvedTuning as InferenceResolvedTuning } from '@bendyline/gezel-inference/internal/model-profile/index';
import { ProviderQueue, runInQueue } from '@bendyline/gezel-inference/internal/providers/queue';
import { StreamingSessionBase } from '@bendyline/gezel-inference/internal/providers/streaming-session';
import {
  TERMINAL_ACTION_SKIPPED_OUTPUT,
  terminalToolClosingText,
} from '@bendyline/gezel-inference/internal/providers/terminal-tool-policy';
import type {
  ExternalToolCall,
  ExternalToolSpec,
  ImageAttachment,
  LLMProvider,
  LLMSession,
  ModelInfo,
  ProviderSessionState,
  SendAndWaitOpts,
  SessionOpts,
} from '@bendyline/gezel-inference/internal/providers/types';
import { buildTurnUsage } from '@bendyline/gezel-inference/internal/providers/usage-builder';
import { computeToolBudgetChars } from '@bendyline/gezel/local-loop';
import {
  anthropicDefaultReasoningEffort,
  anthropicReasoningEfforts,
  buildAnthropicGenerationOptions,
} from './anthropic-options.js';
import { anthropicStructuredOutput } from './anthropic-schema.js';
import { type ApiObservationContext, apiToolSurface, observeApiStream } from './api-observation.js';
import { cloudToolRoundLimit } from './cloud-tool-limits.js';
import { HOSTED_PROVIDER_DEFAULT_MODELS } from './hosted-default-models.js';
import { McpBridgePool } from './mcp-bridge-pool.js';

const log = createLogger('anthropic');

/**
 * Anthropic provider built on the Messages API.
 *
 * The Messages API is stateless: every turn must replay the full message
 * history. We rely on prompt caching (`cache_control: { type: 'ephemeral' }`
 * on the system prompt + the last block of the last persisted turn) to keep
 * per-turn cost on par with OpenAI's `previous_response_id` continuation.
 *
 * Reasoning settings follow the model's thinking contract; signed thinking
 * blocks stay in the wire history separately from the visible reply.
 */

const DEFAULT_MODEL = HOSTED_PROVIDER_DEFAULT_MODELS.anthropic;

/**
 * The window assumed for a model the Models API could not describe: the
 * smallest any current Claude model has, so a wrong guess compacts early
 * rather than overflowing.
 */
const FALLBACK_CONTEXT_WINDOW = 200_000;
/** How long a new session waits to learn its model's window. */
const CONTEXT_WINDOW_LOOKUP_TIMEOUT_MS = 5_000;
/** How long a failed lookup stands before the model is asked about again. */
const CONTEXT_WINDOW_LOOKUP_RETRY_MS = 10 * 60_000;

function isReasoningModel(id: string): boolean {
  return anthropicReasoningEfforts(id) !== undefined;
}

/**
 * The Messages API's refusal of a prompt over the model's window: a 400
 * `invalid_request_error` whose message starts "prompt is too long". No
 * typed error class is narrower than the 400, so the message decides.
 *
 * This thread replays its whole transcript on every turn, and until this was
 * recognized the same request failed again on the next turn, and the next:
 * the thread was stuck for good. Marked `context-overflow`, ChatManager
 * compacts the thread and retries the turn once.
 */
export function anthropicContextOverflow(err: unknown): Error | null {
  const status = (err as { status?: number } | null)?.status;
  const message = err instanceof Error ? err.message : String(err);
  if (status !== 400 || !/prompt is too long/i.test(message)) return null;
  const overflow = new Error(
    `This conversation no longer fits the model's context window (${message.replace(/^400\s*/, '').slice(0, 200)}).`,
  );
  (overflow as Error & { code: string }).code = 'context-overflow';
  (overflow as Error & { isActionable: boolean }).isActionable = true;
  return overflow;
}

/**
 * The token count in a "prompt is too long: 213462 tokens > 200000 maximum"
 * refusal: the one moment the API says exactly how large the prompt was.
 */
export function anthropicOverflowPromptTokens(err: unknown): number | null {
  const message = err instanceof Error ? err.message : String(err);
  const match = /prompt is too long:\s*([\d,]+)\s*tokens/i.exec(message);
  if (!match) return null;
  const tokens = Number(match[1]!.replace(/,/g, ''));
  return Number.isFinite(tokens) && tokens > 0 ? tokens : null;
}

async function* markingContextOverflow<T>(
  stream: AsyncIterable<T>,
  onRefusedTokens?: (tokens: number) => void,
): AsyncIterable<T> {
  try {
    yield* stream;
  } catch (err) {
    const overflow = anthropicContextOverflow(err);
    if (overflow) {
      const tokens = anthropicOverflowPromptTokens(err);
      if (tokens !== null) onRefusedTokens?.(tokens);
    }
    throw overflow ?? err;
  }
}

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

type AnthropicContentBlock =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }
  | {
      type: 'image';
      source: { type: 'base64'; media_type: string; data: string };
    }
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
    }
  | {
      type: 'tool_result';
      tool_use_id: string;
      content: string | Array<{ type: 'text'; text: string } | { type: 'image'; source: unknown }>;
      is_error?: boolean;
    };

export class AnthropicProvider implements LLMProvider {
  readonly name = 'anthropic' as const;
  readonly queue: ProviderQueue;
  readonly supportsExternalTools = true;
  readonly supportsPriorMessages = true;
  private anthropic: Anthropic | null = null;
  private readonly apiKey: string;
  private readonly defaultModel: string;

  constructor(opts: {
    apiKey: string;
    defaultModel?: string;
    concurrency?: number;
    affinity?: boolean;
  }) {
    this.apiKey = opts.apiKey;
    this.defaultModel = opts.defaultModel ?? DEFAULT_MODEL;
    this.queue = new ProviderQueue({
      concurrency: opts.concurrency ?? 10,
      ...(opts.affinity !== undefined ? { affinity: opts.affinity } : {}),
    });
  }

  async initialize(): Promise<void> {
    if (this.anthropic) return;
    const mod = await import('@anthropic-ai/sdk');
    const Ctor = mod.default ?? (mod as unknown as { Anthropic: typeof Anthropic }).Anthropic;
    this.anthropic = new Ctor({ apiKey: this.apiKey }) as Anthropic;
    log.info('[anthropic] client initialized');
  }

  async shutdown(): Promise<void> {
    this.anthropic = null;
  }

  async createSession(opts: SessionOpts): Promise<LLMSession> {
    await this.initialize();
    if (!this.anthropic) throw new Error('[anthropic] client not initialized');

    const bridges = await McpBridgePool.fromSessionOpts(opts, '[anthropic]');
    const model = opts.model ?? this.defaultModel;
    return new AnthropicSession({
      anthropic: this.anthropic,
      model,
      contextWindow: await this.contextWindowFor(model),
      observationContext: opts.observationContext,
      terminalToolPolicy: opts.terminalToolPolicy,
      reasoningEffort: opts.reasoningEffort,
      systemMessage: opts.systemMessage,
      bridges,
      // Pass the widened priorMessages through — the session
      // translates tool-role entries into Anthropic's tool_use /
      // tool_result content blocks at construction time.
      priorMessages: opts.priorMessages ?? [],
      queue: this.queue,
      ...(opts.tuning ? { tuning: opts.tuning } : {}),
      ...(opts.externalTools && opts.externalTools.length > 0
        ? { externalTools: opts.externalTools }
        : {}),
    });
  }

  private readonly contextWindows = new Map<string, number>();
  private readonly contextWindowLookupFailedAt = new Map<string, number>();

  /**
   * The model's context window, from the Models API (`max_input_tokens`),
   * asked once per model. A failed lookup answers the smallest current
   * window. Every new session waits on this, so the wait is bounded and a
   * model the API does not know is asked about again only after a while,
   * not at the start of every session.
   */
  private async contextWindowFor(model: string): Promise<number> {
    const known = this.contextWindows.get(model);
    if (known) return known;
    const failedAt = this.contextWindowLookupFailedAt.get(model);
    if (failedAt !== undefined && Date.now() - failedAt < CONTEXT_WINDOW_LOOKUP_RETRY_MS) {
      return FALLBACK_CONTEXT_WINDOW;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const lookup = (
        this.anthropic as unknown as {
          models: { retrieve: (id: string) => Promise<{ max_input_tokens?: number }> };
        }
      ).models.retrieve(model);
      // A lookup that outlives the wait still lands in the cache.
      void lookup.then(
        (late) => {
          if (typeof late.max_input_tokens === 'number' && late.max_input_tokens > 0) {
            this.contextWindows.set(model, late.max_input_tokens);
          }
        },
        () => {},
      );
      const info = await Promise.race([
        lookup,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), CONTEXT_WINDOW_LOOKUP_TIMEOUT_MS);
        }),
      ]);
      if (info && typeof info.max_input_tokens === 'number' && info.max_input_tokens > 0) {
        this.contextWindows.set(model, info.max_input_tokens);
        return info.max_input_tokens;
      }
    } catch (err) {
      log.debug(
        `[anthropic] context window lookup for ${model} failed: ${err instanceof Error ? err.message : err}`,
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
    this.contextWindowLookupFailedAt.set(model, Date.now());
    return FALLBACK_CONTEXT_WINDOW;
  }

  async listModels(): Promise<ModelInfo[]> {
    await this.initialize();
    if (!this.anthropic) throw new Error('[anthropic] client not initialized');
    const listing = await (
      this.anthropic as unknown as {
        models: { list: () => Promise<{ data: Array<{ id: string; display_name?: string }> }> };
      }
    ).models.list();
    const models: ModelInfo[] = [];
    for (const m of listing.data) {
      const reasoning = isReasoningModel(m.id);
      models.push({
        id: m.id,
        name: m.display_name ?? m.id,
        supportsReasoning: reasoning,
        structuredOutput: anthropicStructuredOutput(m.id),
        reasoningEfforts: anthropicReasoningEfforts(m.id),
        defaultReasoningEffort: anthropicDefaultReasoningEffort(m.id),
      });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return models;
  }
}

/**
 * Why a reply that was to follow a schema does not, or undefined when it may.
 * Models after Claude 5.5 can fail to keep to one, and any model can decline;
 * both arrive as an ordinary 200, whose text must not be read as the JSON.
 */
function replyWithoutSchema(stopReason: string | null): string | undefined {
  if (stopReason === 'schema_enforcement_failed')
    return 'did not keep to the requested JSON schema (schema_enforcement_failed)';
  if (stopReason === 'refusal') return 'declined to answer this request (refusal)';
  return undefined;
}

/** @internal Exported alongside {@link AnthropicSession} for unit tests. */
export interface AnthropicSessionDeps {
  terminalToolPolicy?: SessionOpts['terminalToolPolicy'];
  observationContext?: ApiObservationContext;
  anthropic: Anthropic;
  model: string;
  /**
   * The model's context window in tokens. With it the session reports its
   * prompt size and ChatManager compacts the thread as it does a local one;
   * without it the session does neither, as before.
   */
  contextWindow?: number;
  reasoningEffort?: string;
  systemMessage: string;
  bridges: McpBridgePool;
  priorMessages: Array<
    | { role: 'user' | 'assistant'; content: string }
    | { role: 'assistant'; content: string; toolCalls: ExternalToolCall[] }
    | { role: 'tool'; content: string; toolCallId: string }
  >;
  /**
   * Caller-supplied external tool definitions. Advertised to the
   * Messages API alongside any bridge tools; calls against these names
   * halt the loop instead of executing — captured via
   * {@link LLMSession.capturedToolCalls}.
   */
  externalTools?: ExternalToolSpec[];
  queue: ProviderQueue;
  /**
   * Resolved per-model tuning, normalized to the model's supported request
   * parameters. Adaptive thinking uses effort rather than a token budget.
   */
  tuning?: InferenceResolvedTuning;
}

/**
 * Exported for unit tests in `anthropic.tools.test.ts`. Production
 * code uses {@link AnthropicProvider.createSession} which builds the
 * SDK instance + queue + bridges for you.
 *
 * @internal
 */
export class AnthropicSession extends StreamingSessionBase implements LLMSession {
  private toolSurface: ReturnType<typeof apiToolSurface> | undefined;
  getToolSurface() {
    return this.toolSurface;
  }
  /**
   * Running message array. Seeded from `priorMessages` on construction;
   * grown across multi-turn tool loops. Persistence is handled by
   * `ChatManager` via the canonical `ChatSession.messages` log — this
   * array is only an in-memory scratchpad for the API roundtrip.
   */
  private readonly messages: AnthropicMessage[] = [];
  private readonly externalToolNames: Set<string>;
  private capturedCalls: ExternalToolCall[] = [];
  /**
   * Aggregated `thinking_delta` text for the current turn, across every
   * iteration of the tool loop. Reset at the top of `sendAndWaitInner`;
   * read by ChatManager via `getLastTurnReasoning()` after the turn
   * resolves and persisted on `ChatMessage.reasoning`.
   */
  private lastTurnReasoning = '';
  /** What the API said ended the reply. Usage would count thinking as reply. */
  lastTurnFinish: LLMSession['lastTurnFinish'] = null;

  constructor(private readonly deps: AnthropicSessionDeps) {
    super();
    this.externalToolNames = new Set((deps.externalTools ?? []).map((t) => t.name));
    // Translate the widened priorMessages shape into Anthropic content
    // blocks. The Messages API has no separate `tool` role — past tool
    // results live as `tool_result` content blocks on a USER message,
    // and past assistant tool calls live as `tool_use` blocks on an
    // ASSISTANT message alongside any text.
    for (const m of deps.priorMessages) {
      if (m.role === 'tool') {
        this.messages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.toolCallId,
              content: m.content,
            },
          ],
        });
        continue;
      }
      if (m.role === 'assistant' && 'toolCalls' in m && m.toolCalls.length > 0) {
        const blocks: AnthropicContentBlock[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const tc of m.toolCalls) {
          let input: Record<string, unknown> = {};
          try {
            input = tc.arguments ? (JSON.parse(tc.arguments) as Record<string, unknown>) : {};
          } catch {
            /* leave empty */
          }
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input,
          });
        }
        this.messages.push({ role: 'assistant', content: blocks });
        continue;
      }
      // Plain user / assistant text turn.
      this.messages.push({ role: m.role, content: m.content });
    }
  }

  getRegisteredToolNames(): string[] {
    const bridgeNames = this.deps.bridges.isEmpty()
      ? []
      : this.deps.bridges.getAnthropicTools().map((tool) => tool.name);
    return [...new Set([...bridgeNames, ...this.externalToolNames])];
  }

  get numCtx(): number | undefined {
    return this.deps.contextWindow;
  }

  /** The API's last count of this session's prompt; see `estimatePromptTokens`. */
  private tokenAnchor: PromptTokenAnchor | null = null;

  /** Characters in the next request: system prompt, tool definitions and every message. */
  estimatePromptChars(): number {
    let total = this.deps.systemMessage.length;
    const tools = [
      ...(this.deps.bridges.isEmpty() ? [] : this.deps.bridges.getAnthropicTools()),
      ...(this.deps.externalTools ?? []),
    ];
    for (const tool of tools) total += JSON.stringify(tool).length;
    for (const message of this.messages) {
      if (typeof message.content === 'string') {
        total += message.content.length;
        continue;
      }
      for (const block of message.content) total += blockChars(block);
    }
    return total;
  }

  /**
   * Tokens in the next request: the input the API last billed for this
   * session (uncached, cache-read and cache-written together) plus what has
   * been added since.
   */
  estimatePromptTokens(): number {
    return estimatePromptTokens(this.estimatePromptChars(), this.tokenAnchor);
  }

  /** Room for one tool result under the shared context limit; unset without a window. */
  /**
   * Room for the next tool result. `roundChars` is what this round's earlier
   * results already hold: they join the transcript together, after the last
   * of them, so the transcript alone would hand every call of a parallel
   * round the same room.
   */
  private toolOutputBudget(
    roundChars = 0,
  ): { budgetChars: number; numCtxTokens: number } | undefined {
    const numCtx = this.deps.contextWindow;
    if (!numCtx) return undefined;
    const chars = this.estimatePromptChars() + roundChars;
    return {
      budgetChars: computeToolBudgetChars(
        numCtx,
        chars,
        this.tokenAnchor ? estimatePromptTokens(chars, this.tokenAnchor) : undefined,
      ),
      numCtxTokens: numCtx,
    };
  }

  capturedToolCalls(): ExternalToolCall[] {
    return [...this.capturedCalls];
  }

  getLastTurnReasoning(): string | undefined {
    return this.lastTurnReasoning.length > 0 ? this.lastTurnReasoning : undefined;
  }

  /**
   * Running length of the same trace {@link getLastTurnReasoning}
   * returns — read when a tool call fires so the persisted call can
   * carry the offset it fired at.
   */
  getCurrentTurnReasoningLength(): number {
    return this.lastTurnReasoning.length;
  }

  async sendAndWait(prompt: string, opts?: SendAndWaitOpts): Promise<string> {
    return runInQueue(this.deps.queue, opts?.queue, () => this.sendAndWaitInner(prompt, opts));
  }

  private async sendAndWaitInner(prompt: string, opts?: SendAndWaitOpts): Promise<string> {
    // Reset captures — each turn surfaces only its own externals.
    this.capturedCalls = [];
    this.lastTurnReasoning = '';
    this.lastTurnFinish = null;

    const budget = new AwakeBudget(opts?.timeoutMs ?? 120_000);
    const start = Date.now();
    const bridgeTools = this.deps.bridges.isEmpty() ? [] : this.deps.bridges.getAnthropicTools();
    const externalToolsAsAnthropic = (this.deps.externalTools ?? []).map((t) => ({
      name: t.name,
      description: t.description ?? '',
      input_schema: t.parameters,
    }));
    const tools =
      bridgeTools.length + externalToolsAsAnthropic.length > 0
        ? [...bridgeTools, ...externalToolsAsAnthropic]
        : undefined;
    const generationOptions = buildAnthropicGenerationOptions(
      this.deps.model,
      this.deps.reasoningEffort,
      this.deps.tuning,
    );

    // Append the new user prompt (with any pasted images), but ONLY
    // when there's actually a prompt or attachments. A multi-turn tool
    // round-trip can land here with an empty prompt (the route posted
    // a tool result and is asking for the model's continuation) — in
    // that case the last priorMessage was the tool_result user turn,
    // which already lives in `this.messages`. Pushing an extra empty
    // user message confuses the API.
    if (prompt || (opts?.attachments && opts.attachments.length > 0)) {
      this.messages.push(buildUserMessage(prompt, opts?.attachments));
    }

    let fullText = '';
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheCreationTokens = 0;

    for (let turn = 0; turn < cloudToolRoundLimit(opts?.maxToolRounds); turn++) {
      if (budget.expired()) {
        throw new Error(
          `[anthropic] timed out after ${Math.round((opts?.timeoutMs ?? 120_000) / 1000)}s`,
        );
      }

      const request: Record<string, unknown> = {
        ...generationOptions,
        system: buildSystem(this.deps.systemMessage),
        messages: applyCacheBreakpoints(this.messages),
        stream: true,
      };
      if (tools && tools.length > 0) request.tools = tools;

      this.toolSurface = apiToolSurface(tools ?? []);
      const requestPromptChars = this.estimatePromptChars();
      const stream = markingContextOverflow(
        observeApiStream(
          () =>
            (
              this.deps.anthropic as unknown as {
                messages: { create: (r: unknown) => Promise<AsyncIterable<AnthropicStreamEvent>> };
              }
            ).messages.create(request),
          {
            provider: 'anthropic',
            request,
            round: turn + 1,
            context: this.deps.observationContext,
          },
        ),
        // The refusal carries the real size of this prompt. Without it the
        // recovery that follows trusts the estimate the API just disproved.
        (tokens) => {
          this.tokenAnchor = promptTokenAnchor(requestPromptChars, tokens) ?? this.tokenAnchor;
        },
      );

      const turnTextParts: string[] = [];
      const blocks: AnthropicContentBlock[] = [];
      // Active block index → buffer for tool_use input JSON. The SDK streams
      // tool_use input as `input_json_delta` chunks of `partial_json` text;
      // we accumulate until the block stops, then `JSON.parse`.
      const toolInputBuffers = new Map<number, string>();
      let stopReason: string | null = null;

      for await (const event of stream) {
        if (event.type === 'message_start') {
          const usage = event.message?.usage;
          if (usage) {
            totalInputTokens += usage.input_tokens ?? 0;
            totalCacheReadTokens += usage.cache_read_input_tokens ?? 0;
            totalCacheCreationTokens += usage.cache_creation_input_tokens ?? 0;
            // This request's whole prompt, cached or not: the anchor for
            // every later estimate.
            this.tokenAnchor =
              promptTokenAnchor(
                requestPromptChars,
                (usage.input_tokens ?? 0) +
                  (usage.cache_read_input_tokens ?? 0) +
                  (usage.cache_creation_input_tokens ?? 0),
              ) ?? this.tokenAnchor;
          }
        } else if (event.type === 'content_block_start') {
          const block = event.content_block;
          if (block?.type === 'text') {
            blocks.push({ type: 'text', text: '' });
          } else if (block?.type === 'tool_use') {
            blocks.push({
              type: 'tool_use',
              id: block.id ?? '',
              name: block.name ?? '',
              input: {},
            });
            toolInputBuffers.set(event.index, '');
          } else if (block?.type === 'thinking') {
            if (this.lastTurnReasoning.length > 0) this.lastTurnReasoning += '\n\n';
            blocks.push({
              type: 'thinking',
              thinking: block.thinking ?? '',
              signature: block.signature ?? '',
            });
          } else if (block?.type === 'redacted_thinking') {
            blocks.push({ type: 'redacted_thinking', data: block.data ?? '' });
          } else {
            // Preserve stream index alignment for unrecognized content blocks.
            blocks.push({ type: 'text', text: '' });
          }
        } else if (event.type === 'content_block_delta') {
          const delta = event.delta;
          if (!delta) continue;
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            const idx = event.index;
            const slot = blocks[idx];
            if (slot && slot.type === 'text') {
              slot.text += delta.text;
            }
            turnTextParts.push(delta.text);
            this.emitDelta(delta.text);
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const buf = toolInputBuffers.get(event.index) ?? '';
            toolInputBuffers.set(event.index, buf + delta.partial_json);
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            const slot = blocks[event.index];
            if (slot?.type === 'thinking') slot.thinking += delta.thinking;
            this.lastTurnReasoning += delta.thinking;
            this.emitDelta(delta.thinking);
          } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
            const slot = blocks[event.index];
            if (slot?.type === 'thinking') slot.signature += delta.signature;
          }
        } else if (event.type === 'content_block_stop') {
          const buf = toolInputBuffers.get(event.index);
          if (buf !== undefined) {
            const slot = blocks[event.index];
            if (slot && slot.type === 'tool_use') {
              try {
                slot.input = buf.length > 0 ? (JSON.parse(buf) as Record<string, unknown>) : {};
              } catch {
                slot.input = {};
              }
            }
            toolInputBuffers.delete(event.index);
          }
        } else if (event.type === 'message_delta') {
          if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
          const usage = event.usage;
          if (usage) {
            totalOutputTokens += usage.output_tokens ?? 0;
          }
        }
        // message_stop: nothing to do — the iterator ends.
      }

      const unfinished = this.deps.tuning?.output.jsonSchema && replyWithoutSchema(stopReason);
      if (unfinished) throw new Error(`[anthropic] ${this.deps.model} ${unfinished}`);
      this.lastTurnFinish = { reason: stopReason === 'max_tokens' ? 'length' : 'stop' };

      // Persist this assistant turn into our running message array. Even if
      // stop_reason is `end_turn`, keeping it here means a subsequent
      // `sendAndWait` call sees a coherent transcript.
      // A reply with nothing in it is left out: the API refuses an empty block,
      // and would refuse it again on every later request of this session.
      const assistantBlocks = blocks.filter((b) => b.type !== 'text' || b.text.length > 0);
      if (assistantBlocks.length > 0) {
        this.messages.push({ role: 'assistant', content: assistantBlocks });
      }
      fullText += turnTextParts.join('');

      const toolUses = blocks.filter(
        (b): b is Extract<AnthropicContentBlock, { type: 'tool_use' }> => b.type === 'tool_use',
      );

      // External tool capture: as soon as the model invokes any
      // caller-supplied external tool, halt the loop and surface ALL
      // pending tool_use blocks (external + bridge) to the caller.
      // Bridge tools the model emitted in the same turn go unexecuted
      // — the caller takes responsibility for the next turn.
      const externalUses = toolUses.filter((u) => this.externalToolNames.has(u.name));
      if (externalUses.length > 0) {
        this.capturedCalls = toolUses.map((u) => ({
          id: u.id,
          name: u.name,
          arguments: JSON.stringify(u.input),
        }));
        this.emitUsage(
          buildTurnUsage({
            model: this.deps.model,
            inputTokens: totalInputTokens + totalCacheReadTokens + totalCacheCreationTokens,
            outputTokens: totalOutputTokens,
            durationMs: Date.now() - start,
            ...(totalCacheReadTokens > 0 ? { cachedInputTokens: totalCacheReadTokens } : {}),
          }),
        );
        return fullText;
      }

      if (stopReason !== 'tool_use' || toolUses.length === 0) {
        // A reply cut off by the output limit can leave a call open. Unanswered,
        // it makes the API refuse every later request of this session.
        if (toolUses.length > 0) {
          this.messages.push({
            role: 'user',
            content: toolUses.map((call) => ({
              type: 'tool_result',
              tool_use_id: call.id,
              content: 'Tool was not executed because the model response did not complete.',
              is_error: true,
            })),
          });
        }
        // Done — emit the aggregated usage for the whole multi-turn exchange
        // (matches OpenAI's behavior: one usage event per `sendAndWait`).
        // `inputTokens` is the total billed input (uncached + cache-read +
        // cache-creation); `cachedInputTokens` reports the cache-read portion
        // so the UI can surface "served from cache" without double-counting.
        this.emitUsage(
          buildTurnUsage({
            model: this.deps.model,
            inputTokens: totalInputTokens + totalCacheReadTokens + totalCacheCreationTokens,
            outputTokens: totalOutputTokens,
            durationMs: Date.now() - start,
            ...(totalCacheReadTokens > 0 ? { cachedInputTokens: totalCacheReadTokens } : {}),
          }),
        );
        return fullText;
      }

      // Invoke each tool, then feed the results back as a single user message
      // with one `tool_result` content block per call.
      const resultBlocks: AnthropicContentBlock[] = [];
      let terminalActionClosing: string | null = null;
      let roundChars = 0;
      for (const call of toolUses) {
        if (terminalActionClosing) {
          resultBlocks.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: TERMINAL_ACTION_SKIPPED_OUTPUT,
          });
          continue;
        }
        let text: string;
        let isError = false;
        if (this.deps.bridges.hasTool(call.name)) {
          try {
            // A result is sized to the room left under the context limit;
            // without that, 24 rounds of 80,000-character results could
            // outgrow a 200K window inside one turn.
            const budget = this.toolOutputBudget(roundChars);
            const rich = budget
              ? await this.deps.bridges.callToolRich(call.name, call.input, budget)
              : await this.deps.bridges.callToolRich(call.name, call.input);
            text = rich.text;
            isError = rich.isError;
            roundChars += text.length;
          } catch (err) {
            text = `ERROR: ${err instanceof Error ? err.message : String(err)}`;
            isError = true;
          }
        } else {
          text = `ERROR: tool ${call.name} is not available`;
          isError = true;
        }
        resultBlocks.push({
          type: 'tool_result',
          tool_use_id: call.id,
          content: text,
          ...(isError ? { is_error: true } : {}),
        });
        if (!isError) {
          terminalActionClosing ??= terminalToolClosingText(
            this.deps.terminalToolPolicy,
            call.name,
            call.input,
            text,
          );
        }
      }
      this.messages.push({ role: 'user', content: resultBlocks });
      if (terminalActionClosing) {
        this.messages.push({
          role: 'assistant',
          content: [{ type: 'text', text: terminalActionClosing }],
        });
        this.emitUsage(
          buildTurnUsage({
            model: this.deps.model,
            inputTokens: totalInputTokens + totalCacheReadTokens + totalCacheCreationTokens,
            outputTokens: totalOutputTokens,
            durationMs: Date.now() - start,
            ...(totalCacheReadTokens > 0 ? { cachedInputTokens: totalCacheReadTokens } : {}),
          }),
        );
        return terminalActionClosing;
      }
    }

    throw new Error('[anthropic] too many tool-call loops; aborting');
  }

  providerState(): ProviderSessionState {
    // Stateless API — nothing to persist. ChatManager will rehydrate from
    // `ChatSession.messages` on next session creation.
    return {};
  }

  async disconnect(): Promise<void> {
    this.clearHandlers();
    try {
      await this.deps.bridges.stop();
    } catch {
      /* ignore */
    }
    this.messages.length = 0;
  }
}

/**
 * Build the system field. Always an array of TextBlockParam so we can mark
 * the last block as a cache breakpoint — caches the system prompt for the
 * 5-minute ephemeral TTL, dropping subsequent-turn input cost to 0.1× base.
 */
function buildSystem(message: string): Array<{
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}> {
  return [{ type: 'text', text: message, cache_control: { type: 'ephemeral' } }];
}

/** An image costs about 1,500 tokens whatever its bytes; counted as that many characters. */
const IMAGE_BLOCK_CHARS = 6_000;

/** Characters a content block adds to the prompt, for {@link AnthropicSession.estimatePromptChars}. */
function blockChars(block: AnthropicContentBlock): number {
  switch (block.type) {
    case 'text':
      return block.text.length;
    case 'thinking':
      return block.thinking.length;
    case 'redacted_thinking':
      return block.data.length;
    case 'image':
      return IMAGE_BLOCK_CHARS;
    case 'tool_use':
      return block.name.length + JSON.stringify(block.input).length;
    case 'tool_result':
      if (typeof block.content === 'string') return block.content.length;
      return block.content.reduce(
        (total, part) => total + (part.type === 'text' ? part.text.length : IMAGE_BLOCK_CHARS),
        0,
      );
  }
}

function buildUserMessage(prompt: string, attachments?: ImageAttachment[]): AnthropicMessage {
  if (!attachments || attachments.length === 0) {
    return { role: 'user', content: prompt };
  }
  const blocks: AnthropicContentBlock[] = prompt.trim() ? [{ type: 'text', text: prompt }] : [];
  for (const a of attachments) {
    blocks.push({
      type: 'image',
      source: { type: 'base64', media_type: a.mimeType, data: a.base64 },
    });
  }
  return { role: 'user', content: blocks };
}

/**
 * Place a single `cache_control` breakpoint on the last block of the
 * last message in the array. Combined with the system-prompt breakpoint
 * (set in `buildSystem`), the entire prior conversation lands in the
 * 5-minute ephemeral cache. Total breakpoints used: 2 of 4 allowed.
 *
 * We rebuild the array (cloning the trailing message + last block) so the
 * caller's running `messages` array stays free of cache_control markers
 * across turns — otherwise old breakpoints would accumulate inside
 * tool_use loops and stale ones near the front of the conversation
 * would no longer be helpful (the cache is keyed by prefix anyway).
 */
function applyCacheBreakpoints(messages: AnthropicMessage[]): AnthropicMessage[] {
  const last = messages[messages.length - 1];
  if (!last) return messages;
  const out = messages.slice(0, -1);
  if (typeof last.content === 'string') {
    out.push({
      role: last.role,
      content: [{ type: 'text', text: last.content, cache_control: { type: 'ephemeral' } }],
    });
    return out;
  }
  const blocks = last.content.slice();
  const lastBlock = blocks[blocks.length - 1];
  if (lastBlock) {
    blocks[blocks.length - 1] = withCacheControl(lastBlock);
  }
  out.push({ role: last.role, content: blocks });
  return out;
}

function withCacheControl(block: AnthropicContentBlock): AnthropicContentBlock {
  // Only `text` and `tool_result` blocks accept cache_control today.
  // Image / tool_use blocks fall through unchanged — the next-most-recent
  // text block will still be cached on the following turn.
  if (block.type === 'text') {
    return { ...block, cache_control: { type: 'ephemeral' } };
  }
  if (block.type === 'tool_result') {
    return { ...block, cache_control: { type: 'ephemeral' } } as AnthropicContentBlock;
  }
  return block;
}

interface AnthropicStreamEvent {
  type: string;
  index: number;
  message?: { usage?: AnthropicUsage };
  content_block?: {
    type: string;
    id?: string;
    name?: string;
    thinking?: string;
    signature?: string;
    data?: string;
  };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    partial_json?: string;
    stop_reason?: string;
  };
  usage?: AnthropicUsage;
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

// Test exports — kept here rather than in a separate barrel so the public
// surface (the provider class + nothing else) stays small in production.
export const __testing = {
  applyCacheBreakpoints,
  buildSystem,
  buildUserMessage,
  isReasoningModel,
};
