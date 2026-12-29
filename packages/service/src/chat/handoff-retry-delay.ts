import {
  isCapacityDeniedError,
  isEngineBusyError,
} from '@bendyline/gezel-inference/internal/providers/native/capacity-broker';
import { OpenRouterRequestError } from '../providers/openrouter/errors.js';

/**
 * How long a handoff waits before its second and third send when the engine
 * refused the turn instead of running it.
 *
 * A refusal means the request never reached a model: the engine was still
 * unloading another model, or was busy serving one. Three sends 40 ms apart
 * all met the same refusal, and the task paused for help 0.7 s before the
 * memory it wanted came free (default/2, 2026-11-09). The provider pool now
 * waits for a teardown it started itself; this covers what it cannot see,
 * such as another program releasing the graphics card.
 */
const ENGINE_REFUSAL_RETRY_DELAYS_MS: readonly number[] = [2_000, 8_000];

/**
 * OpenRouter's request already waited out the short ones (`fetch.ts`). Its
 * limits on free models are per minute, so the last wait covers one.
 */
const OPENROUTER_RETRY_DELAYS_MS: readonly number[] = [20_000, 65_000];

// A refusal rewrapped on its way up keeps the pool's wording but not its code.
// Both wordings: the pool's, and NOT_ENOUGH_MEMORY_MESSAGE from a context plan.
const ENGINE_REFUSAL_MESSAGE_RE =
  /^(?:There is )?not enough (?:graphics |unified |free )?memory\b/i;

/** Whether `err` is the engine declining to start a turn, as opposed to a turn that failed. */
export function isEngineRefusal(err: unknown): boolean {
  if (isEngineBusyError(err)) return true;
  if (isCapacityDeniedError(err)) {
    // A model already running with too small a window needs an engine
    // restart; waiting does not change it.
    return (err as { reason?: unknown }).reason !== 'resident-below-minimum';
  }
  const message = err instanceof Error ? err.message : String(err);
  return ENGINE_REFUSAL_MESSAGE_RE.test(message.trim());
}

/** Milliseconds to wait after failed send number `attempt` (1-based); 0 for a turn that ran and failed. */
export function handoffRetryDelayMs(err: unknown, attempt: number): number {
  const delays = isEngineRefusal(err)
    ? ENGINE_REFUSAL_RETRY_DELAYS_MS
    : isOpenRouterWait(err)
      ? OPENROUTER_RETRY_DELAYS_MS
      : [];
  return delays[Math.min(Math.max(attempt, 1), delays.length) - 1] ?? 0;
}

/** The model, or the company serving it, is busy or down: it passes on its own. */
function isOpenRouterWait(err: unknown): boolean {
  return (
    err instanceof OpenRouterRequestError &&
    (err.kind === 'busy' || err.kind === 'unavailable' || err.kind === 'unreachable')
  );
}
