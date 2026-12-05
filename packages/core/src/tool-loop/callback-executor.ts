/**
 * The tools of one turn behind the loop's executor interface, run by a
 * function the host supplies.
 *
 * Every call takes the same path whoever owns the tools: the name resolves,
 * arguments a model flattened to text are repaired against the schema and
 * checked, the turn's call limit and the tool's time limit apply, the result
 * is fitted to the room the context window has left, and the model reads a
 * failure the way it reads one from any other Gezel tool. Hosts differ only
 * in `run`.
 */

import type {
  HostToolExecutor,
  LocalToolDefinition,
  LocalToolOutputBudget,
} from '../local-loop/engine-host.js';
import type { InMemoryMcpServerSpec } from '../local-loop/mcp-spec.js';
import type { McpToolWrapper, McpToolWrapperContext } from '../local-loop/mcp-wrapper-types.js';
import { coerceArgsToSchema } from '../local-loop/tool-arg-schema-coercion.js';
import {
  MAX_TOOL_OUTPUT_CHARS,
  capToolOutput,
  toolOutputAllowance,
} from '../local-loop/tool-budget.js';
import { GEZEL_TOOL_WRAPPERS, behaviorWrappersFor } from '../local-loop/wrappers/index.js';
import { createLogger } from '../log.js';
import type { ResolvedModelProfile } from '../model-profile/types.js';
import { APP_TOOL_DEFAULT_TIMEOUT_MS, APP_TOOL_MAX_TIMEOUT_MS } from '../schemas/app-tools.js';
import {
  APP_TURN_DEFAULT_TOOL_CALLS,
  APP_TURN_MAX_TOOL_CALLS,
  type AppTurnEvent,
} from '../schemas/app-turn.js';
import { createAwakeTimeout } from '../suspend-clock.js';
import type {
  ToolLoopCall,
  ToolLoopHooks,
  ToolLoopLimits,
  ToolLoopResult,
  ToolLoopTool,
} from './contract.js';

const log = createLogger('tool-loop');

/**
 * The server an app's tools are matched against by the per-call wrappers.
 * Nothing connects to it: the wrappers written for Gezel's own tool server
 * do not match, and the general ones (plain-English validation errors) do.
 */
export const APP_TOOL_WRAPPER_SPEC: InMemoryMcpServerSpec = {
  kind: 'in-memory',
  toolsetId: 'app-tools',
  label: 'app tools',
  connect: () => undefined,
};

/** A result as `run` may give it; `validationIssues` is for a host with its own validator. */
export type CallbackToolResult = ToolLoopResult & { validationIssues?: readonly unknown[] };

export interface CallbackToolExecutorOptions {
  /** The roster as the model is shown it. */
  tools: readonly ToolLoopTool[];
  run(call: ToolLoopCall): Promise<CallbackToolResult>;
  contextWindow: number;
  /** Fires when the turn is cancelled. */
  signal: AbortSignal;
  limits?: ToolLoopLimits;
  hooks?: ToolLoopHooks;
  profile?: Pick<ResolvedModelProfile, 'behaviors'>;
  /** False when `run` validates arguments itself and reports `validationIssues`. */
  validateArguments?: boolean;
  emit?(event: Extract<AppTurnEvent, { type: 'tool.started' | 'tool.finished' }>): void;
  newCallId?(ordinal: number): string;
}

interface ArgumentIssue {
  code: 'invalid_type';
  expected: string;
  received: string;
  path: string[];
  message: string;
}

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function declaredTypes(schema: unknown): string[] {
  if (typeof schema !== 'object' || schema === null) return [];
  const type = (schema as { type?: unknown }).type;
  if (typeof type === 'string') return [type];
  return Array.isArray(type)
    ? type.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function typeMatches(value: unknown, types: readonly string[]): boolean {
  const actual = jsonType(value);
  return types.some((type) => type === actual || (type === 'number' && actual === 'integer'));
}

/**
 * What is plainly wrong with a call's arguments: a required field missing, or
 * a field of the wrong JSON type. Deliberately not a full JSON Schema
 * validator. A compiled one needs `new Function`, which the content security
 * policy of an Electron renderer or a WebView refuses, and these two checks
 * are what a small model actually gets wrong.
 */
export function argumentIssues(
  args: Record<string, unknown>,
  schema: Record<string, unknown>,
): ArgumentIssue[] {
  const properties =
    typeof schema.properties === 'object' && schema.properties !== null
      ? (schema.properties as Record<string, unknown>)
      : {};
  const required = Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === 'string')
    : [];
  const issues: ArgumentIssue[] = [];
  for (const key of required) {
    if (args[key] !== undefined) continue;
    issues.push({
      code: 'invalid_type',
      expected: declaredTypes(properties[key])[0] ?? 'value',
      received: 'undefined',
      path: [key],
      message: 'Required',
    });
  }
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const types = declaredTypes(properties[key]);
    if (types.length === 0 || typeMatches(value, types)) continue;
    const received = jsonType(value);
    issues.push({
      code: 'invalid_type',
      expected: types[0]!,
      received,
      path: [key],
      message: `Expected ${types.join(' or ')}, received ${received}`,
    });
  }
  return issues;
}

