/**
 * Mistral's tool calls, translated into the shape the MLX turn loop already
 * reads.
 *
 * Mistral 5 and Mistral Medium 3.5 write a call as
 * `[TOOL_CALLS]name[ARGS]{json}`. No marker closes it: the call ends where
 * its JSON does, and another `[TOOL_CALLS]` may follow. llama.cpp's server
 * parses this itself; oMLX leaves it to an API layer Gezel does not run, so
 * the sidecar streams it as text.
 *
 * Each call becomes Gemma's `<|tool_call|>name{args}<tool_call|>` for
 * {@link LeakyToolCallStripper}, as Inkling's do (inkling-messages.ts), and
 * everything after that applies unchanged. The arguments are passed on as they
 * arrive, with `<` escaped inside strings so an argument that mentions
 * `<tool_call|>` cannot end the capture early. `[TOOL_CALLS]` that is not
 * followed by a function name and `[ARGS]` is ordinary text: a reply may be
 * about this format.
 */

const OPEN = '[TOOL_CALLS]';
/** A function name, an optional call id (Mistral Small 3.2), then `[ARGS]`. */
const HEADER = /^\s*([A-Za-z_][\w.-]{0,127})\s*(?:\[CALL_ID\]\s*[\w-]{0,64}\s*)?\[ARGS\]/;
/** Longest header above, so a marker followed by prose is let go. */
const MAX_HEADER_LENGTH = 256;

export class MistralMessageStream {
  private buffer = '';
  private mode: 'text' | 'header' | 'args' = 'text';
  /** Whether the open call has any arguments yet. */
  private started = false;
  private depth = 0;
  private inString = false;
  private escaped = false;

  push(chunk: string): string {
    this.buffer += chunk;
    return this.drain(false);
  }

  /**
   * End of turn. A call the turn ended inside is left without its closer, which
   * the stripper records as cut off. A call with no arguments at all is whole:
   * a function that takes none.
   */
  flush(): string {
    const out = this.drain(true);
    if (this.mode === 'args' && !this.started) return `${out}{}<tool_call|>`;
    return out;
  }

  private drain(final: boolean): string {
    let out = '';
    while (this.buffer !== '') {
      if (this.mode === 'text') {
        const at = this.buffer.indexOf(OPEN);
        if (at >= 0) {
          out += this.buffer.slice(0, at);
          this.buffer = this.buffer.slice(at + OPEN.length);
          this.mode = 'header';
          continue;
        }
        const held = final ? 0 : partialOpenLength(this.buffer);
        out += this.buffer.slice(0, this.buffer.length - held);
        this.buffer = this.buffer.slice(this.buffer.length - held);
        break;
      }

      if (this.mode === 'header') {
        const header = HEADER.exec(this.buffer);
        if (header) {
          this.buffer = this.buffer.slice(header[0].length);
          out += `<|tool_call|>${header[1]}`;
          this.mode = 'args';
          this.started = false;
          this.depth = 0;
          this.inString = false;
          this.escaped = false;
          continue;
        }
        if (couldBecomeHeader(this.buffer)) {
          if (final) {
            out += `<|tool_call|>${this.buffer.trim()}`;
            this.buffer = '';
          }
          break;
        }
        out += OPEN;
        this.mode = 'text';
        continue;
      }

      out += this.takeArguments();
    }
    return out;
  }

  /** Consumes the buffer up to the end of the open call's JSON. */
  private takeArguments(): string {
    let out = '';
    for (let i = 0; i < this.buffer.length; i++) {
      const ch = this.buffer[i]!;
      if (this.inString) {
        out += ch === '<' && !this.escaped ? '\\u003c' : ch;
        if (this.escaped) this.escaped = false;
        else if (ch === '\\') this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }
      out += ch;
      if (ch.trim() !== '') this.started = true;
      if (ch === '"') this.inString = true;
      else if (ch === '{' || ch === '[') this.depth++;
      else if ((ch === '}' || ch === ']') && --this.depth <= 0) {
        this.buffer = this.buffer.slice(i + 1);
        this.mode = 'text';
        return `${out}<tool_call|>`;
      }
    }
    this.buffer = '';
    return out;
  }
}

/** How much of the tail could still grow into the opening marker. */
function partialOpenLength(text: string): number {
  for (let length = Math.min(OPEN.length - 1, text.length); length > 0; length--) {
    if (OPEN.startsWith(text.slice(-length))) return length;
  }
  return 0;
}

/** Whether what follows the opening marker may still turn out to be a header. */
function couldBecomeHeader(text: string): boolean {
  return text.length <= MAX_HEADER_LENGTH && /^\s*(?:[A-Za-z_][\w.-]*\s*(?:\[[^{]*)?)?$/.test(text);
}

/** Whether a chat template renders tool calls as `[TOOL_CALLS]name[ARGS]{json}`. */
export function templateTextUsesMistralToolCalls(template: string): boolean {
  return template.includes(OPEN) && template.includes('[ARGS]');
}
