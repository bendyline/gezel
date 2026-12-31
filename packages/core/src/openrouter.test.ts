import { describe, expect, it } from 'vitest';
import { isFrontierProvider, resolveTaskExecutionMode } from './generalist-mode.js';
import {
  OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE,
  OPENROUTER_WIRE_PROFILE,
  applyWireProfileBodyFilter,
} from './local-loop/wire-profile.js';
import { lighterHostedSibling } from './model-efficiency.js';
import { defaultStyleForProvider } from './model-profile/defaults.js';
import { classifyModelTier } from './model-profile/local-model-tier.js';
import { toolCallIdiomFor } from './model-profile/tool-call-idiom.js';
import { LOCAL_PROVIDER_NAMES, ProviderNameSchema } from './schemas/gezel.js';
import { resolveAutoTaskStrategy } from './task-strategy.js';
import { tuningMapFor } from './tuning-apply.js';

const tierOf = (modelId: string) => classifyModelTier({ providerName: 'openrouter', modelId });

describe('an OpenRouter model is treated as what it is', () => {
  it('counts a model whose id names no size as a large hosted one', () => {
    for (const id of [
      'anthropic/claude-sonnet-5.5',
      'openai/gpt-6.1-sol',
      'google/gemini-3.5-flash',
      'z-ai/glm-5.3:free',
    ]) {
      expect(tierOf(id), id).toBe('cloud');
    }
  });

  it('sizes an open model that names its size', () => {
    expect(tierOf('meta-llama/llama-3.2-3b-instruct:free')).not.toBe('cloud');
    expect(tierOf('meta-llama/llama-3.2-3b-instruct:free')).toBe(
      classifyModelTier({ providerName: 'llama-cpp', modelId: 'llama-3.2-3b-instruct' }),
    );
  });

  it('is frontier only for the large models it serves', () => {
    expect(isFrontierProvider('openrouter', 'cloud')).toBe(true);
    expect(isFrontierProvider('openrouter', 'small')).toBe(false);
    expect(isFrontierProvider('openrouter')).toBe(false);
    expect(resolveTaskExecutionMode('auto', 'openrouter', 'cloud')).toBe('generalist');
    expect(resolveTaskExecutionMode('auto', 'openrouter', 'small')).toBe('stepwise');
  });

  it('is a provider, and not one that runs on this computer', () => {
    expect(ProviderNameSchema.options).toContain('openrouter');
    expect([...LOCAL_PROVIDER_NAMES]).not.toContain('openrouter');
  });

  it('leaves the shape of tool calls and thinking to the server', () => {
    expect(toolCallIdiomFor({ providerName: 'openrouter', family: 'qwen' })).toBeNull();
    expect(defaultStyleForProvider('openrouter').reasoningFormat).toBe('none');
  });
});

describe('stepping down to a lighter model on OpenRouter', () => {
  const listed = [
    'anthropic/claude-opus-5.5',
    'anthropic/claude-sonnet-5.5',
    'anthropic/claude-sonnet-5.5:beta',
    'anthropic/claude-haiku-5.5',
    'z-ai/glm-5.3:free',
  ];
  const step = (model: string) => lighterHostedSibling({ provider: 'openrouter', model, listed });

  it('keeps OpenRouter’s own ids', () => {
    expect(step('anthropic/claude-opus-5.5')).toBe('anthropic/claude-sonnet-5.5');
    expect(step('anthropic/claude-sonnet-5.5')).toBe('anthropic/claude-haiku-5.5');
  });

  it('leaves other makers alone', () => {
    expect(step('z-ai/glm-5.3:free')).toBeNull();
    expect(step('openai/gpt-6.1-sol')).toBeNull();
  });
});

describe('what goes on the wire', () => {
  it('sends OpenRouter’s own fields and never a local engine’s', () => {
    const body = {
      model: 'anthropic/claude-sonnet-5.5',
      messages: [],
      provider: { require_parameters: true },
      reasoning: { effort: 'low' },
      session_id: 'x',
      cache_prompt: true,
      chat_template_kwargs: { enable_thinking: true },
      reasoning_effort: 'low',
    };
    expect(Object.keys(applyWireProfileBodyFilter(body, OPENROUTER_WIRE_PROFILE)).sort()).toEqual([
      'messages',
      'model',
      'provider',
      'reasoning',
      'session_id',
    ]);
    // Another server must not be sent OpenRouter's extras.
    expect(
      Object.keys(applyWireProfileBodyFilter(body, OPENAI_CHAT_COMPLETIONS_WIRE_PROFILE)).sort(),
    ).toEqual(['messages', 'model', 'reasoning_effort']);
  });

  it('has a tuning map of its own', () => {
    expect(tuningMapFor('openrouter')['sampling.topK']).toEqual({ key: 'top_k' });
  });
});

describe('how a task runs on it', () => {
  it('is handed the goal without the recipe, whatever the model’s size', () => {
    for (const tier of ['cloud', 'small']) {
      expect(resolveAutoTaskStrategy({ providerName: 'openrouter', tier }), tier).toMatchObject({
        strategy: 'outcome',
        options: { procedure: 'none' },
        source: 'tier',
      });
    }
  });
});
