import { type ProviderName, isLocalProvider } from '@bendyline/gezel';

export const OLLAMA_TURN_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const CLOUD_TURN_TIMEOUT_MS = 2 * 60 * 60 * 1000;

/**
 * The turn limit for a `/v1` caller, matching ChatManager's own. A route that
 * passes none gets the engine's 120 s default, which cuts a local model off while
 * tokens are still arriving. Idle watchdogs and the request's abort signal are
 * what end a stalled or abandoned turn.
 */
export function callerOwnedTurnTimeoutMs(provider: ProviderName): number {
  return isLocalProvider(provider) || provider === 'remote'
    ? OLLAMA_TURN_TIMEOUT_MS
    : CLOUD_TURN_TIMEOUT_MS;
}
