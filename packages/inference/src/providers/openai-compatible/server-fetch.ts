/**
 * The one fetch every request to a model server goes through.
 *
 * - The API key rides as `Authorization: Bearer <key>` only on requests to the
 *   origin the person configured, and is stripped from any other.
 * - Redirects are refused, never followed: a 3xx could move the key's next
 *   request to an address the person never named.
 * - A confirmed self-signed certificate is pinned: only that certificate is
 *   trusted for the server (hostname not checked, since such certificates
 *   rarely name the host), so a different one fails.
 * - Transport failures, a refused key and a refused redirect become errors a
 *   person can act on (`isActionable`), naming the server, never the key.
 */
import { type ClosableFetch, createPinnedFetch } from '../../remotes/pinned-fetch.js';

export interface ModelServerFetchOptions {
  /** The person's name for the server, used in error messages. */
  serverName: string;
  /** The API root; its origin is the only one the key is sent to. */
  baseUrl: string;
  apiKey?: string | undefined;
  /** PEM of a self-signed certificate the person confirmed. */
  certificatePem?: string | undefined;
  /** What requests go out through when no certificate is pinned. */
  baseFetch: typeof fetch;
  /** Test seam replacing {@link createPinnedFetch}. */
  createPinned?: (pem: string) => typeof fetch;
}

export type ModelServerFetchFailure =
  | 'unreachable'
  | 'certificate-untrusted'
  | 'certificate-changed'
  | 'key-refused'
  | 'redirect-refused'
  | 'tool-calling-off';

/** A request failure the person can act on. Never carries the key. */
export class ModelServerRequestError extends Error {
  readonly isActionable = true;
  constructor(
    readonly failure: ModelServerFetchFailure,
    message: string,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ModelServerRequestError';
  }
}

const CERTIFICATE_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_SIGNATURE_FAILURE',
]);

const UNREACHABLE_CODES: Record<string, string> = {
  ECONNREFUSED: 'nothing is listening on that port',
  ENOTFOUND: 'that name does not resolve on this network',
  EAI_AGAIN: 'that name does not resolve on this network',
  EHOSTUNREACH: 'that address cannot be reached from here',
  ENETUNREACH: 'that address cannot be reached from here',
  EHOSTDOWN: 'the computer at that address is not answering',
  ETIMEDOUT: 'the connection timed out',
  UND_ERR_CONNECT_TIMEOUT: 'the connection timed out',
  ECONNRESET: 'the connection was closed',
  UND_ERR_SOCKET: 'the connection was closed',
  EPROTO: 'the server did not complete a secure connection',
};

/** The deepest `code` on an error's cause chain. */
export function errorCode(err: unknown): string | undefined {
  let found: string | undefined;
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') found = code;
    current = (current as { cause?: unknown }).cause;
  }
  return found;
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

function urlOf(input: Parameters<typeof fetch>[0]): URL {
  if (typeof input === 'string') return new URL(input);
  if (input instanceof URL) return input;
  return new URL((input as Request).url);
}

/**
 * A transport failure in words a person can act on: unreachable (and why), a
 * certificate not yet trusted, or one that changed since it was confirmed.
 * An abort passes through untouched.
 */
export function describeModelServerTransportError(
  err: unknown,
  opts: { serverName: string; baseUrl: string; pinned: boolean },
): Error {
  if ((err as Error)?.name === 'AbortError') return err as Error;
  const name = opts.serverName;
  const code = errorCode(err);
  if (code && CERTIFICATE_ERROR_CODES.has(code)) {
    return opts.pinned
      ? new ModelServerRequestError(
          'certificate-changed',
          `The model server "${name}" presented a different certificate from the one you confirmed. If you expected that, test it again in Settings → Model servers.`,
          undefined,
          { cause: err },
        )
      : new ModelServerRequestError(
          'certificate-untrusted',
          `The model server "${name}" uses a certificate Gezel does not trust yet. Test it in Settings → Model servers to confirm it.`,
          undefined,
          { cause: err },
        );
  }
  const reason = code ? UNREACHABLE_CODES[code] : undefined;
  return new ModelServerRequestError(
    'unreachable',
    `Can't reach the model server "${name}" at ${hostOf(opts.baseUrl)}${reason ? `: ${reason}` : ''}. Check that it is running and that this computer can reach it.`,
    undefined,
    { cause: err },
  );
}

export function createModelServerFetch(opts: ModelServerFetchOptions): ClosableFetch {
  const origin = new URL(opts.baseUrl).origin;
  const name = opts.serverName;
  const pinned = opts.certificatePem
    ? (opts.createPinned ?? createPinnedFetch)(opts.certificatePem)
    : null;
  const base = pinned ?? opts.baseFetch;

  const transportError = (err: unknown): Error =>
    describeModelServerTransportError(err, {
      serverName: name,
      baseUrl: opts.baseUrl,
      pinned: pinned !== null,
    });

  const serverFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = urlOf(input);
    const headers = new Headers(init?.headers ?? {});
    if (opts.apiKey && url.origin === origin) {
      headers.set('authorization', `Bearer ${opts.apiKey}`);
    } else {
      headers.delete('authorization');
    }
    let res: Response;
    try {
      res = await base(url.toString(), { ...init, headers, redirect: 'manual' });
    } catch (err) {
      throw transportError(err);
    }
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      await res.body?.cancel().catch(() => {});
      throw new ModelServerRequestError(
        'redirect-refused',
        `The model server "${name}" tried to send the request on to another address, which Gezel does not follow. Use the address the server's API answers on.`,
        res.status,
      );
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      throw new ModelServerRequestError(
        'key-refused',
        opts.apiKey
          ? `The model server "${name}" refused the API key. Check the key in Settings → Model servers.`
          : `The model server "${name}" needs an API key. Add it in Settings → Model servers.`,
        res.status,
      );
    }
    return res;
  }) as ClosableFetch;
  serverFetch.close = async (closeOpts) => {
    const closable = pinned as Partial<ClosableFetch> | null;
    if (closable?.close) await closable.close(closeOpts);
  };
  return serverFetch;
}
