import { describe, expect, it } from 'vitest';
import {
  bookLightRouteFloor,
  bookRunsLight,
  clampReasoningEffort,
  effectiveModelNeed,
  lightRouteFloor,
  lighterHostedSibling,
  pickHostedLightModel,
  resolveModelRouting,
  stepRoutesLight,
} from './model-efficiency.js';

describe('resolveModelRouting', () => {
  it('is Full power unless the setting or the override says efficiency', () => {
    expect(resolveModelRouting({})).toBe('off');
    expect(resolveModelRouting({ modelRouting: 'efficiency' })).toBe('efficiency');
    expect(resolveModelRouting({ modelRouting: 'off' })).toBe('off');
  });

  it('lets GEZEL_MODEL_ROUTING force either way and ignores anything else', () => {
    expect(
      resolveModelRouting({ modelRouting: 'efficiency' }, { GEZEL_MODEL_ROUTING: 'off' }),
    ).toBe('off');
    expect(resolveModelRouting({}, { GEZEL_MODEL_ROUTING: 'efficiency' })).toBe('efficiency');
    expect(resolveModelRouting({ modelRouting: 'efficiency' }, { GEZEL_MODEL_ROUTING: '1' })).toBe(
      'efficiency',
    );
    expect(resolveModelRouting({}, { GEZEL_MODEL_ROUTING: '1' })).toBe('off');
  });
});

describe('what counts as light', () => {
  it('a step mark wins, then the book mark, then full', () => {
    expect(effectiveModelNeed({})).toBe('full');
    expect(effectiveModelNeed({}, { modelNeed: 'light' })).toBe('light');
    expect(effectiveModelNeed({ modelNeed: 'full' }, { modelNeed: 'light' })).toBe('full');
    expect(effectiveModelNeed({ modelNeed: 'light' }, {})).toBe('light');
  });

  it('a book runs light only when every step a model works on is light', () => {
    const light = { modelNeed: 'light' as const, steps: [{}, { assignee: { kind: 'user' } }] };
    expect(bookRunsLight(light)).toBe(true);
    expect(bookRunsLight({ steps: [{ modelNeed: 'light' }, {}] })).toBe(false);
    expect(bookRunsLight({ modelNeed: 'light', steps: [{}, { modelNeed: 'full' }] })).toBe(false);
    // No model steps at all is not a light book.
    expect(bookRunsLight({ modelNeed: 'light', steps: [{ assignee: { kind: 'user' } }] })).toBe(
      false,
    );
  });

  it('a fanout host step runs no model, but its shards must be light too', () => {
    const host = { steps: [{ modelNeed: 'light' as const }, { spawnFanout: true }] };
    expect(bookRunsLight(host, { steps: [{ modelNeed: 'light' }] })).toBe(true);
    expect(bookRunsLight(host, { steps: [{}] })).toBe(false);
  });

  it('a step routes light once: never after a release, never on a Retry', () => {
    const step = { modelNeed: 'light' as const };
    expect(stepRoutesLight({ step })).toBe(true);
    expect(stepRoutesLight({ step, handoffKind: 'retry' })).toBe(false);
    expect(stepRoutesLight({ step: { ...step, modelRoute: { releasedAt: 'T' } } })).toBe(false);
    expect(stepRoutesLight({ step: { modelNeed: 'light', spawnFanout: true } })).toBe(false);
    expect(stepRoutesLight({ step: {}, book: { modelNeed: 'light' } })).toBe(true);
    expect(stepRoutesLight({ step: {} })).toBe(false);
  });
});

describe('lightRouteFloor', () => {
  it('follows the highest floor among the steps, and is null when none has one', () => {
    expect(lightRouteFloor([{ step: {} }])).toBeNull();
    expect(lightRouteFloor([{ step: { capabilityFloor: 'tiny' } }])).toBe('tiny');
    expect(lightRouteFloor([{ step: { suggestedRole: 'reviewer' } }])).toBe('medium');
    expect(
      lightRouteFloor([
        { step: { suggestedRole: 'developer' } },
        { step: { capabilityFloor: 'large' } },
      ]),
    ).toBe('large');
  });

  it('reads the book floor the way dispatch does', () => {
    expect(
      bookLightRouteFloor({ modelNeed: 'light', capabilityFloor: 'medium', steps: [{}] }),
    ).toBe('medium');
  });
});

