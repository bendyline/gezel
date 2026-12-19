/**
 * The reply `gezel run` prints, streamed without the tool-call markup a local
 * model can write into its visible text. The service salvages that markup into
 * real calls and commits a clean message, but the live deltas arrive first, and
 * stdout is the command's result channel: a 0.8B Qwen answering "name the
 * capital" printed a fifteen-line `<tool_call>` block before "Amsterdam".
 *
 * The scrub itself is core's, which app turns use too.
 */

import { ReplyPrinter } from '@bendyline/gezel/tool-loop';

export { ReplyPrinter, visibleReply } from '@bendyline/gezel/tool-loop';

/**
 * Everything `gezel run` prints: one {@link ReplyPrinter} per committed
 * assistant message, with a blank line between them. A continuation the
 * runtime asks for streams as a second message, and one shared printer ran it
 * straight into the first reply: "…owns the press release.The launch is…".
 */
export class RunOutput {
  private current: ReplyPrinter;
  private printedAny = false;

  constructor(private readonly write: (text: string) => void) {
    this.current = this.nextReply();
  }

  push(chunk: string): void {
    this.current.push(chunk);
  }

  toolCalled(): void {
    this.current.toolCalled();
  }

  /** One assistant message was saved; later deltas belong to the next one. */
  complete(committed?: string): void {
    this.current.finish(committed);
    this.current = this.nextReply();
  }

  /** The stream ended. Returns whether anything was printed. */
  finish(): boolean {
    this.current.finish();
    return this.printedAny;
  }

  private nextReply(): ReplyPrinter {
    let started = false;
    return new ReplyPrinter((text) => {
      if (!started && this.printedAny) this.write('\n\n');
      started = true;
      this.printedAny = true;
      this.write(text);
    });
  }
}
