import {
  type ChatCompletionTool,
  callableRequestToolNames,
} from '@bendyline/gezel-inference/internal/providers/mlx/tool-call-protocol';
import { describe, expect, it } from 'vitest';
import type { McpBridgePool } from '../mcp-bridge-pool.js';

function tool(name: string): ChatCompletionTool {
  return { type: 'function', function: { name, description: '', parameters: {} } };
}

function bridges(restricted: readonly string[] | null): McpBridgePool {
  return {
    hasCallableRestriction: () => restricted !== null,
    isRestrictedFromCalling: (name: string) => restricted?.includes(name) ?? false,
  } as unknown as McpBridgePool;
}

describe('callable tool names', () => {
  const tools = [tool('start_project'), tool('write_artifact'), tool('external_lookup')];

  it('lists the callable names for a refusal message', () => {
    expect(callableRequestToolNames(tools, bridges(['write_artifact']))).toEqual([
      'start_project',
      'external_lookup',
    ]);
  });
});
