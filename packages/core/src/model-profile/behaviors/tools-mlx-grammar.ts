/**
 * `tools.mlx-grammar`: reinforces the tool schema contract in the system
 * prompt for models run on the MLX engine.
 *
 * The name is historical. The previous MLX server built a decode-time
 * llguidance grammar from a `tool_grammar` hint so a quantized model could
 * not emit a parameter name as a function name. The engine is now oMLX, which
 * enforces no tool grammar; its protocol parsers and Gezel's salvage layer
 * handle the calls, and this behavior keeps only the prompt reminder:
 * required fields are literal, and the nested-argument form comes from the
 * model's own idiom ([tool-call-idiom.ts](../tool-call-idiom.ts)). The id
 * stays because catalog manifests name it.
 */

import { toolCallIdiomFor } from '../tool-call-idiom.js';
import type { Behavior, PromptCtx } from '../types.js';

export const ToolsMlxGrammar: Behavior = {
  id: 'tools.mlx-grammar',
  description:
    'Reinforces the tool schema contract (literal names, every required field) in the prompt for models on the MLX engine. The engine itself enforces no tool grammar.',

  promptAppend(ctx: PromptCtx): string | null {
    if (ctx.availableToolNames.size === 0) return null;
    const nested = ctx.providerName === 'mlx' ? toolCallIdiomFor(ctx)?.nestedArgument : null;
    return `

---

## Tool-call schema contract

Treat each tool schema as literal: every field listed in \`required\` must be present in that call. Optional fields may be omitted. Copy the function and parameter names exactly; an optional control does not replace a missing required input.${nested ? `\n\n${nested}` : ''}`;
  },
};
