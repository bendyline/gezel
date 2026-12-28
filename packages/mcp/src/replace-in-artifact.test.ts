import { type Server as HttpServer, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const REPORT = '# Close\n\n## Totals\n\nCash is 1,200.\n\n## Risks\n\nNone.\n';

let artifacts: Record<string, string>;
let workspace: Record<string, string>;
let writes: Array<Record<string, unknown>>;
let httpServer: HttpServer;
let client: Client;

function answer(url: URL, method: string, body: Record<string, unknown> | undefined) {
  const at = url.pathname.replace('/api/projects/project-a', '');
  const path = url.searchParams.get('path') ?? '';
  if (at === '/tasks') return { tasks: [] };
  if (at === '/artifacts/slice') {
    const content = artifacts[path];
    if (content === undefined) return { kind: 'missing' };
    const lines = content.split('\n').length;
    return {
      kind: 'found',
      content: url.searchParams.get('head') === '0' ? '' : content,
      path,
      fuzzy: false,
      linesReturned: lines,
      totalLines: lines,
      bytesReturned: content.length,
      totalBytes: content.length,
      hasMore: false,
    };
  }
  if (at === '/artifacts/write' && method === 'PUT') {
    writes.push(body!);
    artifacts[String(body!.path)] = String(body!.content);
    return { ok: true, path: body!.path };
  }
  if (at === '/workspace/stat') return { kind: workspace[path] === undefined ? 'missing' : 'file' };
  return null;
}

async function edit(args: Record<string, unknown>, name = 'replace_in_artifact') {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ text: string }>;
  return {
    text: content.map((part) => part.text).join('\n'),
    isError: result.isError === true,
    structured: result.structuredContent as Record<string, unknown> | undefined,
  };
}

describe('replace_in_artifact', () => {
  beforeAll(async () => {
    httpServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8');
      const result = answer(
        new URL(req.url ?? '/', 'http://127.0.0.1'),
        req.method ?? 'GET',
        raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined,
      );
      res.writeHead(result ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result ?? { error: 'file not found' }));
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port;
    vi.stubEnv('GEZEL_MCP_NO_MAIN', '1');
    vi.stubEnv('GEZEL_BASE_URL', `http://127.0.0.1:${port}`);
    vi.stubEnv('GEZEL_TOKEN', 'test-token');
    vi.stubEnv('GEZEL_AGENT_ID', 'rafiq');
    vi.stubEnv('GEZEL_PROJECT_ID', 'project-a');
    vi.stubEnv('GEZEL_SESSION_ID', 'session-a');
    vi.resetModules();
    const { server } = await import('./server.js');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterAll(async () => {
    await client.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    artifacts = { 'tasks/3/close.md': REPORT, 'tasks/3/data.json': '{"total": 1200}\n' };
    workspace = { 'README.md': '# Shop\n' };
    writes = [];
  });

  it('changes one line of a saved report and keeps the rest byte for byte', async () => {
    const result = await edit({
      path: 'artifacts/tasks/3/close.md',
      find: 'Cash is 1,200.',
      replace: 'Cash is 1,250.',
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain('Edited tasks/3/close.md (+1 −1).');
    expect(artifacts['tasks/3/close.md']).toBe(REPORT.replace('1,200', '1,250'));
    expect(writes[0]).toMatchObject({ gezelId: 'rafiq', sessionId: 'session-a' });
    expect(result.structured).toMatchObject({ addedLines: 1, removedLines: 1 });
    expect(result.structured!.diff).toContain('-Cash is 1,200.\n+Cash is 1,250.');
  });

  it('refuses a match it cannot place, and leaves the file alone', async () => {
    const missing = await edit({ path: 'tasks/3/close.md', find: 'Cash is 9', replace: 'x' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('pattern not found');
    const twice = await edit({ path: 'tasks/3/close.md', find: '## ', replace: '### ' });
    expect(twice.text).toContain('matches 2 places');
    expect(twice.text).not.toContain('replace_lines');
    expect(writes).toEqual([]);
  });

  it('refuses an edit that breaks a JSON file', async () => {
    const result = await edit({ path: 'tasks/3/data.json', find: '1200}', replace: '1250' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('invalid JSON');
    expect(writes).toEqual([]);
  });

  it('says how to proceed when the file is not in the drawer', async () => {
    const absent = await edit({ path: 'tasks/3/new.md', find: 'a', replace: 'b' });
    expect(absent.text).toContain('To create it, use write_artifact.');
    const project = await edit({ path: 'README.md', find: 'Shop', replace: 'Store' });
    expect(project.text).toContain('README.md is a project file');
  });

  it('never edits a synced record', async () => {
    artifacts['data/mail/1.md'] = 'From: a\n';
    const result = await edit({ path: 'data/mail/1.md', find: 'a', replace: 'b' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('read-only connector mirrors');
    expect(writes).toEqual([]);
  });

  it('makes a replace_in_file edit in the drawer when the file is only there', async () => {
    const result = await edit(
      { path: 'tasks/3/close.md', find: 'None.', replace: 'One late invoice.' },
      'replace_in_file',
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain('[Rerouted replace_in_file → replace_in_artifact]');
    expect(artifacts['tasks/3/close.md']).toContain('One late invoice.');
    const nowhere = await edit({ path: 'x.md', find: 'a', replace: 'b' }, 'replace_in_file');
    expect(nowhere.isError).toBe(true);
    expect(nowhere.text).not.toContain('Rerouted');
  });
});
