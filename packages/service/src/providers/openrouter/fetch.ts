/**
 * The one fetch every request to OpenRouter goes through.
 *
 * - The key rides only on requests to openrouter.ai, and redirects are
 *   refused, so nothing can carry it elsewhere.
 * - Released builds add the headers that credit Gezel.
 * - A failure becomes an error a person can act on (`OpenRouterRequestError`),
 *   after a short retry when OpenRouter says the wait is short.
 */
import { createLogger } from '@bendyline/gezel';
import { tryParseContextOverflow } from '@bendyline/gezel/local-loop';
import { OPENROUTER_ORIGIN, openRouterAttribution } from './attribution.js';
import { OpenRouterRequestError, describeOpenRouterFailure } from './errors.js';

const log = createLogger('openrouter');

/** Attempts after the first, for a failure that asks for a short wait. */
const MAX_RETRIES = 2;
/** A longer wait is the person's to decide on, not a turn's to sit through. */
const MAX_RETRY_WAIT_MS = 15_000;
const DEFAULT_RETRY_WAIT_MS = 1_500;

export interface OpenRouterFetchOptions {
  apiKey: string;
  baseFetch?: typeof fetch;
  /** Test seams. */
  version?: string;
  sleep?: (ms: number, signal?: AbortSignal | null) => Promise<void>;
}

function abortableSleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('The request was stopped.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

function modelOf(init: RequestInit | undefined): string | undefined {
  if (typeof init?.body !== 'string') return undefined;
  // The model leads every body Gezel writes; parsing megabytes of transcript
  // to name it in an error is not worth it.
  return /"model":"([^"\\]{1,200})"/.exec(init.body.slice(0, 4_096))?.[1];
}

function shouldRetry(err: OpenRouterRequestError): boolean {
  return err.kind === 'busy' || err.kind === 'unavailable';
}

export function createOpenRouterFetch(opts: OpenRouterFetchOptions): typeof fetch {
  const baseFetch: typeof fetch = opts.baseFetch ?? ((input, init) => fetch(input, init));
  const sleep = opts.sleep ?? abortableSleep;
  const attribution = openRouterAttribution(opts.version);

  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== OPENROUTER_ORIGIN) {
      throw new OpenRouterRequestError('other', 'Refused to send an OpenRouter key elsewhere.');
    }
    const headers = new Headers(init?.headers ?? {});
    headers.set('authorization', `Bearer ${opts.apiKey}`);
    for (const [name, value] of Object.entries(attribution)) headers.set(name, value);

    for (let attempt = 0; ; attempt += 1) {
      let res: Response;
      try {
        res = await baseFetch(url.toString(), { ...init, headers, redirect: 'manual' });
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || (err as Error)?.name === 'TimeoutError') {
          throw err;
        }
        throw new OpenRouterRequestError(
          'unreachable',
          "Can't reach OpenRouter. Check this computer's internet connection and try again.",
          {},
          { cause: err },
        );
      }
      if (res.ok) return res;
      const body = await res.text().catch(() => '');
      // The turn loop shortens the conversation and resends for this one, so it
      // gets the answer as it came.
      if (res.status === 400 && tryParseContextOverflow(body)) {
        return new Response(body, { status: res.status, headers: res.headers });
      }
      const failure = describeOpenRouterFailure({
        status: res.status,
        body,
        headers: res.headers,
        model: modelOf(init),
      });
      const wait = failure.details.retryAfterMs ?? DEFAULT_RETRY_WAIT_MS * (attempt + 1);
      if (attempt >= MAX_RETRIES || !shouldRetry(failure) || wait > MAX_RETRY_WAIT_MS) {
        throw failure;
      }
      log.info(
        `[openrouter] ${failure.kind} (${res.status}); retry ${attempt + 1}/${MAX_RETRIES} in ${wait} ms`,
      );
      await sleep(wait, init?.signal);
    }
  }) as typeof fetch;
}
