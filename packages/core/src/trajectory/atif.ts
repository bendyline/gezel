import type { TraceMessage, TurnTraceEvent } from '../local-loop/provider-contract.js';

/**
 * ATIF, the Agent Trajectory Interchange Format that Harbor reads
 * (`trajectory.json`; rfcs/0001-trajectory-format.md in harbor-framework/harbor):
 * a session's turns as the model saw them, built from the trace a session
 * records when asked to (`ChatSession.recordTrajectory`).
 *
 * The rules Harbor's validator enforces shape this file: step ids run 1, 2, 3;
 * only agent steps carry a model, reasoning, tool calls or metrics; every tool
 * result names a call made in its own step; a step that no model produced
 * says so with `llm_call_count: 0` and carries no metrics.
 */

export const ATIF_SCHEMA_VERSION = 'ATIF-v1.8';

/** What a recorded trajectory file holds: the turn trace, and where each turn ended. */
export type TrajectoryEvent =
  | TurnTraceEvent
  | {
      kind: 'turn_end';
      at: number;
      outcome: 'done' | 'error' | 'cancelled';
      error?: string;
    };

export interface AtifToolCall {
  tool_call_id: string;
  function_name: string;
  arguments: Record<string, unknown>;
}

export interface AtifObservationResult {
  source_call_id?: string;
  content: string;
}

export interface AtifMetrics {
  prompt_tokens?: number;
  completion_tokens?: number;
  cached_tokens?: number;
}

export interface AtifStep {
  step_id: number;
  timestamp?: string;
  source: 'system' | 'user' | 'agent';
  model_name?: string;
  reasoning_effort?: string;
  message: string;
  reasoning_content?: string;
  tool_calls?: AtifToolCall[];
  observation?: { results: AtifObservationResult[] };
  metrics?: AtifMetrics;
  llm_call_count?: number;
  extra?: Record<string, unknown>;
}

export interface AtifTrajectory {
  schema_version: typeof ATIF_SCHEMA_VERSION;
  session_id?: string;
  agent: {
    name: string;
    version: string;
    model_name?: string;
    tool_definitions?: Array<Record<string, unknown>>;
  };
  steps: AtifStep[];
  notes?: string;
  final_metrics: {
    total_prompt_tokens?: number;
    total_completion_tokens?: number;
    total_cached_tokens?: number;
    total_steps: number;
  };
  extra?: Record<string, unknown>;
}

export interface BuildAtifOptions {
  events: readonly TrajectoryEvent[];
  agent: { name: string; version: string; modelName?: string };
  sessionId?: string;
  reasoningEffort?: string;
}

type ModelCall = Extract<TurnTraceEvent, { kind: 'model_call' }>;

function iso(at: number): string {
  return new Date(at).toISOString();
}

/** Tool arguments as an object: ATIF has no place for a string or an array. */
function toolArguments(raw: string): Record<string, unknown> {
  if (raw.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { native_arguments: parsed };
  } catch {
    return { unparsed_arguments: raw };
  }
}

function sumMetrics(calls: readonly ModelCall[]): AtifMetrics | undefined {
  const reported = calls.filter((call) => call.usage);
  if (reported.length === 0) return undefined;
  const metrics: AtifMetrics = { prompt_tokens: 0, completion_tokens: 0 };
  let cached: number | undefined;
  for (const call of reported) {
    metrics.prompt_tokens = (metrics.prompt_tokens ?? 0) + call.usage!.promptTokens;
    metrics.completion_tokens = (metrics.completion_tokens ?? 0) + call.usage!.completionTokens;
    if (call.usage!.cachedTokens !== undefined) {
      cached = (cached ?? 0) + call.usage!.cachedTokens;
    }
  }
  if (cached !== undefined) metrics.cached_tokens = cached;
  return metrics;
}

