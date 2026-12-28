import type { ChatMessage } from '@bendyline/gezel';
import { describe, expect, it } from 'vitest';
import { turnReply } from './turn-reply.js';

const message = (
  role: ChatMessage['role'],
  content: string,
  over: Partial<ChatMessage> = {},
): ChatMessage => ({ role, content, at: '2026-12-01T09:00:00.000Z', ...over });

const drew = (path: string): Pick<ChatMessage, 'toolCalls'> => ({
  toolCalls: [
    {
      name: 'generate_image',
      durationMs: 1,
      success: true,
      images: [{ path, mimeType: 'image/png' }],
    },
  ],
});

describe('turnReply', () => {
  it('answers with the last message of the turn, not the claim a gate rejected', () => {
    const reply = message('assistant', 'The file is written now.');
    const thread = [
      message('user', 'Write it.'),
      message('assistant', 'I wrote report.md.'),
      reply,
    ];
    expect(turnReply(thread, reply).text).toBe('The file is written now.');
  });

  it('falls back to the latest words of the same turn when the last pass said nothing', () => {
    const reply = message('assistant', '  ');
    const thread = [
      message('user', 'Earlier question'),
      message('assistant', 'Earlier answer'),
      message('user', 'Write it.'),
      message('assistant', 'Here is what I found.'),
      message('assistant', '[Inspector stepped in]', { synthetic: 'keurmeester-notice' }),
      reply,
    ];
    expect(turnReply(thread, reply).text).toBe('Here is what I found.');
    expect(turnReply([message('user', 'Earlier'), ...thread.slice(1, 3), reply], reply).text).toBe(
      '',
    );
  });

  it('collects the pictures of every pass of the turn and of no other turn', () => {
    const reply = message('assistant', 'Done.', drew('generated/b.png'));
    const thread = [
      message('user', 'Earlier'),
      message('assistant', 'Earlier picture', drew('generated/old.png')),
      message('user', 'Draw two.'),
      message('assistant', 'One so far.', drew('generated/a.png')),
      reply,
    ];
    expect(turnReply(thread, reply).pictures.map((picture) => picture.path)).toEqual([
      'generated/a.png',
      'generated/b.png',
    ]);
  });

  it('reads a reply that is not in the loaded thread on its own', () => {
    const reply = message('assistant', 'A picture.', drew('generated/c.png'));
    expect(turnReply([message('user', 'Other')], reply)).toMatchObject({
      text: 'A picture.',
      pictures: [{ path: 'generated/c.png' }],
    });
  });
});
