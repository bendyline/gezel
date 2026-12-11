import { describe, expect, it } from 'vitest';
import { type AtifTrajectory, type TrajectoryEvent, buildAtifTrajectory } from './atif.js';

const AGENT = { name: 'gezel', version: '1.2.3', modelName: 'meter/Qwen/Qwen4-35B-A3B' };

/** The checks Harbor's validator makes that a trajectory built here could fail. */
function expectValidAtif(trajectory: AtifTrajectory): void {
  expect(trajectory.schema_version).toBe('ATIF-v1.8');
  expect(trajectory.steps.length).toBeGreaterThan(0);
  trajectory.steps.forEach((step, i) => {
    expect(step.step_id).toBe(i + 1);
    expect(Number.isNaN(Date.parse(step.timestamp ?? ''))).toBe(false);
    if (step.source !== 'agent') {
      for (const field of [
        'model_name',
        'reasoning_effort',
        'reasoning_content',
        'tool_calls',
        'metrics',
      ] as const) {
        expect(step[field], `${field} on a ${step.source} step`).toBeUndefined();
      }
    }
    if (step.source === 'agent' && step.llm_call_count === 0) {
      expect(step.metrics).toBeUndefined();
      expect(step.reasoning_content).toBeUndefined();
    }
    const ids = new Set(step.tool_calls?.map((call) => call.tool_call_id));
    for (const result of step.observation?.results ?? []) {
      if (result.source_call_id !== undefined) expect(ids.has(result.source_call_id)).toBe(true);
    }
  });
  expect(trajectory.final_metrics.total_steps).toBe(trajectory.steps.length);
}

const t0 = Date.parse('2026-12-07T10:00:00Z');

function turn(): TrajectoryEvent[] {
  return [
    { kind: 'message', at: t0, message: { role: 'system', content: 'You are Ada.' } },
    { kind: 'message', at: t0 + 1, message: { role: 'user', content: 'Fix the failing test.' } },
    {
      kind: 'model_call',
      at: t0 + 2,
      durationMs: 900,
      reasoning: 'Look at the test first.',
      finishReason: 'tool_calls',
      usage: { promptTokens: 1200, completionTokens: 40, cachedTokens: 1000 },
    },
    {
      kind: 'message',
      at: t0 + 903,
      message: {
        role: 'assistant',
        content: '',
        toolCalls: [
          { id: 'c1', name: 'run_command', arguments: '{"command":"npm test"}' },
          { id: 'c2', name: 'read_file', arguments: 'not json' },
        ],
      },
    },
    {
      kind: 'message',
      at: t0 + 1500,
      message: { role: 'tool', toolCallId: 'c1', content: '1 failing' },
    },
    {
      kind: 'message',
      at: t0 + 1501,
      message: { role: 'tool', toolCallId: 'c2', content: 'const x = 1;' },
    },
    {
      kind: 'message',
      at: t0 + 1502,
      message: { role: 'user', content: 'Keep going: the test still fails.' },
    },
    {
      kind: 'model_call',
      at: t0 + 1503,
      durationMs: 300,
      usage: { promptTokens: 1300, completionTokens: 20 },
    },
    { kind: 'message', at: t0 + 1803, message: { role: 'assistant', content: 'Fixed it.' } },
    { kind: 'turn_end', at: t0 + 1804, outcome: 'done' },
  ];
}

