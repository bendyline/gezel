import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createGezelServer } from './session-server.js';

/**
 * The `gezel-mcp` stdio entry: one tool server, for the session whose
 * settings are this process's environment. The daemon hosts the same server
 * in-process through `createGezelServer` (`session-server.ts`).
 */
const instance = await createGezelServer({ env: process.env });

/** Read by tests that import this module with `GEZEL_MCP_NO_MAIN=1`. */
export const server = instance.server;

// ── Start ──

async function main() {
  // The parent (daemon / project-tool bridge) closes our stdio pipes on
  // teardown — a disposed bridge, a reaped session, the e2e harness exiting.
  // The MCP SDK's StdioServerTransport writes straight to process.stdout
  // without an `error` listener, so a write that lands after the read end is
  // gone surfaces as an unhandled 'error' (EPIPE) and crashes us with a scary
  // stack. A broken output pipe means nobody is listening anymore — there's no
  // channel left to respond on, so exit cleanly instead of throwing.
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED') {
      process.exit(0);
    }
    process.stderr.write(`gezel-mcp stdout error: ${err?.stack ?? err}\n`);
    process.exit(1);
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// `GEZEL_MCP_NO_MAIN=1` lets tests import this module to inspect the
// registered tool surface without spinning up a stdio transport that
// would hang waiting for an MCP client. Production spawn paths leave
// the var unset and `main()` runs as before.
if (process.env.GEZEL_MCP_NO_MAIN !== '1') {
  main().catch((err) => {
    process.stderr.write(`gezel-mcp failed: ${err?.stack ?? err}\n`);
    process.exit(1);
  });
}
