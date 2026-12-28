import type { ToolCallEvent } from '@bendyline/gezel-inference/internal/providers/types';
import { describe, expect, it, vi } from 'vitest';
import { CopilotProvider } from './copilot.js';

type Emit = (name: string, data: Record<string, unknown>) => void;

function toolActivitySdk(run: (emit: Emit) => unknown = runToolsAtOnce): Record<string, unknown> {
  type Event = { data: Record<string, unknown> };
  type Handler = (event: Event) => void;
  const listeners = new Map<string, Set<Handler>>();
  const emit: Emit = (name, data) => {
    for (const listener of listeners.get(name) ?? []) listener({ data });
  };
  const session = {
    sessionId: 'tool-activity-test',
    on(name: string, handler: Handler) {
      const group = listeners.get(name) ?? new Set<Handler>();
      group.add(handler);
      listeners.set(name, group);
      return () => group.delete(handler);
    },
    sendAndWait: async () => run(emit),
    async disconnect() {},
  };
  return {
    approveAll: () => ({ kind: 'approve-once' }),
    CopilotClient: class {
      async start() {}
      async stop() {}
      async createSession() {
        return session;
      }
      async resumeSession() {
        return session;
      }
      async listModels() {
        return [];
      }
      async getAuthStatus() {
        return { isAuthenticated: true };
      }
    },
  };
}

function runToolsAtOnce(emit: Emit) {
  emit('tool.execution_start', {
    toolCallId: 'intent-noise',
    toolName: 'report_intent',
    arguments: { intent: 'Using MCP tool call' },
  });
  emit('tool.execution_start', {
    toolCallId: 'intent-phase',
    toolName: 'report_intent',
    arguments: { intent: 'Reviewing the final result' },
  });
  emit('tool.execution_start', {
    toolCallId: 'tool-1',
    toolName: 'gezel-advance_task_step',
    arguments: { ref: 'demo/1' },
  });
  emit('tool.execution_complete', {
    toolCallId: 'tool-1',
    success: true,
  });
  return { data: { content: 'Done.' } };
}

describe('Copilot turn that goes quiet', () => {
  async function sessionRunning(run: (emit: Emit) => unknown) {
    const provider = new CopilotProvider({});
    vi.spyOn(
      provider as unknown as { loadSdk: () => Promise<unknown> },
      'loadSdk',
    ).mockResolvedValue(toolActivitySdk(run));
    return provider.createSession({ systemMessage: 'go' });
  }
  const elapse = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it('waits for a tool that runs longer than the silence limit', async () => {
    vi.useFakeTimers();
    try {
      const session = await sessionRunning(async (emit) => {
        emit('assistant.message_delta', { deltaContent: 'Let me run the tests.' });
        emit('tool.execution_start', { toolCallId: 't', toolName: 'run_package_script' });
        await elapse(90_000);
        emit('tool.execution_complete', { toolCallId: 't', success: true });
        await elapse(1_000);
        return { data: { content: 'All tests pass.' } };
      });
      const reply = session.sendAndWait('run the tests');
      await vi.advanceTimersByTimeAsync(100_000);
      await expect(reply).resolves.toBe('All tests pass.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('still returns the reply when the SDK never reports the end', async () => {
    vi.useFakeTimers();
    try {
      const session = await sessionRunning(async (emit) => {
        emit('assistant.message_delta', { deltaContent: 'All done.' });
        await elapse(3_600_000);
      });
      const reply = session.sendAndWait('go');
      await vi.advanceTimersByTimeAsync(40_000);
      await expect(reply).resolves.toBe('All done.');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Copilot tool activity display', () => {
  it('keeps tool execution transient and emits the concrete Gezel tool name', async () => {
    const provider = new CopilotProvider({});
    vi.spyOn(
      provider as unknown as { loadSdk: () => Promise<unknown> },
      'loadSdk',
    ).mockResolvedValue(toolActivitySdk());
    const toolCalls: ToolCallEvent[] = [];
    const session = await provider.createSession({
      systemMessage: 'go',
      mcpServer: { command: 'node', args: ['server.js'], env: {} },
      onToolCall: (event) => {
        toolCalls.push(event);
      },
    });
    const intents: string[] = [];
    const heartbeats: Array<string | undefined> = [];
    session.onIntent?.((label) => intents.push(label));
    session.onHeartbeat?.((label) => heartbeats.push(label));

    await session.sendAndWait('advance the task');

    expect(intents).toEqual(['Reviewing the final result']);
    expect(heartbeats).toContain('advance task step');
    expect(toolCalls).toMatchObject([
      {
        name: 'advance_task_step',
        args: { ref: 'demo/1' },
        success: true,
      },
    ]);
    await provider.shutdown();
  });
});
