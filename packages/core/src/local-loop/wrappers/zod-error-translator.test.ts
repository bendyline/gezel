import { describe, expect, it } from 'vitest';
import type { McpToolWrapperContext } from '../mcp-wrapper-types.js';
import { ZodErrorTranslator } from './zod-error-translator.js';

const ctx: McpToolWrapperContext = {
  spec: { command: 'node', args: ['gezel-mcp'], env: {} },
  cwd: '/tmp',
  modelTier: 'tiny',
  isMeester: false,
  hasTool: () => true,
  callTool: async () => ({ text: '', images: [] }),
};

describe('ZodErrorTranslator', () => {
  it('matches every server (universal wrapper)', () => {
    expect(ZodErrorTranslator.matches({ command: 'x', args: [], env: {} })).toBe(true);
  });

  it('translates the verbatim create_project missing-field blob from the wild', async () => {
    const raw = `MCP error -32602: Input validation error: Invalid arguments for tool create_project: [
  {
    "code": "invalid_type",
    "expected": "string",
    "received": "undefined",
    "path": [
      "about"
    ],
    "message": "Required"
  },
  {
    "code": "invalid_type",
    "expected": "string",
    "received": "undefined",
    "path": [
      "missionObjectives"
    ],
    "message": "Required"
  }
]`;
    const out = await ZodErrorTranslator.postProcessError!(
      'create_project',
      { name: 'Spacewar' },
      raw,
      ctx,
    );
    expect(out).toContain('`create_project` rejected');
    expect(out).toContain('Missing required fields');
    expect(out).toContain('`about`');
    expect(out).toContain('`missionObjectives`');
    expect(out).toContain('Retry');
    // Original Zod blob should NOT survive in the translation.
    expect(out).not.toContain('"code": "invalid_type"');
  });

  describe('says what a missing field holds', () => {
    // Inkling 2 Mini, 2026-12-04: `replace_in_file` with `path` and
    // `replace` only. The wire it was shown (compact schemas) carried no
    // description of `find`, and a bare "Missing required fields: `find`"
    // got the same call back.
    const raw =
      'Invalid arguments for tool replace_in_file: Invalid input: expected string, received undefined at find';
    const shown = {
      type: 'object',
      properties: {
        path: { type: 'string' },
        find: { type: 'string' },
        replace: { type: 'string' },
      },
      required: ['path', 'find', 'replace'],
    };
    const declared = {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace path.' },
        find: {
          type: 'string',
          description: 'Existing text to replace, copied exactly from the file',
        },
        replace: { type: 'string', description: 'New content for the matched region.' },
      },
      required: ['path', 'find', 'replace'],
    };
    const args = { path: 'index.html', replace: 'let saved = 0;' };

    it('reads the declared schema when the shown one was trimmed', async () => {
      const out = await ZodErrorTranslator.postProcessError!(
        'replace_in_file',
        args,
        raw,
        ctx,
        shown,
        declared,
      );
      expect(out).toContain(
        'Missing required fields: `find`. `find`: Existing text to replace, copied exactly from the file.',
      );
      expect(out).not.toContain('Workspace path');
      expect(out).not.toContain('matched region');
    });

    it('prefers what the model was shown, and stays as before with no description', async () => {
      const shownWithText = {
        ...shown,
        properties: { ...shown.properties, find: { type: 'string', description: 'Shown text.' } },
      };
      const preferred = await ZodErrorTranslator.postProcessError!(
        'replace_in_file',
        args,
        raw,
        ctx,
        shownWithText,
        declared,
      );
      expect(preferred).toContain('`find`: Shown text.');
      expect(preferred).not.toContain('copied exactly');

      const bare = await ZodErrorTranslator.postProcessError!(
        'replace_in_file',
        args,
        raw,
        ctx,
        shown,
      );
      expect(bare).toContain('Missing required fields: `find`. Retry `replace_in_file`');
    });
  });

  it('flags too_short separately from missing', async () => {
    const raw = `Invalid arguments for tool create_project: [
  {"code":"too_small","minimum":60,"path":["about"],"message":"String must contain at least 60 character(s)"}
]`;
    const out = await ZodErrorTranslator.postProcessError!(
      'create_project',
      { name: 'X', about: 'too short' },
      raw,
      ctx,
    );
    expect(out).toContain('Too short');
    expect(out).toContain('`about`');
    expect(out).not.toContain('Missing required');
  });

  it('flags wrong-type with expected vs received', async () => {
    const raw = `Invalid arguments for tool create_task: [
  {"code":"invalid_type","expected":"string","received":"number","path":["title"],"message":"Expected string, received number"}
]`;
    const out = await ZodErrorTranslator.postProcessError!('create_task', { title: 42 }, raw, ctx);
    expect(out).toContain('Wrong type');
    expect(out).toContain('`title`');
    expect(out).toContain('got number');
    expect(out).toContain('expected string');
  });

  it('recognizes Zod 4 missing fields when received is only present in the message', async () => {
    const raw = `Invalid arguments for tool create_task: [
  {"expected":"string","code":"invalid_type","path":["title"],"message":"Invalid input: expected string, received undefined"},
  {"expected":"string","code":"invalid_type","path":["description"],"message":"Invalid input: expected string, received undefined"}
]`;
    const out = await ZodErrorTranslator.postProcessError!('create_task', {}, raw, ctx);
    expect(out).toContain('Missing required fields');
    expect(out).toContain('`title`');
    expect(out).toContain('`description`');
    expect(out).not.toContain('got unknown');
  });

  it('preserves missing-field guidance with the SDK 1.31 formatted errors', async () => {
    const raw =
      'MCP error -32602: Input validation error: Invalid arguments for tool write_artifact: Invalid input: expected string, received undefined at path';
    const args = { jsonContent: { passages: [{ path: 'report.json' }] } };
    const before = JSON.stringify(args);
    const out = await ZodErrorTranslator.postProcessError!('write_artifact', args, raw, ctx);
    expect(out).toContain('Missing required fields: `path`');
    expect(out).toContain('`path` belongs at the top level');
    expect(out).toContain('`jsonContent.passages[0].path`');
    expect(JSON.stringify(args)).toBe(before);
  });

  it('translates all SDK formatted type issues including array positions', async () => {
    const raw =
      'Invalid arguments for tool create_task: Invalid input: expected string, received undefined at title\nInvalid input: expected number, received string at steps[0].count';
    const out = await ZodErrorTranslator.postProcessError!('create_task', {}, raw, ctx);
    expect(out).toContain('Missing required fields: `title`');
    expect(out).toContain('`steps.0.count` (got string, expected number)');
  });

  it('preserves mixed or unrecognized SDK messages without dropping issues', async () => {
    const raw =
      'Invalid arguments for tool create_task: Invalid input: expected string, received undefined at title\nCustom validator rejected this task';
    expect(await ZodErrorTranslator.postProcessError!('create_task', {}, raw, ctx)).toBe(raw);
  });

  it('redirects impossible draft status changes toward plan gate authoring', async () => {
    const raw = `Invalid arguments for tool set_task_status: [
  {"received":"draft","code":"invalid_enum_value","options":["paused","active","complete","canceled"],"path":["status"],"message":"Invalid enum value. Expected 'paused' | 'active' | 'complete' | 'canceled', received 'draft'"}
]`;
    const out = await ZodErrorTranslator.postProcessError!(
      'set_task_status',
      { ref: 'plan-eval/1', status: 'draft' },
      raw,
      ctx,
    );

    expect(out).toContain('cannot set a task to `draft`');
    expect(out).toContain('Do not retry `set_task_status`');
    expect(out).toContain('set_step_deliverable');
    expect(out).toContain('activate_task');
    expect(out).not.toContain('call `set_task_status` again');
  });

  it('passes through unrelated errors unchanged', async () => {
    const raw = 'Connection refused to upstream API';
    const out = await ZodErrorTranslator.postProcessError!('create_project', {}, raw, ctx);
    expect(out).toBe(raw);
  });

  it('passes through non-JSON validator-shaped errors unchanged', async () => {
    const raw = 'Invalid arguments for tool create_project: not actually JSON';
    const out = await ZodErrorTranslator.postProcessError!('create_project', {}, raw, ctx);
    expect(out).toBe(raw);
  });

  // The verbatim failure from the wild: DocBlocks `convert_document` on
  // qwen3.6-27b via MLX. The model's JSON was correct; the Hermes markup
  // it had to emit flattened `source`/`targets` into strings. The generic
  // "retry with corrected args" tail turned that into 19 consecutive
  // identical attempts before the gezel gave up and shipped a stale file.
  const FLATTENED_RAW = `MCP error -32602: Input validation error: Invalid arguments for tool convert_document: [
  {"code":"invalid_type","expected":"object","received":"string","path":["source"],"message":"Expected object, received string"},
  {"code":"invalid_type","expected":"array","received":"string","path":["targets"],"message":"Expected array, received string"}
]`;

  it('tells the model the transport flattened its args, not that it got them wrong', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'convert_document',
      {
        source: '{"kind":"file","rootId":"root-cec43","path":"deck.md"}',
        targets: '[{"format":"pptx","fidelity":"editable-native"}]',
      },
      FLATTENED_RAW,
      ctx,
    );
    expect(out).toContain('`source`');
    expect(out).toContain('`targets`');
    expect(out).toContain('JSON text instead of a real object/array');
    expect(out).toContain('cannot carry nested structure');
    expect(out).toContain('structured tool call');
    // The loop generator must be gone: never invite the identical retry.
    expect(out).not.toContain('again with corrected args');
  });

  it('still gives ordinary wrong-type guidance when the value is not flattened JSON', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'convert_document',
      { source: 'deck.md', targets: 'pptx' },
      FLATTENED_RAW,
      ctx,
    );
    expect(out).toContain('Wrong type');
    expect(out).toContain('Retry `convert_document` with the corrections named above');
    expect(out).not.toContain('cannot carry nested structure');
  });

  it('handles nested paths', async () => {
    const raw = `Invalid arguments for tool create_task: [
  {"code":"invalid_type","expected":"string","received":"undefined","path":["assignee","gezelId"],"message":"Required"}
]`;
    const out = await ZodErrorTranslator.postProcessError!('create_task', {}, raw, ctx);
    expect(out).toContain('`assignee.gezelId`');
  });

  describe('misnested top-level arguments', () => {
    const missing = (path: string[] = ['path']) =>
      `Invalid arguments for tool write_artifact: ${JSON.stringify([
        {
          code: 'invalid_type',
          expected: 'string',
          path,
          message: 'Invalid input: expected string, received undefined',
        },
      ])}`;
    const translate = (args: Record<string, unknown>, path?: string[]) =>
      ZodErrorTranslator.postProcessError!('write_artifact', args, missing(path), ctx);

    it('locates an envelope path inside a report array without repairing or disclosing values', async () => {
      const args = {
        jsonContent: {
          passages: [
            ...Array.from({ length: 27 }, (_, i) => ({
              id: `p${i + 1}`,
              verdict: 'supported',
              citations: ['s1/p1'],
            })),
            { path: 'private-result-name.json' },
          ],
        },
      };
      const before = structuredClone(args);
      const out = await translate(args);
      expect(out).toContain('Missing required fields: `path`');
      expect(out).toContain('`path` belongs at the top level');
      expect(out).toContain('`jsonContent.passages[27].path`');
      expect(out).toContain('check the nested data structure');
      expect(out).not.toContain('private-result-name');
      expect(args).toEqual(before);
      expect(args).not.toHaveProperty('path');
    });

    it('identifies multiple occurrences without choosing one as the intended argument', async () => {
      const out = await translate({ input: { path: 'private-a' }, output: { path: 'private-b' } });
      expect(out).toContain('`input.path`, `output.path`');
      expect(out).not.toContain('private-');
      expect(out).not.toContain('move');
    });

    it('does not interpret JSON strings, undefined fields or nested missing requirements', async () => {
      expect(
        await translate({ content: '{"path":"a.json"}', unused: { path: undefined } }),
      ).not.toContain('belongs at the top level');
      expect(
        await translate({ source: { extra: { path: 'a.json' } } }, ['source', 'path']),
      ).not.toContain('belongs at the top level');
    });

    it('ignores inherited fields and getters and terminates on cycles', async () => {
      const args: Record<string, unknown> = { nested: Object.create({ path: 'inherited' }) };
      Object.defineProperty(args, 'getter', {
        enumerable: true,
        get() {
          throw new Error('do not inspect getters');
        },
      });
      args.cycle = args;
      args.output = { path: 'hidden' };
      const out = await translate(args);
      expect(out).toContain('`output.path`');
      expect(out).not.toContain('nested.path');
    });

    it('bounds field locations, traversal depth and wide arrays', async () => {
      const many = await translate({ rows: Array.from({ length: 10 }, () => ({ path: 'x' })) });
      expect(many).toContain('rows[2].path');
      expect(many).not.toContain('rows[3].path');
      let deep: Record<string, unknown> = { path: 'deep' };
      for (let i = 0; i < 10; i++) deep = { next: deep };
      expect(await translate(deep)).not.toContain('belongs at the top level');
      expect(await translate({ rows: Array(3_000).fill(0), late: { path: 'late' } })).not.toContain(
        'belongs at the top level',
      );
    });
  });
});

