import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { requestDaemonHealth } from '@bendyline/gezel-client/node';
import { GezelApp } from './client.js';
import { GezelSdkError } from './errors.js';
import { personHomeWhileHosting } from './host-home.js';
import { authorizeLocal } from './local.js';
import { notify, sdkError } from './model-manager.js';
import type { ConnectInput, LocalAuthorizedConnection } from './types.js';

/**
 * Why the person's Gezel is not used now.
 *
 * - `not-installed`: it was never opened on this computer.
 * - `not-running`: it was, and is closed now.
 * - `incompatible`: it is older or newer than this app can talk to.
 * - `needs-approval`: it runs, and has to allow this app first, or again.
 * - `declined`, `no-answer`: how the last request for that ended.
 * - `already-connected`: it still lists this app, which lost its permission.
 *   The person disconnects the app in Gezel's settings and connects again.
 * - `switched-off`: its settings let no app use its models.
 * - `failed`: anything else. `message` says what.
 */
export type GezelLinkAway =
  | 'not-installed'
  | 'not-running'
  | 'incompatible'
  | 'needs-approval'
  | 'declined'
  | 'no-answer'
  | 'already-connected'
  | 'switched-off'
  | 'failed';

export type GezelLinkState =
  | { readonly status: 'off' }
  /** Show `verificationCode`: the person types it into Gezel to approve this app. */
  | { readonly status: 'connecting'; readonly verificationCode?: string }
  | { readonly status: 'connected'; readonly version?: string }
  | { readonly status: 'away'; readonly reason: GezelLinkAway; readonly message?: string };

export interface GezelLinkOptions
  extends Pick<ConnectInput, 'appId' | 'appName' | 'iconUrl' | 'approvalTimeoutSec' | 'fetch'> {
  /** Keeps the permission between runs. Anyone who reads it can use the person's models. */
  tokenStorage: Required<NonNullable<ConnectInput['tokenStorage']>>;
  /** Gezel's folder. Default: `GEZEL_HOME`, or `~/.gezel`. */
  home?: string;
  onState?(state: GezelLinkState): void;
  /** How long an absent Gezel stays unasked by `current`. Default 10 seconds. */
  retryAfterMs?: number;
}

/**
 * The person's own Gezel, beside the engines an app has itself.
 *
 * It is there when it is there. Only `connect` can raise a prompt in Gezel;
 * everything else uses the permission that the person gave before, and answers
 * that Gezel is away when it cannot.
 */
export interface GezelLink {
  readonly state: GezelLinkState;
  /** Call it when the person asks to connect, and at no other time. */
  connect(): Promise<GezelLinkState>;
  /**
   * Look now, without ever asking the person. Also finds out that Gezel was closed.
   * Callers share a look, but none is told that Gezel is away by one that began before they asked.
   */
  resume(): Promise<GezelLinkState>;
  /** The connection, or null while Gezel is away or the link is off. Cheap to call often. */
  current(): Promise<GezelApp | null>;
  /** Give the permission back and forget it. Works without Gezel too. */
  disconnect(): Promise<void>;
  /** Let go of the connection and keep the permission. */
  close(): Promise<void>;
}

const AWAY: Readonly<Record<string, GezelLinkAway>> = {
  daemon_incompatible: 'incompatible',
  verification_code_handler_required: 'needs-approval',
  user_denied: 'declined',
  approval_timeout: 'no-answer',
  grant_expired: 'no-answer',
  already_connected: 'already-connected',
  openai_endpoints_disabled: 'switched-off',
};

interface Open {
  app: GezelApp;
  authorization: LocalAuthorizedConnection;
}

/**
 * Gezel writes its settings when it first opens. Its runtime files say less:
 * they go when it closes, and an app that hosts engines itself adds some.
 */
async function wasOpened(home?: string): Promise<boolean> {
  const folder = home ?? process.env.GEZEL_HOME ?? join(homedir(), '.gezel');
  return access(join(folder, 'config.json')).then(
    () => true,
    () => false,
  );
}

