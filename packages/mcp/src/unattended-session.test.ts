import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it } from 'vitest';
import { createGezelServer } from './session-server.js';

/**
 * An unattended session (`ChatSession.unattended`) has nobody to answer it,
 * so its tool server registers no tool that waits for the person. The tool
 * surface leaves the tool out too, but an unfiltered surface relies on this.
 */

const BASE_ENV = {
  GEZEL_BASE_URL: 'http://127.0.0.1:9',
  GEZEL_TOKEN: 'test-token',
  GEZEL_AGENT_ID: 'ada',
  GEZEL_PROJECT_ID: 'project-a',
  GEZEL_HOME: '/tmp/gezel-unattended-session',
};

async function toolNames(env: Record<string, string>): Promise<string[]> {
  const { server } = await createGezelServer({ env: { ...BASE_ENV, ...env } });
  const client = new Client({ name: 'unattended-test', version: '1.0.0' }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    const { tools } = await client.listTools();
    return tools.map((tool) => tool.name);
  } finally {
    await client.close().catch(() => {});
  }
}

describe('unattended session tool server', () => {
  it('registers ask_user_question and save_memory for an ordinary session only', async () => {
    const ordinary = await toolNames({});
    const unattended = await toolNames({ GEZEL_SESSION_UNATTENDED: '1' });
    const withheld = ['ask_user_question', 'save_memory'];
    for (const name of withheld) {
      expect(ordinary).toContain(name);
      expect(unattended).not.toContain(name);
    }
    expect(ordinary.filter((name) => !withheld.includes(name))).toEqual(unattended);
  });
});
