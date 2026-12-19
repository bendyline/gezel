import { nowIso } from '@bendyline/gezel';
import { StreamingSessionBase } from '../streaming-session.js';
import type {
  LLMProvider,
  LLMSession,
  ModelInfo,
  ProviderSessionState,
  SendAndWaitOpts,
  SessionOpts,
} from '../types.js';
import type { TextClis } from './text-clis.js';
import { TextCliError, type TextCliName } from './types.js';

const ANSWER_TIMEOUT_MS = 15 * 60_000;

/**
 * A command line in the place of a model provider. It answers one question
 * with one text: no tools, no images and no memory of earlier questions, so
 * the caller's whole conversation is in the prompt.
 */
export class TextCliProvider implements LLMProvider {
  readonly name: TextCliName;
  readonly supportsImageInput = false;
  readonly supportsExternalTools = false;
  readonly supportsPriorMessages = false;
  private readonly clis: TextClis;

  constructor(name: TextCliName, clis: TextClis) {
    this.name = name;
    this.clis = clis;
  }

  async initialize(): Promise<void> {}
  async shutdown(): Promise<void> {}

  async listModels(): Promise<ModelInfo[]> {
    return (await this.clis.added())
      .filter(({ cli }) => cli === this.name)
      .map(({ cli: _cli, ...model }) => model);
  }

  async createSession(opts: SessionOpts): Promise<LLMSession> {
    const { model } = opts;
    // Only what the person added, so that no request can pick another, dearer one.
    if (!model || !(await this.listModels()).some(({ id }) => id === model))
      throw new TextCliError('unknown-model', `The model "${model ?? ''}" was not added.`);
    return new TextCliSession(this.name, model, this.clis, opts);
  }
}

class TextCliSession extends StreamingSessionBase implements LLMSession {
  /** The limit for a reply is not given to the command line, so none was cut short by it. */
  readonly lastTurnFinish = { reason: 'stop' as const };
  private readonly name: TextCliName;
  readonly model: string;
  private readonly clis: TextClis;
  private readonly opts: SessionOpts;
  private readonly ended = new AbortController();

  constructor(name: TextCliName, model: string, clis: TextClis, opts: SessionOpts) {
    super();
    this.name = name;
    this.model = model;
    this.clis = clis;
    this.opts = opts;
  }

  async sendAndWait(prompt: string, options: SendAndWaitOpts = {}): Promise<string> {
    if (options.attachments?.length)
      throw new TextCliError('failed', 'A command line can read text only, and no images.');
    const { tuning, reasoningEffort, systemMessage } = this.opts;
    const schema = tuning?.output.jsonSchema;
    const startedAt = Date.now();
    const { signal } = options.queue ?? {};
    const { text, usage } = await this.clis.ask(
      this.name,
      {
        model: this.model,
        instructions: systemMessage,
        prompt,
        ...(schema ? { schema } : {}),
        ...(reasoningEffort ? { effort: reasoningEffort } : {}),
      },
      {
        signal: signal ? AbortSignal.any([signal, this.ended.signal]) : this.ended.signal,
        timeoutMs: Math.min(options.timeoutMs ?? ANSWER_TIMEOUT_MS, ANSWER_TIMEOUT_MS),
      },
    );
    this.emitUsage({
      model: this.model,
      ...usage,
      durationMs: Date.now() - startedAt,
      at: nowIso(),
    });
    this.emitDelta(text);
    return text;
  }

  providerState(): ProviderSessionState {
    return {};
  }

  /** Nobody waits for the answer any more, so it should not cost more either. */
  async disconnect(): Promise<void> {
    this.ended.abort(new Error('The question was cancelled'));
    this.clearHandlers();
  }
}