/**
 * The verbatim DocBlocks `preview_document` input schema, trimmed to the
 * `source` union. Real shape, not a hand-drawn approximation: the branch
 * order, the `const` discriminators, the `additionalProperties: false`,
 * and the artifact-uri `pattern` are all what the server publishes.
 */
const PREVIEW_DOCUMENT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    source: {
      anyOf: [
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'markdown' },
            markdown: { type: 'string', maxLength: 20971520 },
            name: { anyOf: [{ type: 'string' }, { type: 'null' }], default: null },
          },
          required: ['kind', 'markdown'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'file' },
            rootId: { type: 'string', minLength: 1, maxLength: 256 },
            path: { type: 'string', minLength: 1, maxLength: 4096 },
            format: { anyOf: [{ type: 'string' }, { type: 'null' }], default: null },
          },
          required: ['kind', 'rootId', 'path'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'artifact' },
            uri: {
              type: 'string',
              maxLength: 278,
              pattern: '^docblocks://artifacts/[A-Za-z0-9][A-Za-z0-9._:-]*$',
            },
          },
          required: ['kind', 'uri'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            kind: { type: 'string', const: 'bundle' },
            markdown: { type: 'string' },
            assets: { type: 'array', items: { type: 'object' } },
          },
          required: ['kind', 'markdown', 'assets'],
          additionalProperties: false,
        },
      ],
    },
    maxItems: { type: 'integer', minimum: 1, maximum: 20 },
  },
  required: ['source'],
  additionalProperties: false,
};