function validationError(toolName: string, issues: readonly unknown[]): string {
  // The text an MCP server sends for a rejected call, which the validation
  // wrapper turns into one plain sentence for the model.
  return `MCP error -32602: Input validation error: Invalid arguments for tool ${toolName}: ${JSON.stringify(issues, null, 2)}`;
}

function abortReason(signal: AbortSignal, fallback: string): Error {
  return signal.reason instanceof Error ? signal.reason : new Error(fallback);
}

export class CallbackToolExecutor implements HostToolExecutor {
  private readonly tools: LocalToolDefinition[];
  private readonly byName: Map<string, ToolLoopTool>;
  private readonly wrappers: readonly McpToolWrapper[];
  private readonly context: McpToolWrapperContext;
  private readonly maxToolCalls: number;
  private started = 0;
  private refusedOverLimit = false;
  private endedTurn: 'tool_limit' | 'end_turn' | null = null;

  constructor(private readonly options: CallbackToolExecutorOptions) {
    const hooks = options.hooks;
    const spec = hooks?.wrapperSpec ?? APP_TOOL_WRAPPER_SPEC;
    const matching = (wrapper: McpToolWrapper) => {
      try {
        return wrapper.matches(spec);
      } catch {
        return false;
      }
    };
    this.wrappers = [
      ...behaviorWrappersFor(options.profile, spec),
      ...GEZEL_TOOL_WRAPPERS.filter(matching),
      ...(hooks?.wrappers ?? []).filter(matching),
    ];
    this.byName = new Map(options.tools.map((tool) => [tool.name, tool]));
    this.maxToolCalls = Math.min(
      options.limits?.maxToolCalls ?? APP_TURN_DEFAULT_TOOL_CALLS,
      APP_TURN_MAX_TOOL_CALLS,
    );
    this.context = {
      spec,
      cwd: '',
      modelTier: hooks?.modelTier ?? 'small',
      isMeester: hooks?.isMeester ?? false,
      hasTool: (name) => this.hasTool(name),
      callTool: async (name, args) => {
        const result = await this.callToolRich(name, args);
        return { text: result.text, images: [] };
      },
    };
    let tools: LocalToolDefinition[] = options.tools.map((tool) => ({
      type: 'function',
      name: tool.name,
      description: hooks?.describeTool?.(tool.name) ?? tool.description,
      parameters: tool.parameters,
    }));
    for (const wrapper of this.wrappers) {
      if (!wrapper.decorateTools) continue;
      try {
        tools = wrapper.decorateTools(tools, this.context);
      } catch {
        // A wrapper that cannot decorate leaves the prior list.
      }
    }
    this.tools = tools;
  }

  /** Why the executor closed the turn itself, if it did. */
  get turnEnd(): 'tool_limit' | 'end_turn' | null {
    return this.endedTurn;
  }

  /** Tool calls the turn has run so far. */
  get callCount(): number {
    return this.started;
  }

  isEmpty(): boolean {
    return this.tools.length === 0;
  }

  getOpenAITools(): LocalToolDefinition[] {
    return [...this.tools];
  }

  private resolve(name: string): string | undefined {
    if (this.byName.has(name)) return name;
    const mapped = this.options.hooks?.resolveName?.(name);
    return mapped !== undefined && this.byName.has(mapped) ? mapped : undefined;
  }

  hasTool(name: string): boolean {
    return this.resolve(name) !== undefined;
  }

