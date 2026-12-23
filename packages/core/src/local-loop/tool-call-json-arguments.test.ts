import { describe, expect, it } from 'vitest';
import {
  findProseToolCallSpans,
  parseGemmaNativeToolCall,
  parseGemmaToolCall,
  parseJsonEnvelopeToolCall,
} from './local-tool-call-salvage.js';

const TOOLS = new Set(['write_file']);
const STORE = `/** Users, by \`id\`. */
export class UserStore {
  private readonly users = new Map<string, User>(); /* it's private */
}
`;
const args = { path: 'src/store.ts', content: STORE };
/** How the MLX message translators send `<`, so an argument can't close the call. */
const escaped = JSON.stringify(args).replace(/</g, '\\u003c');

describe('tool-call arguments that are already valid JSON', () => {
  // Every `<` in a file with a doc comment was written as `u003c`: the comment's
  // end became a quote, and the reader that took over dropped `\u` escapes.
  it.each([
    ['escaped', escaped],
    ['plain', JSON.stringify(args)],
  ])('keeps a code comment and its angle brackets (%s)', (_, json) => {
    expect(parseGemmaToolCall(`write_file${json}`, TOOLS)?.arguments).toEqual(args);
    expect(parseGemmaToolCall(`call:write_file${json}`, TOOLS)?.arguments).toEqual(args);
    expect(findProseToolCallSpans(`write_file(${json})`, TOOLS)[0]?.arguments).toEqual(args);
    expect(
      parseJsonEnvelopeToolCall(`Saving it: {"tool":"write_file","args":${json}} Done.`, TOOLS)
        ?.arguments,
    ).toEqual(args);
  });

  it('reads JSON escapes in the native reader', () => {
    const text = 'caf\u00e9 \ud83d\ude00 a\\b "c"\b\f\n\t<p>';
    const json = JSON.stringify({ path: 'a.md', content: text })
      .replace(/</g, '\\u003c')
      .replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
    expect(parseGemmaNativeToolCall(`write_file${json}`, TOOLS)?.arguments.content).toBe(text);
  });

  it('still leaves an unknown tool alone', () => {
    expect(parseGemmaToolCall('delete_everything{"path":"a"}', TOOLS)).toBeNull();
  });
});
