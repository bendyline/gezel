import { describe, expect, it } from 'vitest';
import {
  CONSTRAINED_TURN_REASONING_DEPTH,
  REASONING_DEPTH_TEMPLATE_KWARGS,
  alignReasoningDepthWithThinkingSwitch,
  constrainedTurnReasoningDepth,
  declaredReasoningDepthKwarg,
  downgradeReasoningDepthKwargs,
  matchReasoningEffortLevel,
  reasoningEffortRank,
} from './reasoning-depth.js';

describe('downgradeReasoningDepthKwargs', () => {
  it('downgrades a declared reasoning_effort and reports it', () => {
    // The qwen3.8 case: the HF template resolves
    // `reasoning_effort|default('xhigh')` INSIDE its thinking branch, so
    // flipping enable_thinking alone leaves depth at the most expensive
    // setting the model has.
    const body: Record<string, unknown> = {
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'xhigh' },
    };
    expect(downgradeReasoningDepthKwargs(body)).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({
      enable_thinking: false,
      reasoning_effort: CONSTRAINED_TURN_REASONING_DEPTH,
    });
  });

  it('downgrades reasoning_strength for templates that read only that dial', () => {
    // Muse Glimmer has no enable_thinking at all, so the depth dial is the
    // ONLY lever that reaches its template.
    const body: Record<string, unknown> = {
      chat_template_kwargs: { reasoning_strength: 'high' },
    };
    expect(downgradeReasoningDepthKwargs(body)).toEqual(['reasoning_strength']);
    expect(body.chat_template_kwargs).toEqual({ reasoning_strength: 'low' });
  });

  it('never invents a dial the model did not declare', () => {
    // Qwen 3.8's jinja calls raise_exception on an unexpected effort value,
    // so writing a key the template does not read would trade a silent
    // divergence for a hard template failure.
    const body: Record<string, unknown> = { chat_template_kwargs: { enable_thinking: false } };
    expect(downgradeReasoningDepthKwargs(body)).toEqual([]);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it('reports nothing when the dial is already low, so logs do not claim a no-op change', () => {
    const body: Record<string, unknown> = { chat_template_kwargs: { reasoning_effort: 'low' } };
    expect(downgradeReasoningDepthKwargs(body)).toEqual([]);
  });

  it('pins Inkling to its least-thinking value, read from body.model', () => {
    // Inkling's template has no enable_thinking; its effort line is a hint.
    // `minimal` (0.1) thought least on the docbench A/B: `none` (0) thought
    // past a 1,024-token budget on every review.
    const body: Record<string, unknown> = {
      model: 'inkling2-mini-26b-nvfp4',
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'medium' },
    };
    expect(downgradeReasoningDepthKwargs(body)).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({
      enable_thinking: false,
      reasoning_effort: 'minimal',
    });
  });

  it('lets an explicit model win over body.model', () => {
    const body: Record<string, unknown> = {
      model: 'qwen3.8-27b-q4',
      chat_template_kwargs: { reasoning_effort: 'xhigh' },
    };
    downgradeReasoningDepthKwargs(body, 'inkling2-mini-26b-q8');
    expect(body.chat_template_kwargs).toEqual({ reasoning_effort: 'minimal' });
  });

  it('keeps every other model at low', () => {
    expect(constrainedTurnReasoningDepth('qwen3.8-27b-q4')).toBe('low');
    expect(constrainedTurnReasoningDepth('qwen3.8-flash-next-iq4')).toBe('low');
    expect(constrainedTurnReasoningDepth('muse-glimmer-30b-q4')).toBe('low');
    expect(constrainedTurnReasoningDepth(undefined)).toBe('low');
    expect(constrainedTurnReasoningDepth('inkling2-mini-26b-nvfp4')).toBe('minimal');
    expect(constrainedTurnReasoningDepth('qwen4-35b-a3b-q4')).toBe('off');
    expect(constrainedTurnReasoningDepth('mistral-5-nano-95b-a7b-mxfp4')).toBe('low');
  });

  it('pins Qwen4 to off, the only effort its template renders with thinking off', () => {
    // Qwen4's template raises "Conflicting thinking settings" for
    // enable_thinking=false beside low, and rejects any level outside
    // xhigh/high/low/off.
    const body: Record<string, unknown> = {
      model: 'qwen4-35b-a3b-q4',
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'xhigh' },
    };
    expect(downgradeReasoningDepthKwargs(body)).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false, reasoning_effort: 'off' });
  });

  it('tolerates a body with no chat_template_kwargs at all', () => {
    const body: Record<string, unknown> = { max_tokens: 4096 };
    expect(downgradeReasoningDepthKwargs(body)).toEqual([]);
    expect(body.chat_template_kwargs).toBeUndefined();
  });

  it('leaves unrelated kwargs untouched', () => {
    const body: Record<string, unknown> = {
      chat_template_kwargs: { reasoning_effort: 'xhigh', add_generation_prompt: true },
    };
    downgradeReasoningDepthKwargs(body);
    expect(body.chat_template_kwargs).toEqual({
      reasoning_effort: 'low',
      add_generation_prompt: true,
    });
  });

  it('knows both depth dials', () => {
    expect([...REASONING_DEPTH_TEMPLATE_KWARGS].sort()).toEqual([
      'reasoning_effort',
      'reasoning_strength',
    ]);
  });
});

