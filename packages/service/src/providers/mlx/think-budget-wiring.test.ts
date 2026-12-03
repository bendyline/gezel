/**
 * Source-level guards for MLX thinking-budget enforcement (llama parity
 * with `--reasoning-budget`). CI has neither oMLX nor a model, so these pin
 * the wiring. Wild-caught motivation:
 * `'reasoning.thinkingBudget': null` in the MLX map let qwen3.6-27b think
 * 44K chars (~11K tokens, 70 hesitation markers) in ONE block against a
 * configured budget of 4,096 — the "wait... wait..." rumination pathology.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  MLX_TUNING_MAP,
  applyTuning,
  resolveTuning,
} from '@bendyline/gezel-inference/internal/model-profile/tuning';

const SERVER_SRC = readFileSync(
  fileURLToPath(
    new URL('../../../../inference/src/providers/mlx/python/gezel_mlx_server.py', import.meta.url),
  ),
  'utf8',
);

describe('MLX thinking-budget wiring', () => {
  it('maps tuning.reasoning.thinkingBudget onto the wire', () => {
    const body: Record<string, unknown> = {};
    applyTuning(
      body,
      resolveTuning({
        catalog: { reasoning: { enableThinking: true, thinkingBudget: 4096 } },
      }),
      MLX_TUNING_MAP,
    );
    expect(body.max_thinking_tokens).toBe(4096);
  });

  it('declares the request field and hands it to oMLX as its thinking budget', () => {
    // oMLX's ThinkingBudgetProcessor forces the reasoning closer at budget,
    // on the text and vision engines alike.
    expect(SERVER_SRC).toMatch(/max_thinking_tokens:\s*Optional\[int\]/);
    expect(SERVER_SRC).toMatch(/kwargs\["thinking_budget"\] = int\(req\.max_thinking_tokens\)/);
  });
});
