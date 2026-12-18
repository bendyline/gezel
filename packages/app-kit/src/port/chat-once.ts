/**
 * One chat request run to completion. Multi-call pipelines await each call's
 * `done` before starting the next: a local model serves one request at a time
 * anyway, and a phone host refuses a second operation until the first has
 * released its lock, which it does only after delivering `done`.
 *
 * Ported from DocBlocks' `Ai/chat-once.ts`.
 */

import type { AiChatEvent, AiChatHandle, AiChatRequest } from './chat.js';
import type { AiError } from './types.js';

/** The part of a host `chatOnce` needs. */
export interface ChatApi {
  chat(request: AiChatRequest, onEvent: (event: AiChatEvent) => void): AiChatHandle;
}

export type ChatOutcome =
  | { readonly kind: 'ok'; readonly text: string; readonly truncated: boolean }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'error'; readonly error: AiError };

/**
 * Run one chat to completion; aborting `signal` cancels it. `onEvent` sees the
 * call's progress and deltas, for a status line; the reply comes from `done`.
 */
export async function chatOnce(
  ai: ChatApi,
  request: AiChatRequest,
  signal?: AbortSignal,
  onEvent?: (event: AiChatEvent) => void,
): Promise<ChatOutcome> {
  if (signal?.aborted) return { kind: 'cancelled' };
  const handle = ai.chat(request, onEvent ?? (() => undefined));
  const abort = () => handle.cancel();
  signal?.addEventListener('abort', abort, { once: true });
  // `onEvent` may abort while `chat` is still emitting, before the listener existed.
  if (signal?.aborted) abort();
  try {
    const result = await handle.done;
    if (signal?.aborted) return { kind: 'cancelled' };
    if (!result.ok) {
      return result.error.code === 'cancelled'
        ? { kind: 'cancelled' }
        : { kind: 'error', error: result.error };
    }
    if (result.value.finishReason === 'cancelled') return { kind: 'cancelled' };
    return {
      kind: 'ok',
      text: result.value.text,
      truncated: result.value.finishReason === 'length',
    };
  } catch (error: unknown) {
    // Every caller shows `message`; what was thrown is a program's words, kept for diagnosis.
    const detail = (error instanceof Error ? error.message : String(error)).slice(0, 2_000);
    return {
      kind: 'error',
      error: {
        code: 'unknown',
        message: 'AI couldn’t finish this request. Try again.',
        ...(detail ? { detail } : {}),
      },
    };
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
