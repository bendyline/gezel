import type { OpenRouterStatus } from '@bendyline/gezel';
import { api } from '../api.js';
import { OAuthCancelledError } from './connector-link.js';

/**
 * Spending limit suggested on OpenRouter's page. The person can change it
 * there before the key is made, and OpenRouter enforces it, not Gezel.
 */
export const SUGGESTED_LIMIT_USD = 10;

/** Whether this window can catch the browser coming back from OpenRouter. */
export function canReturnFromBrowser(): boolean {
  const shell = window.__GEZEL__;
  return Boolean(shell?.mailOAuthListen && shell.mailOAuthAwait);
}

function inPlainWords(error: string): string {
  if (/denied/i.test(error)) return 'OpenRouter did not give Gezel access. You can try again.';
  if (/timed out/i.test(error)) return 'The sign-in was not finished in time. You can try again.';
  return error;
}

/**
 * Sign in through the desktop shell's own listener: OpenRouter sends the
 * browser back to this computer with a code, which the daemon trades for a
 * key. The key itself never reaches this page.
 */
export async function signInWithOpenRouter(signal: AbortSignal): Promise<OpenRouterStatus> {
  const shell = window.__GEZEL__;
  if (!shell?.mailOAuthListen || !shell.mailOAuthAwait) {
    throw new Error('Signing in this way needs the Gezel desktop app.');
  }
  // OpenRouter accepts a return to this computer only by the name `localhost`.
  const { requestId, redirectUri } = await shell.mailOAuthListen({ localhost: true });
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
