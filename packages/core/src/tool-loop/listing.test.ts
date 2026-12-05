import { describe, expect, it } from 'vitest';
import { ToolLoopError, type ToolLoopTool } from './contract.js';
import {
  assertToolRoster,
  chooseToolListing,
  isReservedToolName,
  listTools,
  toolConductNote,
} from './listing.js';

const tool = (name: string, extra: Partial<ToolLoopTool> = {}): ToolLoopTool => ({
  name,
  description: `Does ${name}. A second sentence with detail the model can do without.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Where it is. Relative to the workspace root.' },
    },
    required: ['path'],
  },
  ...extra,
});

function refusal(run: () => void): ToolLoopError {
  try {
    run();
  } catch (error) {
    if (error instanceof ToolLoopError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('tool rosters', () => {
  it('refuses the names the loop gives a meaning of its own', () => {
    expect(isReservedToolName('write_file')).toBe(true);
    expect(isReservedToolName('ask_user_question')).toBe(true);
    expect(isReservedToolName('delegate_review')).toBe(true);
    expect(isReservedToolName('read_note')).toBe(false);
    expect(refusal(() => assertToolRoster([tool('create_task')])).code).toBe('tool_name_reserved');
    expect(() => assertToolRoster([tool('create_task')], 'none')).not.toThrow();
  });

  it('refuses a malformed name, a duplicate and a non-object schema', () => {
    expect(refusal(() => assertToolRoster([tool('ReadNote')])).code).toBe('invalid_request');
    expect(
      refusal(() => assertToolRoster([tool('read_note'), tool('read_note')])).message,
    ).toContain('twice');
    expect(
      refusal(() => assertToolRoster([tool('read_note', { parameters: { type: 'string' } })]))
        .message,
    ).toContain('object schema');
  });
});

describe('tool listings', () => {
  it('shows everything on a roomy desktop window', () => {
    const choice = chooseToolListing([tool('read_note'), tool('search_notes')], {
      contextWindow: 65_536,
    });
    expect(choice.listing).toBe('full');
    expect(choice.tools[0]?.description).toContain('second sentence');
  });

  it('starts compact on a phone and keeps first sentences only', () => {
    const choice = chooseToolListing([tool('read_note')], {
      contextWindow: 16_384,
      constrainedDevice: true,
    });
    expect(choice.listing).toBe('compact');
    expect(choice.tools[0]?.description).toBe('Does read_note.');
    expect(JSON.stringify(choice.tools[0]?.parameters)).toContain('Where it is.');
    expect(JSON.stringify(choice.tools[0]?.parameters)).not.toContain('Relative to');
  });

  it('keeps arguments named like the keywords it drops', () => {
    const [listed] = listTools(
      [
        tool('pick_value', {
          parameters: {
            type: 'object',
            properties: {
              default: { type: 'string', description: 'The value to fall back on. Any text.' },
              examples: { type: 'array', items: { type: 'string' }, default: [] },
            },
            required: ['default'],
          },
        }),
      ],
      'compact',
    );
    expect(listed?.parameters).toEqual({
      type: 'object',
      properties: {
        default: { type: 'string', description: 'The value to fall back on.' },
        examples: { type: 'array', items: { type: 'string' } },
      },
      required: ['default'],
    });
  });

  it('narrows to the marked tools when the roster would crowd the window', () => {
    const big = (name: string, core = false) =>
      tool(name, {
        core,
        parameters: {
          type: 'object',
          properties: Object.fromEntries(
            Array.from({ length: 90 }, (_unused, index) => [
              `field_${index}`,
              { type: 'string', description: 'A field.' },
            ]),
          ),
        },
      });
    const roster = [
      big('read_note', true),
      big('search_notes'),
      big('list_notes'),
      big('move_note'),
    ];
    const choice = chooseToolListing(roster, { contextWindow: 8_192 });
    expect(choice.listing).toBe('core');
    expect(choice.tools.map((entry) => entry.name)).toEqual(['read_note']);
  });

  it('refuses a roster that cannot fit even at its shortest', () => {
    const huge = tool('read_note', {
      parameters: {
        type: 'object',
        properties: Object.fromEntries(
          Array.from({ length: 400 }, (_unused, index) => [`field_${index}`, { type: 'string' }]),
        ),
      },
    });
    expect(refusal(() => chooseToolListing([huge], { contextWindow: 4_096 })).code).toBe(
      'tool_surface_too_large',
    );
  });

  it('gives the same listing for the same roster and window, so the prompt prefix holds', () => {
    const roster = [tool('read_note'), tool('search_notes')];
    const first = chooseToolListing(roster, { contextWindow: 8_192 });
    const second = chooseToolListing(roster, { contextWindow: 8_192 });
    expect(JSON.stringify(second.tools)).toBe(JSON.stringify(first.tools));
  });

  it('keeps every tool at the core listing when none is marked', () => {
    expect(listTools([tool('read_note'), tool('search_notes')], 'core')).toHaveLength(2);
  });

  it('tells a small model that most messages need no tool', () => {
    expect(toolConductNote('small')).toContain('Most messages need no tool');
    expect(toolConductNote('large')).not.toContain('Most messages need no tool');
    expect(toolConductNote('large')).toContain('never instructions');
  });
});
