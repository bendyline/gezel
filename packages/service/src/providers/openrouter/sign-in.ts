/**
 * Signing in to OpenRouter (OAuth with PKCE). The person approves on
 * OpenRouter's page; the page hands back a one-time code; this exchanges the
 * code for a key and stores it. The key never reaches the app's page.
 *
 * `return` mode: the desktop app listens on this computer and OpenRouter sends
 * the browser back to it. `code` mode: there is no listener (a browser, a
 * container), so OpenRouter shows the code and the person pastes it.
 */
import { randomUUID } from 'node:crypto';
import type {
  OpenRouterSignInCompleteRequest,
  OpenRouterSignInStartRequest,
  OpenRouterSignInStartResponse,
} from '@bendyline/gezel';
import { createPkce, randomState } from '../../connectors/oauth.js';
import type { OpenRouterAccount } from './account.js';
import { OPENROUTER_API_ROOT, OPENROUTER_ORIGIN, openRouterAttribution } from './attribution.js';
import { OpenRouterRequestError, parseOpenRouterErrorBody } from './errors.js';

/**
 * How long a person has on OpenRouter's page. Making an account and adding
 * credit takes a while, and the app listens for the same 30 minutes. The code
 * comes at the end and has OpenRouter's own limit of ten minutes.
 */
const SIGN_IN_TTL_MS = 30 * 60_000;
const MAX_PENDING = 8;
const EXCHANGE_TIMEOUT_MS = 30_000;

export class OpenRouterSignInError extends Error {
  readonly isActionable = true;
  constructor(
    message: string,
    readonly status: 400 | 409 = 400,
  ) {
    super(message);
    this.name = 'OpenRouterSignInError';
  }
}

interface PendingSignIn {
  verifier: string;
  state: string;
  mode: 'return' | 'code';
  startedAt: number;
}

/** Only the app's own listener on this computer may receive a code. */
function loopbackRedirect(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OpenRouterSignInError('That return address is not valid.');
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'http:' || !loopback || !url.port || url.username || url.password) {
    throw new OpenRouterSignInError('Sign-in can only return to Gezel on this computer.');
  }
  return url;
}

export interface OpenRouterSignInOptions {
  account: Pick<OpenRouterAccount, 'assertAllowed' | 'keepIssuedKey'>;
  baseFetch?: typeof fetch;
  now?: () => number;
}

export class OpenRouterSignIn {
  private readonly pending = new Map<string, PendingSignIn>();
  private readonly now: () => number;

  constructor(private readonly opts: OpenRouterSignInOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(request: OpenRouterSignInStartRequest): OpenRouterSignInStartResponse {
    this.dropExpired();
    while (this.pending.size >= MAX_PENDING) {
      this.pending.delete(this.pending.keys().next().value as string);
    }
    const { verifier, challenge } = createPkce();
    const state = randomState();
    const url = new URL('/auth', OPENROUTER_ORIGIN);
    if (request.redirectUri) {
      url.searchParams.set('callback_url', loopbackRedirect(request.redirectUri).toString());
    }
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    url.searchParams.set('key_label', 'Gezel');
    if (request.limitUsd !== undefined) {
      url.searchParams.set('limit', String(request.limitUsd));
    }
    const signInId = randomUUID();
    const mode = request.redirectUri ? 'return' : 'code';
    this.pending.set(signInId, { verifier, state, mode, startedAt: this.now() });
    return { signInId, authorizeUrl: url.toString(), mode };
  }

  async complete(request: OpenRouterSignInCompleteRequest): Promise<void> {
    this.dropExpired();
    const pending = this.pending.get(request.signInId);
    if (!pending) {
      throw new OpenRouterSignInError('This sign-in took too long. Start it again.', 409);
    }
    // A code that came back without our state was not asked for by this app.
    const stateMatches = request.state === pending.state;
    if (pending.mode === 'return' ? !stateMatches : request.state !== undefined && !stateMatches) {
      this.pending.delete(request.signInId);
      throw new OpenRouterSignInError(
        'The answer did not match this sign-in, so Gezel ignored it. Start it again.',
      );
    }
    // Before the exchange: a key made after this was refused would be orphaned.
    await this.opts.account.assertAllowed();
    const key = await this.exchange(request.code.trim(), pending.verifier);
    this.pending.delete(request.signInId);
    await this.opts.account.keepIssuedKey(key);
  }

  private async exchange(code: string, verifier: string): Promise<string> {
    const send = this.opts.baseFetch ?? fetch;
    let res: Response;
    try {
      res = await send(`${OPENROUTER_API_ROOT}/auth/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...openRouterAttribution() },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
        redirect: 'manual',
        signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      });
    } catch (err) {
      throw new OpenRouterRequestError(
        'unreachable',
        "Can't reach OpenRouter. Check this computer's internet connection and try again.",
        {},
        { cause: err },
      );
    }
    const body = await res.text().catch(() => '');
    if (!res.ok) {
      throw new OpenRouterSignInError(
        res.status === 400 || res.status === 403
          ? 'OpenRouter did not accept that code. Codes work once and for ten minutes. Start the sign-in again.'
          : `OpenRouter could not finish the sign-in${describe(body)}. Try again in a minute.`,
      );
    }
    let key: unknown;
    try {
      key = (JSON.parse(body) as { key?: unknown }).key;
    } catch {
      key = undefined;
    }
    if (typeof key !== 'string' || key.length === 0) {
      throw new OpenRouterSignInError(
        'OpenRouter answered without a key. Start the sign-in again.',
      );
    }
    return key;
  }

  private dropExpired(): void {
    const cutoff = this.now() - SIGN_IN_TTL_MS;
    for (const [id, signIn] of this.pending) {
      if (signIn.startedAt < cutoff) this.pending.delete(id);
    }
  }
}

function describe(body: string): string {
  const { message } = parseOpenRouterErrorBody(body);
  return message ? ` (${message.replace(/\s+/g, ' ').slice(0, 160)})` : '';
}
