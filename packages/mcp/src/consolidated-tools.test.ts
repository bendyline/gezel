import { type Server as HttpServer, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type RequestHandler = (
  url: URL,
  method: string,
  body: Record<string, unknown> | undefined,
) => unknown | Promise<unknown>;

interface HttpFixtureResponse {
  __status: number;
  body: unknown;
}

function isHttpFixtureResponse(value: unknown): value is HttpFixtureResponse {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as { __status?: unknown }).__status === 'number' &&
      'body' in value,
  );
}

let handler: RequestHandler;
let client: Client;
let httpServer: HttpServer;

describe('consolidated MCP tools', () => {
  beforeAll(async () => {
    httpServer = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const rawBody = Buffer.concat(chunks).toString('utf8');
        const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;
        const result = await handler(
          new URL(req.url ?? '/', 'http://127.0.0.1'),
          req.method ?? 'GET',
          body,
        );
        res.writeHead(isHttpFixtureResponse(result) ? result.__status : 200, {
          'content-type': 'application/json',
        });
        res.end(JSON.stringify(isHttpFixtureResponse(result) ? result.body : result));
      } catch (error) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      }
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port;

    vi.stubEnv('GEZEL_MCP_NO_MAIN', '1');
    vi.stubEnv('GEZEL_BASE_URL', `http://127.0.0.1:${port}`);
    vi.stubEnv('GEZEL_TOKEN', 'test-token');
    vi.stubEnv('GEZEL_AGENT_ID', 'meester');
    vi.stubEnv('GEZEL_PROJECT_ID', 'project-a');
    vi.stubEnv('GEZEL_SESSION_ID', 'session-a');
    vi.stubEnv('GEZEL_HOME', '/tmp/gezel-consolidated-tools');
    vi.stubEnv('GEZEL_MAIL_ENABLED', '1');
    vi.stubEnv('GEZEL_SOCIAL_ENABLED', '1');
    vi.stubEnv('GEZEL_CONNECTORS_ENABLED', '1');
    // These cases assert what a tool *says*, not whether the host can run
    // it. Without this the deny-net tools (`run_nodejs_script`,
    // `derive_file`) go unregistered on Windows and their assertions fail
    // as "tool not found"; the gate itself is covered by
    // platform-tool-availability.test.ts.
    vi.stubEnv('GEZEL_MCP_SCHEMA_LINT', '1');

    const { server } = await import('./server.js');
    client = new Client(
      { name: 'gezel-consolidated-tools-test', version: '1.0.0' },
      { capabilities: {} },
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  beforeEach(() => {
    handler = (url) => {
      throw new Error(`Unexpected request: ${url}`);
    };
  });

  it('keeps the requested project and original task brief in craftbook suggestions', async () => {
    const brief =
      'Create a new project for the annual report and deliver a presentation at slides/annual.pptx.';
    handler = (url, method, body) => {
      if (url.pathname === '/api/projects/reporting') return { id: 'reporting' };
      if (url.pathname === '/api/projects/reporting/craftbooks')
        return { items: [], missingToolsets: {} };
      if (url.pathname === '/api/sessions/session-a')
        return { messages: [{ id: 'user-1', role: 'user', content: brief }] };
      if (method === 'POST' && url.pathname === '/api/craftbooks/suggest') {
        expect(body).toMatchObject({ query: 'annual presentation', projectId: 'reporting' });
        return {
          suggestions: [
            {
              id: 'report',
              name: 'Report',
              source: 'bundled',
              stepCount: 3,
              score: 0.08,
              description: 'Write a report.',
            },
          ],
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };
    const result = await client.callTool({
      name: 'suggest_craftbook',
      arguments: { query: 'annual presentation', project: 'reporting' },
    });
    expect(result.isError).not.toBe(true);
    const text = (result.content as Array<{ text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');
    const invocation = JSON.parse(
      text.match(/Candidate recipe details \(not a launch call\): (\{[^\n]+\})/)![1]!,
    );
    expect(invocation).toMatchObject({ craftbookId: 'report' });
    expect(invocation).not.toHaveProperty('project');
    expect(text).not.toContain('invoke_craftbook(');
    expect(text).toContain('Search scope: "reporting"');
    expect(invocation.description).toContain(brief);
    expect(invocation.description).toContain('annual presentation');
    expect(text).toContain('reject all');
    expect(text).toContain('new project, use start_project');
    expect(text).not.toContain('send it now');
  });

  it('preserves the new-project route when no craftbook matches', async () => {
    handler = (url) => {
      if (url.pathname === '/api/projects/project-a/craftbooks')
        return { items: [], missingToolsets: {} };
      if (url.pathname === '/api/craftbooks/suggest') return { suggestions: [] };
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const result = await client.callTool({
      name: 'suggest_craftbook',
      arguments: { query: 'a new project' },
    });
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result.content)).toContain('for a new project use start_project');
  });

  it('serializes structured artifact reports without losing nested values or quotes', async () => {
    const writes: Record<string, unknown>[] = [];
    handler = (url, method, body) => {
      if (url.pathname === '/api/projects/project-a/tasks') return { tasks: [] };
      if (url.pathname === '/api/projects/project-a/artifacts/write' && method === 'PUT') {
        writes.push(body!);
        return { ok: true, path: body!.path };
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    };
    for (const content of [
      {
        claims: [
          { quote: 'A "quoted" line\nwith a backslash \\', evidence: [{ supported: true }] },
        ],
        issues: [],
        missing: null,
      },
      [{ title: 'Story', count: 3 }],
    ]) {
      const result = await client.callTool({
        name: 'write_artifact',
        arguments: { path: 'reports/review.json', jsonContent: content, force: true },
      });
      expect(result.isError).not.toBe(true);
      expect(JSON.parse(writes.at(-1)!.content as string)).toEqual(content);
      expect(writes.at(-1)).toMatchObject({ gezelId: 'meester', sessionId: 'session-a' });
    }
    const malformed = await client.callTool({
      name: 'write_artifact',
      arguments: {
        path: 'reports/review.json',
        content: '{"claims":[]}},"writing":{}}',
        force: true,
      },
    });
    expect(malformed.isError).toBe(true);
    for (const arguments_ of [
      { path: 'reports/review.json', force: true },
      { path: 'reports/review.json', content: '{}', jsonContent: {}, force: true },
    ]) {
      const result = await client.callTool({ name: 'write_artifact', arguments: arguments_ });
      expect(result.isError).toBe(true);
    }
    expect(writes).toHaveLength(2);
  });

  it('advertises compact handoff hints instead of the internal completion-gate union', async () => {
    const { tools } = await client.listTools();
    for (const name of [
      'message_gezel',
      'delegate_developer',
      'delegate_designer',
      'delegate_reviewer',
      'delegate_planner',
      'delegate_researcher',
      'delegate_builder',
      'delegate_writer',
    ]) {
      const tool = tools.find((candidate) => candidate.name === name);
      expect(tool, name).toBeDefined();
      const schema = tool?.inputSchema as {
        properties?: Record<string, { properties?: Record<string, unknown> }>;
      };
      const handoff = schema.properties?.expectedDeliverable;
      expect(handoff, name).toBeDefined();
      expect(Object.keys(handoff?.properties ?? {}).sort(), name).toEqual(['filePath', 'kind']);
      expect(JSON.stringify(handoff), name).not.toContain('checks');
      expect(JSON.stringify(handoff), name).not.toContain('scripts');
      expect(JSON.stringify(handoff).length, name).toBeLessThan(1_000);
    }
  });

  afterAll(async () => {
    await client.close();
    await new Promise<void>((resolve, reject) =>
      httpServer.close((error) => (error ? reject(error) : resolve())),
    );
    vi.unstubAllEnvs();
  });

  it('marks non-2xx memory responses as errors instead of empty/saved successes', async () => {
    handler = (url) => {
      if (url.pathname === '/api/memory/save') {
        return { __status: 500, body: { error: 'memory store offline' } };
      }
      if (url.pathname === '/api/memory/search') {
        return { __status: 403, body: { error: 'memory scope denied' } };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const save = await client.callTool({
      name: 'save_memory',
      arguments: { text: 'Remember this', scope: 'project' },
    });
    expect(save.isError).toBe(true);
    expect(JSON.stringify(save.content)).toContain('memory store offline');

    const search = await client.callTool({
      name: 'search_memory',
      arguments: { query: 'remember' },
    });
    expect(search.isError).toBe(true);
    expect(JSON.stringify(search.content)).toContain('memory scope denied');
  });

  it('reports lexical memory fallback as a successful degraded search', async () => {
    handler = (url) => {
      expect(url.pathname).toBe('/api/memory/search');
      return {
        results: [
          {
            text: 'The launch checklist requires a rollback plan.',
            score: 1,
            day: '2026-08-14',
            scope: 'project',
          },
        ],
        mode: 'lexical',
        degraded: {
          code: 'semantic_search_unavailable',
          message:
            'Semantic memory search is temporarily unavailable; searched saved memory text directly instead.',
        },
      };
    };

    const result = await client.callTool({
      name: 'search_memory',
      arguments: { query: 'rollback plan' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      count: 1,
      mode: 'lexical-fallback',
      engine: 'markdown',
    });
    expect(JSON.stringify(result.content)).toContain('temporarily unavailable');
    expect(JSON.stringify(result.content)).toContain('rollback plan');
  });

  it('finds a memory a gezel saved, whose source is a record', async () => {
    handler = (url) => {
      expect(url.pathname).toBe('/api/memory/search');
      return {
        results: [
          {
            text: 'The essay goes into the open document.',
            score: 0.8,
            day: '2026-12-04',
            scope: 'gezel',
            source: { project: 'default', gezel: 'andres' },
          },
        ],
        mode: 'hybrid',
      };
    };

    const result = await client.callTool({
      name: 'search_memory',
      arguments: { query: 'essay' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ count: 1 });
    const matches = (result.structuredContent as { matches: Record<string, unknown>[] }).matches;
    expect(matches[0]).not.toHaveProperty('source');
    expect(JSON.stringify(result.content)).toContain('open document');
  });

  it('preserves an opaque server error request id for support correlation', async () => {
    handler = (url) => {
      expect(url.pathname).toBe('/api/memory/search');
      return {
        __status: 500,
        body: { error: 'internal_error', requestId: 'req-memory-123' },
      };
    };

    const result = await client.callTool({
      name: 'search_memory',
      arguments: { query: 'anything' },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('internal_error');
    expect(JSON.stringify(result.content)).toContain('req-memory-123');
  });

  it('passes a refused note about the person back as a non-retryable error', async () => {
    const hint =
      'notes about the person can be saved only while they are talking with you. Save this to your own memory instead (scope "gezel"), and do not retry with scope "user".';
    handler = (url) => {
      expect(url.pathname).toBe('/api/memory/save');
      return { __status: 403, body: { error: 'person_memory_needs_user_turn', hint } };
    };

    const result = await client.callTool({
      name: 'save_memory',
      arguments: { text: 'Lives in Utrecht', scope: 'user' },
    });

    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain('person_memory_needs_user_turn');
    expect(text).toContain('Save this to your own memory instead');
    expect(text).toMatch(/[Rr]etryable: false|"retryable":false/);
  });

  it('keeps duplicate memory saves as a structured successful outcome', async () => {
    handler = (url) => {
      expect(url.pathname).toBe('/api/memory/save');
      return { ok: true, status: 'duplicate' };
    };

    const result = await client.callTool({
      name: 'save_memory',
      arguments: { text: 'Remember this', scope: 'project' },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      summary: 'Already in the project’s notes; nothing was added.',
      status: 'duplicate',
      scope: 'project',
    });
  });

  it('reports a durable save as successful when semantic indexing is deferred', async () => {
    handler = (url) => {
      expect(url.pathname).toBe('/api/memory/save');
      return {
        ok: true,
        status: 'saved',
        indexed: false,
        degraded: {
          code: 'semantic_index_unavailable',
          message: 'Memory was saved, but semantic indexing is temporarily unavailable.',
        },
      };
    };

    const result = await client.callTool({
      name: 'save_memory',
      arguments: { text: 'Remember this', scope: 'project' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: 'saved',
      scope: 'project',
      indexed: false,
    });
    expect(JSON.stringify(result.content)).toContain(
      'semantic indexing is temporarily unavailable',
    );
  });

  it('marks mail and connector draft rejections as MCP execution errors', async () => {
    handler = (url, method) => {
      if (url.pathname === '/api/projects/project-a/connectors' && method === 'GET') {
        return { bindings: [{ id: 'mail-main', type: 'mail-imap' }] };
      }
      if (
        url.pathname === '/api/projects/project-a/connectors/mail-main/actions' &&
        method === 'POST'
      ) {
        return { __status: 422, body: { error: 'recipient is not allowlisted' } };
      }
      if (
        url.pathname === '/api/projects/project-a/connectors/issues/actions' &&
        method === 'POST'
      ) {
        return { __status: 400, body: { error: 'action is not supported' } };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const mail = await client.callTool({
      name: 'draft_email',
      arguments: { to: ['person@example.com'], subject: 'Hello', body: 'Body' },
    });
    expect(mail.isError).toBe(true);
    expect(JSON.stringify(mail.content)).toContain('recipient is not allowlisted');

    const connector = await client.callTool({
      name: 'draft_connector_action',
      arguments: { bindingId: 'issues', action: 'close', input: { issue: 1 } },
    });
    expect(connector.isError).toBe(true);
    expect(JSON.stringify(connector.content)).toContain('action is not supported');
  });

  it('routes draft_post to the first social binding and keeps night-shift publish deferral structured', async () => {
    handler = (url, method, body) => {
      if (url.pathname === '/api/projects/project-a/connectors' && method === 'GET') {
        return {
          bindings: [
            { id: 'mail-main', type: 'mail-imap' },
            { id: 'bsky-main', type: 'bluesky-posts' },
          ],
        };
      }
      if (
        url.pathname === '/api/projects/project-a/connectors/bsky-main/actions' &&
        method === 'POST'
      ) {
        // Images flow through into the drafted action input untouched; the
        // daemon resolves the paths (artifacts first, then workspace).
        expect(body).toEqual({
          action: 'publish',
          input: {
            text: 'Hello from gezel',
            images: [{ path: 'shots/launch.png', alt: 'Launch-day chart' }],
          },
        });
        return { draftId: 'post-1', relPath: 'data/bsky/_actions/_drafts/post-1.md' };
      }
      if (
        url.pathname === '/api/projects/project-a/connectors/actions/post-1/commit' &&
        method === 'POST'
      ) {
        return { status: 'held-for-approval', relPath: 'data/bsky/_actions/_outbox/post-1.md' };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const draft = await client.callTool({
      name: 'draft_post',
      arguments: {
        text: 'Hello from gezel',
        images: [{ path: 'shots/launch.png', alt: 'Launch-day chart' }],
      },
    });
    expect(draft.isError).not.toBe(true);
    expect(draft.structuredContent).toMatchObject({
      status: 'drafted',
      draftId: 'post-1',
      relPath: 'data/bsky/_actions/_drafts/post-1.md',
    });

    const publish = await client.callTool({
      name: 'publish_post',
      arguments: { draftId: 'post-1' },
    });
    expect(publish.isError).not.toBe(true);
    expect(publish.structuredContent).toMatchObject({
      status: 'held-for-approval',
      draftId: 'post-1',
      relPath: 'data/bsky/_actions/_outbox/post-1.md',
    });
  });

  it('save_email_draft stages a save-draft action and commits it into the mailbox in one call', async () => {
    const calls: string[] = [];
    handler = (url, method, body) => {
      calls.push(`${method} ${url.pathname}`);
      if (url.pathname === '/api/projects/project-a/connectors' && method === 'GET') {
        return { bindings: [{ id: 'gmail-main', type: 'mail-gmail' }] };
      }
      if (
        url.pathname === '/api/projects/project-a/connectors/gmail-main/actions' &&
        method === 'POST'
      ) {
        expect(body).toEqual({
          action: 'save-draft',
          input: {
            to: ['priya@example.com'],
            subject: 'Re: Q3',
            body: 'Updated the slide.',
            inReplyTo: '<q3@example.com>',
          },
        });
        return { draftId: 'd-9', relPath: 'data/gmail/_actions/_drafts/d-9.md' };
      }
      if (
        url.pathname === '/api/projects/project-a/connectors/actions/d-9/commit' &&
        method === 'POST'
      ) {
        return { status: 'committed', result: { draftId: 'r-123' } };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const result = await client.callTool({
      name: 'save_email_draft',
      arguments: {
        to: ['priya@example.com'],
        subject: 'Re: Q3',
        body: 'Updated the slide.',
        inReplyTo: '<q3@example.com>',
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ status: 'saved-to-mailbox', draftId: 'd-9' });
    expect(JSON.stringify(result.content)).toContain('Nothing was sent');
    expect(calls).toEqual([
      'GET /api/projects/project-a/connectors',
      'POST /api/projects/project-a/connectors/gmail-main/actions',
      'POST /api/projects/project-a/connectors/actions/d-9/commit',
    ]);
  });

  it('save_email_draft explains a connection that predates mailbox drafts', async () => {
    handler = (url, method) => {
      if (url.pathname === '/api/projects/project-a/connectors' && method === 'GET') {
        return { bindings: [{ id: 'gmail-main', type: 'mail-gmail' }] };
      }
      return {
        __status: 400,
        body: {
          error: "connector 'mail-gmail' declares no action 'save-draft' (available: send)",
        },
      };
    };
    const result = await client.callTool({
      name: 'save_email_draft',
      arguments: { to: ['a@example.com'], subject: 'Hi', body: 'Body' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toMatch(/does not support mailbox drafts yet/);
  });

  it('keeps an email held for approval as a structured successful safety outcome', async () => {
    handler = (url, method) => {
      expect(url.pathname).toBe('/api/projects/project-a/connectors/actions/draft-1/commit');
      expect(method).toBe('POST');
      return { status: 'held-for-approval', relPath: 'mail/outbox/draft-1.json' };
    };

    const result = await client.callTool({
      name: 'send_email',
      arguments: { draftId: 'draft-1' },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: 'held-for-approval',
      draftId: 'draft-1',
      relPath: 'mail/outbox/draft-1.json',
    });
  });

  it('reads one inclusive line range with original gutters and continuation metadata', async () => {
    let requestBody: Record<string, unknown> | undefined;
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/tools/read-files');
      expect(method).toBe('POST');
      requestBody = body;
      return {
        results: [
          {
            status: 'ok',
            path: 'src/app.ts',
            content: 'const a = 1;\nconst b = 2;',
            startLine: 10,
            endLine: 11,
            linesReturned: 2,
            bytesReturned: 25,
            scannedBytes: 200,
            totalBytes: 900,
            eof: false,
            completeFile: false,
            hasMore: true,
            nextStartLine: 12,
            truncated: false,
          },
        ],
        truncated: false,
        totalBytesReturned: 25,
        totalScannedBytes: 200,
      };
    };

    const result = await client.callTool({
      name: 'read_file',
      arguments: { path: 'src/app.ts', startLine: 10, endLine: 11 },
    });
    expect(requestBody).toEqual({
      files: [{ path: 'src/app.ts', startLine: 10, endLine: 11 }],
    });
    const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
    expect(text).toMatch(/^\[read_file path="src\/app\.ts" lines=10-11 totalLines=\?\]/);
    expect(text).toContain('10→const a = 1;');
    expect(text).toContain('11→const b = 2;');
    expect(text).toContain('"startLine":12');
  });

  it('reroutes an exact artifact collision after read_file misses', async () => {
    let artifactCalls = 0;
    handler = (url, method) => {
      if (url.pathname === '/api/projects/project-a/workspace/read') {
        expect(method).toBe('GET');
        return { __status: 404, body: { error: 'file not found' } };
      }
      if (url.pathname === '/api/projects/project-a/artifacts/slice') {
        artifactCalls += 1;
        expect(method).toBe('GET');
        expect(url.searchParams.get('path')).toBe('security/review-scope.md');
        if (artifactCalls === 1) {
          expect(url.searchParams.get('head')).toBe('0');
          return {
            kind: 'found',
            content: '',
            path: 'security/review-scope.md',
            fuzzy: false,
            linesReturned: 0,
            totalLines: 1,
            bytesReturned: 0,
            totalBytes: 44,
            hasMore: true,
          };
        }
        expect(url.searchParams.get('head')).toBeNull();
        return {
          kind: 'found',
          content: 'Artifact content recovered through read_file',
          path: 'security/review-scope.md',
          fuzzy: false,
          linesReturned: 1,
          totalLines: 1,
          bytesReturned: 44,
          totalBytes: 44,
          hasMore: false,
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const result = await client.callTool({
      name: 'read_file',
      arguments: { path: 'security/review-scope.md' },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
    expect(result.isError).not.toBe(true);
    expect(text).toContain('[Rerouted read_file → read_artifact]');
    expect(text).toContain('Artifact content recovered through read_file');
    expect(result.structuredContent).toMatchObject({
      requestedTool: 'read_file',
      requestedPath: 'security/review-scope.md',
      resolvedTool: 'read_artifact',
      resolvedSurface: 'artifact',
      resolvedPath: 'security/review-scope.md',
      rerouted: true,
    });
  });

  it('returns readable artifact content to hosts that prefer structured results', async () => {
    handler = (url, method) => {
      expect(url.pathname).toBe('/api/projects/project-a/artifacts/slice');
      expect(method).toBe('GET');
      expect(url.searchParams.get('path')).toBe('summary.md');
      return {
        kind: 'found',
        content: '# Summary',
        path: 'reports/summary.md',
        fuzzy: true,
        linesReturned: 1,
        totalLines: 1,
        bytesReturned: 9,
        totalBytes: 9,
        hasMore: false,
      };
    };

    const result = await client.callTool({
      name: 'read_artifact',
      arguments: { path: 'summary.md' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      requestedPath: 'summary.md',
      resolvedPath: 'reports/summary.md',
      fuzzy: true,
      content: '# Summary',
      startLine: 1,
      endLine: 1,
      linesReturned: 1,
      totalLines: 1,
      hasMore: false,
    });
  });

  it('lists canonical artifact paths with an executable reader hint', async () => {
    handler = (url, method) => {
      expect(url.pathname).toBe('/api/projects/project-a/artifacts');
      expect(method).toBe('GET');
      expect(url.searchParams.get('recursive')).toBe('1');
      return {
        files: [
          {
            name: 'manifest.json',
            path: 'data/pulls/pr-42/manifest.json',
            isDirectory: false,
          },
        ],
        truncated: false,
      };
    };

    const result = await client.callTool({ name: 'list_artifacts', arguments: {} });
    const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
    expect(text).toContain('📄 data/pulls/pr-42/manifest.json');
    expect(text).toContain('read_artifact({"path":"data/pulls/pr-42/manifest.json"})');
    expect(text).not.toContain('"artifacts/data/');
    expect(result.structuredContent).toMatchObject({
      items: [
        {
          path: 'data/pulls/pr-42/manifest.json',
          surface: 'artifact',
          readWith: 'read_artifact',
        },
      ],
    });
  });

  it('reads several artifact paths with the same inclusive range shape as read_files', async () => {
    handler = (url, method) => {
      expect(url.pathname).toBe('/api/projects/project-a/artifacts/slice');
      expect(method).toBe('GET');
      const path = url.searchParams.get('path');
      expect(url.searchParams.get('lines')).toBe('2,2');
      return {
        kind: 'found',
        content: path?.endsWith('manifest.json')
          ? '"base":"main"\n"head":"fix"'
          : '"batch":1\n"batch":2',
        path,
        fuzzy: false,
        linesReturned: 2,
        totalLines: 4,
        bytesReturned: 24,
        totalBytes: 48,
        hasMore: true,
      };
    };

    const result = await client.callTool({
      name: 'read_artifacts',
      arguments: {
        files: [
          { path: 'data/pulls/pr-42/manifest.json', startLine: 2, endLine: 3 },
          { path: 'data/pulls/pr-42/batches.json', startLine: 2, endLine: 3 },
        ],
      },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      results: [
        {
          status: 'ok',
          path: 'data/pulls/pr-42/manifest.json',
          resolvedPath: 'data/pulls/pr-42/manifest.json',
          resolvedSurface: 'artifact',
          startLine: 2,
          endLine: 3,
          rerouted: false,
        },
        {
          status: 'ok',
          path: 'data/pulls/pr-42/batches.json',
          resolvedPath: 'data/pulls/pr-42/batches.json',
          resolvedSurface: 'artifact',
          startLine: 2,
          endLine: 3,
          rerouted: false,
        },
      ],
    });
  });

  it('keeps batch status first and exposes file slices and errors to structured-first hosts', async () => {
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/tools/read-files');
      expect(method).toBe('POST');
      expect(body).toEqual({ files: [{ path: 'a.ts' }, { path: 'missing.ts' }] });
      return {
        results: [
          {
            status: 'ok',
            path: 'a.ts',
            content: 'export const a = 1;\n',
            startLine: 1,
            endLine: 1,
            linesReturned: 1,
            bytesReturned: 20,
            scannedBytes: 20,
            totalLines: 1,
            totalBytes: 20,
            eof: true,
            completeFile: true,
            hasMore: false,
            truncated: false,
          },
          {
            status: 'error',
            path: 'missing.ts',
            code: 'path-not-found',
            error: 'file not found',
          },
        ],
        truncated: true,
        totalBytesReturned: 20,
        totalScannedBytes: 20,
      };
    };

    const result = await client.callTool({
      name: 'read_files',
      arguments: { paths: ['a.ts', 'missing.ts'] },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? '';
    expect(text).toMatch(/^\[read_files requested=2 ok=1 errors=1\]/);
    expect(text.indexOf('1 OK a.ts')).toBeLessThan(text.indexOf('--- a.ts'));
    expect(text).toContain('2 ERROR missing.ts [path-not-found]');
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      results: [
        {
          path: 'a.ts',
          status: 'ok',
          content: 'export const a = 1;\n',
          startLine: 1,
          endLine: 1,
          completeFile: true,
          hasMore: false,
          totalLines: 1,
        },
        {
          path: 'missing.ts',
          status: 'error',
          code: 'path-not-found',
          error: 'file not found',
        },
      ],
    });
  });

  it('reads an oversized range as its first 400 lines instead of refusing it', async () => {
    let sent: unknown;
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/tools/read-files');
      expect(method).toBe('POST');
      sent = body;
      return {
        results: [
          {
            status: 'ok',
            path: 'a.ts',
            content: 'export const a = 1;\n',
            startLine: 1,
            endLine: 1,
            totalLines: 1,
            totalBytes: 20,
            eof: true,
            completeFile: true,
            hasMore: false,
            truncated: false,
          },
        ],
        truncated: false,
        totalBytesReturned: 20,
        totalScannedBytes: 20,
      };
    };
    const result = await client.callTool({
      name: 'read_file',
      arguments: { path: 'a.ts', startLine: 1, endLine: 1000 },
    });
    expect(result.isError).not.toBe(true);
    expect(sent).toEqual({ files: [{ path: 'a.ts', startLine: 1, endLine: 400 }] });
  });

  it('rejects reversed ranges and raw ranged reads before transport', async () => {
    const call = (arguments_: Record<string, unknown>) =>
      client.callTool({ name: 'read_file', arguments: arguments_ });
    const reversed = await call({ path: 'a.ts', startLine: 20, endLine: 10 });
    expect(reversed.isError).toBe(true);
    expect(JSON.stringify(reversed.content)).toContain('must be greater than or equal');

    const rawRange = await call({ path: 'a.ts', startLine: 1, endLine: 2, raw: true });
    expect(rawRange.isError).toBe(true);
    expect(JSON.stringify(rawRange.content)).toContain('cannot be combined');
  });

  it('returns strong Gilde and local craftbooks with direct invocation instructions from search', async () => {
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/tools/search');
      expect(method).toBe('POST');
      expect(body).toMatchObject({
        query: 'improve the physics for how cars drive',
        gezelId: 'meester',
        includeShared: true,
      });
      return {
        results: [
          {
            kind: 'file',
            title: 'Vehicle dynamics',
            path: 'src/physics.ts',
            source: 'workspace',
            retrievalSource: 'workspace',
            projectId: 'project-a',
            line: 12,
            lineEnd: 20,
            snippet: 'Suspension and tire friction.',
            score: 0.8,
          },
        ],
        truncated: false,
        craftbooks: [
          {
            id: 'vehicle-physics',
            name: 'Vehicle physics',
            description: 'Tune realistic vehicle motion.',
            source: 'bundled',
            stepCount: 4,
            score: 0.52,
            invocation: {
              tool: 'invoke_craftbook',
              arguments: {
                craftbookId: 'vehicle-physics',
                description: 'improve the physics for how cars drive',
              },
            },
          },
          {
            id: 'local-driving-review',
            name: 'Driving review',
            source: 'local',
            stepCount: 2,
            score: 0.4,
            invocation: {
              tool: 'invoke_craftbook',
              arguments: {
                craftbookId: 'local-driving-review',
                description: 'improve the physics for how cars drive',
              },
            },
          },
        ],
      };
    };

    const result = await client.callTool({
      name: 'search',
      arguments: { query: 'improve the physics for how cars drive' },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(text).toContain('[workspace] src/physics.ts:12-20');
    expect(text).toContain('[craftbook:Gilde] Vehicle physics');
    expect(text).toContain('[craftbook:local] Driving review');
    expect(text).toContain(
      'call `invoke_craftbook` directly with arguments `{"craftbookId":"vehicle-physics","description":"improve the physics for how cars drive"}`',
    );
    expect(result.structuredContent).toMatchObject({
      count: 1,
      craftbooks: [
        { id: 'vehicle-physics', source: 'bundled' },
        { id: 'local-driving-review', source: 'local' },
      ],
    });
  });

  it('searches only knowledge when catalogs are named and sources are not', async () => {
    const bodies: Array<Record<string, unknown> | undefined> = [];
    handler = (_url, _method, body) => {
      bodies.push(body);
      return { results: [], truncated: false, craftbooks: [] };
    };

    await client.callTool({
      name: 'search',
      arguments: { query: 'blob indexer', catalogs: ['azure-docs-main'] },
    });
    await client.callTool({
      name: 'search',
      arguments: { query: 'blob indexer', catalogs: ['azure-docs-main'], sources: ['shared'] },
    });

    expect(bodies[0]).toMatchObject({ catalogs: ['azure-docs-main'], sources: ['knowledge'] });
    expect(bodies[1]).toMatchObject({ catalogs: ['azure-docs-main'], sources: ['shared'] });
  });

  it('does not report a timed-out source as an empty corpus', async () => {
    handler = () => ({ results: [], truncated: true, sourcesIncomplete: true, craftbooks: [] });

    const result = await client.callTool({ name: 'search', arguments: { query: 'quiche' } });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(text).not.toContain('No indexed project knowledge matched');
    expect(text).toContain('some sources did not answer in time');
    expect(text).toContain('not evidence the topic is absent');
    expect(result.structuredContent).toMatchObject({ count: 0, truncationReason: 'incomplete' });
  });

  it('says weak matches were hidden rather than that nothing is indexed', async () => {
    handler = () => ({
      results: [],
      truncated: false,
      hiddenBelowRelevanceFloor: 3,
      craftbooks: [],
    });

    const result = await client.callTool({ name: 'search', arguments: { query: 'quiche' } });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(text).toContain('No closely relevant results (3 weak matches hidden)');
    expect(text).not.toContain('No indexed project knowledge matched');
  });

  it('calls grep_files with the hardened search contract and renders grep-style context', async () => {
    let requestBody: Record<string, unknown> | undefined;
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/tools/search-files');
      expect(method).toBe('POST');
      requestBody = body;
      return {
        mode: 'matches',
        matches: [
          {
            path: 'src/app.ts',
            line: 12,
            text: 'const needle = true;',
            before: [{ line: 11, text: '// before' }],
            after: [{ line: 13, text: '// after' }],
          },
        ],
        files: [],
        count: 1,
        truncated: true,
        truncationReason: 'limit',
        nextCursor: 1,
        engine: 'ripgrep',
      };
    };

    const result = await client.callTool({
      name: 'grep_files',
      arguments: {
        pattern: 'needle',
        literal: true,
        includeGlobs: ['**/*.ts'],
        contextLines: 1,
        maxResults: 1,
      },
    });
    expect(requestBody).toMatchObject({
      pattern: 'needle',
      literal: true,
      includeGlobs: ['**/*.ts'],
      contextLines: 1,
      maxResults: 1,
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');
    expect(text).toContain('src/app.ts-11-// before');
    expect(text).toContain('src/app.ts:12:const needle = true;');
    expect(text).toContain('src/app.ts-13-// after');
    expect(text).toContain('Continue with cursor=1');
    expect(result.structuredContent).toEqual({
      summary: '1 match (engine=ripgrep).',
      query: 'needle',
      matches: [
        {
          path: 'src/app.ts',
          line: 12,
          text: 'const needle = true;',
          before: [{ line: 11, text: '// before' }],
          after: [{ line: 13, text: '// after' }],
        },
      ],
      count: 1,
      truncated: true,
      engine: 'ripgrep',
      mode: 'matches',
      nextCursor: 1,
      truncationReason: 'limit',
    });
  });

  it('marks anticipated Playwright process failures as MCP execution errors', async () => {
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/run-playwright');
      expect(method).toBe('POST');
      expect(body).toEqual({
        path: 'tests/failing.spec.ts',
        gezelId: 'meester',
        sessionId: 'session-a',
      });
      return { ok: false, log: '1 test failed', error: 'exit 1' };
    };

    const result = await client.callTool({
      name: 'run_playwright_script',
      arguments: { path: 'tests/failing.spec.ts' },
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(JSON.stringify(result.content)).toContain('1 test failed');
  });

  it('ends the turn on a pending Playwright approval instead of reporting a failure', async () => {
    handler = () => ({ ok: false, log: '', approvalPending: true, questionId: 'q-playwright' });

    const result = await client.callTool({
      name: 'run_playwright_script',
      arguments: { path: 'scripts/scrape.ts' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      state: 'approval_pending',
      approvalPending: true,
      questionId: 'q-playwright',
    });
    expect(JSON.stringify(result.content)).toContain('needs user approval');
  });

  it('reports a declined Playwright script as an execution error', async () => {
    handler = () => ({
      ok: false,
      log: '',
      declined: 'User previously declined to run the Playwright script `scripts/scrape.ts`.',
    });

    const result = await client.callTool({
      name: 'run_playwright_script',
      arguments: { path: 'scripts/scrape.ts' },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('previously declined');
  });

  it('marks an entirely declined npm install batch as an execution error', async () => {
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/npm-install');
      expect(method).toBe('POST');
      expect(body).toMatchObject({ packages: [{ package: 'left-pad' }] });
      return {
        results: [
          {
            kind: 'declined',
            package: 'left-pad',
            version: 'latest',
            reason: 'User declined this dependency.',
          },
        ],
      };
    };

    const result = await client.callTool({
      name: 'npm_install',
      arguments: { packages: [{ package: 'left-pad' }] },
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(JSON.stringify(result.content)).toContain('User declined this dependency.');
  });

  it('returns validated structured task data for reads and mutations', async () => {
    handler = (url, method, body) => {
      if (url.pathname === '/api/projects/project-a/tasks/7' && method === 'GET') {
        return {
          ref: 'project-a/7',
          title: 'Ship it',
          status: 'active',
          assignee: { kind: 'user' },
          craftbook: { steps: [] },
        };
      }
      if (url.pathname === '/api/projects/project-a/tasks/7/status' && method === 'POST') {
        expect(body).toEqual({ status: 'paused' });
        return {
          ref: 'project-a/7',
          title: 'Ship it',
          status: 'paused',
          assignee: { kind: 'user' },
          craftbook: { steps: [] },
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };

    const read = await client.callTool({
      name: 'get_task',
      arguments: { ref: 'project-a/7' },
    });
    expect(read.structuredContent).toMatchObject({
      summary: 'Loaded task project-a/7.',
      operation: 'get',
      ref: 'project-a/7',
      status: 'active',
    });

    const update = await client.callTool({
      name: 'set_task_status',
      arguments: { ref: 'project-a/7', status: 'paused' },
    });
    expect(update.isError).not.toBe(true);
    expect(update.structuredContent).toMatchObject({
      summary: 'project-a/7 → paused',
      operation: 'set_status',
      ref: 'project-a/7',
      status: 'paused',
    });
  });

  it('returns validated structured Git execution data', async () => {
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/projects/project-a/tools/git');
      expect(method).toBe('POST');
      expect(body).toEqual({ subcommand: 'status', args: ['--short'] });
      return {
        code: 0,
        stdout: ' M src/app.ts\n',
        stderr: '',
        stdoutTruncated: false,
        timedOut: false,
      };
    };

    const result = await client.callTool({
      name: 'run_git',
      arguments: { subcommand: 'status', args: ['--short'] },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      summary: 'git status completed (exit 0).',
      state: 'completed',
      ok: true,
      command: 'git',
      args: ['status', '--short'],
      code: 0,
      stdout: ' M src/app.ts\n',
      stderr: '',
      stdoutTruncated: false,
      timedOut: false,
    });
  });

  it('creates from an exact gilde template through create_gezel without a redundant role', async () => {
    let installedBody: Record<string, unknown> | undefined;
    handler = (url, method, body) => {
      expect(url.pathname).toBe('/api/catalog/gezel-template/designer/install');
      expect(method).toBe('POST');
      installedBody = body;
      return {
        id: 'designer-1',
        name: body?.name,
        role: 'Designer',
      };
    };

    const result = await client.callTool({
      name: 'create_gezel',
      arguments: { templateId: 'designer' },
    });

    expect(installedBody).toMatchObject({ gender: expect.any(String), name: expect.any(String) });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining('from template "designer"'),
        }),
      ]),
    );
  });

  it('lists shared-roster and workspace-local gezels in one labeled result', async () => {
    handler = (url) => {
      switch (url.pathname) {
        case '/api/projects/project-a/gezels':
          return { projectId: 'project-a', gezelIds: ['shared-1'] };
        case '/api/projects/project-a/local-gezels':
          return {
            gezels: [
              { id: 'proj__project-a__project', name: '@project', role: 'Repository guide' },
            ],
          };
        case '/api/gezels':
          return { gezels: [{ id: 'shared-1', name: 'Maya', role: 'Developer' }] };
        default:
          throw new Error(`Unexpected request: ${url}`);
      }
    };

    const result = await client.callTool({
      name: 'list_project_gezels',
      arguments: {},
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(text).toContain('Shared roster (1):');
    expect(text).toContain('Maya (Developer)');
    expect(text).toContain('Workspace-local (1):');
    expect(text).toContain('@project (Repository guide)');
  });

  it('marks a missing message project as non-retryable without blaming the display name', async () => {
    handler = (url) => {
      if (url.pathname === '/api/projects') {
        return {
          projects: [
            { id: 'default', name: 'Default' },
            { id: 'squisq', name: 'squisq' },
          ],
        };
      }
      if (url.pathname.startsWith('/api/projects/')) {
        throw new Error('project not found');
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const result = await client.callTool({
      name: 'message_gezel',
      arguments: {
        gezel: 'voorman',
        project: 'Battle of Ypres Presentation',
        message: 'Please start the outline.',
      },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(result.isError).toBe(true);
    expect(text).toContain('does not exist');
    expect(text).toContain('[runtime: non-retryable]');
    expect(text).toContain('Project ids and exact display names are both accepted');
    expect(text).toContain('For an existing project, use one of the ids above');
    expect(text).not.toContain('not the display name');
  });

  it.each([
    {
      deliveryState: 'parked' as const,
      expected: ["has NOT entered Maya's provider queue", 'END YOUR TURN NOW', 'releases the slot'],
    },
    {
      deliveryState: 'dispatched' as const,
      expected: [
        "Maya's turn has entered the provider queue",
        'END YOUR TURN NOW',
        'releases its provider slot',
      ],
    },
  ])(
    'distinguishes a $deliveryState async message and tells the caller to release its slot',
    async ({ deliveryState, expected }) => {
      handler = (url) => {
        if (url.pathname === '/api/gezels/maya/message') {
          return {
            accepted: true,
            sessionId: 'maya-session',
            toGezelId: 'maya',
            toGezelName: 'Maya',
            deliveryState,
          };
        }
        throw new Error(`Unexpected request: ${url}`);
      };

      const result = await client.callTool({
        name: 'message_gezel',
        arguments: { gezel: 'maya', message: 'Please report status.' },
      });
      const text = (result.content as Array<{ type: string; text?: string }>)
        .map((item) => item.text ?? '')
        .join('\n');

      expect(result.isError).not.toBe(true);
      for (const fragment of expected) expect(text).toContain(fragment);
    },
  );

  // A tool that calls the API without its own catch used to hand the model
  // the bare HTTP status line: the SDK stringifies an uncaught throw to
  // `error.message` and nothing else, so the daemon's `hint` — the only
  // sentence that says WHY — was discarded one layer above the fix that
  // taught `unwrapApiError` to read it. Seen on `craftbook-author-fanout`,
  // where `list_projects` came back as
  // "Gezel API error 403 on GET /api/projects?rollup=1" and the gezel had
  // nothing to redirect on.
  it('surfaces the daemon hint for a tool that has no catch of its own', async () => {
    handler = (url) => {
      if (url.pathname === '/api/projects') {
        return {
          __status: 403,
          body: { error: 'forbidden', hint: 'project collection requires a coordinator session' },
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const result = await client.callTool({ name: 'list_projects', arguments: {} });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(result.isError).toBe(true);
    expect(text).toContain('project collection requires a coordinator session');
    expect(text).toContain('list_projects');
  });

  // The daemon raises `no step "extract" to activate`, but its
  // unhandled-error middleware answers `{ error: 'internal_error' }`, so the
  // model read a bare 500 and re-emitted the identical call. Wild-caught on
  // `conflict-synthesis` (qwen3.6-35b): three byte-identical
  // `advance_task_step` calls, same 500 each time, then the turn died.
  it('names the steps that actually exist when advance_task_step is rejected', async () => {
    handler = (url, method) => {
      if (
        method === 'POST' &&
        url.pathname === '/api/projects/project-a/tasks/1/steps/scope/complete'
      ) {
        return { __status: 500, body: { error: 'internal_error', requestId: 'req-1' } };
      }
      if (method === 'GET' && url.pathname === '/api/projects/project-a/tasks/1') {
        return {
          ref: 'project-a/1',
          title: 'Synthesize',
          status: 'active',
          craftbook: {
            steps: [
              { id: 'scope', name: 'Scope' },
              { id: 'synthesize', name: 'Synthesize' },
              { id: 'review', name: 'Review' },
            ],
          },
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };

    const result = await client.callTool({
      name: 'advance_task_step',
      arguments: { ref: 'project-a/1', stepId: 'scope', next: 'extract' },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(result.isError).toBe(true);
    expect(text).toContain('has no step "extract"');
    expect(text).toContain('"synthesize"');
    expect(text).toContain('"review"');
  });

  // The notes come back newest first and the closing line took the last one,
  // so a month close ended on its first draft's wrong total (2026-12-22).
  it.each([
    ['the newest note', '2026-12-22T21:16:00.000Z', true],
    ['no note when the report changed after both', '2026-12-22T21:22:06.000Z', false],
  ])('closes a finished task on %s', async (_label, reportChangedAt, quoted) => {
    const author = { kind: 'gezel', gezelId: 'meester', name: 'Tamsin' };
    handler = (url, method) => {
      if (method === 'POST' && url.pathname.endsWith('/tasks/1/steps/outcome/complete')) {
        const task = {
          ref: 'project-a/1',
          projectId: 'project-a',
          num: 1,
          title: 'Close November',
          status: 'complete',
          craftbook: {
            id: 'month-close',
            name: 'Close the Month',
            steps: [
              {
                id: 'outcome',
                name: 'Deliver the outcome',
                completedAt: '2026-12-22T21:25:26.000Z',
                advanceWhen: { file: 'tasks/1/report.md', artifact: true },
              },
            ],
          },
        };
        return { task };
      }
      if (method === 'GET' && url.pathname.endsWith('/tasks/1/notes')) {
        return {
          notes: [
            { id: 'b', at: '2026-12-22T21:18:30.958Z', author, text: 'Out $3,000.08.' },
            { id: 'a', at: '2026-12-22T21:15:25.265Z', author, text: 'Out $2,996.39.' },
          ],
        };
      }
      if (method === 'GET' && url.pathname === '/api/projects/project-a/artifacts') {
        return {
          files: [
            {
              name: 'report.md',
              path: 'tasks/1/report.md',
              isDirectory: false,
              mtimeMs: Date.parse(reportChangedAt),
            },
          ],
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };

    const result = await client.callTool({
      name: 'advance_task_step',
      arguments: { ref: 'project-a/1', stepId: 'outcome' },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(text).toContain('Finished "Deliver the outcome"');
    expect(text).not.toContain('$2,996.39');
    expect(text.includes('$3,000.08')).toBe(quoted);
  });

  // derive_file appended "The script must fs.writeFileSync the output
  // itself." to every verification failure, including the one where the
  // script had already done exactly that and the file was on disk — it was
  // simply not tabular. Three developer gezels on the inaugural
  // `craftbook-author-gate-script` run were told to repeat the one thing
  // they had done and never called the tool again.
  it('does not blame the write when derive_file rejects non-tabular output', async () => {
    handler = (url, method) => {
      if (method === 'POST' && url.pathname === '/api/projects/project-a/derive-file') {
        return {
          ok: false,
          code: 0,
          stdout: 'Written: {"totalItems":10}\n',
          stderr: '',
          stdoutTruncated: false,
          stderrTruncated: false,
          timedOut: false,
          verifyError:
            'out/inventory-report.json does not parse as a data table (expected a non-empty JSON array, delimited rows with a header, or a Markdown table).',
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };

    const result = await client.callTool({
      name: 'derive_file',
      arguments: {
        script: 'import fs from "node:fs";',
        outputPath: 'out/inventory-report.json',
      },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(result.isError).toBe(true);
    expect(text).not.toContain('The script must fs.writeFileSync the output itself.');
    expect(text).toContain('The file WAS written');
    expect(text).toContain('write_file');
  });

  // A 422 from the craftbook document writer came back through `cbResult`,
  // which carries no `isError` bit — so a rejection where NOTHING was saved
  // was booked as a successful call, and `UnresolvedToolFailureLedger`
  // (which treats any non-error as "the model found a shape that works")
  // cleared the tool's standing entry instead of counting the loop. Three
  // consecutive rejections on `craftbook-author-gate-script` all recorded
  // success=true.
  it('marks a rejected craftbook_write as a failure, not a success', async () => {
    handler = (url, method) => {
      if (method === 'POST' && url.pathname === '/api/craftbooks/document') {
        return {
          __status: 422,
          body: {
            error: 'invalid_craftbook',
            formatted: '1. scripts: expected record, got array.',
          },
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };

    const result = await client.callTool({
      name: 'craftbook_write',
      arguments: { create: true, content: '{"name":"Broken","steps":[]}', format: 'json' },
    });
    const text = (result.content as Array<{ type: string; text?: string }>)
      .map((item) => item.text ?? '')
      .join('\n');

    expect(result.isError).toBe(true);
    expect(text).toContain('scripts: expected record, got array.');
    expect(text).toContain('NOT saved');
  });

  // Creating again under a used name once replaced the first craftbook, so a
  // model that meant to edit it needs the way to do that.
  it('says which craftbook a new one was saved beside, and how to change that one', async () => {
    handler = (url, method) => {
      if (method === 'POST' && url.pathname === '/api/craftbooks/document') {
        return {
          craftbook: { id: 'weekly-notes-2', name: 'Weekly notes' },
          format: 'json',
          stepCount: 1,
          gatedSteps: 0,
          existingId: 'weekly-notes',
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };
    const result = await client.callTool({
      name: 'craftbook_write',
      arguments: { create: true, content: '{"name":"Weekly notes","steps":[]}', format: 'json' },
    });
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? '';
    expect(text).toContain('Created craftbook "Weekly notes" (weekly-notes-2)');
    expect(text).toContain('"weekly-notes" was already there and is unchanged');
    expect(text).toContain('craftbook_write with craftbook: "weekly-notes"');
  });

  it('says what an exported craftbook no longer asks for or may do unasked', async () => {
    handler = (url, method) => {
      if (
        method === 'POST' &&
        url.pathname === '/api/projects/project-a/tasks/1/export-craftbook'
      ) {
        return {
          craftbook: { id: 'heron-report', name: 'Heron report' },
          droppedInputs: ['tone'],
          clearedApprovals: ['builtin.shell'],
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };
    const result = await client.callTool({
      name: 'export_task_craftbook',
      arguments: { task: 'project-a/1' },
    });
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? '';
    expect(text).toContain('id: heron-report');
    expect(text).toContain('no longer asks for tone');
    expect(text).toContain('asked again before it uses builtin.shell');
  });

  // A task runs its own copy of the template it came from. Saving the
  // template said only "Saved craftbook", and Mistral 5 Nano saved its repair
  // there 30 times while the running task kept its failing step.
  describe('craftbook_write on a template with a running task', () => {
    const saveTemplate = async (tasksByStatus: Record<string, unknown[]>) => {
      handler = (url, method) => {
        if (
          method === 'PUT' &&
          url.pathname === '/api/craftbooks/quarterly-brief-assembly/document'
        ) {
          return {
            craftbook: { id: 'quarterly-brief-assembly', name: 'Quarterly Brief Assembly' },
            format: 'json',
            stepCount: 2,
            gatedSteps: 1,
          };
        }
        if (method === 'GET' && url.pathname === '/api/tasks') {
          return { tasks: tasksByStatus[url.searchParams.get('status') ?? ''] ?? [] };
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      };
      const result = await client.callTool({
        name: 'craftbook_write',
        arguments: { craftbook: 'quarterly-brief-assembly', content: '{}', format: 'json' },
      });
      return (result.content as Array<{ type: string; text?: string }>)
        .map((item) => item.text ?? '')
        .join('\n');
    };
    const running = (ref: string, craftbookId: string, sourceId?: string) => ({
      ref,
      craftbook: { id: craftbookId, name: 'x', entryStepId: 'draft', steps: [] },
      ...(sourceId ? { sourceCraftbookIds: [{ role: 'main', catalogId: sourceId }] } : {}),
    });

    it('says which running tasks keep their own copy, and how to change one', async () => {
      const text = await saveTemplate({
        active: [
          running('quarterly-brief/1', 'quarterly-brief-assembly'),
          running('other/3', 'something-else'),
        ],
        paused: [running('quarterly-brief/2', 'renamed-copy', 'quarterly-brief-assembly')],
      });
      expect(text).toContain('Saved craftbook "Quarterly Brief Assembly"');
      expect(text).toContain(
        'Tasks quarterly-brief/1, quarterly-brief/2 still run their own copy of this craftbook',
      );
      expect(text).not.toContain('other/3');
      expect(text).toContain('call craftbook_write with `task: "quarterly-brief/1"`');
      expect(text).toContain('a changed check reaches only a fresh run');
    });

    it('adds nothing when no running task came from the template', async () => {
      const text = await saveTemplate({ active: [running('other/3', 'something-else')] });
      expect(text).toBe(
        'Saved craftbook "Quarterly Brief Assembly" (quarterly-brief-assembly) — 1 of 2 steps are gated.',
      );
    });
  });

  // The task's embedded craftbook keeps its template's id, so models pass
  // both `task` and `craftbook`. `craftbook` used to win: every edit went to
  // the local template while the task ran its unchanged copy.
  describe('craftbook target with both task and craftbook', () => {
    const taskFixture = {
      ref: 'project-a/1',
      title: 'Quarterly brief',
      craftbook: {
        id: 'quarterly-brief-assembly',
        name: 'Quarterly Brief Assembly',
        entryStepId: 'draft',
        steps: [{ id: 'draft', name: 'Draft the brief', prompt: 'Write it.' }],
      },
    };

    it("targets the task's own copy when craftbook names the book that task runs", async () => {
      handler = (url, method) => {
        if (method === 'GET' && url.pathname === '/api/projects/project-a/tasks/1') {
          return taskFixture;
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      };

      const result = await client.callTool({
        name: 'craftbook_read',
        arguments: { task: 'project-a/1', craftbook: 'quarterly-brief-assembly' },
      });
      const text = (result.content as Array<{ type: string; text?: string }>)
        .map((item) => item.text ?? '')
        .join('\n');

      expect(result.isError).toBeFalsy();
      expect(text).toContain('"target": "task project-a/1"');
    });

    it('refuses, naming both choices, when task and craftbook name different books', async () => {
      handler = (url, method) => {
        if (method === 'GET' && url.pathname === '/api/projects/project-a/tasks/1') {
          return taskFixture;
        }
        throw new Error(`Unexpected request: ${method} ${url.pathname}`);
      };

      const result = await client.callTool({
        name: 'craftbook_add_step',
        arguments: {
          task: 'project-a/1',
          craftbook: 'some-other-book',
          name: 'Verify',
          prompt: 'Check the brief.',
        },
      });
      const text = (result.content as Array<{ type: string; text?: string }>)
        .map((item) => item.text ?? '')
        .join('\n');

      expect(result.isError).toBe(true);
      expect(text).toContain('runs its own copy of craftbook "quarterly-brief-assembly"');
      expect(text).toContain('Pass only `task`');
    });
  });

  // Every `project` argument in this file is resolved through
  // `resolveProjectId` because models reach for the display name they see
  // in chat. The projectId half of a task REF was not, so
  // `list_tasks({ project: "PowerPoint Grounding Eval" })` succeeded while
  // `get_task({ ref: "PowerPoint Grounding Eval/1" })` came back as a bare
  // `Gezel API error 400` — and the eval sessions that hit it stopped using
  // the task tools altogether.
  it('accepts a project display name in a task ref', async () => {
    handler = (url, method) => {
      if (method === 'GET' && url.pathname === '/api/projects/PowerPoint Grounding Eval') {
        return { __status: 404, body: { error: 'not_found' } };
      }
      if (method === 'GET' && url.pathname === '/api/projects') {
        return {
          projects: [{ id: 'powerpoint-grounding-eval', name: 'PowerPoint Grounding Eval' }],
        };
      }
      if (method === 'GET' && url.pathname === '/api/projects/powerpoint-grounding-eval/tasks/1') {
        return {
          ref: 'powerpoint-grounding-eval/1',
          title: 'Build the deck',
          status: 'active',
          assignee: { kind: 'user' },
          craftbook: { steps: [] },
        };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };

    const result = await client.callTool({
      name: 'get_task',
      arguments: { ref: 'PowerPoint Grounding Eval/1' },
    });

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      operation: 'get',
      ref: 'powerpoint-grounding-eval/1',
    });
  });

  // `note` is the argument name models reach for on a tool called
  // `write_task_note`, and the rejection happens in the SDK's schema
  // validation before any handler-side coercion can help — so the slip cost
  // a whole turn. It is the most frequent argument-validation failure in the
  // eval corpus; three unrelated sessions in the new hard suites hit it.
  it('accepts `note` and `content` as aliases for the task-note body', async () => {
    let received: Record<string, unknown> | undefined;
    handler = (url, method, body) => {
      if (method === 'POST' && url.pathname === '/api/projects/project-a/tasks/1/notes') {
        received = body;
        return { note: { id: 'note-1', at: '2026-08-30T00:00:00.000Z', text: 'Computed totals.' } };
      }
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    };

    const viaNote = await client.callTool({
      name: 'write_task_note',
      arguments: { ref: 'project-a/1', note: 'Computed totals.' },
    });
    expect(viaNote.isError).not.toBe(true);
    expect(received).toMatchObject({ text: 'Computed totals.' });

    // `content` is not a guess — the shipped `investigate` and
    // `pull-request-review` craftbooks tell the assignee to call
    // `write_task_note({ ref, content: … })`, so a gezel following the
    // catalog verbatim used to get an argument-validation rejection.
    received = undefined;
    const viaContent = await client.callTool({
      name: 'write_task_note',
      arguments: { ref: 'project-a/1', content: 'Symptom summary.' },
    });
    expect(viaContent.isError).not.toBe(true);
    expect(received).toMatchObject({ text: 'Symptom summary.' });
  });

  // 1.26300.100: launching a book that declares DocBlocks downloaded the
  // catalog's older copy into the project beside the one Gezel ships, and
  // every later session there carried its tools.
  it('does not install a craftbook toolset the whole machine already has', async () => {
    const requests: string[] = [];
    handler = (url, method) => {
      requests.push(`${method} ${url.pathname}${url.search}`);
      if (url.pathname === '/api/projects/project-a/craftbooks') {
        return {
          items: [
            {
              manifest: {
                kind: 'craftbook-template',
                id: 'powerpoint-deck',
                toolsets: [{ toolsetId: 'docblocks', sourceId: 'bundled' }],
              },
            },
          ],
          missingToolsets: {},
        };
      }
      if (url.pathname === '/api/catalog/installed-toolsets') {
        return url.searchParams.get('scope') === 'system'
          ? { toolsets: [{ toolsetId: 'docblocks', sourceId: 'bundled', version: '2.7.5' }] }
          : { toolsets: [] };
      }
      throw new Error(`stop after the toolset check: ${method} ${url.pathname}`);
    };
    await client.callTool({
      name: 'invoke_craftbook',
      arguments: { craftbookId: 'powerpoint-deck', description: 'A short deck about France.' },
    });
    expect(requests.some((r) => r.startsWith('GET /api/catalog/installed-toolsets'))).toBe(true);
    expect(requests.filter((r) => r.startsWith('POST /api/catalog/toolset/'))).toEqual([]);
    expect(requests.filter((r) => r.startsWith('GET /api/catalog/toolset/'))).toEqual([]);
  });
});
