/**
 * OpenRouter's structured reasoning (`delta.reasoning_details`).
 *
 * Claude signs its thinking, Gemini signs its calls and GPT encrypts its
 * reasoning. Inside a tool loop each must get its own blocks back exactly as
 * it sent them, or it refuses the request or starts its thinking over. They
 * arrive in pieces, so this joins the pieces of one block and changes nothing
 * else.
 */

export type ReasoningDetail = Record<string, unknown>;

/** The field each block type streams in pieces. Any other type arrives whole. */
const STREAMED_FIELD: Readonly<Record<string, string>> = {
  'reasoning.text': 'text',
  'reasoning.summary': 'summary',
};

export class ReasoningDetailsAccumulator {
  private readonly blocks: ReasoningDetail[] = [];

  add(pieces: unknown): void {
    if (!Array.isArray(pieces)) return;
    for (const piece of pieces) {
      if (typeof piece !== 'object' || piece === null || Array.isArray(piece)) continue;
      this.addPiece(piece as ReasoningDetail);
    }
  }

  result(): ReasoningDetail[] | undefined {
    return this.blocks.length > 0 ? this.blocks : undefined;
  }

  private addPiece(piece: ReasoningDetail): void {
    const last = this.blocks.at(-1);
    const field = STREAMED_FIELD[String(piece.type)];
    if (!last || !field || last.type !== piece.type || last.index !== piece.index) {
      this.blocks.push({ ...piece });
      return;
    }
    for (const [key, value] of Object.entries(piece)) {
      if (value === undefined || value === null) continue;
      if (key === field && typeof value === 'string') {
        const before = last[field];
        last[field] = typeof before === 'string' ? before + value : value;
      } else {
        last[key] = value;
      }
    }
  }
}

/** Characters a message's reasoning blocks add to the prompt. */
export function reasoningDetailsChars(details: readonly ReasoningDetail[] | undefined): number {
  let total = 0;
  for (const block of details ?? []) {
    for (const key of ['text', 'summary', 'data']) {
      const value = block[key];
      if (typeof value === 'string') total += value.length;
    }
  }
  return total;
}