describe('lighterHostedSibling', () => {
  const claude = [
    'claude-fable-5-2',
    'claude-opus-5-5',
    'claude-sonnet-5',
    'claude-sonnet-5-5',
    'claude-sonnet-5-5-20261001',
    'claude-haiku-5-5',
    'claude-sonnet-4-5-20250929',
  ];

  it('steps Opus, Fable and Mythos down to the newest Sonnet of the same generation', () => {
    expect(
      lighterHostedSibling({ provider: 'anthropic', model: 'claude-opus-5-5', listed: claude }),
    ).toBe('claude-sonnet-5-5');
    expect(
      lighterHostedSibling({ provider: 'anthropic', model: 'claude-fable-5-2', listed: claude }),
    ).toBe('claude-sonnet-5-5');
    expect(
      lighterHostedSibling({ provider: 'anthropic', model: 'claude-mythos-5-2', listed: claude }),
    ).toBe('claude-sonnet-5-5');
  });

  it('steps Sonnet down to Haiku, and Haiku nowhere', () => {
    expect(
      lighterHostedSibling({ provider: 'anthropic', model: 'claude-sonnet-5-5', listed: claude }),
    ).toBe('claude-haiku-5-5');
    expect(
      lighterHostedSibling({ provider: 'anthropic', model: 'claude-haiku-5-5', listed: claude }),
    ).toBeNull();
  });

  it('never crosses a generation and never routes to an id the provider does not list', () => {
    expect(
      lighterHostedSibling({
        provider: 'anthropic',
        model: 'claude-opus-4-1-20250805',
        listed: ['claude-sonnet-5-5'],
      }),
    ).toBeNull();
    expect(
      lighterHostedSibling({ provider: 'anthropic', model: 'claude-opus-5-5', listed: [] }),
    ).toBeNull();
    expect(
      lighterHostedSibling({
        provider: 'anthropic',
        model: 'claude-3-5-sonnet-20241022',
        listed: claude,
      }),
    ).toBeNull();
  });

  it('prefers a dated snapshot only when no undated alias is listed', () => {
    expect(
      lighterHostedSibling({
        provider: 'anthropic',
        model: 'claude-opus-4-1',
        listed: ['claude-sonnet-4-20250514', 'claude-sonnet-4-5-20250929'],
      }),
    ).toBe('claude-sonnet-4-5-20250929');
  });

  it('ladders Claude Code aliases, but never `default`', () => {
    const cli = ['default', 'best', 'haiku', 'sonnet', 'opus', 'fable', 'opusplan'];
    expect(lighterHostedSibling({ provider: 'anthropic-cli', model: 'opus', listed: cli })).toBe(
      'sonnet',
    );
    expect(
      lighterHostedSibling({ provider: 'anthropic-cli', model: 'opusplan', listed: cli }),
    ).toBe('sonnet');
    expect(lighterHostedSibling({ provider: 'anthropic-cli', model: 'sonnet', listed: cli })).toBe(
      'haiku',
    );
    expect(
      lighterHostedSibling({ provider: 'anthropic-cli', model: 'default', listed: cli }),
    ).toBeNull();
    expect(
      lighterHostedSibling({ provider: 'anthropic-cli', model: 'haiku', listed: cli }),
    ).toBeNull();
  });

  it('steps GPT Sol and Astra down to the newest listed Luna of the same generation', () => {
    const codex = [
      'gpt-6.1-sol',
      'gpt-6-astra',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-5.6-luna',
      'gpt-5.5',
    ];
    expect(
      lighterHostedSibling({ provider: 'codex-cli', model: 'gpt-6.1-sol', listed: codex }),
    ).toBe('gpt-6-luna');
    expect(lighterHostedSibling({ provider: 'openai', model: 'gpt-6-astra', listed: codex })).toBe(
      'gpt-6-luna',
    );
    expect(
      lighterHostedSibling({ provider: 'codex-cli', model: 'gpt-5.6-sol', listed: codex }),
    ).toBe('gpt-5.6-luna');
    expect(
      lighterHostedSibling({ provider: 'codex-cli', model: 'gpt-5.6-terra', listed: codex }),
    ).toBeNull();
    expect(
      lighterHostedSibling({ provider: 'codex-cli', model: 'gpt-6-luna', listed: codex }),
    ).toBeNull();
    expect(
      lighterHostedSibling({ provider: 'codex-cli', model: 'gpt-5.5', listed: codex }),
    ).toBeNull();
  });

  it('moves Copilot and every other provider only to a picked model', () => {
    expect(
      lighterHostedSibling({ provider: 'copilot', model: 'claude-opus-5-5', listed: claude }),
    ).toBeNull();
  });
});

describe('pickHostedLightModel', () => {
  const listed = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];

  it("uses the person's pick while the provider still lists it", () => {
    expect(
      pickHostedLightModel({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        listed,
        preferred: 'claude-haiku-5-5',
      })?.model,
    ).toBe('claude-haiku-5-5');
    expect(
      pickHostedLightModel({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        listed,
        preferred: 'claude-retired-1',
      }),
    ).toBeNull();
    expect(
      pickHostedLightModel({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        listed,
        preferred: 'claude-opus-5-5',
      }),
    ).toBeNull();
  });

  it('falls back to one step down', () => {
    expect(
      pickHostedLightModel({ provider: 'anthropic', model: 'claude-opus-5-5', listed }),
    ).toEqual({
      model: 'claude-sonnet-5-5',
      reason: 'one step down from claude-opus-5-5',
    });
  });
});

describe('clampReasoningEffort', () => {
  it('keeps a supported effort and passes through when support is unknown', () => {
    expect(clampReasoningEffort('high', ['low', 'medium', 'high'])).toBe('high');
    expect(clampReasoningEffort('ultra', undefined)).toBe('ultra');
    expect(clampReasoningEffort(undefined, ['low'])).toBeUndefined();
    expect(clampReasoningEffort('turbo', ['low'])).toBe('turbo');
  });

  it('clamps down to the strongest supported effort, else up to the weakest', () => {
    expect(
      clampReasoningEffort('ultra', ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
    ).toBe('max');
    expect(clampReasoningEffort('max', ['low', 'medium', 'high'])).toBe('high');
    expect(clampReasoningEffort('minimal', ['low', 'medium', 'high'])).toBe('low');
  });
});