export function createGezelLink(options: GezelLinkOptions): GezelLink {
  const { appId, tokenStorage } = options;
  /** Asked each time: the app's own engines can start, and stop, while the link is there. */
  const homeNow = () => options.home ?? personHomeWhileHosting() ?? undefined;
  const retryAfterMs = options.retryAfterMs ?? 10_000;
  let state: GezelLinkState = { status: 'off' };
  let open: Open | null = null;
  let looking: Promise<GezelLinkState> | null = null;
  /** For those who asked while a look was under way: its answer, or that of one more look. */
  let lookingAgain: Promise<GezelLinkState> | null = null;
  let lookedAt = 0;
  /** Moves on when the person connects or disconnects, so that an older answer changes nothing. */
  let era = 0;
  let isClosed = false;

  const publish = (next: GezelLinkState) => {
    const isNew = JSON.stringify(next) !== JSON.stringify(state);
    state = next;
    if (isNew) notify(options.onState, next);
    return next;
  };

  const letGo = async () => {
    const previous = open;
    open = null;
    await previous?.app.close().catch(() => undefined);
    await previous?.authorization.close?.().catch(() => undefined);
  };

  const versionOf = async ({ authorization }: Open): Promise<string | null> => {
    const fetchFn = authorization.fetch ?? globalThis.fetch;
    const { ok, body } = await requestDaemonHealth(authorization.baseUrl, { fetch: fetchFn });
    if (!ok) throw new GezelSdkError('Gezel does not answer', { code: 'daemon_not_running' });
    const { version } = (body ?? {}) as { version?: unknown };
    return typeof version === 'string' ? version : null;
  };

  const awayOf = async (error: unknown): Promise<GezelLinkState> => {
    const { code, message } = sdkError(error);
    if (code === 'daemon_not_running') {
      const isThere = await wasOpened(homeNow());
      return { status: 'away', reason: isThere ? 'not-running' : 'not-installed' };
    }
    const reason = AWAY[code ?? ''] ?? 'failed';
    return { status: 'away', reason, ...(reason === 'failed' ? { message } : {}) };
  };

  const attempt = async (isAsked: boolean): Promise<GezelLinkState> => {
    const own = era;
    const isCurrent = () => own === era && !isClosed;
    const home = homeNow();
    try {
      const authorization = await authorizeLocal({
        appId,
        appName: options.appName,
        scopes: ['openai'],
        requireVerificationCode: true,
        ...(options.iconUrl ? { iconUrl: options.iconUrl } : {}),
        ...(options.approvalTimeoutSec ? { approvalTimeoutSec: options.approvalTimeoutSec } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(home ? { daemon: { home } } : {}),
        tokenStorage: {
          ...tokenStorage,
          // Approved after the person had already given up on it here.
          save: async (id, token) => {
            if (isCurrent()) await tokenStorage.save(id, token);
          },
        },
        ...(isAsked
          ? {
              onVerificationCode: (verificationCode) => {
                if (isCurrent()) publish({ status: 'connecting', verificationCode });
              },
            }
          : {}),
      });
      const found: Open = { app: new GezelApp(authorization), authorization };
      if (!isCurrent()) {
        if (isAsked) await found.app.revokeMyToken(appId).catch(() => undefined);
        await found.app.close().catch(() => undefined);
        return state;
      }
      await letGo();
      open = found;
      const version = await versionOf(found);
      return isCurrent()
        ? publish({ status: 'connected', ...(version ? { version } : {}) })
        : state;
    } catch (error) {
      const away = await awayOf(error);
      if (!isCurrent()) return state;
      await letGo();
      return publish(away);
    } finally {
      lookedAt = Date.now();
    }
  };

  const look = async (): Promise<GezelLinkState> => {
    if (open) {
      const own = era;
      try {
        const version = await versionOf(open);
        // Also notices a permission that was taken back in Gezel's settings.
        await open.app.models();
        if (own !== era) return state;
        lookedAt = Date.now();
        return publish({ status: 'connected', ...(version ? { version } : {}) });
      } catch {
        // Closed, or started again at another address: find out which.
        if (own !== era) return state;
        await letGo();
      }
    }
    return attempt(false);
  };

  const joinLook = (): Promise<GezelLinkState> => {
    looking ??= look().finally(() => {
      looking = null;
    });
    return looking;
  };

  /** Gezel can open just after a look found nothing, and nobody may ask again for a long time. */
  const lookAfter = async (earlier: Promise<GezelLinkState>): Promise<GezelLinkState> => {
    const own = era;
    const found = await earlier.finally(() => {
      lookingAgain = null;
    });
    if (own !== era) return state;
    return found.status === 'away' ? joinLook() : found;
  };

  const resume = (): Promise<GezelLinkState> => {
    if (isClosed || state.status === 'connecting') return Promise.resolve(state);
    if (!looking) return joinLook();
    lookingAgain ??= lookAfter(looking);
    return lookingAgain;
  };

  return {
    get state() {
      return state;
    },

    async connect() {
      if (isClosed) return state;
      era += 1;
      publish({ status: 'connecting' });
      return attempt(true);
    },

    resume,

    async current() {
      if (open && state.status === 'connected') return open.app;
      if (isClosed || state.status !== 'away') return null;
      if (Date.now() - lookedAt < retryAfterMs) return null;
      await joinLook();
      return open?.app ?? null;
    },

    async disconnect() {
      era += 1;
      const app = open?.app ?? null;
      publish({ status: 'off' });
      try {
        await app?.revokeMyToken(appId).catch(() => undefined);
      } finally {
        await tokenStorage.delete(appId);
        await letGo();
      }
    },

    async close() {
      isClosed = true;
      era += 1;
      await letGo();
    },
  };
}
