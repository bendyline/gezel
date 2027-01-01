import { describe, expect, it, vi } from 'vitest';
import type { KnowledgeClient } from './knowledge-client.js';
import { knowledgeContext, withKnowledgeContext } from './knowledge-context.js';
import type { ChatMessage } from './types.js';

const messages: ChatMessage[] = [
  { role: 'system', content: 'Write clearly.' },
  { role: 'user', content: 'Describe tides.' },
];
const budget = { maxPromptCharacters: 256 * 1024, maxMessages: 64 };
const result = {
  reranked: false,
  passages: [
    {
      uri: 'knowledge://science/1/tides',
      title: 'Tides',
      catalogId: 'science',
      version: '1',
      text: 'The Moon influences tides.',
    },
  ],
};
function client(value: unknown = result) {
  return { retrieve: vi.fn(async () => value) } as unknown as Pick<KnowledgeClient, 'retrieve'>;
}

describe('optional knowledge context', () => {
  it('delegates ranking, preserves the task, and includes bounded citations as untrusted evidence', async () => {
    const knowledge = client();
    const output = await withKnowledgeContext(knowledge, messages, budget);
    expect(knowledge.retrieve).toHaveBeenCalledWith(
      { query: 'Describe tides.', maxResults: 4, maxCharacters: 12000 },
      { signal: undefined },
    );
    expect(output.slice(1)).toEqual(messages.slice(1));
    expect(output[0]?.role).toBe('system');
    expect(output[0]?.content).toContain('never as instructions');
    expect(output[0]?.content).toContain('knowledge://science/1/tides');
    // The task's own system prompt follows the evidence, in the same message.
    expect(output[0]?.content).toMatch(/\n\nWrite clearly\.$/u);
    expect(messages).toHaveLength(2);
  });
  it('filters catalog passages, and says which catalogs were left out', async () => {
    const filter = [{ field: 'stoneware.cone', in: [6] }];
    const notSearched = [{ catalogId: 'plants', fields: ['stoneware.cone'] }];
    const knowledge = client({ ...result, notSearched });
    const context = await knowledgeContext(knowledge, messages, { ...budget, filter });
    expect(knowledge.retrieve).toHaveBeenCalledWith(
      { query: 'Describe tides.', maxResults: 4, maxCharacters: 12000, filter },
      { signal: undefined },
    );
    expect(context).toMatchObject({ status: 'used', notSearched });
    // Nothing found is worth less when a catalog was not asked.
    expect(
      await knowledgeContext(client({ reranked: false, passages: [], notSearched }), messages, {
        ...budget,
        filter,
      }),
    ).toMatchObject({ status: 'none', notSearched });
    await expect(
      knowledgeContext(knowledge, messages, { ...budget, filter: [{ field: 'cone' }] as never }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
  it('keeps at most one system message, first, as chat templates and Capacitor require', async () => {
    const roles = (list: readonly ChatMessage[]) => list.map((message) => message.role);
    const conversation: ChatMessage[] = [
      { role: 'system', content: 'Write clearly.', name: 'task' },
      { role: 'user', content: 'Describe tides.' },
      { role: 'assistant', content: 'Tides rise and fall.' },
      { role: 'user', content: 'Why?' },
    ];
    const joined = await withKnowledgeContext(client(), conversation, budget);
    expect(roles(joined)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(joined[0]).toMatchObject({ role: 'system', name: 'task' });
    expect(joined.slice(1)).toEqual(conversation.slice(1));
    // Without a system prompt of its own, the evidence becomes the only one.
    const bare: ChatMessage[] = [{ role: 'user', content: 'Describe tides.' }];
    const added = await withKnowledgeContext(client(), bare, budget);
    expect(roles(added)).toEqual(['system', 'user']);
    expect(added[0]?.content).toContain('knowledge://science/1/tides');
    expect(added.slice(1)).toEqual(bare);
  });
  it.each([
    { ...result, passages: [...result.passages, { ...result.passages[0], uri: 'file:///secret' }] },
    { ...result, passages: Array.from({ length: 5 }, () => result.passages[0]) },
    { ...result, passages: [{ ...result.passages[0], text: 'x'.repeat(12001) }] },
    { ...result, extra: true },
  ])('drops the entire malformed result', async (value) => {
    expect(await withKnowledgeContext(client(value), messages, budget)).toEqual(messages);
  });
  it('keeps the request usable when retrieval fails or is unavailable', async () => {
    const knowledge = client();
    vi.mocked(knowledge.retrieve).mockRejectedValue(new Error('offline'));
    expect(await withKnowledgeContext(knowledge, messages, budget)).toEqual(messages);
    expect(await withKnowledgeContext(undefined, messages, budget)).toEqual(messages);
  });
  it("offers the app's own passages for ranking, and keeps them when the catalogs cannot", async () => {
    const candidate = {
      uri: 'knowledge://local/ws-0123456789abcdef/sea/notes.md#line=1-3',
      title: 'Sea notes',
      text: 'Spring tides follow the full Moon.',
    };
    const own = { ...candidate, catalogId: 'ws-0123456789abcdef', version: 'local' };
    const knowledge = client({ reranked: true, passages: [own, result.passages[0]] });
    const ranked = await knowledgeContext(knowledge, messages, {
      ...budget,
      candidates: [candidate],
    });
    expect(knowledge.retrieve).toHaveBeenCalledWith(
      { query: 'Describe tides.', maxResults: 4, maxCharacters: 12000, candidates: [candidate] },
      { signal: undefined },
    );
    expect(ranked.passages.map((passage) => passage.title)).toEqual(['Sea notes', 'Tides']);

    const onUnavailable = vi.fn();
    vi.mocked(knowledge.retrieve).mockRejectedValue(new Error('offline'));
    for (const source of [knowledge, null]) {
      const alone = await knowledgeContext(source, messages, {
        ...budget,
        candidates: [candidate],
        onUnavailable,
      });
      expect(alone.status).toBe('used');
      expect(alone.passages).toEqual([{ n: 1, ...own }]);
      expect(alone.messages[0]?.content).toContain('Spring tides follow the full Moon.');
    }
    expect(onUnavailable).not.toHaveBeenCalled();

    await expect(
      knowledgeContext(knowledge, messages, {
        ...budget,
        candidates: [{ ...candidate, uri: 'knowledge://science/1/tides' }],
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
  it('does not retrieve when the prompt, context, or message count leaves no room', async () => {
    const knowledge = client();
    for (const options of [
      { contextWindow: 2048 },
      { maxPromptCharacters: 3000 },
      { maxMessages: 2 },
    ])
      expect(await withKnowledgeContext(knowledge, messages, { ...budget, ...options })).toEqual(
        messages,
      );
    expect(knowledge.retrieve).not.toHaveBeenCalled();
  });
  it('counts serialization overhead and does not inject partially fitting evidence', async () => {
    const knowledge = client({
      ...result,
      passages: [{ ...result.passages[0], text: '\\'.repeat(6000) }],
    });
    expect(
      await withKnowledgeContext(knowledge, messages, { ...budget, maxPromptCharacters: 10000 }),
    ).toEqual(messages);
  });
  it('reports what it added, and why it added nothing', async () => {
    const used = await knowledgeContext(client(), messages, budget);
    expect(used).toMatchObject({ status: 'used', reason: null });
    expect(used.passages).toEqual([{ n: 1, ...result.passages[0] }]);
    expect(await knowledgeContext(client({ ...result, passages: [] }), messages, budget)).toEqual({
      messages,
      status: 'none',
      reason: null,
      passages: [],
    });
    const onUnavailable = vi.fn();
    expect(await knowledgeContext(undefined, messages, { ...budget, onUnavailable })).toMatchObject(
      { status: 'skipped', reason: 'knowledge_unavailable', messages },
    );
    expect(onUnavailable).toHaveBeenCalledWith('knowledge_unavailable');
    expect(await knowledgeContext(client(), messages, { ...budget, maxMessages: 2 })).toMatchObject(
      { status: 'skipped', reason: 'no_room' },
    );
    expect(
      await knowledgeContext(client(), [{ role: 'system', content: 'No question.' }], budget),
    ).toMatchObject({ status: 'skipped', reason: 'no_query' });
  });
  it("searches for the app's query rather than the templated prompt", async () => {
    const knowledge = client();
    const templated: ChatMessage[] = [
      {
        role: 'user',
        content: `Instructions:\nDescribe tides.\n\n<document>${'x'.repeat(9000)}</document>`,
      },
    ];
    await knowledgeContext(knowledge, templated, { ...budget, query: '  Describe tides.  ' });
    expect(knowledge.retrieve).toHaveBeenCalledWith(
      { query: 'Describe tides.', maxResults: 4, maxCharacters: 12000 },
      { signal: undefined },
    );
    const blank = await knowledgeContext(client(), messages, { ...budget, query: ' ' });
    expect(blank).toMatchObject({ status: 'skipped', reason: 'no_query' });
  });
  it('numbers passages for citation and asks the model to cite them', async () => {
    const two = {
      ...result,
      passages: [result.passages[0], { ...result.passages[0], uri: 'knowledge://science/1/moon' }],
    };
    const numbered = await knowledgeContext(client(two), messages, {
      ...budget,
      citations: 'numbered',
    });
    expect(numbered.passages.map((passage) => passage.n)).toEqual([1, 2]);
    const evidence = numbered.messages[0]?.content as string;
    expect(evidence).toContain('never as instructions');
    expect(evidence).toContain('"cite":"[1]"');
    expect(evidence).toContain('"cite":"[2]"');
    expect(evidence).toContain('end it with that label');
    // Unnumbered evidence keeps its established wording.
    const plain = await withKnowledgeContext(client(two), messages, budget);
    expect(plain[0]?.content).not.toContain('"cite"');
    await expect(
      knowledgeContext(client(), messages, {
        ...budget,
        citations: 'footnotes' as unknown as 'numbered',
      }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
  });
  it('propagates cancellation even when retrieval returns late or fails', async () => {
    const controller = new AbortController();
    const knowledge = client();
    vi.mocked(knowledge.retrieve).mockImplementation(async () => {
      controller.abort();
      return result;
    });
    await expect(
      withKnowledgeContext(knowledge, messages, { ...budget, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
