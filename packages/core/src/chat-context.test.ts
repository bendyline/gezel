import { describe, expect, it } from 'vitest';
import { modelContextMessages, modelContextStart } from './chat-context.js';
import { sessionSummary } from './runtime/entities.js';
import type { ChatMessage } from './schemas/gezel.js';
import type { ChatSession } from './schemas/session.js';

const at = '2026-12-02T10:00:00.000Z';
const user = (content: string): ChatMessage => ({ role: 'user', content, at });
const reply = (content: string): ChatMessage => ({ role: 'assistant', content, at });
const summary = (content: string): ChatMessage => ({
  role: 'assistant',
  content,
  at,
  synthetic: 'compaction-summary',
});

describe('modelContextStart', () => {
  it('is the whole thread when nothing was compacted', () => {
    const messages = [user('a'), reply('b')];
    expect(modelContextStart(messages)).toBe(0);
    expect(modelContextMessages(messages)).toEqual(messages);
    expect(modelContextStart([])).toBe(0);
  });

  it('starts at the last summary, wherever earlier ones sit', () => {
    const messages = [
      user('opening'),
      reply('first answer'),
      summary('first'),
      user('kept'),
      summary('second'),
      user('newest'),
    ];
    expect(modelContextStart(messages)).toBe(4);
    expect(modelContextMessages(messages).map((m) => m.content)).toEqual(['second', 'newest']);
  });

  it('reads a thread from a build that replaced what it summarized', () => {
    const messages = [summary('only'), user('kept'), reply('answer')];
    expect(modelContextStart(messages)).toBe(0);
  });
});

describe('sessionSummary transcriptTokens', () => {
  it('counts what the model is shown, not the log behind the boundary', () => {
    const session = {
      id: 's1',
      gezelId: 'ada',
      projectId: 'default',
      title: 'Thread',
      providerName: 'llama-cpp',
      createdAt: at,
      lastActivityAt: at,
      providerState: {},
      messages: [
        user('x'.repeat(4_000)),
        reply('y'.repeat(4_000)),
        summary('s'.repeat(400)),
        user('z'.repeat(400)),
      ],
    } as unknown as ChatSession;

    const listed = sessionSummary(session);

    expect(listed.transcriptTokens).toBe(200);
    expect(listed.lastHumanActivityAt).toBe(at);
  });
});
