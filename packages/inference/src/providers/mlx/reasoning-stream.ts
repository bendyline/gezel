import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '@bendyline/gezel';

const log = createLogger('mlx');

/**
 * Markers that open and close a reasoning block. Kept in sync with the paired
 * forms `extractReasoning` strips at end of turn — this is the streaming half
 * of the same knowledge. Gemma 4 opens a named channel (`<|channel>thought\n`,
 * sometimes without the leading pipe) and closes it with `<channel|>`.
 */
const OPEN_MARKERS = ['<think>', '<reasoning>', '[THINK]', '<|channel>', '<channel>'] as const;
const CLOSE_MARKERS = ['</think>', '</reasoning>', '[/THINK]', '<|end|>', '<channel|>'] as const;
const OPEN_PATTERN = /<think>|<reasoning>|\[THINK\]|<\|?channel>/i;
const CHANNEL_NAME = /^[A-Za-z_][\w-]*/;

/** The longest marker, so `push` knows how much tail to hold back. */
const MAX_MARKER_LENGTH = Math.max(
  ...[...OPEN_MARKERS, ...CLOSE_MARKERS].map((marker) => marker.length),
);

/** Response header in which the sidecar reports the rendered prompt's state. */
export const REASONING_OPEN_HEADER = 'x-gezel-reasoning-open';

/**
 * Whether the engine says this turn's prompt left the model inside a reasoning
 * block. The sidecar reads the rendered prompt, so this beats anything derived
 * from the template text: Qwen 3.5's small models open `<think>` only when
 * `enable_thinking` is explicitly true, and Gemma 4 opens its thought channel
 * only after a tool response. Undefined when the header is absent.
 */
export function engineOpensReasoning(header: string | null | undefined): boolean | undefined {
  if (header === '1') return true;
  if (header === '0') return false;
  return undefined;
}

/**
 * How a chat template's generation prompt leaves the model inside a reasoning
 * block:
 *
 *  - `always` — the opener is unconditional (DeepSeek-R1 distills).
 *  - `unless-thinking-off` — the generation branch reads `enable_thinking`, so
 *    the opener depends on the request. Qwen 3.x renders a bare `<think>\n`
 *    when it is on and a closed, empty `<think>\n\n</think>\n\n` when it is off.
 */
export type TemplateReasoningOpen = 'always' | 'unless-thinking-off';

/**
 * Whether the model's chat template opens a reasoning block as the last thing
 * it emits before the model starts generating, and whether that depends on
 * `enable_thinking`. A fallback for a sidecar that does not report
 * {@link REASONING_OPEN_HEADER}: a template guess cannot see which branch the
 * request takes.
 *
 * Qwen-family templates end their generation prompt with a bare `<think>`, so
 * the model's output begins *inside* reasoning and the only tag that ever
 * appears is the closing one. Reading the template makes that a per-model fact
 * rather than something guessed from the token stream: without it, a streamed
 * turn is ambiguous until a close marker arrives, and the choice is between
 * leaking chain-of-thought as answer text or withholding an answer that may
 * never have had a reasoning block at all.
 *
 * Unreadable or unrecognized templates return undefined — the caller then only
 * splits on explicit paired tags, which is unambiguous.
 */
export function templateOpensReasoning(modelDir: string): TemplateReasoningOpen | undefined {
  const template = readChatTemplate(modelDir);
  return template === undefined ? undefined : templateTextOpensReasoning(template);
}

/** The model's chat template: `chat_template.jinja`, else the tokenizer config's string. */
export function readChatTemplate(modelDir: string): string | undefined {
  try {
    return readFileSync(join(modelDir, 'chat_template.jinja'), 'utf8');
  } catch {
    try {
      const config = JSON.parse(readFileSync(join(modelDir, 'tokenizer_config.json'), 'utf8')) as {
        chat_template?: unknown;
      };
      return typeof config.chat_template === 'string' ? config.chat_template : undefined;
    } catch (err) {
      log.debug(`chat template unreadable in ${modelDir}: ${String(err)}`);
      return undefined;
    }
  }
}

/**
 * Exposed for tests: the string-level rule applied to template text.
 *
 * Looks only at the generation-prompt tail — the branch guarded by
 * `add_generation_prompt` — because an opener anywhere else belongs to a
 * *replayed* assistant turn rather than the one about to be generated.
 */
export function templateTextOpensReasoning(template: string): TemplateReasoningOpen | undefined {
  const generationBranch = template.lastIndexOf('add_generation_prompt');
  if (generationBranch === -1) return undefined;
  const tail = template.slice(generationBranch);
  // The opener must be the last literal the template emits. Anything after it
  // (a closing tag, more prose) means the block is already balanced.
  const opener = /<think>|<reasoning>|\[THINK\]/gi;
  let lastOpenerEnd = -1;
  for (let match = opener.exec(tail); match; match = opener.exec(tail)) {
    lastOpenerEnd = match.index + match[0].length;
  }
  if (lastOpenerEnd === -1) return undefined;
  if (/<\/think>|<\/reasoning>|\[\/THINK\]/i.test(tail.slice(lastOpenerEnd))) return undefined;
  return /\benable_thinking\b/.test(tail) ? 'unless-thinking-off' : 'always';
}

