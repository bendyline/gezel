/**
 * The per-model shape of an MLX chat-completions request, shared by the send
 * loop and the prefix-cache warm.
 *
 * Both must render the same `[system][tools][transcript]` prefix the engine
 * caches: a warm whose grammar or template override differs from the real
 * turn's saves a prefix no turn can reuse. The rules lived as two hand-kept
 * copies, which is exactly how that drifts, so both call sites build here.
 *
 * - **Tuning.** Catalog manifests own sampling (`tuning.sampling` on each
 *   chat-model identity). With none set, mlx-vlm falls back to its own
 *   defaults, which on older versions is effectively greedy.
 * - **Tool grammar.** None: the MLX engine (oMLX) does not constrain tool
 *   calls at decode time. `tools.mlx-grammar` keeps only its prompt reminder,
 *   and the salvage layer stays the safety net, as on every engine.
 * - **Template fix** (`tools.mlx-template-fix`). Swaps the model's stored
 *   Jinja template for a curated one at request time, no reinstall.
 */

import type { ToolsMlxTemplateFixConfig } from '../../model-profile/behaviors/tools-mlx-template-fix.js';
import type { ResolvedTuning } from '../../model-profile/index.js';
import { profileBehaviorConfig } from '../../model-profile/runtime.js';
import { MLX_TUNING_MAP, applyTuning } from '../../model-profile/tuning.js';
import type { ResolvedModelProfile } from '../../model-profile/types.js';

/**
 * Whether tool-bearing requests carry a decode-time tool grammar, i.e.
 * whether the engine can confine what a call may NAME. The chat manager
 * reads it to clamp coordinator routing on what is callable instead of
 * narrowing the rendered roster. Always false: oMLX enforces no tool
 * grammar, so a routing clamp must narrow the roster the model sees.
 */
export function mlxToolGrammarActive(_profile: ResolvedModelProfile | undefined): boolean {
  return false;
}

export function applyMlxRequestShape(
  body: Record<string, unknown>,
  deps: { tuning?: ResolvedTuning; profile?: ResolvedModelProfile },
): void {
  if (deps.tuning) applyTuning(body, deps.tuning, MLX_TUNING_MAP);
  const templateFix = profileBehaviorConfig<ToolsMlxTemplateFixConfig>(
    deps.profile,
    'tools.mlx-template-fix',
  );
  if (templateFix?.template) body.chat_template_override = templateFix.template;
}
