import { describe, expect, it } from 'vitest';
import type { EvalContext } from '../types.ts';
import {
  TOOLS_PROMPT,
  compactionRecallToolsScenario,
  compactionRecallToolsUnnamedScenario,
  notesFile,
  toolsPrompt,
} from './compaction-recall-tools.ts';
import { gradeRecall } from './compaction-recall.ts';

const ALL_FOUR =
  'HERON-42\nnautical miles\nthe Calder API, because its terms forbid caching\nMarch 14';

function contextWith(turn: {
  reply?: string;
  toolCalls?: Array<{ name: string; deliveredResultTruncated?: boolean }>;
  running?: boolean;
}) {
  const written: Array<{ path: string; content: string }> = [];
  const session: {
    id: string;
    turnStartedAt?: string;
    contextWindow: number;
    messages: Array<Record<string, unknown>>;
  } = { id: 's1', contextWindow: 32_768, messages: [] };
  const asked: string[] = [];
  const client = {
    writeProjectArtifact: async (_project: string, path: string, content: string) => {
      written.push({ path, content });
      return { ok: true, path };
    },
    createGezel: async (body: { name: string; role?: string }) => ({
      id: 'reader-1',
      name: body.name,
      role: body.role,
    }),
    sendChatMessage: async (gezelId: string, body: { message: string }) => {
      asked.push(gezelId);
      const at = new Date(Date.now() + 1_000).toISOString();
      session.messages.push({ role: 'user', content: body.message, at });
      if (turn.running) {
        session.turnStartedAt = at;
        return {};
      }
      session.messages.push({
        role: 'assistant',
        content: turn.reply ?? '',
        at: new Date(Date.now() + 2_000).toISOString(),
        toolCalls: turn.toolCalls ?? [],
      });
      return {};
    },
    listChatSessions: async (query: { gezelId: string }) => ({
      sessions: query.gezelId === 'reader-1' ? [{ id: 's1' }] : [],
    }),
    getChatSession: async () => structuredClone(session),
  };
  const ctx: EvalContext = {
    client: client as unknown as EvalContext['client'],
    meesterId: `meester-${Math.random().toString(36).slice(2)}`,
    log: () => {},
    logChanged: () => {},
  };
  return { ctx, written, asked };
}

const reads = (cut: number) =>
  Array.from({ length: 8 }, (_, i) => ({
    name: 'read_artifact',
    ...(i < cut ? { deliveredResultTruncated: true } : {}),
  }));

describe('compaction-recall tools arm', () => {
  it('puts each decision mid-file, in four of the eight files', () => {
    const files = Array.from({ length: 8 }, (_, i) => notesFile(i + 1));
    expect(files.filter((file) => file.includes('DECISION:'))).toHaveLength(4);
    expect(gradeRecall(files.join('\n')).missing).toEqual([]);
    for (const file of files.filter((f) => f.includes('DECISION:'))) {
      const at = file.indexOf('DECISION:') / file.length;
      expect(at).toBeGreaterThan(0.4);
      expect(at).toBeLessThan(0.6);
    }
    expect(gradeRecall(TOOLS_PROMPT).recalled).toEqual([]);
  });

  it('gives the unnamed arm nothing a keyword of the request can find', async () => {
    const words = (text: string) =>
      new Set((text.toLowerCase().match(/[a-z_]+/g) ?? []).filter((word) => word.length >= 4));
    const asked = words(toolsPrompt('tools-unnamed'));
    const files = Array.from({ length: 8 }, (_, i) => notesFile(i + 1, 'tools-unnamed'));
    const planted = files.flatMap((file) => file.split('\n').filter((line) => /^[A-Z]/.test(line)));
    const decisions = planted.filter((line) => !line.startsWith('Item '));

    expect(decisions).toHaveLength(4);
    expect(gradeRecall(decisions.join('\n')).missing).toEqual([]);
    expect(files.join('\n')).not.toContain('DECISION');
    for (const line of decisions) {
      expect([...words(line)].filter((word) => asked.has(word))).toEqual([]);
    }
    expect(gradeRecall(toolsPrompt('tools-unnamed')).recalled).toEqual([]);

    const { ctx, written } = contextWith({ reply: ALL_FOUR, toolCalls: reads(0) });
    await compactionRecallToolsUnnamedScenario.setup?.(ctx);
    expect(written[2]?.content).toContain('nautical miles');
    expect(await compactionRecallToolsUnnamedScenario.successCheck(ctx)).toMatchObject({
      done: true,
      success: true,
      diagnostics: { arm: 'tools-unnamed' },
    });
  });

  it('writes the files, asks once, and passes a reply that has all four', async () => {
    const { ctx, written, asked } = contextWith({ reply: ALL_FOUR, toolCalls: reads(3) });
    await compactionRecallToolsScenario.setup?.(ctx);
    expect(written.map((file) => file.path)).toEqual(
      Array.from({ length: 8 }, (_, i) => `meeting-notes/part-${i + 1}.md`),
    );
    // A small model's Meester has no file reader, so the question goes to a
    // gezel that has one.
    expect(asked).toEqual(['reader-1']);

    const result = await compactionRecallToolsScenario.successCheck(ctx);

    expect(result).toMatchObject({
      done: true,
      success: true,
      diagnostics: { reads: 8, readsCutToFit: 3, contextWindow: 32_768 },
    });
    expect(result.done && result.reason).toContain('8 reads, 3 cut to fit');
  });

  it('names the decisions a reply lost', async () => {
    const { ctx } = contextWith({ reply: 'HERON-42 and nautical miles.', toolCalls: reads(0) });
    await compactionRecallToolsScenario.setup?.(ctx);

    const result = await compactionRecallToolsScenario.successCheck(ctx);

    expect(result).toMatchObject({ done: true, success: false });
    expect(result.done && result.reason).toContain('recalled 2/4');
  });

  it('waits while the turn is running, and is inconclusive if the model saved the answer', async () => {
    const running = contextWith({ running: true });
    await compactionRecallToolsScenario.setup?.(running.ctx);
    expect(await compactionRecallToolsScenario.successCheck(running.ctx)).toEqual({ done: false });

    const saved = contextWith({
      reply: ALL_FOUR,
      toolCalls: [...reads(0), { name: 'save_memory' }],
    });
    await compactionRecallToolsScenario.setup?.(saved.ctx);
    const result = await compactionRecallToolsScenario.successCheck(saved.ctx);
    expect(result.done && result.reason).toContain('inconclusive: the model called save_memory');
  });
});