/**
 * Whether THIS request's generation starts inside a reasoning block.
 *
 * The template fact alone is not enough: every constrained write turn, and
 * every turn under a tuning profile with `enableThinking: false`, sends
 * `enable_thinking: false`. A switch-aware template then closes the block in
 * the prompt itself, so no close marker ever streams — and a splitter seeded
 * from the template alone routed the whole reply, `write_file` markup and all,
 * into the reasoning pane. Absent means on, matching the engine's default.
 */
export function requestOpensReasoning(
  templateOpen: TemplateReasoningOpen | undefined,
  body: Record<string, unknown>,
): boolean {
  if (templateOpen === undefined) return false;
  if (templateOpen === 'always') return true;
  const kwargs = body.chat_template_kwargs;
  if (!kwargs || typeof kwargs !== 'object' || Array.isArray(kwargs)) return true;
  return (kwargs as Record<string, unknown>).enable_thinking !== false;
}

/** The opener `extractReasoning` pairs with each closer a template-opened turn emits. */
const OPENER_FOR_CLOSER: ReadonlyArray<readonly [closer: string, opener: string]> = [
  ['</think>', '<think>'],
  ['</reasoning>', '<reasoning>'],
  ['[/THINK]', '[THINK]'],
  ['<channel|>', '<|channel>thought\n'],
  ['<|end|>', '<|channel|>analysis<|message|>'],
];

/**
 * Restore the reasoning opener the chat template supplied, before the
 * end-of-turn reasoning pass.
 *
 * When the rendered prompt left generation inside a reasoning block, the
 * model's text starts mid-thought and carries only the closer. The live split
 * knows that, but `extractReasoning` reads a lone `<channel|>` as stray and
 * keeps the thoughts as the reply: Gemma 4 E4B, after a tool response, saved
 * "The user wants to know…I need to answer in one sentence.The launch is on
 * Friday…", and the stall check then asked it to answer again.
 *
 * Unchanged when the turn did not open in reasoning, when the model opened a
 * block itself, or when no closer arrived.
 */
export function reopenTemplateReasoning(text: string, opensInReasoning: boolean): string {
  if (!opensInReasoning || /^\s*(?:<think>|<reasoning>|\[THINK\]|<\|?channel\|?>)/i.test(text)) {
    return text;
  }
  const lower = text.toLowerCase();
  let first: { index: number; opener: string } | null = null;
  for (const [closer, opener] of OPENER_FOR_CLOSER) {
    const index = lower.indexOf(closer.toLowerCase());
    if (index !== -1 && (first === null || index < first.index)) first = { index, opener };
  }
  return first ? `${first.opener}${text}` : text;
}

export interface ReasoningSplitPart {
  channel: 'visible' | 'reasoning';
  text: string;
}

export interface ReasoningSplitChunk {
  visible: string;
  reasoning: string;
  /**
   * The same text in stream order. Emit from this, not from the two strings:
   * one chunk can end a thought and begin the reply (an MTP cycle carried
   * `\n</think>\n\nThe saved`), and sending `visible` before `reasoning` put
   * the thought's last newline after the reply's first words, so the live
   * bubble broke "The saved" from "binary opens cleanly…" (2026-12-17).
   */
  parts: ReasoningSplitPart[];
}

/**
 * Incremental reasoning splitter for a streamed MLX turn.
 *
 * MLX inlines chain-of-thought in the same content deltas as the reply, and the
 * provider only separates them once the turn is complete. Everything reading
 * live deltas — Gezel's own bubble, and every connected app through the
 * OpenAI-compatible facade — therefore sees thinking rendered as the answer.
 * llama.cpp and ds4 avoid this because their engines emit a dedicated
 * `reasoning_content` channel; this class is that channel for MLX, derived on
 * our side.
 *
 * Mirrors {@link LeakyToolCallStripper}'s contract: `push` returns what is safe
 * to emit now, holding back only a trailing fragment that could still be the
 * start of a close marker; `flush` drains whatever is left at end of turn.
 */
export class StreamingReasoningSplit {
  private buffer = '';
  private inReasoning: boolean;
  /** A channel opener names its channel (`thought`) before the reasoning starts. */
  private channelNamePending = false;
  /** The blank lines a model leaves after closing its reasoning are not reply. */
  private afterClose = false;
  private sawVisible = false;
  private readonly enabled: boolean;

  constructor(opts: { opensInReasoning: boolean; enabled?: boolean }) {
    this.enabled = opts.enabled ?? true;
    this.inReasoning = this.enabled && opts.opensInReasoning;
  }

  /** Whether the stream is inside a reasoning block now. */
  get insideReasoning(): boolean {
    return this.inReasoning;
  }

