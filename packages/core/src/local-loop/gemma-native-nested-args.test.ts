import { describe, expect, it } from 'vitest';
import { parseGemmaNativeToolCall } from './local-tool-call-salvage.js';

const TOOLS = new Set(['write_artifact', 'write_file']);
const q = '<|"|>';
const PATH = `path:${q}item-9/output.json${q}`;
const UNITS = {
  units: [{ id: 'image', writing: { present: 'yes', transcription: '[illegible]' } }],
};

/** The review a call carries, with whatever the model closed its last string with. */
const review = (closer: string) =>
  `jsonContent:{units:[{id:${q}image${q},writing:{present:${q}yes${q},transcription:${q}[illegible]${closer}}}]}`;

const argumentsOf = (body: string) => parseGemmaNativeToolCall(body, TOOLS)?.arguments;

describe('parseGemmaNativeToolCall: a nested string closed with the wrong quote', () => {
  // gemma4-31b closed a transcription with » five times in a row; the string
  // ran to the next value's opener and swallowed `}}]},path:` (2026-12-19).
  it.each(['»', '"', '"""', '``'])('keeps the path after a string closed with %s', (closer) => {
    expect(argumentsOf(`call:write_artifact{${review(closer)},${PATH}}`)).toEqual({
      jsonContent: UNITS,
      path: 'item-9/output.json',
    });
  });

  it('keeps the next field of the same object', () => {
    expect(
      argumentsOf(
        `call:write_artifact{jsonContent:{present:${q}yes»,transcription:${q}A${q}},${PATH}}`,
      ),
    ).toEqual({
      jsonContent: { present: 'yes', transcription: 'A' },
      path: 'item-9/output.json',
    });
  });

  it('does not cut content whose brackets are not the ones open around it', () => {
    // No delimiter closed this content at all, so its JSON must not be cut at
    // the last quote and written as a broken file.
    const args = argumentsOf(`call:write_file{content:${q}{"units":[{"a":"x"}]},${PATH}}`);
    expect(args).not.toHaveProperty('path');
    expect(args?.content).toBe('{"units":[{"a":"x"}]},path:');
  });

  it('keeps a » that belongs to the text', () => {
    expect(
      argumentsOf(`call:write_artifact{jsonContent:{text:${q}«Le Pont»${q}},${PATH}}`),
    ).toEqual({ jsonContent: { text: '«Le Pont»' }, path: 'item-9/output.json' });
  });
});

describe('parseGemmaNativeToolCall: one closing brace too many', () => {
  it('keeps the arguments after it', () => {
    expect(argumentsOf(`call:write_artifact{${review(q)}},${PATH}}`)).toEqual({
      jsonContent: UNITS,
      path: 'item-9/output.json',
    });
  });

  it.each([
    ['prose', ', and then: I saved it'],
    ['an argument cut off before its end', `,path:${q}item-9/out`],
    ['an argument already given', ',jsonContent:{units:[]}}'],
    ['arguments followed by more text', `,${PATH}} Done.`],
  ])('ignores %s', (_, tail) => {
    expect(argumentsOf(`call:write_artifact{${review(q)}}${tail}`)).toEqual({ jsonContent: UNITS });
  });

  it('adds nothing to arguments that did not close cleanly', () => {
    expect(
      argumentsOf(`call:write_artifact{jsonContent:{units:[{id:${q}a${q}}}},${PATH}}`),
    ).toEqual({
      jsonContent: { units: [{ id: 'a' }] },
    });
  });
});
