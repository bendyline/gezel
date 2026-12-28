/**
 * Asks Home for the conversation rather than for whichever tab it is on. The
 * app menu's Chat and a "needs your input" notification both mean the Meester
 * chat, and Home opens on its greeting.
 *
 * Home may be hidden (KeepAliveHost tears its effects down) or still loading
 * when it is asked, so the request waits for Home's next mount effect as well
 * as being announced to one that is already listening.
 */
const HOME_CHAT_EVENT = 'gezel:home-chat';

/** A request older than this was abandoned and must not steer a later visit. */
const PENDING_TTL_MS = 10_000;

let requestedAt: number | null = null;

export function requestHomeChat(): void {
  requestedAt = Date.now();
  window.dispatchEvent(new Event(HOME_CHAT_EVENT));
}

/** Runs `open` for a waiting request, and for each one that follows. */
export function onHomeChatRequest(open: () => void): () => void {
  const answer = () => {
    if (requestedAt === null) return;
    const fresh = Date.now() - requestedAt <= PENDING_TTL_MS;
    requestedAt = null;
    if (fresh) open();
  };
  answer();
  window.addEventListener(HOME_CHAT_EVENT, answer);
  return () => window.removeEventListener(HOME_CHAT_EVENT, answer);
}
