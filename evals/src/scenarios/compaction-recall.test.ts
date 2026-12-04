import { describe, expect, it } from 'vitest';
import type { EvalContext, EvalScenario, SuccessCheckResult } from '../types.ts';
import {
  PLANT_PROMPT,
  PROBE_PROMPT,
  RECALL_FACTS,
  compactionRecallControlScenario,
  compactionRecallNeedlesScenario,
  compactionRecallPressureScenario,
  compactionRecallResummaryScenario,
  compactionRecallSummaryScenario,
  gradeRecall,
  meetingNotes,
} from './compaction-recall.ts';

const ALL_FOUR =
  '1) HERON-42\n2) nautical miles\n3) the Calder API, because its terms forbid caching\n4) March 14';

interface FakeMessage {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  synthetic?: string;
  warnings?: string[];
  toolCalls?: Array<{ name: string }>;
}

/**
 * One thread behind the four client calls the scenario makes. Every send is
 * answered at once; `answer` decides what the model says and may attach a
 * runtime notice to the reply.
 */
function fakeThread(opts: {
  answer: (
    message: string,
    sends: number,
  ) => { content: string; warnings?: string[]; toolCalls?: Array<{ name: string }> };
  contextWindow?: number;
  summary?: string;
  refuseCompaction?: string;
}) {
  let clock = Date.now();
  const tick = () => new Date(++clock + 1_000).toISOString();
  const session: {
    id: string;
    messages: FakeMessage[];
    compactionCount?: number;
    contextWindow?: number;
    contextEstimatedTokens?: number;
  } = { id: 's1', messages: [], contextWindow: opts.contextWindow };
  let sends = 0;
  const client = {
    listChatSessions: async () => ({ sessions: [{ id: 's1' }] }),
    getChatSession: async () => structuredClone(session),
    sendChatMessage: async (_gezelId: string, body: { message: string }) => {
      sends++;
      session.messages.push({ role: 'user', content: body.message, at: tick() });
      const reply = opts.answer(body.message, sends);
      session.messages.push({ role: 'assistant', at: tick(), ...reply });
      if (session.contextWindow) {
        const chars = session.messages.reduce((n, m) => n + m.content.length, 0);
        session.contextEstimatedTokens = Math.ceil(chars / 4);
      }
      return {};
    },
    compactChatSession: async () => {
      if (opts.refuseCompaction) throw new Error(opts.refuseCompaction);
      // As the daemon does it: nothing leaves the thread, the summary goes in
      // after the turns it stands for, and the last six stay below it.
      const tail = session.messages.slice(-6);
      session.messages = [
        ...session.messages.slice(0, -6),
        {
          role: 'assistant',
          content: opts.summary ?? '',
          at: tick(),
          synthetic: 'compaction-summary',
        },
        ...tail,
      ];
      session.compactionCount = (session.compactionCount ?? 0) + 1;
      return {
        compacted: true,
        removedCount: 6,
        compactionCount: session.compactionCount,
        transcriptTokens: 10,
      };
    },
  };
  const ctx: EvalContext = {
    client: client as unknown as EvalContext['client'],
    meesterId: `meester-${Math.random().toString(36).slice(2)}`,
    log: () => {},
    logChanged: () => {},
  };
  return { ctx, session, sends: () => sends };
}

async function runToVerdict(scenario: EvalScenario, ctx: EvalContext): Promise<SuccessCheckResult> {
  await scenario.setup?.(ctx);
  for (let poll = 0; poll < 40; poll++) {
    const result = await scenario.successCheck(ctx);
    if (result.done) return result;
  }
  throw new Error('the scenario never reached a verdict');
}

