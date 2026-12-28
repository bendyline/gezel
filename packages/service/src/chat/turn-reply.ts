import type { ChatMessage, ToolCallImage } from '@bendyline/gezel';
import { collectMadePictures } from './relayed-images.js';

/**
 * What a finished turn says back to the gezel that asked for it.
 *
 * One turn can hold several assistant messages: a gate or a nudge prompts the
 * gezel again inside the same send, so only the last one is its answer. That
 * last pass often just writes the missing file and says nothing, so an empty
 * answer falls back to the latest words of the same turn, and the pictures
 * come from every pass.
 */
export function turnReply(
  messages: readonly ChatMessage[],
  reply: ChatMessage,
): { text: string; pictures: ToolCallImage[] } {
  const end = messages.lastIndexOf(reply);
  let start = end;
  while (start > 0 && messages[start - 1]?.role === 'assistant') start -= 1;
  const passes = end < 0 ? [reply] : messages.slice(start, end + 1);
  const spoken = [...passes]
    .reverse()
    .find(
      (message) => (message === reply || !message.synthetic) && message.content.trim().length > 0,
    );
  return {
    text: spoken?.content ?? '',
    pictures: collectMadePictures({ toolCalls: passes.flatMap((m) => m.toolCalls ?? []) }),
  };
}
