import {
  GezelClient,
  createTrustingFetch,
  isProcessAlive,
  readRuntime,
} from '@bendyline/gezel-client/node';

interface FollowDaemonDeps {
  readRuntime?: typeof readRuntime;
  isAlive?: (pid: number) => boolean;
  clientFor?: (runtime: { baseUrl: string; token: string; cert: string | null }) => GezelClient;
}

/**
 * A client for the per-user daemon that keeps working after the daemon
 * restarts. Each start picks a new port, certificate and token, so a client
 * built once could only fail from then on.
 *
 * When a request cannot reach the daemon, or the daemon refuses its token, the
 * runtime files are read again and later requests go to the daemon they name.
 * The failed request is not sent again: the old daemon may have acted on it.
 */
export function followLocalDaemon(client: GezelClient, deps: FollowDaemonDeps = {}): GezelClient {
  const read = deps.readRuntime ?? readRuntime;
  const isAlive = deps.isAlive ?? isProcessAlive;
  const clientFor =
    deps.clientFor ??
    (({ baseUrl, token, cert }) =>
      new GezelClient({
        baseUrl,
        token,
        ...(cert ? { fetch: createTrustingFetch({ cert }) } : {}),
      }));
  const firstBaseUrl = client.getBaseUrl();
  let current = client;
  let lookup: Promise<void> | null = null;

  const lookAgain = (): Promise<void> => {
    lookup ??= read()
      .then((runtime) => {
        if (runtime && isAlive(runtime.pid)) current = clientFor(runtime);
      })
      .catch(() => {
        /* the daemon is still coming up; the next failure looks again */
      })
      .finally(() => {
        lookup = null;
      });
    return lookup;
  };

  const followingFetch: typeof fetch = async (input, init) => {
    const target = current;
    const headers = new Headers(init?.headers);
    if (headers.has('authorization')) {
      headers.set('authorization', target.authHeader().Authorization);
    }
    const routed =
      typeof input === 'string' && input.startsWith(firstBaseUrl)
        ? `${target.getBaseUrl()}${input.slice(firstBaseUrl.length)}`
        : input;
    let response: Response;
    try {
      response = await target.getFetch()(routed, { ...init, headers });
    } catch (err) {
      if (!init?.signal?.aborted) await lookAgain();
      throw err;
    }
    if (response.status === 401) await lookAgain();
    return response;
  };

  return new GezelClient({
    baseUrl: firstBaseUrl,
    token: client.authHeader().Authorization.replace(/^Bearer /, ''),
    fetch: followingFetch,
  });
}
