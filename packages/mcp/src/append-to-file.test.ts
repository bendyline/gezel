import { type Server as HttpServer, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The daemon's read route answers 404 both for no file and for one that would
// not open. `append_to_file` with `create: true` took either for "new file" and
// saved its own few lines over everything the file held (2026-12-25 audit).

let workspace: Record<string, string>;
let locked: Set<string>;
let statFails: boolean;
let httpServer: HttpServer;
let client: Client;

function answer(url: URL, method: string, body: Record<string, unknown> | undefined) {
  const at = url.pathname.replace('/api/projects/project-a', '');
  const path = url.searchParams.get('path') ?? '';
  if (at === '/tasks') return { tasks: [] };
  if (at === '/workspace/read') {
    const content = workspace[path];
    return content === undefined || locked.has(path) ? null : { path, content };
  }
  if (at === '/workspace/stat') {
    if (statFails) return null;
    return { kind: workspace[path] === undefined ? 'missing' : 'file' };
  }
  if (at === '/workspace/file' && method === 'PUT') {
    workspace[String(body!.path)] = String(body!.content);
    return { ok: true, path: body!.path };
  }
  return null;
}

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ text: string }>;
  return { text: content.map((part) => part.text).join('\n'), isError: result.isError === true };
}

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
  workspace = { 'notes.md': '# Notes\n\nA month of notes.\n' };
  locked = new Set();
  statFails = false;
});

describe('append_to_file', () => {
  it('adds to what is there, and creates a file only when asked to', async () => {
    expect((await call('append_to_file', { path: 'notes.md', content: 'More.\n' })).isError).toBe(
      false,
    );
    expect(workspace['notes.md']).toBe('# Notes\n\nA month of notes.\nMore.\n');

    const absent = await call('append_to_file', { path: 'new.md', content: 'First.\n' });
    expect(absent.isError).toBe(true);
    expect(absent.text).toContain('file does not exist');
    expect(workspace['new.md']).toBeUndefined();

    await call('append_to_file', { path: 'new.md', content: 'First.\n', create: true });
    expect(workspace['new.md']).toBe('First.\n');
  });

  it('never replaces a file it could not read', async () => {
    const before = workspace['notes.md'];
    locked.add('notes.md');
    for (const create of [true, false]) {
      const refused = await call('append_to_file', { path: 'notes.md', content: 'More.', create });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain('could not be read just now');
      expect(refused.text).not.toContain('does not exist');
    }
    // The daemon may be the thing that is not answering.
    statFails = true;
    const unknown = await call('append_to_file', { path: 'notes.md', content: 'x', create: true });
    expect(unknown.text).toContain('could not be read just now');
    expect(workspace['notes.md']).toBe(before);
  });
});

describe('write_file with an unfinished page', () => {
  const unfinished = '<!doctype html>\n<html>\n<body>\n<h1>Shop</h1>\n<script>\nlet n = 1;\n';

  it('saves it as a first draft, but not over a page it could not read', async () => {
    const first = await call('write_file', { path: 'new.html', content: unfinished });
    expect(first.text).toContain('was saved anyway');
    expect(workspace['new.html']).toContain('<h1>Shop</h1>');

    workspace['index.html'] = '<!doctype html><html><body>Finished</body></html>';
    locked.add('index.html');
    const second = await call('write_file', { path: 'index.html', content: unfinished });
    expect(second.isError).toBe(true);
    expect(workspace['index.html']).toBe('<!doctype html><html><body>Finished</body></html>');
  });
});