  push(chunk: string): ReasoningSplitChunk {
    if (!this.enabled) {
      return {
        visible: chunk,
        reasoning: '',
        parts: chunk.length > 0 ? [{ channel: 'visible', text: chunk }] : [],
      };
    }
    this.buffer += chunk;
    return this.drain(false);
  }

  /**
   * End of turn. A reasoning block the model never closed stays reasoning —
   * promoting it to visible would publish exactly the chain-of-thought this
   * exists to withhold.
   */
  flush(): ReasoningSplitChunk {
    if (!this.enabled) return { visible: '', reasoning: '', parts: [] };
    return this.drain(true);
  }

  private drain(final: boolean): ReasoningSplitChunk {
    let parts: ReasoningSplitPart[] = [];
    const add = (channel: ReasoningSplitPart['channel'], text: string): void => {
      if (text.length === 0) return;
      const last = parts[parts.length - 1];
      if (last?.channel === channel) last.text += text;
      else parts.push({ channel, text });
    };
    const visibleSoFar = (): string =>
      parts
        .filter((part) => part.channel === 'visible')
        .map((part) => part.text)
        .join('');

    while (this.buffer.length > 0) {
      if (this.inReasoning) {
        if (this.channelNamePending) {
          const name = CHANNEL_NAME.exec(this.buffer)?.[0] ?? '';
          if (!final && name.length === this.buffer.length) break;
          this.buffer = this.buffer.slice(name.length).replace(/^[ \t]*\r?\n/, '');
          this.channelNamePending = false;
          continue;
        }
        const close = this.firstMarker(CLOSE_MARKERS);
        if (!close) break;
        add('reasoning', this.buffer.slice(0, close.index));
        this.buffer = this.buffer.slice(close.index + close.marker.length);
        this.inReasoning = false;
        this.afterClose = true;
        continue;
      }
      if (this.afterClose) {
        if (!this.sawVisible && visibleSoFar().trim() === '') {
          const kept = parts.filter((part) => part.channel === 'reasoning');
          parts = [];
          for (const part of kept) add(part.channel, part.text);
          this.buffer = this.buffer.replace(/^\s+/, '');
          if (this.buffer.length === 0) break;
        }
        this.afterClose = false;
      }
      const open = OPEN_PATTERN.exec(this.buffer);
      // A closer with no opener is a template-opened block the engine did not
      // report; the text before it has already streamed, but the tag need not.
      const stray = this.firstMarker(CLOSE_MARKERS);
      if (stray && (!open || stray.index < open.index)) {
        add('visible', this.buffer.slice(0, stray.index));
        this.buffer = this.buffer.slice(stray.index + stray.marker.length);
        this.afterClose = true;
        continue;
      }
      if (!open) break;
      add('visible', this.buffer.slice(0, open.index));
      this.buffer = this.buffer.slice(open.index + open[0].length);
      this.inReasoning = true;
      this.channelNamePending = /channel/i.test(open[0]);
    }

    if (final) {
      add(this.inReasoning ? 'reasoning' : 'visible', this.buffer);
      this.buffer = '';
      return this.out(parts);
    }
    if (this.channelNamePending) return this.out(parts);

    // Hold back a tail that could still grow into a marker; release the rest.
    const safeLength = this.buffer.length - this.holdBackLength();
    if (safeLength > 0) {
      const released = this.buffer.slice(0, safeLength);
      this.buffer = this.buffer.slice(safeLength);
      add(this.inReasoning ? 'reasoning' : 'visible', released);
    }
    return this.out(parts);
  }

  private out(parts: ReasoningSplitPart[]): ReasoningSplitChunk {
    let visible = '';
    let reasoning = '';
    for (const part of parts) {
      if (part.channel === 'visible') visible += part.text;
      else reasoning += part.text;
    }
    if (visible.trim() !== '') this.sawVisible = true;
    return { visible, reasoning, parts };
  }

  private firstMarker(markers: readonly string[]): { index: number; marker: string } | null {
    const haystack = this.buffer.toLowerCase();
    let best: { index: number; marker: string } | null = null;
    for (const marker of markers) {
      const index = haystack.indexOf(marker.toLowerCase());
      if (index === -1) continue;
      if (!best || index < best.index) best = { index, marker };
    }
    return best;
  }

  /** Length of the trailing fragment that could still be a partial marker. */
  private holdBackLength(): number {
    const candidates = (this.inReasoning ? CLOSE_MARKERS : [...OPEN_MARKERS, ...CLOSE_MARKERS]).map(
      (marker) => marker.toLowerCase(),
    );
    const maxTail = Math.min(MAX_MARKER_LENGTH - 1, this.buffer.length);
    for (let length = maxTail; length > 0; length -= 1) {
      const tail = this.buffer.slice(this.buffer.length - length).toLowerCase();
      if (candidates.some((marker) => marker.startsWith(tail))) return length;
    }
    return 0;
  }
}