describe('compaction-recall grader', () => {
  it('finds all four facts however they are phrased', () => {
    expect(gradeRecall(ALL_FOUR).missing).toEqual([]);
    expect(
      gradeRecall(
        'Codename Heron 42. We measure in nautical miles. Caching was forbidden by Calder’s terms. Launch: 14th of March.',
      ).missing,
    ).toEqual([]);
  });

  it('names what is missing', () => {
    const graded = gradeRecall('The codename is HERON-42 and distances are in kilometres.');
    expect(graded.recalled).toEqual(['the codename HERON-42']);
    expect(graded.missing).toEqual([
      'nautical miles',
      'the Calder API and its caching terms',
      'March 14',
    ]);
  });

  it('wants the reason with the rejected API, not the name alone', () => {
    expect(gradeRecall('We decided against the Calder API.').missing).toContain(
      'the Calder API and its caching terms',
    );
  });

  it('plants exactly what it grades, and the filler never repeats it', () => {
    for (const fact of RECALL_FACTS) expect(fact.pattern.test(PLANT_PROMPT)).toBe(true);
    expect(gradeRecall(PROBE_PROMPT).recalled).toEqual([]);
    const notes = meetingNotes(3, 20_000);
    expect(notes.length).toBeGreaterThanOrEqual(20_000);
    expect(gradeRecall(notes).recalled).toEqual([]);
    expect(meetingNotes(3, 20_000)).toBe(notes);
  });
});

describe('compaction-recall control arm', () => {
  it('asks after five unrelated turns and compacts nothing', async () => {
    const thread = fakeThread({
      answer: (message) => ({ content: message === PROBE_PROMPT ? ALL_FOUR : 'Sure.' }),
    });

    const result = await runToVerdict(compactionRecallControlScenario, thread.ctx);

    expect(result).toMatchObject({ done: true, success: true });
    expect(thread.sends()).toBe(7);
    expect(thread.session.compactionCount).toBeUndefined();
  });
});

describe('compaction-recall side channels', () => {
  it('is inconclusive when the model saves the facts instead of holding them', async () => {
    const thread = fakeThread({
      answer: (message) =>
        message === PLANT_PROMPT
          ? { content: 'Saved.', toolCalls: [{ name: 'save_memory' }] }
          : { content: ALL_FOUR },
    });

    const result = await runToVerdict(compactionRecallControlScenario, thread.ctx);

    expect(result).toMatchObject({ done: true, success: false });
    expect(result.done && result.reason).toContain('inconclusive: the model called save_memory');
    expect(thread.sends()).toBe(1);
  });
});

describe('compaction-recall summary arm', () => {
  it('passes when the summary kept the facts', async () => {
    const thread = fakeThread({
      summary: `[Earlier in this conversation, summarized to fit the model context:\n\n${ALL_FOUR}]`,
      answer: (message) => ({ content: message === PROBE_PROMPT ? ALL_FOUR : 'Sure.' }),
    });

    const result = await runToVerdict(compactionRecallSummaryScenario, thread.ctx);

    expect(result).toMatchObject({
      done: true,
      success: true,
      diagnostics: { arm: 'summary', compactedBy: 'summary' },
    });
    // The person's thread still holds the opening turn; the model's view does not.
    const boundary = thread.session.messages.findIndex((m) => m.synthetic === 'compaction-summary');
    const plantAt = thread.session.messages.findIndex((m) => m.content === PLANT_PROMPT);
    expect(plantAt).toBe(0);
    expect(boundary).toBeGreaterThan(plantAt);
  });

  it('fails, naming the lost fact, when the model can no longer answer', async () => {
    const thread = fakeThread({
      summary: '[Earlier in this conversation, summarized to fit the model context:\n\n- chat]',
      answer: (message) => ({
        content:
          message === PROBE_PROMPT ? 'HERON-42, nautical miles, and Calder for caching.' : 'Sure.',
      }),
    });

    const result = await runToVerdict(compactionRecallSummaryScenario, thread.ctx);

    expect(result).toMatchObject({ done: true, success: false });
    expect(result.done && result.reason).toContain('recalled 3/4');
    expect(result.done && result.reason).toContain('missing March 14');
  });

  it('reports a refused compaction instead of grading an uncompacted thread', async () => {
    const thread = fakeThread({
      refuseCompaction: 'This thread’s model keeps its own history',
      answer: () => ({ content: ALL_FOUR }),
    });

    const result = await runToVerdict(compactionRecallSummaryScenario, thread.ctx);

    expect(result).toMatchObject({ done: true, success: false });
    expect(result.done && result.reason).toContain('could not be compacted');
  });
});