  hasCallableRestriction(): boolean {
    return false;
  }

  isRestrictedFromCalling(): boolean {
    return false;
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    opts?: LocalToolOutputBudget,
  ): Promise<string> {
    const result = await this.callToolRich(name, args, opts);
    return result.isError ? `ERROR: ${result.text}` : result.text;
  }

  async callToolRich(
    name: string,
    args: Record<string, unknown>,
    opts?: LocalToolOutputBudget,
  ): Promise<{ text: string; isError: boolean }> {
    const toolName = this.resolve(name);
    if (!toolName) throw new Error(`tool "${name}" is not available in this turn`);
    const tool = this.byName.get(toolName)!;
    if (this.started >= this.maxToolCalls) return this.overLimit(opts);

    const schema =
      this.tools.find((entry) => entry.name === toolName)?.parameters ?? tool.parameters;
    let effective = args;
    try {
      effective = coerceArgsToSchema(args, schema).args;
    } catch {
      // A coercion fault must not take down a call that would have worked.
    }

    const { hooks } = this.options;
    let rejected = hooks?.ledger?.blockReason(toolName) ?? null;
    const blockedByLedger = rejected !== null;
    if (rejected === null) {
      for (const wrapper of this.wrappers) {
        if (!wrapper.preProcess) continue;
        try {
          const verdict = await wrapper.preProcess(toolName, effective, this.context);
          if (verdict.kind === 'reject') {
            rejected = verdict.error;
            break;
          }
          if (verdict.args) effective = verdict.args;
        } catch {
          // A throwing wrapper allows the call.
        }
      }
    }

    let text: string;
    let isError: boolean;
    let ran: RunningCall | undefined;
    try {
      if (rejected !== null) {
        text = rejected;
        isError = true;
      } else {
        const issues =
          this.options.validateArguments === false ? [] : argumentIssues(effective, schema);
        let outcome: CallbackToolResult;
        if (issues.length > 0) {
          outcome = { text: '', isError: true, validationIssues: issues };
        } else {
          ran = this.begin(tool, effective, opts);
          outcome = await this.run(ran);
        }
        isError = outcome.isError === true;
        // Trimmed, as the MCP bridge joins and trims a result's text.
        text = outcome.validationIssues
          ? validationError(toolName, outcome.validationIssues)
          : outcome.text.trim();
        if (outcome.endTurn && !isError) {
          this.endedTurn = 'end_turn';
          opts?.onEndTurn?.(typeof outcome.endTurn === 'object' ? outcome.endTurn.text : undefined);
        }
        for (const wrapper of this.wrappers) {
          try {
            if (!isError && wrapper.postProcess) {
              text = (
                await wrapper.postProcess(toolName, effective, { text, images: [] }, this.context)
              ).text;
            } else if (isError && wrapper.postProcessError) {
              text = await wrapper.postProcessError(
                toolName,
                effective,
                text,
                this.context,
                schema,
                tool.parameters,
              );
            }
          } catch {
            // Fall back to the text so far.
          }
        }
      }
    } finally {
      for (const wrapper of this.wrappers) {
        try {
          await wrapper.onCallEnd?.(toolName, effective, this.context);
        } catch {
          // Per-call wrapper state must drain even when a wrapper throws.
        }
      }
    }
    if (!blockedByLedger) hooks?.ledger?.record(toolName, text, isError, effective);
    const delivered = isError ? text : await this.fit(text || '(empty)', opts);
    if (ran) {
      this.options.emit?.({
        type: 'tool.finished',
        callId: ran.call.callId,
        name: ran.call.name,
        isError,
        durationMs: Date.now() - ran.startedAt,
        resultChars: text.length,
        truncated: delivered.length < text.length,
      });
    }
    return { text: delivered, isError };
  }

  /**
   * Past the limit the model gets one refusal that asks it to answer, and
   * the turn is closed if it calls again. Closing on the first refusal would
   * end a turn that had gathered everything it needed without a reply.
   */
  private overLimit(opts?: LocalToolOutputBudget): { text: string; isError: boolean } {
    if (this.refusedOverLimit) {
      this.endedTurn = 'tool_limit';
      opts?.onEndTurn?.();
    }
    this.refusedOverLimit = true;
    return {
      text: `This turn has used all ${this.maxToolCalls} of its tool calls. Do not call another tool: answer now with what you have, and say what is left undone.`,
      isError: true,
    };
  }