describe('alignReasoningDepthWithThinkingSwitch', () => {
  it('turns a Qwen4 depth off when a profile merged thinking off over the base effort', () => {
    // `instruct` declares only enableThinking: false; the catalog base's
    // reasoning_effort survives the deep merge.
    const body: Record<string, unknown> = {
      model: 'qwen4-35b-a3b-q4',
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'high' },
    };
    expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false, reasoning_effort: 'off' });
  });

  it('corrects the low that a constrained turn or the OpenAI facade wrote', () => {
    const body: Record<string, unknown> = {
      model: 'qwen4-35b-a3b-q8',
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'low' },
    };
    expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false, reasoning_effort: 'off' });
  });

  it('leaves a Qwen4 request that is thinking untouched', () => {
    const body: Record<string, unknown> = {
      model: 'qwen4-35b-a3b-q4',
      chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'xhigh' },
    };
    expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual([]);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: true, reasoning_effort: 'xhigh' });
  });

  it('never invents a depth the request did not carry', () => {
    const body: Record<string, unknown> = {
      model: 'qwen4-35b-a3b-q4',
      chat_template_kwargs: { enable_thinking: false },
    };
    expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual([]);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it('turns Inkling down through its dial, its only control', () => {
    // Inkling's template reads no enable_thinking, so the facade's `low`
    // still thought, and on a 400-token chart request left no room to answer.
    const body: Record<string, unknown> = {
      model: 'inkling2-mini-26b-nvfp4',
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'low' },
    };
    expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({
      enable_thinking: false,
      reasoning_effort: 'minimal',
    });
  });

  it('leaves an Inkling request that is thinking untouched', () => {
    const body: Record<string, unknown> = {
      model: 'inkling2-mini-26b-nvfp4',
      chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'medium' },
    };
    expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual([]);
    expect(body.chat_template_kwargs).toEqual({
      enable_thinking: true,
      reasoning_effort: 'medium',
    });
  });

  it('leaves models whose templates accept the pairing exactly as written', () => {
    // Qwen 3.8 ignores reasoning_effort when thinking is off, and tuned
    // profiles there rely on the body staying as the layers wrote it.
    for (const model of ['qwen3.8-27b-q4', 'qwen3.8-flash-next-iq4', 'gpt-oss-20b-q4']) {
      const body: Record<string, unknown> = {
        model,
        chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'xhigh' },
      };
      expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual([]);
      expect(body.chat_template_kwargs).toEqual({
        enable_thinking: false,
        reasoning_effort: 'xhigh',
      });
    }
  });

  it('tolerates a body with no model or no kwargs', () => {
    expect(alignReasoningDepthWithThinkingSwitch({ max_tokens: 1 })).toEqual([]);
    expect(alignReasoningDepthWithThinkingSwitch({ model: 'qwen4-35b-a3b-q4' })).toEqual([]);
  });

  it('turns Mistral 5 down to low when thinking is off', () => {
    // Its template honors enable_thinking=false only when no effort came with it.
    const body: Record<string, unknown> = {
      model: 'mistral-5-nano-95b-a7b-mxfp4',
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'high' },
    };
    expect(alignReasoningDepthWithThinkingSwitch(body)).toEqual(['reasoning_effort']);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false, reasoning_effort: 'low' });
  });
});

describe('matchReasoningEffortLevel', () => {
  // Qwen4's template accepts exactly these, and raises on anything else.
  const qwen4 = ['xhigh', 'high', 'low', 'off'];

  it('uses a level the model has by name', () => {
    expect(matchReasoningEffortLevel('xhigh', qwen4)).toBe('xhigh');
    expect(matchReasoningEffortLevel('LOW', qwen4)).toBe('low');
  });

  it('clamps down to the nearest thinking level, as cloud efforts clamp', () => {
    expect(matchReasoningEffortLevel('medium', qwen4)).toBe('low');
    expect(matchReasoningEffortLevel('max', qwen4)).toBe('xhigh');
  });

  it('never lands a request to think on the off level', () => {
    expect(matchReasoningEffortLevel('minimal', qwen4)).toBe('low');
    expect(matchReasoningEffortLevel('low', ['off', 'high', 'xhigh'])).toBe('high');
  });

  it('lands a request not to think on the off level, whatever the template calls it', () => {
    expect(matchReasoningEffortLevel('none', qwen4)).toBe('off');
    expect(matchReasoningEffortLevel('off', ['none', 'high'])).toBe('none');
    // No off level: the least thinking the model has.
    expect(matchReasoningEffortLevel('none', ['high', 'low', 'medium'])).toBe('low');
  });

  it('matches a name outside the scale only by name', () => {
    expect(matchReasoningEffortLevel('deep', ['low', 'deep'])).toBe('deep');
    expect(matchReasoningEffortLevel('turbo', ['low', 'high'])).toBeUndefined();
  });

  it('finds nothing in an empty or unranked list', () => {
    expect(matchReasoningEffortLevel('high', [])).toBeUndefined();
    expect(matchReasoningEffortLevel('high', ['deep'])).toBeUndefined();
  });
});

describe('reasoningEffortRank / declaredReasoningDepthKwarg', () => {
  it('puts off and none at the floor of the scale', () => {
    expect(reasoningEffortRank('off')).toBe(0);
    expect(reasoningEffortRank('none')).toBe(0);
    expect(reasoningEffortRank('xhigh')).toBeGreaterThan(reasoningEffortRank('high')!);
    expect(reasoningEffortRank('ultra')).toBeUndefined();
  });

  it('names the depth variable a template declares', () => {
    expect(declaredReasoningDepthKwarg({ enable_thinking: true, reasoning_strength: 'high' })).toBe(
      'reasoning_strength',
    );
    expect(declaredReasoningDepthKwarg({ enable_thinking: true })).toBeUndefined();
    expect(declaredReasoningDepthKwarg(undefined)).toBeUndefined();
  });
});