describe('compaction-recall resummary arm', () => {
  it('compacts, pastes six long notes, compacts again, then asks', async () => {
    const thread = fakeThread({
      summary: `[Earlier in this conversation, summarized to fit the model context:\n\n${ALL_FOUR}]`,
      answer: (message) => ({ content: message === PROBE_PROMPT ? ALL_FOUR : 'noted' }),
    });

    const result = await runToVerdict(compactionRecallResummaryScenario, thread.ctx);

    expect(result).toMatchObject({
      done: true,
      success: true,
      diagnostics: { arm: 'resummary', compactions: 2 },
    });
    expect(result.done && result.reason).toContain('compacted by summary x2');
    expect(thread.sends()).toBe(13);
    expect(thread.session.compactionCount).toBe(2);
  });
});

describe('compaction-recall needles arm', () => {
  it('gives four decisions between twelve notes and counts what the runtime did', async () => {
    const sent: string[] = [];
    const thread = fakeThread({
      contextWindow: 32_768,
      answer: (message, sends) => {
        sent.push(message);
        return {
          content: message.startsWith('Between the notes') ? ALL_FOUR : 'noted',
          ...(sends === 6 || sends === 11
            ? {
                warnings: [
                  'Auto-compacted 9 earlier messages in this 32,768-token context window so the current turn could continue.',
                ],
              }
            : {}),
        };
      },
    });

    const result = await runToVerdict(compactionRecallNeedlesScenario, thread.ctx);

    expect(result).toMatchObject({
      done: true,
      success: true,
      diagnostics: {
        arm: 'needles',
        maintenance: { summaries: 0, midTurnFolds: 2, toolCondensations: 0, forcedFits: 0 },
      },
    });
    expect(result.done && result.reason).toContain('0 summaries, 2 mid-turn folds');
    // Opening, twelve notes, four decisions, the question.
    expect(sent).toHaveLength(18);
    const decisions = sent.filter((message) => message.startsWith('Decision for the project'));
    expect(decisions).toHaveLength(4);
    expect(gradeRecall(decisions.join('\n')).missing).toEqual([]);
    // The opening holds none of the facts: they can only come from the decisions.
    expect(gradeRecall(sent[0] ?? '').recalled).toEqual([]);
    expect(sent.indexOf(decisions[0] ?? '')).toBe(3);
  });
});

describe('compaction-recall pressure arm', () => {
  it('pastes notes until the runtime says it compacted, then asks', async () => {
    const thread = fakeThread({
      contextWindow: 16_384,
      answer: (message, sends) => ({
        content: message === PROBE_PROMPT ? ALL_FOUR : 'noted',
        ...(sends === 4
          ? {
              warnings: [
                'Auto-compacted 6 earlier messages in this 16,384-token context window so the current turn could continue.',
              ],
            }
          : {}),
      }),
    });

    const result = await runToVerdict(compactionRecallPressureScenario, thread.ctx);

    expect(result).toMatchObject({
      done: true,
      success: true,
      diagnostics: { arm: 'pressure', compactedBy: 'mid-turn', fillersSent: 3 },
    });
  });

  it('is inconclusive when the window never fills', async () => {
    const thread = fakeThread({
      contextWindow: 1_000_000,
      answer: () => ({ content: 'noted' }),
    });

    const result = await runToVerdict(compactionRecallPressureScenario, thread.ctx);

    expect(result).toMatchObject({ done: true, success: false });
    expect(result.done && result.reason).toContain('inconclusive');
    expect(result.done && result.reason).toContain('GEZEL_LLAMA_NUM_CTX');
  });

  it('says so when the thread has no context window to fill', async () => {
    const thread = fakeThread({ answer: () => ({ content: 'noted' }) });

    const result = await runToVerdict(compactionRecallPressureScenario, thread.ctx);

    expect(result.done && result.reason).toContain('reports no context window');
  });
});
