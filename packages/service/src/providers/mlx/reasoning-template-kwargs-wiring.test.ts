/**
 * Source-level guards for `chat_template_kwargs` reaching the MLX template.
 *
 * Wild-caught 2026-08-18 while decomposing the "MLX is 3x slower than
 * llama-cpp" gap on qwen3.8-27b-q4. The gap was mostly not slowness: MLX
 * generated 2.4x the output tokens for the same task (5,262 vs 2,145 on
 * tictactoe; 7,816 vs 3,389 on tankcombat), and only ~1.3x of the 3.2x
 * wall-clock ratio was genuine throughput.
 *
 * The extra tokens were reasoning. `MLX_TUNING_MAP` routes BOTH
 * `reasoning.enableThinking` and `reasoning.templateKwargs` through
 * `chat_template_kwargs`, and the constrained-turn path additionally writes
 * `enable_thinking: false` plus a `reasoning_effort` downgrade. All of it
 * was discarded on the wire: the sidecar's `ChatRequest` never declared the
 * field, pydantic drops unknown keys silently, and `_build_prompt` then
 * hardcoded `enable_thinking=True`. Every suppressed turn still rendered a
 * prompt ending in `<think>` — visible in the logs as
 * `[think-budget] armed budget=4096 opens_in_think=True` on 41 of 49 turns,
 * while the provider logged "thinking disabled" on 22 of them.
 *
 * The blast radius was wider than the constrained turn: no catalog-declared
 * reasoning setting could reach an MLX template at all.
 *
 * These are source-level assertions because the engine server's behavior
 * needs oMLX and a model installed, which CI does not have.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  MLX_TUNING_MAP,
  applyTuning,
  resolveTuning,
} from '@bendyline/gezel-inference/internal/model-profile/tuning';
import { applyConstrainedTurnShape } from '@bendyline/gezel-inference/internal/providers/constrained-turn';

const SERVER_SRC = readFileSync(
  fileURLToPath(
    new URL('../../../../inference/src/providers/mlx/python/gezel_mlx_server.py', import.meta.url),
  ),
  'utf8',
);

describe('MLX chat_template_kwargs wiring', () => {
  it('maps tuning.reasoning.enableThinking onto chat_template_kwargs', () => {
    const body: Record<string, unknown> = {};
    applyTuning(
      body,
      resolveTuning({ catalog: { reasoning: { enableThinking: false } } }),
      MLX_TUNING_MAP,
    );
    expect(body.chat_template_kwargs).toMatchObject({ enable_thinking: false });
  });

  it('constrained turns request suppression AND a depth downgrade', () => {
    const body: Record<string, unknown> = {
      chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'xhigh' },
    };
    const shaped = applyConstrainedTurnShape(body);
    expect(body.chat_template_kwargs).toMatchObject({
      enable_thinking: false,
      reasoning_effort: 'low',
    });
    expect(shaped.reasoningDepthDowngraded).toContain('reasoning_effort');
  });

  it('declares the request field so pydantic stops dropping it', () => {
    expect(SERVER_SRC).toMatch(/chat_template_kwargs:\s*Optional\[Dict\[str, Any\]\]/);
  });

  it('threads the field from the request into the prompt render', () => {
    expect(SERVER_SRC).toMatch(
      /protocol\.template_kwargs\(req\.chat_template_kwargs, req\.chat_template_override\)/,
    );
    expect(SERVER_SRC).toMatch(/prepare, engine, messages, req\.tools, template_kwargs/);
  });

  it('never hardcodes enable_thinking into the prompt render', () => {
    // A literal default at the call site is what once made every
    // caller-supplied value unreachable. The template's own default applies
    // when the daemon says nothing. The one literal allowed is the grammar's:
    // when the rendered prompt already opened a reasoning block, the
    // structured-output grammar must let the model close it.
    const literals = [...SERVER_SRC.matchAll(/"enable_thinking"\s*:/g)];
    expect(literals).toHaveLength(1);
    const grammar = SERVER_SRC.slice(SERVER_SRC.indexOf('def compile_response_format'));
    expect(grammar.slice(0, grammar.indexOf('\ndef ', 10))).toMatch(/"enable_thinking": True/);
  });

  it('answers a template that raises with a 400, not a crashed engine', () => {
    expect(SERVER_SRC).toMatch(/status_code=400, detail=f"Chat template error: \{exc\}"/);
  });
});
