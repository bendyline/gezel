import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGezelServer } from './session-server.js';

/**
 * A path refused for leaving the project tells a session with a shell that
 * the shell reaches the rest of the computer. Without it, a Terminal-Bench run
 * built a repository the task wanted at /git/server inside the project folder.
 */

const REFUSAL =
  'absolute path outside the workspace: /git — pass a path relative to the workspace root';

let daemon: Server;
let baseUrl = '';

beforeAll(async () => {
  daemon = createServer((_req, res) => {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: REFUSAL, code: 'path-traversal' }));
  });
  await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => daemon.close(() => resolve()));
});

async function listDirError(env: Record<string, string>): Promise<string> {
  const { server } = await createGezelServer({
    env: {
      GEZEL_BASE_URL: baseUrl,
      GEZEL_TOKEN: 'test-token',
      GEZEL_AGENT_ID: 'ada',
      GEZEL_PROJECT_ID: 'project-a',
      GEZEL_HOME: '/tmp/gezel-shell-reach-hint',
      ...env,
    },
  });
  const client = new Client({ name: 'shell-reach-test', version: '1.0.0' }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const result = await client.callTool({ name: 'list_dir', arguments: { path: '/git' } });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text?: string }>;
    return content.map((part) => part.text ?? '').join('\n');
  } finally {
    await client.close().catch(() => {});
  }
}

describe('a path outside the project', () => {
  it('points a session with a shell at run_command', async () => {
    const text = await listDirError({ GEZEL_AGENT_SHELL: '1' });
    expect(text).toContain('absolute path outside the workspace');
    expect(text).toContain('use run_command for paths elsewhere');
  });

  it('names no shell to a session without one', async () => {
    const text = await listDirError({});
    expect(text).toContain('absolute path outside the workspace');
    expect(text).not.toContain('run_command');
  });
});
