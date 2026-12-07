import type { ChatEventEnvelope } from '@bendyline/gezel';

/** The event types `updateActiveTraySessions` reads; the tray subscribes to only these. */
export const TRAY_ACTIVITY_EVENT_TYPES = ['user_message', 'done', 'error'] as const;

/**
 * Fold one global chat event into the set of sessions currently doing work.
 * Returns true only when the tray's idle/working state changed, so delta and
 * tool bursts do not cause redundant native-image updates.
 */
export function updateActiveTraySessions(
  activeSessions: Set<string>,
  envelope: ChatEventEnvelope,
): boolean {
  const wasWorking = activeSessions.size > 0;
  if (envelope.event.type === 'user_message') {
    activeSessions.add(envelope.sessionId);
  } else if (envelope.event.type === 'done' || envelope.event.type === 'error') {
    activeSessions.delete(envelope.sessionId);
  }
  return wasWorking !== activeSessions.size > 0;
}

export function waitForTrayActivityRetry(signal: AbortSignal): Promise<void> {
  return new Promise((resolveRetry) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolveRetry();
    };
    const timer = setTimeout(finish, 1_500);
    signal.addEventListener('abort', finish, { once: true });
  });
}
