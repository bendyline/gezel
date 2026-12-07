import { createLogger } from '@bendyline/gezel';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { validateSourceOffThread } from '../blocking/pool.js';
import { filterMcpChildEnv } from './mcp-bridge.js';
import {
  type InMemoryMcpServerSpec,
  type McpServerSpec,
  type StdioMcpServerSpec,
  isStdioSpec,
} from './mcp-spec.js';

const log = createLogger('mcp-host');

/**
 * Where gezel's own tool server runs for a session the daemon bridges:
 * `inproc` hosts it in the daemon (`createGezelServer`), `child` starts the
 * `gezel-mcp` process as before. A child cost ~140 MB for each live session,
 * most of it a second copy of the schema graph the daemon already holds
 * (docs/footprint.md). Claude Code, Codex, Copilot and the harness start
 * their own child regardless; this only decides the daemon's bridges.
 */
export function toolServerHost(env: NodeJS.ProcessEnv = process.env): 'inproc' | 'child' {
  return env.GEZEL_MCP_HOST === 'inproc' ? 'inproc' : 'child';
}

/** The stdio spec of gezel's own tool server, which this host can run in-process. */
export function isGezelToolServerSpec(spec: McpServerSpec): spec is StdioMcpServerSpec {
  return (
    isStdioSpec(spec) &&
    (spec.args ?? []).some((arg) => /[\\/]mcp[\\/]dist[\\/]server\.js$/.test(arg))
  );
}

/**
 * The same tool server, hosted in this process and reached through a linked
 * in-memory transport. Its settings are what the child would have had: this
 * process's environment without secrets, then the session's `env`, read when
 * the bridge starts because the session adds to it after building the spec.
 * It still calls the daemon over loopback HTTP with the session's token, so
 * every route guard applies as before. Closing the bridge disposes it.
 */
export function inProcessToolServerSpec(stdio: StdioMcpServerSpec): InMemoryMcpServerSpec {
  return {
    kind: 'in-memory',
    label: 'gezel tool server (in-process)',
    ...(stdio.toolsetId ? { toolsetId: stdio.toolsetId } : {}),
    connect: async (): Promise<Transport> => {
      const { createGezelServer } = await import('@bendyline/gezel-mcp/session-server');
      const env = { ...filterMcpChildEnv(process.env), ...stdio.env };
      const instance = await createGezelServer({
        env,
        inProcess: true,
        validateSource: validateSourceOffThread,
      });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await instance.server.connect(serverSide);
      const close = clientSide.close.bind(clientSide);
      clientSide.close = async () => {
        await close().catch(() => {});
        await instance
          .dispose()
          .catch((err: unknown) => log.debug(`dispose failed: ${String(err)}`));
      };
      return clientSide;
    },
  };
}
