import { describe, expect, it } from 'vitest';
import type { OpenAIFunctionTool } from '../../local-loop/mcp-wrapper-types.js';
import { McpCompactToolSchemas } from './mcp-compact-tool-schemas.js';

// The expectedDeliverable.checks oneOf was the single heaviest structure on
// the tool wire: ~7.1K chars stamped into all 13 delegation tools = ~54% of
// the compacted surface. The slim keeps full variants for the kinds models
// actually author inline (census 2026-08-03: sniff/contains/minBytes/chat =
// 84% of usage) and folds the tail into one variant that still NAMES every
// kind — wire schemas are advisory, so exotic craftbook gates stay emittable.

function delegateTool(): OpenAIFunctionTool {
  const variant = (kind: string, extra: Record<string, unknown> = {}) => ({
    type: 'object',
    properties: {
      kind: { const: kind },
      file: { type: 'string', description: `the file this ${kind} check reads` },
      ...extra,
    },
    required: ['kind', 'file'],
  });
  return {
    type: 'function',
    name: 'delegate_developer',
    description: 'Delegate work to a developer gezel.',
    parameters: {
      type: 'object',
      properties: {
        expectedDeliverable: {
          type: 'object',
          properties: {
            kind: { type: 'string' },
            filePath: { type: 'string' },
            scripts: { type: 'array', items: { type: 'object' } },
            checks: {
              type: 'array',
              items: {
                oneOf: [
                  variant('sniff', { sniff: { type: 'string' } }),
                  variant('contains', { text: { type: 'string' } }),
                  variant('minBytes', { bytes: { type: 'number' } }),
                  variant('chat'),
                  variant('nodeRuns', { script: { type: 'string' } }),
                  variant('jsonPathEquals', { path: { type: 'string' }, value: {} }),
                  variant('testPasses', { command: { type: 'string' } }),
                ],
              },
            },
          },
        },
      },
    },
  };
}

function decorate(tool: OpenAIFunctionTool): OpenAIFunctionTool {
  const factory = McpCompactToolSchemas.mcpWrapper;
  const wrapper = typeof factory === 'function' ? factory(undefined as never) : factory!;
  return wrapper.decorateTools!([tool], { modelTier: 'medium' } as never)[0]!;
}

function checksUnion(tool: OpenAIFunctionTool): Array<Record<string, unknown>> {
  const ed = (tool.parameters.properties as Record<string, unknown>).expectedDeliverable as Record<
    string,
    unknown
  >;
  const checks = (ed.properties as Record<string, unknown>).checks as Record<string, unknown>;
  return (checks.items as Record<string, unknown>).oneOf as Array<Record<string, unknown>>;
}