const ARTIFACT_URI = 'docblocks://artifacts/2995b61b-e2e4-4ff8-8463-905d03cad5e3';

/**
 * Task default/8, gemma4-e4b-q4 on llama-cpp. The publish step said
 * "call `preview_document` on the PPTX artifact URI", so the model passed
 * the URI; the reply named a type and no fields; it guessed an object,
 * then regressed to the string and gave up. Every message below is the
 * one that would have unblocked the attempt that produced it.
 */
describe('ZodErrorTranslator schema-derived shape hints', () => {
  const WRONG_TYPE_RAW = `MCP error -32602: Input validation error: Invalid arguments for tool preview_document: [
  {"code":"invalid_type","expected":"object","received":"string","path":["source"],"message":"Expected object, received string"}
]`;

  it('names every accepted object shape when a scalar lands in an object slot', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'preview_document',
      { source: ARTIFACT_URI },
      WRONG_TYPE_RAW,
      ctx,
      PREVIEW_DOCUMENT_SCHEMA,
    );
    expect(out).toContain('Wrong type');
    expect(out).toContain('"kind": "markdown"');
    expect(out).toContain('"kind": "file", "rootId": …, "path": …');
    expect(out).toContain('"kind": "artifact", "uri": …');
    // Optional fields stay out of the hint — `format` and `name` are not
    // needed to get the next call accepted.
    expect(out).not.toContain('"format"');
    expect(out).not.toContain('"name"');
  });

  it('routes the scalar into the one branch whose pattern accepts it', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'preview_document',
      { source: ARTIFACT_URI },
      WRONG_TYPE_RAW,
      ctx,
      PREVIEW_DOCUMENT_SCHEMA,
    );
    expect(out).toContain('belongs in `uri`');
    expect(out).toContain(`{ "kind": "artifact", "uri": "${ARTIFACT_URI}" }`);
  });

  it('does not invent a branch when the scalar matches no pattern', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'preview_document',
      { source: 'deck.md' },
      WRONG_TYPE_RAW,
      ctx,
      PREVIEW_DOCUMENT_SCHEMA,
    );
    expect(out).toContain('must be an object in one of these shapes');
    expect(out).not.toContain('belongs in');
  });

  it('keeps the plain wrong-type message when no schema is available', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'preview_document',
      { source: ARTIFACT_URI },
      WRONG_TYPE_RAW,
      ctx,
    );
    expect(out).toContain('Wrong type');
    expect(out).not.toContain('object in one of these shapes');
  });

  const DISCRIMINATOR_RAW = `MCP error -32602: Input validation error: Invalid arguments for tool preview_document: [
  {"code":"invalid_union_discriminator","options":["markdown","file","artifact","bundle"],"path":["source","kind"],"message":"Invalid discriminator value. Expected 'markdown' | 'file' | 'artifact' | 'bundle'"}
]`;

  it('names the closest branch and the exact edits for a discriminator miss', async () => {
    // Attempt 2 from the wild: `uri` right, `kind` missing, `format`
    // fatal under additionalProperties:false.
    const out = await ZodErrorTranslator.postProcessError!(
      'preview_document',
      { source: { format: 'pptx', uri: ARTIFACT_URI } },
      DISCRIMINATOR_RAW,
      ctx,
      PREVIEW_DOCUMENT_SCHEMA,
    );
    expect(out).toContain('Invalid discriminator value');
    expect(out).toContain('Closest shape for what you sent is `{ "kind": "artifact", "uri": … }`');
    expect(out).toContain('set `kind: "artifact"`');
    expect(out).toContain('remove `format` (not allowed in this shape)');
  });

  it('stays silent when the args resemble no branch at all', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'preview_document',
      { source: { wholly: 'unrelated' } },
      DISCRIMINATOR_RAW,
      ctx,
      PREVIEW_DOCUMENT_SCHEMA,
    );
    expect(out).toContain('Invalid discriminator value');
    expect(out).not.toContain('Closest shape');
  });

  it('leaves the flattened-transport verdict alone rather than adding shape noise', async () => {
    const out = await ZodErrorTranslator.postProcessError!(
      'preview_document',
      { source: `{"kind":"artifact","uri":"${ARTIFACT_URI}"}` },
      WRONG_TYPE_RAW,
      ctx,
      PREVIEW_DOCUMENT_SCHEMA,
    );
    expect(out).toContain('cannot carry nested structure');
    expect(out).not.toContain('must be an object in one of these shapes');
  });
});