/** The session's trace as an ATIF trajectory. */
export function buildAtifTrajectory(opts: BuildAtifOptions): AtifTrajectory {
  const steps: AtifStep[] = [];
  const modelName = opts.agent.modelName;
  let pending: ModelCall[] = [];
  let awaitingRequest = true;
  let lastOutcome: Extract<TrajectoryEvent, { kind: 'turn_end' }> | null = null;
  let turnOpen = false;

  const push = (step: Omit<AtifStep, 'step_id'>): AtifStep => {
    const full = { step_id: steps.length + 1, ...step } as AtifStep;
    steps.push(full);
    return full;
  };

  const agentStep = (
    at: number,
    message: string,
    toolCalls?: AtifToolCall[],
    extra?: Record<string, unknown>,
  ) => {
    const calls = pending;
    pending = [];
    const reasoning = calls
      .map((call) => call.reasoning ?? '')
      .filter((text) => text.length > 0)
      .join('\n\n');
    const metrics = sumMetrics(calls);
    const finishReason = calls.at(-1)?.finishReason;
    const stepExtra = {
      ...(finishReason ? { finish_reason: finishReason } : {}),
      ...(calls.length > 0
        ? { duration_ms: calls.reduce((total, call) => total + call.durationMs, 0) }
        : { added_by: 'gezel' }),
      ...extra,
    };
    return push({
      timestamp: iso(calls[0]?.at ?? at),
      source: 'agent',
      ...(modelName ? { model_name: modelName } : {}),
      ...(opts.reasoningEffort && calls.length > 0
        ? { reasoning_effort: opts.reasoningEffort }
        : {}),
      message,
      ...(reasoning && calls.length > 0 ? { reasoning_content: reasoning } : {}),
      ...(toolCalls && toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      ...(metrics && calls.length > 0 ? { metrics } : {}),
      llm_call_count: calls.length,
      ...(Object.keys(stepExtra).length > 0 ? { extra: stepExtra } : {}),
    } as Omit<AtifStep, 'step_id'>);
  };

  /** Model calls whose reply never reached the transcript (an error, a retry). */
  const flushUnanswered = (at: number) => {
    if (pending.length > 0) agentStep(at, '', undefined, { no_reply: true });
  };

  const addToolResult = (at: number, message: Extract<TraceMessage, { role: 'tool' }>) => {
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i]!;
      if (step.source !== 'agent') continue;
      const matches = step.tool_calls?.some((call) => call.tool_call_id === message.toolCallId);
      if (!matches) continue;
      step.observation ??= { results: [] };
      step.observation.results.push({
        source_call_id: message.toolCallId,
        content: message.content,
      });
      return;
    }
    push({
      timestamp: iso(at),
      source: 'system',
      message: message.content,
      extra: { added_by: 'gezel', unmatched_tool_call_id: message.toolCallId },
    });
  };

  for (const event of opts.events) {
    if (event.kind === 'model_call') {
      pending.push(event);
      continue;
    }
    if (event.kind === 'compaction') {
      flushUnanswered(event.at);
      push({
        timestamp: iso(event.at),
        source: 'system',
        message: `Earlier messages were summarized to fit the model's context; later model calls see this summary in their place:\n\n${event.summary}`,
        extra: { added_by: 'gezel', kind: 'compaction', replaced_messages: event.replacedMessages },
      });
      continue;
    }
    if (event.kind === 'turn_end') {
      flushUnanswered(event.at);
      lastOutcome = event;
      awaitingRequest = true;
      turnOpen = false;
      continue;
    }
    const message = event.message;
    if (message.role === 'assistant') {
      const toolCalls = message.toolCalls?.map((call) => ({
        tool_call_id: call.id,
        function_name: call.name,
        arguments: toolArguments(call.arguments),
      }));
      agentStep(event.at, message.content, toolCalls);
      continue;
    }
    if (message.role === 'tool') {
      flushUnanswered(event.at);
      addToolResult(event.at, message);
      continue;
    }
    flushUnanswered(event.at);
    if (message.role === 'user' && awaitingRequest) {
      awaitingRequest = false;
      turnOpen = true;
      lastOutcome = null;
      push({ timestamp: iso(event.at), source: 'user', message: message.content });
      continue;
    }
    // The system prompt, or a note the runtime sent as a user message mid-turn.
    push({
      timestamp: iso(event.at),
      source: 'system',
      message: message.content,
      ...(message.role === 'user' ? { extra: { added_by: 'gezel', wire_role: 'user' } } : {}),
    });
  }
  const lastAt = opts.events.at(-1)?.at ?? Date.now();
  flushUnanswered(lastAt);
  if (steps.length === 0) {
    push({
      timestamp: iso(lastAt),
      source: 'system',
      message: 'Nothing was recorded for this session.',
    });
  }

  const metrics = steps.flatMap((step) => (step.metrics ? [step.metrics] : []));
  const total = (field: keyof AtifMetrics): number | undefined => {
    const values = metrics.flatMap((m) => (m[field] === undefined ? [] : [m[field]!]));
    return values.length > 0 ? values.reduce((a, b) => a + b, 0) : undefined;
  };
  const totalPrompt = total('prompt_tokens');
  const totalCompletion = total('completion_tokens');
  const totalCached = total('cached_tokens');
  const partial = turnOpen;
  return {
    schema_version: ATIF_SCHEMA_VERSION,
    ...(opts.sessionId ? { session_id: opts.sessionId } : {}),
    agent: {
      name: opts.agent.name,
      version: opts.agent.version,
      ...(modelName ? { model_name: modelName } : {}),
    },
    steps,
    final_metrics: {
      ...(totalPrompt !== undefined ? { total_prompt_tokens: totalPrompt } : {}),
      ...(totalCompletion !== undefined ? { total_completion_tokens: totalCompletion } : {}),
      ...(totalCached !== undefined ? { total_cached_tokens: totalCached } : {}),
      total_steps: steps.length,
    },
    extra: {
      partial,
      ...(lastOutcome ? { outcome: lastOutcome.outcome } : {}),
      ...(lastOutcome?.error ? { error: lastOutcome.error } : {}),
    },
  };
}
