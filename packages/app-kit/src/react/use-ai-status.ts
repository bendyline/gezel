import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiHost, AiStatus } from '../port/types.js';

const STATUS_UNAVAILABLE: AiStatus = {
  kind: 'error',
  error: { code: 'unknown', message: 'AI status is unavailable.' },
  retryable: true,
};

/**
 * The live AI status, plus `recheck` to ask the host again. A control that
 * stays mounted for the app's life rechecks when it is about to show the
 * status, so an answer the host has since revised never sticks. Null until
 * the host first answers.
 */
export function useLiveAiStatus(host: AiHost): {
  readonly status: AiStatus | null;
  readonly recheck: () => void;
} {
  const [status, setStatus] = useState<AiStatus | null>(null);
  /** The host this hook listens to; null once it stops listening. */
  const listening = useRef<AiHost | null>(null);
  /** Counts pushed updates: one newer than a question outranks its answer. */
  const pushes = useRef(0);

  const ask = useCallback((target: AiHost) => {
    const asked = pushes.current;
    const answer = (next: AiStatus) => {
      if (listening.current === target && pushes.current === asked) setStatus(next);
    };
    void target.status().then(answer, () => answer(STATUS_UNAVAILABLE));
  }, []);

  useEffect(() => {
    listening.current = host;
    setStatus(null);
    const unsubscribe = host.onStatus((next) => {
      if (listening.current !== host) return;
      pushes.current += 1;
      setStatus(next);
    });
    ask(host);
    return () => {
      if (listening.current === host) listening.current = null;
      unsubscribe();
    };
  }, [host, ask]);

  const recheck = useCallback(() => ask(host), [host, ask]);
  return { status, recheck };
}

/** The live AI status of a host that may have no AI: null without one, and until it answers. */
export function useOptionalAiStatus(host: AiHost | undefined): AiStatus | null {
  const [status, setStatus] = useState<AiStatus | null>(null);
  useEffect(() => {
    setStatus(null);
    if (!host) return;
    let live = true;
    let pushed = false;
    const unsubscribe = host.onStatus((next) => {
      pushed = true;
      if (live) setStatus(next);
    });
    const initial = (next: AiStatus) => {
      if (live && !pushed) setStatus(next);
    };
    void host.status().then(initial, () => initial(STATUS_UNAVAILABLE));
    return () => {
      live = false;
      unsubscribe();
    };
  }, [host]);
  return host ? status : null;
}

/** AI is off: hosts report unavailable for opt-out exactly while it is. */
export function isAiOptedOut(status: AiStatus | null): boolean {
  return status?.kind === 'unavailable' && status.reason === 'opt-out';
}

/**
 * Whether AI features are offered: AI is on (any status but opt-out), or it
 * is off and the app is inviting the person to turn it on. False while the
 * status is unknown, so nothing appears and then disappears.
 */
export function isAiOffered(status: AiStatus | null, invite: boolean): boolean {
  return invite || (status !== null && !isAiOptedOut(status));
}
