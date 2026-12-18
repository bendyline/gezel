import type { ToolExecutor } from '../tool-executor.js';
import type { ExternalToolSpec } from '../types.js';

export interface ChatCompletionTool {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}

export interface ToolCallDelta {
  index: number;
  id?: string;
  type?: 'function';
  function?: { name?: string; arguments?: string };
}

// Minimal `append_to_file` surfaced ONLY during a write-continuation. The
// base immediate-write surface is write_file-only; on truncation we add
// this so the model can emit the file's missing tail instead of
// re-writing the whole thing (which would just truncate again).
// Constructed inline so it doesn't depend on the role-filtered bridge
// surface, which deliberately hides append_to_file from builders.
export const APPEND_TO_FILE_CONTINUATION_TOOL: ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'append_to_file',
    description:
      'Append text to the END of an existing workspace file. Use this to write the remaining tail of a file whose previous write_file was truncated mid-content. Do not repeat content already on disk — start exactly where the file currently ends.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative path of the file to append to.' },
        content: {
          type: 'string',
          description: 'Text appended verbatim at the current end of the file.',
        },
      },
      required: ['path', 'content'],
    },
  },
};

export function chatCompletionToolName(tool: ChatCompletionTool): string | undefined {
  return tool.function.name;
}

/**
 * Names of the advertised `tools` the session may call this turn. Differs
 * from the advertised set only under a callable restriction — see
 * `ToolExecutor.isRestrictedFromCalling`. Caller-executed external tools
 * never resolve to a bridge, so they always stay callable.
 */
export function callableRequestToolNames(
  tools: readonly ChatCompletionTool[] | undefined,
  bridges: ToolExecutor,
): string[] {
  return (tools ?? [])
    .map((tool) => chatCompletionToolName(tool))
    .filter((name): name is string => !!name && !bridges.isRestrictedFromCalling(name));
}

/**
 * Required top-level properties absent from one parsed tool call.
 *
 * Presence only: a present-but-wrongly-typed value remains the MCP
 * validator's job. A call the schema proves cannot pass is refused before it
 * runs, with the missing fields named.
 */
export function missingTopLevelRequiredToolArgs(
  schema: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
): string[] {
  const required = schema?.required;
  if (!Array.isArray(required)) return [];
  const missing: string[] = [];
  for (const key of required) {
    if (
      typeof key === 'string' &&
      !missing.includes(key) &&
      !Object.prototype.hasOwnProperty.call(args, key)
    ) {
      missing.push(key);
    }
  }
  return missing;
}

/**
 * The refusal a call missing required fields gets: the fields, what the call
 * did carry, and any missing field found one level down inside another
 * argument. Gemma 4 26B wrote `write_artifact({ jsonContent: { …, path } })`
 * for five retries in a row, sure each time that it had sent `path`, because
 * "missing required fields: path" never said where `path` went (Qualla media
 * review, 2026-12-18). Keeps "missing required fields:", which the unresolved
 * tool-failure ledger matches.
 */
export function describeMissingRequiredToolArgs(
  toolName: string,
  missing: readonly string[],
  args: Record<string, unknown>,
): string {
  const given = Object.keys(args);
  const misplaced = missing.flatMap((key) =>
    given
      .filter((outer) => {
        const value = args[outer];
        return (
          value !== null &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.prototype.hasOwnProperty.call(value, key)
        );
      })
      .map((outer) => `\`${key}\` is inside \`${outer}\`; it belongs at the top level, beside it.`),
  );
  return [
    `ERROR: ${toolName} was not executed because its arguments are missing required fields: ${missing.join(', ')}.`,
    `This call's top-level arguments were: ${given.length > 0 ? given.join(', ') : 'none'}.`,
    ...misplaced,
    'Retry the call with all declared required fields.',
  ].join(' ');
}

/** OpenAI-compatible streaming tool-call accumulator used by the MLX provider. */
export class MlxToolCallAccumulator {
  private readonly byIndex = new Map<number, { id: string; name: string; arguments: string }>();

  size(): number {
    return this.byIndex.size;
  }

  ingest(delta: ToolCallDelta): void {
    const idx = delta.index;
    let entry = this.byIndex.get(idx);
    if (!entry) {
      entry = { id: '', name: '', arguments: '' };
      this.byIndex.set(idx, entry);
    }
    if (delta.id) entry.id = delta.id;
    if (delta.function?.name) entry.name = delta.function.name;
    if (delta.function?.arguments) entry.arguments += delta.function.arguments;
  }

  finalize(): Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }> {
    return Array.from(this.byIndex.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => ({
        id: v.id,
        type: 'function' as const,
        function: { name: v.name, arguments: v.arguments },
      }));
  }
}

export function toChatCompletionsTools(bridges: ToolExecutor): ChatCompletionTool[] {
  return bridges.getOpenAITools().map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

/** Caller-executed tools (see `SessionOpts.externalTools`) in the same shape. */
export function externalToolsAsChatCompletions(
  tools: readonly ExternalToolSpec[] | undefined,
): ChatCompletionTool[] {
  return (tools ?? []).map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description ?? '',
      parameters: tool.parameters,
    },
  }));
}
