/**
 * Sign-ins waiting for the browser to come back to this computer.
 *
 * `listen` opens a listener and says where it answers, `wait` opens the sign-in
 * page and resolves with what the page sent back, and `cancel` ends either.
 * Each one closes its port when it is answered, canceled, replaced or out of
 * time, so a port never lingers.
 */
import { randomUUID } from 'node:crypto';
import type { RequestListener } from 'node:http';
import { type LoopbackListener, listenOnLoopback } from './oauth-loopback.js';

export interface OAuthListenOptions {
  /**
   * For services that match the return address exactly (X, Meta): the connector
   * manifest declares it. Absent, the OS picks one (RFC 8252 loopback).
   */
  port?: number;
  /** Spell the address `localhost` instead of `127.0.0.1` (OpenRouter). */
  localhost?: boolean;
  /** A name for this sign-in. Starting another with the same name ends this one. */
  only?: string;
  /** How long to wait for the browser. */
  waitMs?: number;
}

export type OAuthAnswer = { code: string; state: string } | { error: string };

interface Pending {
  listener: LoopbackListener;
  only?: string;
  answer: Promise<OAuthAnswer>;
  end: (answer: OAuthAnswer) => Promise<void>;
}

const DEFAULT_WAIT_MS = 5 * 60_000;
const MAX_WAIT_MS = 60 * 60_000;

/**
 * The page reports what happened here, not "connected": Gezel still has to
 * trade the code before anything is.
 */
function closingPage(error: string | null, code: string | null): string {
  const [heading, detail] = error
    ? ['Sign-in was not completed', 'Return to Gezel to try again.']
    : code
      ? ['Sign-in received', 'You can close this tab and return to Gezel to finish connecting.']
      : ['Something went wrong', 'The sign-in page returned without an authorization code.'];
  return `<!doctype html><meta charset="utf-8"><title>Gezel</title><body style="font-family:system-ui;padding:3rem;text-align:center"><h2>${heading}</h2><p>${detail}</p></body>`;
}

export class OAuthReturns {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly browser: {
      isSafe: (url: string) => boolean;
      open: (url: string) => Promise<void>;
    },
  ) {}

  async listen(opts: OAuthListenOptions = {}): Promise<{ requestId: string; redirectUri: string }> {
    const { port, only } = opts;
    if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
      throw new Error('OAuth redirect port must be an integer between 1024 and 65535.');
    }
    // An abandoned sign-in may still hold this exact port, or still answer a
    // page the person has given up on. Waiting for it to close keeps the
    // listen below from racing the release.
    for (const earlier of [...this.pending.values()]) {
      if (port !== undefined && earlier.listener.port === port) {
        await earlier.end({ error: 'cancelled' });
      } else if (only !== undefined && earlier.only === only) {
        await earlier.end({ error: 'replaced' });
      }
    }

    const requestId = randomUUID();
    let settle!: (answer: OAuthAnswer) => void;
    const answer = new Promise<OAuthAnswer>((resolve) => {
      settle = resolve;
    });
    const onRequest: RequestListener = (req, res) => {
      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1');
      } catch {
        res.statusCode = 400;
        res.end('bad request');
        return;
      }
      if (url.pathname !== '/callback') {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(closingPage(error, code));
      if (error) settle({ error });
      else if (code) settle({ code, state: url.searchParams.get('state') ?? '' });
      else settle({ error: 'no authorization code in redirect' });
    };
    const listener = await listenOnLoopback(onRequest, {
      ...(port !== undefined ? { port } : {}),
      ...(opts.localhost ? { host: 'localhost' as const } : {}),
    }).catch((err: NodeJS.ErrnoException) => {
      throw err.code === 'EADDRINUSE' && port !== undefined
        ? new Error(`port ${port} is in use by another app — close it and retry, or wait a moment`)
        : err;
    });

    const end = async (last: OAuthAnswer): Promise<void> => {
      clearTimeout(expiry);
      this.pending.delete(requestId);
      settle(last);
      await listener.close();
    };
    const waitMs = Math.min(Math.max(opts.waitMs ?? DEFAULT_WAIT_MS, 1), MAX_WAIT_MS);
    const expiry = setTimeout(
      () => void end({ error: 'timed out waiting for authorization' }),
      waitMs,
    );
    expiry.unref?.();
    this.pending.set(requestId, { listener, answer, end, ...(only ? { only } : {}) });
    return { requestId, redirectUri: listener.redirectUri };
  }

  async wait(requestId: string, authUrl: string): Promise<OAuthAnswer> {
    const signIn = this.pending.get(requestId);
    if (!signIn) return { error: 'oauth session not found (it may have expired)' };
    let answer: OAuthAnswer;
    try {
      if (this.browser.isSafe(authUrl)) {
        await this.browser.open(authUrl);
        answer = await signIn.answer;
      } else {
        answer = { error: 'refusing to open an unsafe authorization URL' };
      }
    } catch (err) {
      answer = { error: err instanceof Error ? err.message : String(err) };
    }
    void signIn.end(answer);
    return answer;
  }

  cancel(requestId: string): void {
    void this.pending.get(requestId)?.end({ error: 'cancelled' });
  }
}