describe('buildAtifTrajectory', () => {
  it('records a turn as the model saw it', () => {
    const trajectory = buildAtifTrajectory({
      events: turn(),
      agent: AGENT,
      sessionId: 's1',
      reasoningEffort: 'high',
    });
    expectValidAtif(trajectory);
    expect(trajectory.session_id).toBe('s1');
    expect(trajectory.agent).toEqual({
      name: 'gezel',
      version: '1.2.3',
      model_name: AGENT.modelName,
    });
    expect(trajectory.steps.map((s) => s.source)).toEqual([
      'system',
      'user',
      'agent',
      'system',
      'agent',
    ]);

    const [, request, call, note, reply] = trajectory.steps;
    expect(request?.message).toBe('Fix the failing test.');
    expect(call?.reasoning_content).toBe('Look at the test first.');
    expect(call?.reasoning_effort).toBe('high');
    expect(call?.tool_calls).toEqual([
      { tool_call_id: 'c1', function_name: 'run_command', arguments: { command: 'npm test' } },
      {
        tool_call_id: 'c2',
        function_name: 'read_file',
        arguments: { unparsed_arguments: 'not json' },
      },
    ]);
    expect(call?.observation?.results).toEqual([
      { source_call_id: 'c1', content: '1 failing' },
      { source_call_id: 'c2', content: 'const x = 1;' },
    ]);
    expect(call?.metrics).toEqual({
      prompt_tokens: 1200,
      completion_tokens: 40,
      cached_tokens: 1000,
    });
    expect(call?.llm_call_count).toBe(1);
    // The runtime's mid-turn note is not the person's words.
    expect(note?.extra).toEqual({ added_by: 'gezel', wire_role: 'user' });
    expect(reply?.message).toBe('Fixed it.');

    expect(trajectory.final_metrics).toEqual({
      total_prompt_tokens: 2500,
      total_completion_tokens: 60,
      total_cached_tokens: 1000,
      total_steps: 5,
    });
    expect(trajectory.extra).toEqual({ partial: false, outcome: 'done' });
  });

  it('marks a run cut off mid-turn as partial', () => {
    const events = turn().slice(0, 5);
    const trajectory = buildAtifTrajectory({ events, agent: AGENT });
    expectValidAtif(trajectory);
    expect(trajectory.extra?.partial).toBe(true);
  });

  it('keeps model calls whose reply never reached the transcript', () => {
    const events: TrajectoryEvent[] = [
      { kind: 'message', at: t0, message: { role: 'user', content: 'Go.' } },
      {
        kind: 'model_call',
        at: t0 + 1,
        durationMs: 10,
        usage: { promptTokens: 50, completionTokens: 5 },
      },
      { kind: 'turn_end', at: t0 + 20, outcome: 'error', error: 'engine dropped the connection' },
    ];
    const trajectory = buildAtifTrajectory({ events, agent: AGENT });
    expectValidAtif(trajectory);
    expect(trajectory.steps[1]).toMatchObject({ source: 'agent', message: '', llm_call_count: 1 });
    expect(trajectory.steps[1]?.extra).toMatchObject({ no_reply: true });
    expect(trajectory.extra).toEqual({
      partial: false,
      outcome: 'error',
      error: 'engine dropped the connection',
    });
  });

  it('says which replies the runtime wrote and which history was summarized', () => {
    const events: TrajectoryEvent[] = [
      { kind: 'message', at: t0, message: { role: 'user', content: 'Go.' } },
      { kind: 'compaction', at: t0 + 1, replacedMessages: 6, summary: 'Ran the tests twice.' },
      {
        kind: 'message',
        at: t0 + 2,
        message: { role: 'assistant', content: 'Stopped: nothing changed.' },
      },
      {
        kind: 'message',
        at: t0 + 3,
        message: { role: 'tool', toolCallId: 'gone', content: 'late result' },
      },
    ];
    const trajectory = buildAtifTrajectory({ events, agent: AGENT });
    expectValidAtif(trajectory);
    expect(trajectory.steps[1]?.extra).toEqual({
      added_by: 'gezel',
      kind: 'compaction',
      replaced_messages: 6,
    });
    expect(trajectory.steps[1]?.message).toContain('Ran the tests twice.');
    expect(trajectory.steps[2]).toMatchObject({
      source: 'agent',
      llm_call_count: 0,
      extra: { added_by: 'gezel' },
    });
    expect(trajectory.steps[3]).toMatchObject({
      source: 'system',
      extra: { unmatched_tool_call_id: 'gone' },
    });
  });

  it('starts each later turn with the person request', () => {
    const second: TrajectoryEvent[] = [
      { kind: 'message', at: t0 + 5000, message: { role: 'user', content: 'Now add a test.' } },
      { kind: 'model_call', at: t0 + 5001, durationMs: 5 },
      { kind: 'message', at: t0 + 5006, message: { role: 'assistant', content: 'Added.' } },
      { kind: 'turn_end', at: t0 + 5007, outcome: 'done' },
    ];
    const trajectory = buildAtifTrajectory({ events: [...turn(), ...second], agent: AGENT });
    expectValidAtif(trajectory);
    const users = trajectory.steps.filter((s) => s.source === 'user').map((s) => s.message);
    expect(users).toEqual(['Fix the failing test.', 'Now add a test.']);
  });

  it('never returns an empty trajectory', () => {
    const trajectory = buildAtifTrajectory({ events: [], agent: AGENT });
    expectValidAtif(trajectory);
    expect(trajectory.steps).toHaveLength(1);
  });
});
