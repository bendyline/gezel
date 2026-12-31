import { type RequestListener, type Server, createServer } from 'node:http';

/**
 * The listener a browser sign-in returns to. It answers only on this computer.
 *
 * Most services accept `http://127.0.0.1:<port>/callback`. OpenRouter documents
 * only `http://localhost:<port>`, and a browser may take `localhost` to mean
 * either `127.0.0.1` or `::1`, so that spelling listens on both. Where IPv6 is
 * off there is only the one address to answer on.
 */
export interface LoopbackListener {
  port: number;
  redirectUri: string;
  /** Stop answering, let an answer under way finish, and resolve once the port is free. */
  close(): Promise<void>;
}

export type LoopbackHost = '127.0.0.1' | 'localhost';

const ATTEMPTS = 5;
/** Long enough for the closing page to reach the browser, short enough for a retry to wait on. */
const FINISH_MS = 1_000;
const NO_IPV6 = new Set(['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EINVAL']);

const errorCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

function listen(handler: RequestListener, port: number, address: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(handler);
    server.once('error', reject);
    server.listen({ port, host: address, ipv6Only: address === '::1' }, () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    const drop = setTimeout(() => server.closeAllConnections(), FINISH_MS);
    server.close(() => {
      clearTimeout(drop);
      resolve();
    });
    server.closeIdleConnections();
  });
}

function listener(servers: Server[], host: LoopbackHost, port: number): LoopbackListener {
  return {
    port,
    redirectUri: `http://${host}:${port}/callback`,
    close: async () => {
      await Promise.all(servers.map(closeServer));
    },
  };
}

export async function listenOnLoopback(
  handler: RequestListener,
  { port, host = '127.0.0.1' }: { port?: number; host?: LoopbackHost } = {},
): Promise<LoopbackListener> {
  for (let attempt = 1; ; attempt += 1) {
    const v4 = await listen(handler, port ?? 0, '127.0.0.1');
    const address = v4.address();
    const bound = typeof address === 'object' && address ? address.port : 0;
    if (host !== 'localhost') return listener([v4], host, bound);
    try {
      return listener([v4, await listen(handler, bound, '::1')], host, bound);
    } catch (err) {
      if (NO_IPV6.has(errorCode(err) ?? '')) return listener([v4], host, bound);
      await closeServer(v4);
      // Another program holds this number on `::1` and could be handed the
      // answer, so take a different one. A fixed port has no other to take.
      if (port !== undefined || errorCode(err) !== 'EADDRINUSE' || attempt >= ATTEMPTS) throw err;
    }
  }
}