describe('compact-tool-schemas checks-union slim', () => {
  it('keeps full variants for the head kinds and folds the tail into one', () => {
    const out = decorate(delegateTool());
    const union = checksUnion(out);
    // 4 head kinds + 1 folded tail variant.
    expect(union).toHaveLength(5);
    const kinds = union
      .map((v) => (v.properties as Record<string, unknown>).kind as Record<string, unknown>)
      .map((k) => k.const ?? k.enum);
    expect(kinds.slice(0, 4)).toEqual(['sniff', 'contains', 'minBytes', 'chat']);
    // The folded variant names every tail kind so they stay emittable.
    expect(kinds[4]).toEqual(['nodeRuns', 'jsonPathEquals', 'testPasses']);
  });

  it('drops the never-inline-authored scripts property from the wire', () => {
    const out = decorate(delegateTool());
    const ed = (out.parameters.properties as Record<string, unknown>).expectedDeliverable as Record<
      string,
      unknown
    >;
    expect(Object.keys(ed.properties as Record<string, unknown>)).not.toContain('scripts');
    // The real contract still accepts it — the wire schema is advisory.
  });

  it('shrinks the delegate tool by more than half', () => {
    const raw = delegateTool();
    const out = decorate(structuredClone(raw));
    expect(JSON.stringify(out).length).toBeLessThan(JSON.stringify(raw).length * 0.7);
  });

  it('keeps the `partial` description even though it strips every other one', () => {
    const tool: OpenAIFunctionTool = {
      type: 'function',
      name: 'insert_at_marker',
      description: 'Insert content before or after a unique marker substring in an existing file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the project root.' },
          marker: { type: 'string', description: 'Literal substring appearing exactly once.' },
          partial: { type: 'boolean', description: 'Long authored prose that gets replaced.' },
        },
        required: ['path', 'marker'],
      },
    };
    const props = decorate(tool).parameters.properties as Record<
      string,
      Record<string, unknown> | undefined
    >;
    expect(props.path?.description).toBeUndefined();
    expect(props.marker?.description).toBeUndefined();
    // A behavioral opt-in reduced to a bare boolean invites a guess.
    expect(props.partial?.description).toMatch(/intermediate edit/i);
    expect(props.partial?.type).toBe('boolean');
  });

  it.each(['replace_in_file', 'replace_in_artifact'])(
    "keeps %s's declared find/replace descriptions, and only an edit tool's",
    (name) => {
      const params = (find: string, replace: string) => ({
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the project root.' },
          find: { type: 'string', description: find },
          replace: { type: 'string', description: replace },
        },
        required: ['path', 'find', 'replace'],
      });
      const edit = decorate({
        type: 'function',
        name,
        description: 'Make a surgical edit to an existing file. More prose follows here.',
        parameters: params('Existing text to replace.', 'New text in its place.'),
      }).parameters;
      const props = edit.properties as Record<string, Record<string, unknown> | undefined>;
      // Bare `find: {type: string}` read as optional: three of four edits
      // arrived without it (Inkling 2 Mini, 2026-12-04).
      expect(props.find?.description).toBe('Existing text to replace.');
      expect(props.replace?.description).toBe('New text in its place.');
      expect(props.path?.description).toBeUndefined();
      expect(edit.required).toEqual(['path', 'find', 'replace']);

      const other = decorate({
        type: 'function',
        name: 'some_other_tool',
        description: 'Another tool.',
        parameters: params('A search term.', 'A flag.'),
      }).parameters.properties as Record<string, Record<string, unknown> | undefined>;
      expect(other.find?.description).toBeUndefined();
      expect(other.replace?.description).toBeUndefined();
    },
  );

  it('leaves tools without a `partial` property alone', () => {
    const out = decorate(delegateTool());
    expect(JSON.stringify(out)).not.toContain('intermediate edit');
  });

  it('keeps properties whose NAMES collide with stripped schema keywords', () => {
    const tool: OpenAIFunctionTool = {
      type: 'function',
      name: 'create_task',
      description: 'Create a task.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', title: 'Title', description: 'Short task title.' },
          description: { type: 'string', description: 'What the task is for.' },
          default: { type: 'boolean', default: false },
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: { title: { type: 'string' }, description: { type: 'string' } },
              required: ['title'],
            },
          },
        },
        required: ['title', 'description'],
      },
    };
    const params = decorate(tool).parameters;
    const props = params.properties as Record<string, Record<string, unknown>>;
    expect(Object.keys(props)).toEqual(['title', 'description', 'default', 'steps']);
    expect(props.title).toEqual({ type: 'string' });
    expect(props.description).toEqual({ type: 'string' });
    expect(props.default).toEqual({ type: 'boolean' });
    const stepProps = (props.steps!.items as Record<string, unknown>).properties as Record<
      string,
      unknown
    >;
    expect(Object.keys(stepProps)).toEqual(['title', 'description']);
    // Every required key must remain declared, or the model is told to
    // supply a field it is never shown.
    for (const key of params.required as string[]) expect(props).toHaveProperty(key);
  });

  it('leaves small unions untouched', () => {
    const tool = delegateTool();
    const ed = (tool.parameters.properties as Record<string, unknown>)
      .expectedDeliverable as Record<string, unknown>;
    const checks = (ed.properties as Record<string, unknown>).checks as Record<string, unknown>;
    (checks.items as Record<string, unknown>).oneOf = [
      { type: 'object', properties: { kind: { const: 'sniff' } } },
    ];
    const out = decorate(tool);
    expect(checksUnion(out)).toHaveLength(1);
  });
});
