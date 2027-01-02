import type { OpenRouterStatus } from '@bendyline/gezel';
import { useSyncExternalStore } from 'react';
import { apiErrorMessage } from '../api-error.js';
import { api } from '../api.js';
import { OAuthCancelledError } from './connector-link.js';

/**
 * Spending limit suggested on OpenRouter's page. The person can change it
 * there before the key is made, and OpenRouter enforces it, not Gezel.
 */
export const SUGGESTED_LIMIT_USD = 10;

/** How long Gezel listens for the browser. The daemon allows the same. */
export const SIGN_IN_MINUTES = 30;

/** A sign-in under way. The fields arrive once Gezel is listening. */
export interface SignInAttempt {
  /** Where OpenRouter sends the browser back to, such as `localhost:51234`. */
  returnsTo?: string;
  /** OpenRouter's page for this attempt, for a person who closed it. */
  page?: string;
}

/** Whether this window can catch the browser coming back from OpenRouter. */
export function canReturnFromBrowser(): boolean {
  const shell = window.__GEZEL__;
  return Boolean(shell?.mailOAuthListen && shell.mailOAuthAwait);
}

function inPlainWords(error: string): string {
  if (/denied/i.test(error)) return 'OpenRouter did not give Gezel access. You can try again.';
  if (/timed out|expired/i.test(error)) {
    return `Gezel stopped waiting, because the sign-in was not finished within ${SIGN_IN_MINUTES} minutes. Close that OpenRouter page and sign in again.`;
  }
  if (error === 'replaced') return 'A newer sign-in to OpenRouter took over from this one.';
  return error;
}

/**
 * Sign in through the desktop shell's own listener: OpenRouter sends the
 * browser back to this computer with a code, which the daemon trades for a
 * key. The key itself never reaches this page.
 */
export async function signInWithOpenRouter(
  signal: AbortSignal,
  onListening?: (attempt: SignInAttempt) => void,
): Promise<OpenRouterStatus> {
  const shell = window.__GEZEL__;
  if (!shell?.mailOAuthListen || !shell.mailOAuthAwait) {
    throw new Error('Signing in this way needs the Gezel desktop app.');
  }
  // OpenRouter accepts a return to this computer only by the name `localhost`.
  const { requestId, redirectUri } = await shell.mailOAuthListen({
    localhost: true,
    only: 'openrouter',
    waitMs: SIGN_IN_MINUTES * 60_000,
  });
  const stopWaiting = () => void shell.mailOAuthCancel?.(requestId)?.catch(() => {});
  signal.addEventListener('abort', stopWaiting, { once: true });
  try {
    if (signal.aborted) {
      stopWaiting();
      throw new OAuthCancelledError();
    }
    const { signInId, authorizeUrl } = await api.startOpenRouterSignIn({
      redirectUri,
      limitUsd: SUGGESTED_LIMIT_USD,
    });
    if (signal.aborted) throw new OAuthCancelledError();
    onListening?.({ returnsTo: new URL(redirectUri).host, page: authorizeUrl });
    const result = await shell.mailOAuthAwait(requestId, authorizeUrl);
    if (signal.aborted) throw new OAuthCancelledError();
    if ('error' in result) throw new Error(inPlainWords(result.error));
    return await api.completeOpenRouterSignIn({
      signInId,
      code: result.code,
      state: result.state,
    });
  } catch (err) {
    stopWaiting();
    throw err;
  } finally {
    signal.removeEventListener('abort', stopWaiting);
  }
}

interface Running {
  attempt: SignInAttempt;
  controller: AbortController;
  done: Promise<OpenRouterStatus>;
}

/**
 * The one sign-in this window has under way. It outlives the Settings screen:
 * each attempt listens on a port of its own, so ending one because the person
 * looked elsewhere would leave OpenRouter's open page with nowhere to return.
 */
let running: Running | null = null;
/**
 * Why the last sign-in failed, until another begins or a key is saved. The
 * browser takes minutes, so the person is often on another screen by then, and
 * a failure told only to the Settings page was never seen.
 */
let failure: string | null = null;
const watchers = new Set<() => void>();
const changed = () => {
  for (const watcher of watchers) watcher();
};
const failed = (err: unknown) => {
  if (!(err instanceof OAuthCancelledError)) failure = apiErrorMessage(err);
};

/** Start signing in, or join the sign-in already under way. */
export function beginOpenRouterSignIn(): Promise<OpenRouterStatus> {
  if (running) return running.done;
  const controller = new AbortController();
  const ended = (err?: unknown) => {
    if (running?.controller !== controller) return;
    running = null;
    if (err !== undefined) failed(err);
    changed();
  };
  const done = signInWithOpenRouter(controller.signal, (attempt) => {
    if (running?.controller !== controller) return;
    running = { ...running, attempt };
    changed();
  }).then(
    (status) => {
      ended();
      return status;
    },
    (err) => {
      ended(err);
      throw err;
    },
  );
  failure = null;
  running = { attempt: {}, controller, done };
  changed();
  return done;
}

/** Finish with the code the person pasted, where nothing can listen for it. */
export async function finishOpenRouterSignIn(
  signInId: string,
  code: string,
): Promise<OpenRouterStatus> {
  failure = null;
  changed();
  try {
    return await api.completeOpenRouterSignIn({ signInId, code });
  } catch (err) {
    failed(err);
    changed();
    throw err;
  }
}

/** The sign-in under way, for a screen opened after it began. */
export const openRouterSignInUnderWay = (): Promise<OpenRouterStatus> | undefined => running?.done;

/** End the sign-in under way and close its port. Another can start at once. */
export function cancelOpenRouterSignIn(): void {
  const ending = running;
  running = null;
  failure = null;
  ending?.controller.abort();
  changed();
}

const watch = (watcher: () => void) => {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
};

export function useOpenRouterSignIn(): SignInAttempt | null {
  return useSyncExternalStore(watch, () => running?.attempt ?? null);
}

/** Why the last sign-in failed, whichever screen was open when it did. */
export function useOpenRouterSignInFailure(): string | null {
  return useSyncExternalStore(watch, () => failure);
}
