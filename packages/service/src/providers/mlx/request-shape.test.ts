import type { ResolvedModelProfile } from '@bendyline/gezel-inference/internal/model-profile/types';
import {
  applyMlxRequestShape,
  mlxToolGrammarActive,
} from '@bendyline/gezel-inference/internal/providers/mlx/request-shape';
import { describe, expect, it } from 'vitest';

const qwen = (ids: string[], template?: string): ResolvedModelProfile =>
  ({
    catalogId: 'qwen-test',
    tier: 'large',
    style: { family: 'qwen', reasoningFormat: 'think', toolCallFormat: 'function-call' },
    behaviors: ids.map((id) => ({
      id,
      config: id === 'tools.mlx-template-fix' ? { template } : undefined,
      behavior: {} as never,
    })),
  }) as ResolvedModelProfile;

describe('applyMlxRequestShape', () => {
  it('sends no tool grammar: oMLX enforces none', () => {
    const body: Record<string, unknown> = { tools: [] };
    applyMlxRequestShape(body, { profile: qwen(['tools.mlx-grammar']) });
    expect(body).not.toHaveProperty('tool_grammar');
  });

  it('applies the curated template override when the profile carries one', () => {
    const body: Record<string, unknown> = {};
    applyMlxRequestShape(body, { profile: qwen(['tools.mlx-template-fix'], '{{ curated }}') });
    expect(body.chat_template_override).toBe('{{ curated }}');
  });

  it('leaves the body untouched with no tuning and no opted-in behaviors', () => {
    const body: Record<string, unknown> = { model: 'm' };
    applyMlxRequestShape(body, { profile: qwen([]) });
    expect(body).toEqual({ model: 'm' });
  });
});

describe('mlxToolGrammarActive', () => {
  it('is false, so routing clamps narrow the roster the model sees', () => {
    expect(mlxToolGrammarActive(qwen(['tools.mlx-grammar']))).toBe(false);
    expect(mlxToolGrammarActive(undefined)).toBe(false);
  });
});