  private async fit(text: string, opts?: LocalToolOutputBudget): Promise<string> {
    let cap = opts?.budgetChars ?? MAX_TOOL_OUTPUT_CHARS;
    if (opts?.prepareOutputBudget) {
      try {
        const prepared = await opts.prepareOutputBudget(
          Math.min(text.length, MAX_TOOL_OUTPUT_CHARS),
        );
        if (Number.isFinite(prepared) && prepared >= 0) cap = prepared;
      } catch {
        // The tool already ran: deliver its result under the original budget
        // and never run it again because making room failed.
        log.warn('Could not prepare tool-output headroom; retaining the original cap');
      }
    }
    return capToolOutput(
      text,
      cap,
      opts?.numCtxTokens !== undefined ? { numCtxTokens: opts.numCtxTokens } : undefined,
    );
  }

  /** Counts the call, sets its limits and tells the host it has started. */
  private begin(
    tool: ToolLoopTool,
    args: Record<string, unknown>,
    opts?: LocalToolOutputBudget,
  ): RunningCall {
    const { options } = this;
    const ordinal = ++this.started;
    const callId = options.newCallId?.(ordinal) ?? `call_${ordinal}`;
    const timeoutMs = Math.min(
      tool.timeoutMs ?? options.limits?.toolTimeoutMs ?? APP_TOOL_DEFAULT_TIMEOUT_MS,
      APP_TOOL_MAX_TIMEOUT_MS,
    );
    const budgetChars = toolOutputAllowance(
      opts?.budgetChars ?? MAX_TOOL_OUTPUT_CHARS,
      opts?.numCtxTokens !== undefined ? { numCtxTokens: opts.numCtxTokens } : undefined,
    );
    const controller = new AbortController();
    const call: ToolLoopCall = {
      callId,
      name: tool.name,
      args,
      ordinal,
      budgetChars,
      contextWindow: opts?.numCtxTokens ?? options.contextWindow,
      timeoutMs,
      signal: controller.signal,
    };
    options.emit?.({
      type: 'tool.started',
      callId,
      name: tool.name,
      arguments: args,
      ordinal,
      budgetChars,
      timeoutMs,
    });
    return { call, controller, startedAt: Date.now() };
  }

  private async run({ call, controller, startedAt }: RunningCall): Promise<CallbackToolResult> {
    const { options } = this;
    const timeout = createAwakeTimeout(call.timeoutMs);
    const onCancel = () => controller.abort(abortReason(options.signal, 'The turn was cancelled.'));
    const onTimeout = () => controller.abort(abortReason(timeout.signal, 'timed out'));
    options.signal.addEventListener('abort', onCancel, { once: true });
    timeout.signal.addEventListener('abort', onTimeout, { once: true });
    if (options.signal.aborted) onCancel();
    try {
      const aborted = new Promise<never>((_resolve, reject) => {
        const fail = () => reject(abortReason(controller.signal, 'aborted'));
        if (controller.signal.aborted) fail();
        else controller.signal.addEventListener('abort', fail, { once: true });
      });
      // Left unhandled when `run` wins the race; that is not a failure.
      aborted.catch(() => undefined);
      return await Promise.race([
        (async () => {
          await options.hooks?.beforeCall?.(call);
          return options.run(call);
        })(),
        aborted,
      ]);
    } catch (error) {
      if (options.signal.aborted) {
        options.emit?.({
          type: 'tool.finished',
          callId: call.callId,
          name: call.name,
          isError: true,
          durationMs: Date.now() - startedAt,
          resultChars: 0,
          truncated: false,
        });
        throw abortReason(options.signal, 'The turn was cancelled.');
      }
      return {
        isError: true,
        text: timeout.signal.aborted
          ? `\`${call.name}\` did not finish within ${Math.round(call.timeoutMs / 1000)} seconds and was stopped. Nothing came back from it.`
          : error instanceof Error
            ? error.message
            : String(error),
      };
    } finally {
      timeout.dispose();
      options.signal.removeEventListener('abort', onCancel);
      timeout.signal.removeEventListener('abort', onTimeout);
    }
  }

  async stop(): Promise<void> {}
}

interface RunningCall {
  call: ToolLoopCall;
  controller: AbortController;
  startedAt: number;
}
