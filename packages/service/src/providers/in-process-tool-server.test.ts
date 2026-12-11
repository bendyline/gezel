import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { gezelPaths, projectArtifactsDir } from '@bendyline/gezel/paths';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type RunningService, startService } from '../service.js';
import {
  inProcessToolServerSpec,
  isGezelToolServerSpec,
  toolServerHost,
} from './in-process-tool-server.js';
import { McpBridge } from './mcp-bridge.js';
import type { StdioMcpServerSpec } from './mcp-spec.js';

const require = createRequire(import.meta.url);

let svc: RunningService;
let home: string;
let spec: StdioMcpServerSpec;

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  process.env.GEZEL_DISABLE_EMBEDDINGS = '1';
  home = await mkdtemp(join(tmpdir(), 'gezel-inproc-tools-'));
  svc = await startService({ home });
  const baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
  const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
  await httpFetch(`${baseUrl}/api/gezels`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${svc.context.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Ada', role: 'Developer' }),
  });
  spec = {
    command: 'node',
    args: [require.resolve('@bendyline/gezel-mcp/dist/server.js')],
    env: {
      GEZEL_BASE_URL: baseUrl,
      GEZEL_TOKEN: svc.context.token,
      GEZEL_AGENT_ID: 'ada',
      GEZEL_PROJECT_ID: 'default',
      GEZEL_HOME: svc.context.home,
      ...(svc.cert ? { GEZEL_CERT_PATH: gezelPaths(svc.context.home).runtime.cert } : {}),
    },
  };
}, 60_000);

afterAll(async () => {
  await svc?.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  delete process.env.GEZEL_MOCK_PROVIDER;
  delete process.env.GEZEL_DISABLE_EMBEDDINGS;
});

describe('gezel tool server hosted in the daemon', () => {
  it('is chosen only by GEZEL_MCP_HOST=inproc and only for gezel-mcp', () => {
    expect(toolServerHost({})).toBe('child');
    expect(toolServerHost({ GEZEL_MCP_HOST: 'inproc' })).toBe('inproc');
    expect(isGezelToolServerSpec(spec)).toBe(true);
    expect(isGezelToolServerSpec({ command: 'npx', args: ['some-other-mcp'], env: {} })).toBe(
      false,
    );
  });

  it('lists the same tools as the child', async () => {
    const child = new McpBridge();
    const hosted = new McpBridge();
    try {
      await child.start(spec);
      await hosted.start(inProcessToolServerSpec(spec));
      const names = (bridge: McpBridge) =>
        bridge
          .getOpenAITools()
          .map((tool) => tool.name)
          .sort();
      expect(names(hosted)).toEqual(names(child));
      expect(names(hosted).length).toBeGreaterThan(100);
    } finally {
      await child.stop();
      await hosted.stop();
    }
  }, 60_000);

  it('acts through the daemon with the session token', async () => {
    const hosted = new McpBridge();
    try {
      await hosted.start(inProcessToolServerSpec(spec));
      await hosted.callTool('write_artifact', {
        path: 'notes/in-process.md',
        content: 'written by the hosted tool server\n',
      });
      const written = await readFile(
        join(projectArtifactsDir(svc.context.home, 'default'), 'notes', 'in-process.md'),
        'utf8',
      );
      expect(written).toContain('hosted tool server');
    } finally {
      await hosted.stop();
    }
  }, 60_000);

  it('refuses to exit the daemon when its session code cannot be traded', async () => {
    const hosted = new McpBridge();
    const { GEZEL_TOKEN: _token, ...withoutToken } = spec.env ?? {};
    await expect(
      hosted.start(
        inProcessToolServerSpec({
          ...spec,
          env: { ...withoutToken, GEZEL_TOKEN_CODE: 'not-a-real-code' },
        }),
      ),
    ).rejects.toThrow(/refused to exit/);
    await hosted.stop().catch(() => {});
  }, 60_000);
});
