import type { WireTranscriptEntry } from './provider-contract.js';

/** The parts of an engine's chat message a transcript is made of. */
export interface TranscriptSourceMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ReadonlyArray<{ id: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
  reasoning_content?: string;
  images?: readonly unknown[];
  attachments?: readonly unknown[];
}

/**
 * The transcript part of a session's message list (everything after its
 * leading system bands) in the `priorMessages` shape a session constructor
 * turns straight back into the same messages. That round trip is the point:
 * a session reseeded from this renders the prompt tokens the engine last
 * cached.
 *
 * `undefined` when the list cannot round-trip: images (base64 would bloat a
 * saved transcript, and vision state is never reused), a system message past
 * the leading bands, or a tool result with no call id.
 */
export function wireTranscriptOf(
  messages: readonly TranscriptSourceMessage[],
): WireTranscriptEntry[] | undefined {
  let start = 0;
  while (start < messages.length && messages[start]!.role === 'system') start++;
  const out: WireTranscriptEntry[] = [];
  for (const message of messages.slice(start)) {
    if (message.role === 'system') return undefined;
    if (message.images?.length || message.attachments?.length) return undefined;
    if (message.role === 'tool') {
      if (!message.tool_call_id) return undefined;
      out.push({ role: 'tool', content: message.content ?? '', toolCallId: message.tool_call_id });
      continue;
    }
    const reasoning = message.reasoning_content ? { reasoning: message.reasoning_content } : {};
    if (message.role === 'assistant' && message.tool_calls && message.tool_calls.length > 0) {
      out.push({
        role: 'assistant',
        content: message.content ?? '',
        toolCalls: message.tool_calls.map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        })),
        ...reasoning,
      });
      continue;
    }
    out.push({ role: message.role, content: message.content ?? '', ...reasoning });
  }
  return out;
}
