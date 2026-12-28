/**
 * Tool inventory & contract tests for the gezel-mcp server.
 *
 * Loads server.ts in a sandboxed env (`GEZEL_MCP_NO_MAIN=1` so the
 * stdio transport never starts), then introspects the McpServer's
 * `_registeredTools` map to make three guarantees:
 *
 *   1. Inventory — every name in `tool-inventory.ts` is registered, no
 *      surprise extras present. A rename or accidental deletion in
 *      `server.ts` fails the test loudly.
 *   2. Schema shape — every registered tool exposes a Zod input schema
 *      that is at least introspectable. Catches a tool registered with
 *      a non-Zod arg (which the OpenAI bridge's JSON-schema translator
 *      would silently turn into `{ type: 'object', properties: {} }`,
 *      letting the model send any garbage).
 *   3. Conditional registration — `request_tool_permission` only appears
 *      when `GEZEL_PERMISSION_PROMPT=1`, and only then. Other gated
 *      tools follow the same pattern via `CONDITIONALLY_REGISTERED_TOOLS`.
 *   4. Alias dispatch — legacy spellings from `RENAMED_TOOLS` stay
 *      callable through the wrapped `tools/call` handler without ever
 *      being registered (so they never appear in `tools/list`), and
 *      `GEZEL_MCP_TOOL_NAMING=legacy` flips the advertised spellings.
 *
 * The `_registeredTools` field on McpServer and the `_requestHandlers`
 * map on the underlying Server are private but stable across the SDK
 * 1.x line — see [mcp.d.ts]. If the SDK ever moves them, this test
 * gives us a single failure point to update rather than relying on each
 * tool's hand-rolled fixture.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_TOOLSETS } from '@bendyline/gezel';
import ts from 'typescript';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { unavailableToolsForPlatform } from './platform-tool-availability.js';
import {
  ALWAYS_REGISTERED_TOOLS,
  BUILTIN_TOOL_NAMES,
  CANONICAL_TOOL_NAMES,
  CONDITIONALLY_REGISTERED_TOOLS,
  LEGACY_TOOL_NAMES,
  RENAMED_TOOLS,
  RESERVED_TOOL_NAMES,
  TOOL_NAME_TOMBSTONES,
  TOOL_REGISTRY,
  normalizeToolNameSpelling,
} from './tool-inventory.js';

// The server builds its client on the client package's undici transport,
// which the global `fetch` stub below never reaches. Route it back to the
// stub: otherwise a dispatched handler dials GEZEL_BASE_URL for real, and
// on Linux the refused connection counts as transient, so every read
// retries with backoff and the dispatch tests outlive their timeout.
vi.mock('@bendyline/gezel-client/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@bendyline/gezel-client/node')>()),
  createPatientFetch: () =>
    Object.assign((...args: Parameters<typeof fetch>) => globalThis.fetch(...args), {
      close: async () => {},
      destroy: async () => {},
    }),
}));

interface RegisteredTool {
  description?: string;
  inputSchema?: z.ZodTypeAny;
  handler: (...args: unknown[]) => unknown;
}

interface InspectableServer {
  _registeredTools: Record<string, RegisteredTool>;
  server: {
    _requestHandlers: Map<string, (request: unknown, extra: unknown) => Promise<unknown>>;
  };
}

function callToolHandler(server: InspectableServer) {
  const handler = server.server._requestHandlers.get('tools/call');
  expect(handler, 'tools/call handler installed').toBeDefined();
  return async (name: string, args: Record<string, unknown>): Promise<string> => {
    const result = (await handler!(
      { method: 'tools/call', params: { name, arguments: args } },
      {},
    )) as { content?: Array<{ text?: string }> };
    return (result.content ?? []).map((c) => c.text ?? '').join(' ');
  };
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const platformUnavailableTools = new Set(unavailableToolsForPlatform(process.platform));
const platformAvailableAlwaysRegisteredTools = ALWAYS_REGISTERED_TOOLS.filter(
  (name) => !platformUnavailableTools.has(name),
);

function propNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function stringLiteralText(node: ts.Expression): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return undefined;
}

function readBuiltinToolsetGroups(): Map<string, string[]> {
  return new Map(BUILTIN_TOOLSETS.map((group) => [group.id, group.tools]));
}

/**
 * Discover every literal `server.tool("name", …)` registration directly
 * from the implementation modules, including registrations nested behind env gates.
 * Runtime `tools/list` cannot reveal a newly added conditional whose env var
 * is not yet known to the inventory; this source projection closes that gap.
 */
function readStaticServerToolRegistrations(): string[] {
  const sourcePaths = [
    resolve(__dirname, 'session-server.ts'),
    resolve(__dirname, 'cross-drawer-read-tools.ts'),
    resolve(__dirname, 'calculation-tools.ts'),
    resolve(__dirname, 'connector-action-tools.ts'),
    resolve(__dirname, 'camera-tools.ts'),
    resolve(__dirname, 'web-tools.ts'),
    resolve(__dirname, 'web-act-tools.ts'),
    resolve(__dirname, 'shell-tools.ts'),
    resolve(__dirname, 'github-tools.ts'),
  ];
  const names: string[] = [];
  function visit(node: ts.Node): void {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'DELEGATION_ROLE_SPECS' &&
      node.initializer &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const element of node.initializer.elements) {
        if (!ts.isObjectLiteralExpression(element)) continue;
        const slugProperty = element.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) && propNameText(property.name) === 'slug',
        );
        const slug = slugProperty ? stringLiteralText(slugProperty.initializer) : undefined;
        if (slug) names.push(`delegate_${slug}`, `consult_${slug}`);
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'tool'
    ) {
      const name = node.arguments[0];
      if (name && ts.isStringLiteralLike(name)) names.push(name.text);
    }
    ts.forEachChild(node, visit);
  }
  for (const sourcePath of sourcePaths) {
    const text = readFileSync(sourcePath, 'utf8');
    visit(ts.createSourceFile(sourcePath, text, ts.ScriptTarget.Latest, true));
  }
  return names;
}

async function loadServer(env: Record<string, string> = {}): Promise<InspectableServer> {
  // Belt-and-suspenders: even with GEZEL_MCP_NO_MAIN=1 the module still
  // constructs a GezelClient at top level. A real fetch attempt would
  // need a server to talk to; we stub fetch globally so any accidental
  // network call during registration fails loudly rather than hangs.
  vi.stubGlobal('fetch', () => {
    throw new Error('fetch should not be called during MCP tool registration');
  });
  for (const [k, v] of Object.entries({
    GEZEL_MCP_NO_MAIN: '1',
    GEZEL_BASE_URL: 'http://127.0.0.1:0',
    GEZEL_TOKEN: 'test-token',
    GEZEL_AGENT_ID: 'test-agent',
    GEZEL_PROJECT_ID: 'test-project',
    GEZEL_SESSION_ID: 'test-session',
    GEZEL_HOME: '/tmp/gezel-mcp-test',
    ...env,
  })) {
    vi.stubEnv(k, v);
  }
  // Bust the module cache so each call sees fresh registrations under
  // the env we just stubbed.
  vi.resetModules();
  const mod = await import('./server.js');
  return mod.server as unknown as InspectableServer;
}

describe('MCP tool inventory', () => {
  let server: InspectableServer;

  beforeAll(async () => {
    server = await loadServer();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('registers every platform-available tool in the always-registered list', () => {
    const registered = new Set(Object.keys(server._registeredTools));
    const missing = platformAvailableAlwaysRegisteredTools.filter((name) => !registered.has(name));
    expect(missing, `missing tools: ${missing.join(', ')}`).toEqual([]);
  });

  it('does not register any unexpected tools without env gating', () => {
    const registered = new Set(Object.keys(server._registeredTools));
    const expected = new Set<string>(ALWAYS_REGISTERED_TOOLS);
    const extras = Array.from(registered).filter((name) => !expected.has(name));
    expect(
      extras,
      `unexpected tools registered without inventory entry: ${extras.join(', ')}`,
    ).toEqual([]);
  });

  it('registers exactly the documented number of tools', () => {
    expect(Object.keys(server._registeredTools)).toHaveLength(
      platformAvailableAlwaysRegisteredTools.length,
    );
  });
});

describe('MCP canonical tool registry', () => {
  it('matches every literal server registration, including gated tools', () => {
    const registrations = readStaticServerToolRegistrations();
    expect(new Set(registrations).size, 'duplicate literal server.tool registrations').toBe(
      registrations.length,
    );
    expect(new Set(registrations)).toEqual(new Set(CANONICAL_TOOL_NAMES));
  });

  it('unifies every canonical always and conditional registration exactly once', () => {
    const expected = [...ALWAYS_REGISTERED_TOOLS, ...Object.keys(CONDITIONALLY_REGISTERED_TOOLS)];
    expect(CANONICAL_TOOL_NAMES).toEqual(expected);
    expect(new Set(CANONICAL_TOOL_NAMES).size).toBe(CANONICAL_TOOL_NAMES.length);
    expect(Object.keys(TOOL_REGISTRY)).toEqual(expected);

    for (const name of ALWAYS_REGISTERED_TOOLS) {
      expect(TOOL_REGISTRY[name]).toMatchObject({
        canonicalName: name,
        registration: 'always',
        advertisedByDefault: true,
        modelFacing: true,
      });
      expect(TOOL_REGISTRY[name].gate).toBeUndefined();
    }
    for (const [name, gate] of Object.entries(CONDITIONALLY_REGISTERED_TOOLS)) {
      expect(TOOL_REGISTRY[name as keyof typeof TOOL_REGISTRY]).toMatchObject({
        canonicalName: name,
        registration: 'conditional',
        advertisedByDefault: false,
        modelFacing: gate.modelFacing,
        gate: { envVar: gate.envVar, envValue: gate.envValue },
      });
    }
  });

  it('classifies every hidden alias with its exact canonical replacement', () => {
    expect(LEGACY_TOOL_NAMES).toEqual(Object.keys(RENAMED_TOOLS));
    expect(new Set(LEGACY_TOOL_NAMES).size).toBe(LEGACY_TOOL_NAMES.length);

    for (const [alias, canonical] of Object.entries(RENAMED_TOOLS)) {
      expect(CANONICAL_TOOL_NAMES).not.toContain(alias);
      expect(TOOL_REGISTRY[canonical].aliases).toContain(alias);
    }
    for (const entry of Object.values(TOOL_REGISTRY)) {
      for (const alias of entry.aliases) {
        expect(RENAMED_TOOLS[alias]).toBe(entry.canonicalName);
      }
    }
  });

  it('reserves canonical and hidden names for dynamic registration', () => {
    expect(BUILTIN_TOOL_NAMES).toEqual([...CANONICAL_TOOL_NAMES, ...LEGACY_TOOL_NAMES]);
    expect(new Set(BUILTIN_TOOL_NAMES).size).toBe(BUILTIN_TOOL_NAMES.length);
    expect(RESERVED_TOOL_NAMES).toEqual([
      ...BUILTIN_TOOL_NAMES,
      ...Object.keys(TOOL_NAME_TOMBSTONES),
    ]);
    expect(normalizeToolNameSpelling('WriteFile')).toBe(normalizeToolNameSpelling('write-file'));
    expect(normalizeToolNameSpelling('write-file')).toBe(normalizeToolNameSpelling('write_file'));
    expect(TOOL_REGISTRY.draft_connector_action).toMatchObject({
      registration: 'conditional',
      modelFacing: true,
      gate: { envVar: 'GEZEL_CONNECTORS_ENABLED', envValue: '1' },
    });
  });

  it('keeps removed and foreign model spellings outside the callable registry', () => {
    for (const [name, tombstone] of Object.entries(TOOL_NAME_TOMBSTONES)) {
      expect(BUILTIN_TOOL_NAMES).not.toContain(name);
      expect(CANONICAL_TOOL_NAMES).not.toContain(name);
      if (tombstone.replacement) expect(CANONICAL_TOOL_NAMES).toContain(tombstone.replacement);
    }
    expect(TOOL_NAME_TOMBSTONES).toMatchObject({
      update_task_step: { reason: 'no such MCP tool' },
      commitProjectGit: { reason: 'UI/client method, not an MCP tool' },
      listAudioVoices: { reason: 'UI/client method, not an MCP tool' },
      AskUserQuestion: { replacement: 'ask_user_question' },
      Grep: { replacement: 'grep_files' },
    });
  });
});

describe('MCP builtin toolset grouping', () => {
  it('assigns every always-registered tool to a built-in toolset group', () => {
    const groups = readBuiltinToolsetGroups();
    const grouped = new Set(Array.from(groups.values()).flat());
    const missing = ALWAYS_REGISTERED_TOOLS.filter((name) => !grouped.has(name));
    expect(
      missing,
      `always-registered tools missing from BUILTIN_TOOLSETS: ${missing.join(', ')}`,
    ).toEqual([]);
  });

  it('does not list unknown tools in built-in toolset groups', () => {
    const groups = readBuiltinToolsetGroups();
    const known = new Set<string>([
      ...ALWAYS_REGISTERED_TOOLS,
      ...Object.keys(CONDITIONALLY_REGISTERED_TOOLS),
    ]);
    const extras = Array.from(groups.entries()).flatMap(([groupId, tools]) =>
      tools.filter((toolName) => !known.has(toolName)).map((toolName) => `${groupId}:${toolName}`),
    );
    expect(extras, `BUILTIN_TOOLSETS names unknown tools: ${extras.join(', ')}`).toEqual([]);
  });
});

describe('MCP tool contracts', () => {
  let server: InspectableServer;

  beforeAll(async () => {
    server = await loadServer();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('every tool exposes a Zod input schema', () => {
    const offenders: string[] = [];
    for (const [name, def] of Object.entries(server._registeredTools)) {
      const schema = def.inputSchema;
      if (!schema || typeof (schema as { safeParse?: unknown }).safeParse !== 'function') {
        offenders.push(name);
      }
    }
    expect(offenders, `tools missing a Zod input schema: ${offenders.join(', ')}`).toEqual([]);
  });

  it('every tool has a non-empty description', () => {
    const offenders: string[] = [];
    for (const [name, def] of Object.entries(server._registeredTools)) {
      const desc = def.description?.trim() ?? '';
      if (desc.length === 0) offenders.push(name);
    }
    expect(
      offenders,
      `tools without a description (the model relies on it): ${offenders.join(', ')}`,
    ).toEqual([]);
  });

  it('every tool handler is a function', () => {
    for (const [name, def] of Object.entries(server._registeredTools)) {
      expect(typeof def.handler, `${name}.handler`).toBe('function');
    }
  });
});

describe('MCP conditional tool registration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  for (const [name, gate] of Object.entries(CONDITIONALLY_REGISTERED_TOOLS)) {
    it(`registers '${name}' only when ${gate.envVar}=${gate.envValue}`, async () => {
      const off = await loadServer({ [gate.envVar]: '' });
      expect(Object.keys(off._registeredTools)).not.toContain(name);

      const on = await loadServer({
        [gate.envVar]: String(gate.envValue) === '*' ? 'test-context' : gate.envValue,
      });
      expect(Object.keys(on._registeredTools)).toContain(name);
    });
  }
});

describe('MCP tool exclusion', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('GEZEL_MCP_EXCLUDE strips tools from registration', async () => {
    const server = await loadServer({
      GEZEL_MCP_EXCLUDE: 'read_file,write_file,list_dir',
    });
    const registered = new Set(Object.keys(server._registeredTools));
    expect(registered.has('read_file')).toBe(false);
    expect(registered.has('write_file')).toBe(false);
    expect(registered.has('list_dir')).toBe(false);
    // Sibling tools still register.
    expect(registered.has('stat')).toBe(true);
    expect(registered.has('make_dir')).toBe(true);
  });

  it('GEZEL_MCP_EXCLUDE accepts legacy spellings (canonicalized matching)', async () => {
    const server = await loadServer({
      GEZEL_MCP_EXCLUDE: 'readFile,writeFile,readdir,search_files',
    });
    const registered = new Set(Object.keys(server._registeredTools));
    expect(registered.has('read_file')).toBe(false);
    expect(registered.has('write_file')).toBe(false);
    expect(registered.has('list_dir')).toBe(false);
    expect(registered.has('grep_files')).toBe(false);
    expect(registered.has('stat')).toBe(true);
  });

  it('GEZEL_MCP_ALLOW accepts the hidden search_files alias', async () => {
    const server = await loadServer({ GEZEL_MCP_ALLOW: 'search_files' });
    const registered = new Set(Object.keys(server._registeredTools));
    expect([...registered]).toEqual(['grep_files']);
  });

  it('GEZEL_MCP_ALLOW restricts registration to the named tools', async () => {
    const server = await loadServer({
      GEZEL_MCP_ALLOW: 'list_tasks,read_task_notes',
    });
    const registered = new Set(Object.keys(server._registeredTools));
    expect(registered.has('list_tasks')).toBe(true);
    expect(registered.has('read_task_notes')).toBe(true);
    expect(registered.has('write_file')).toBe(false);
    expect(registered.has('ask_specialist')).toBe(false);
  });

  it('registers craftbook_update_step only in craftbook-editing session types', async () => {
    const ordinary = await loadServer({
      GEZEL_MCP_ALLOW: 'craftbook_update_step',
    });
    const taskEditor = await loadServer({
      GEZEL_MCP_ALLOW: 'craftbook_update_step',
      GEZEL_CRAFTBOOK_STEP_EDITING: '1',
    });

    expect(ordinary._registeredTools).not.toHaveProperty('craftbook_update_step');
    expect(taskEditor._registeredTools).toHaveProperty('craftbook_update_step');
  });

  it('GEZEL_MCP_EXCLUDE wins over GEZEL_MCP_ALLOW', async () => {
    const server = await loadServer({
      GEZEL_MCP_ALLOW: 'list_tasks,read_task_notes',
      GEZEL_MCP_EXCLUDE: 'read_task_notes',
    });
    const registered = new Set(Object.keys(server._registeredTools));
    expect(registered.has('list_tasks')).toBe(true);
    expect(registered.has('read_task_notes')).toBe(false);
  });
});

describe('MCP tool input schemas', () => {
  let server: InspectableServer;

  beforeAll(async () => {
    server = await loadServer();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  // A representative sample across tool groups. Every entry asserts the
  // documented happy-path input parses, and where an obviously required
  // field is missing, parse fails. Full per-tool behavioral coverage
  // belongs in the per-group test files; this is the contract pin.
  const samples: Array<{
    tool: string;
    valid: Record<string, unknown>;
    invalid?: Record<string, unknown>;
  }> = [
    { tool: 'search_memory', valid: { query: 'hello' }, invalid: {} },
    {
      tool: 'save_memory',
      valid: { text: 'a fact', scope: 'gezel', kind: 'pref' },
      invalid: { text: 'a' },
    },
    { tool: 'list_memories', valid: { scope: 'project' }, invalid: {} },
    { tool: 'list_dir', valid: { path: 'src' }, invalid: { path: 123 } },
    {
      tool: 'read_file',
      valid: { path: 'README.md', startLine: 10, endLine: 20 },
      invalid: {},
    },
    {
      tool: 'read_files',
      valid: { files: [{ path: 'README.md' }, { path: 'src/app.ts', startLine: 4, endLine: 9 }] },
      invalid: { paths: [] },
    },
    { tool: 'write_file', valid: { path: 'a.txt', content: 'hi' }, invalid: { path: 'a.txt' } },
    { tool: 'stat', valid: { path: 'package.json' }, invalid: {} },
    { tool: 'delete_path', valid: { path: 'tmp.txt' }, invalid: {} },
    { tool: 'make_dir', valid: { path: 'newdir' }, invalid: {} },
    {
      tool: 'rename',
      valid: { fromPath: 'a', toPath: 'b' },
      invalid: { fromPath: 'a' },
    },
    { tool: 'list_artifacts', valid: {} },
    { tool: 'read_artifact', valid: { path: 'r.md' }, invalid: {} },
    {
      tool: 'read_artifacts',
      valid: { files: [{ path: 'a.md' }, { path: 'b.md', startLine: 4, endLine: 9 }] },
      invalid: { paths: [] },
    },
    {
      tool: 'write_artifact',
      valid: { path: 'r.md', content: 'x' },
      invalid: { path: 'r.md', content: 42 },
    },
    {
      tool: 'write_artifact',
      valid: { path: 'r.json', jsonContent: { claims: [] } },
      invalid: { path: 'r.json', jsonContent: '{}' },
    },
    {
      tool: 'write_artifact',
      valid: { path: 'r.json', content: { claims: [{ supported: true, quote: '"Quoted" text' }] } },
      invalid: { path: 'r.json', content: 42 },
    },
    {
      tool: 'write_artifact',
      valid: { path: 'r.json', content: [{ title: 'Story', issues: [] }] },
      invalid: { path: 'r.json', content: null },
    },
    { tool: 'list_documents', valid: {} },
    { tool: 'list_gezels', valid: {} },
    { tool: 'list_projects', valid: {} },
    { tool: 'list_tasks', valid: {} },
    { tool: 'search_history', valid: {} },
    {
      tool: 'grep_files',
      valid: {
        pattern: 'needle',
        literal: true,
        includeGlobs: ['**/*.ts'],
        excludeGlobs: ['**/*.test.ts'],
        contextLines: 2,
        resultMode: 'matches',
        maxResults: 50,
      },
      invalid: { pattern: 'needle', maxResults: 201 },
    },
    {
      tool: 'delegate_developer',
      valid: {
        task: 'Write src/producer.ts for the event pipeline.',
        project: 'typescript-event-pipeline',
        expectedDeliverable: { kind: 'file', filePath: 'src/producer.ts' },
      },
      invalid: {},
    },
    {
      tool: 'consult_developer',
      valid: {
        question: 'Which event payload shape should producer.ts emit?',
        project: 'typescript-event-pipeline',
      },
      invalid: {},
    },
  ];

  for (const sample of samples) {
    it(`'${sample.tool}' input schema accepts the documented happy-path payload`, () => {
      const tool = server._registeredTools[sample.tool];
      expect(tool, `tool ${sample.tool} not registered`).toBeDefined();
      const schema = tool!.inputSchema;
      // The MCP SDK wraps the raw shape into a z.object; either way
      // safeParse exists. If the shape is `z.object({...})` the parse
      // applies; if it's a raw shape we wrap before parsing.
      const parser =
        schema && typeof (schema as { safeParse?: unknown }).safeParse === 'function'
          ? (schema as z.ZodTypeAny)
          : z.object(schema as unknown as z.ZodRawShape);
      const result = parser.safeParse(sample.valid);
      expect(result.success, JSON.stringify(result, null, 2)).toBe(true);
    });

    if (sample.invalid !== undefined) {
      it(`'${sample.tool}' input schema rejects an invalid payload`, () => {
        const tool = server._registeredTools[sample.tool];
        const schema = tool!.inputSchema;
        const parser =
          schema && typeof (schema as { safeParse?: unknown }).safeParse === 'function'
            ? (schema as z.ZodTypeAny)
            : z.object(schema as unknown as z.ZodRawShape);
        const result = parser.safeParse(sample.invalid);
        expect(result.success).toBe(false);
      });
    }
  }

  it('grep_files rejects inputs outside its bounded search contract', () => {
    const schema = server._registeredTools.grep_files!.inputSchema;
    const parser =
      schema && typeof (schema as { safeParse?: unknown }).safeParse === 'function'
        ? (schema as z.ZodTypeAny)
        : z.object(schema as unknown as z.ZodRawShape);
    const invalidPayloads = [
      { pattern: '' },
      { pattern: 'x'.repeat(4001) },
      { pattern: 'x', contextLines: 6 },
      { pattern: 'x', maxResults: 201 },
      { pattern: 'x', includeGlobs: Array.from({ length: 33 }, (_, i) => `file-${i}`) },
      { pattern: 'x', excludeGlobs: Array.from({ length: 33 }, (_, i) => `file-${i}`) },
    ];

    for (const payload of invalidPayloads) {
      expect(parser.safeParse(payload).success, JSON.stringify(payload)).toBe(false);
    }
  });
});

describe('MCP tool name alias dispatch', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  // The tool handlers themselves hit the stubbed `fetch` and surface its
  // error as an in-band `isError` result. The SDK ALSO reports unknown
  // tools in-band ("Tool X not found"), so the discriminator is the
  // result text: a dispatched alias reaches a real handler and never
  // says "not found"; an unknown name does.
  it('dispatches legacy spellings to the renamed tools without registering them', async () => {
    const server = await loadServer();
    const registered = new Set(Object.keys(server._registeredTools));
    expect(registered.has('writeFile')).toBe(false);
    expect(registered.has('readdir')).toBe(false);
    expect(registered.has('grep_files')).toBe(true);
    expect(registered.has('search_files')).toBe(false);
    expect(registered.has('read_files')).toBe(true);
    expect(registered.has('read_multiple_files')).toBe(false);

    const call = callToolHandler(server);
    expect(await call('writeFile', { path: 'a.txt', content: 'hi' })).not.toMatch(/not found/);
    expect(await call('readdir', { path: 'src' })).not.toMatch(/not found/);
    expect(await call('rm', { path: 'tmp.txt' })).not.toMatch(/not found/);
    expect(await call('search_files', { pattern: 'needle', literal: true })).not.toMatch(
      /not found/,
    );
    expect(await call('read_multiple_files', { paths: ['README.md'] })).not.toMatch(/not found/);
  });

  it('dispatches case/punctuation variants of registered names', async () => {
    const server = await loadServer();
    const call = callToolHandler(server);
    expect(await call('WriteFile', { path: 'a.txt', content: 'hi' })).not.toMatch(/not found/);
    expect(await call('write-file', { path: 'a.txt', content: 'hi' })).not.toMatch(/not found/);
    expect(await call('read_dir', { path: 'src' })).not.toMatch(/not found/);
  });

  it('still reports genuinely unknown tool names as not found', async () => {
    const server = await loadServer();
    const call = callToolHandler(server);
    expect(await call('definitely_not_a_tool', {})).toMatch(/not found/);
  });

  it('does not turn non-callable tombstones into aliases through spelling normalization', async () => {
    const server = await loadServer();
    const call = callToolHandler(server);
    expect(await call('AskUserQuestion', { questions: [] })).toMatch(/not found/);
    expect(await call('WebSearch', { query: 'test' })).toMatch(/not found/);
  });
});

describe('MCP project-reference recovery', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('offers a valid start_work retry when the legacy launcher is unavailable', async () => {
    const server = await loadServer({
      GEZEL_MCP_ALLOW: 'start_work',
      GEZEL_SESSION_ID: '',
    });
    expect(server._registeredTools.start_project).toBeUndefined();
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      expect(init?.method ?? 'GET').toBe('GET');
      const path = new URL(url).pathname;
      requests.push(path);
      return path === '/api/projects'
        ? Response.json({ projects: [{ id: 'default', name: 'Default' }] })
        : Response.json({ error: 'not found' }, { status: 404 });
    });

    const result = await callToolHandler(server)('start_work', {
      option: 'craftbook:1',
      project: 'Fresh Work',
      name: 'Fresh Work',
      details: 'Create a new project and build a browser game.',
    });
    expect(result).toContain('project "Fresh Work" does not exist');
    expect(result).not.toContain('start_project');
    expect(result).toContain('without a `project` argument');
    const retry = result.match(/start_work\((\{[^}]+\})\)/)?.[1];
    expect(retry).toBeDefined();
    expect(
      server._registeredTools.start_work?.inputSchema?.safeParse(JSON.parse(retry!)).success,
    ).toBe(true);
    expect(requests).toContain('/api/projects');
  });
});

describe('MCP legacy naming mode (GEZEL_MCP_TOOL_NAMING=legacy)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('advertises the pre-rename spellings for renamed tools only', async () => {
    const server = await loadServer({ GEZEL_MCP_TOOL_NAMING: 'legacy' });
    const registered = new Set(Object.keys(server._registeredTools));
    expect(registered.has('readFile')).toBe(true);
    expect(registered.has('writeFile')).toBe(true);
    expect(registered.has('readdir')).toBe(true);
    expect(registered.has('read_file')).toBe(false);
    expect(registered.has('write_file')).toBe(false);
    expect(registered.has('list_dir')).toBe(false);
    expect(registered.has('search_files')).toBe(true);
    expect(registered.has('grep_files')).toBe(false);
    expect(registered.has('read_multiple_files')).toBe(true);
    expect(registered.has('read_files')).toBe(false);
    // Never-renamed tools keep their canonical names.
    expect(registered.has('search_memory')).toBe(true);
    expect(registered.has('stat')).toBe(true);
    // 1:1 swap — the surface size is unchanged.
    expect(registered.size).toBe(platformAvailableAlwaysRegisteredTools.length);
  });

  it('dispatches canonical spellings onto the legacy-registered tools', async () => {
    const server = await loadServer({ GEZEL_MCP_TOOL_NAMING: 'legacy' });
    const call = callToolHandler(server);
    expect(await call('write_file', { path: 'a.txt', content: 'hi' })).not.toMatch(/not found/);
    expect(await call('list_dir', { path: 'src' })).not.toMatch(/not found/);
    expect(await call('grep_files', { pattern: 'needle', literal: true })).not.toMatch(/not found/);
    expect(await call('read_files', { paths: ['README.md'] })).not.toMatch(/not found/);
  });
});

describe('MCP dynamic script tools (GEZEL_SCRIPT_TOOLS)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const SPECS = JSON.stringify([
    {
      name: 'record_application',
      description: 'Track a new application in the pipeline.',
      script: 'application-store',
      inputs: {
        type: 'object',
        properties: { company: { type: 'string' } },
        required: ['company'],
      },
      bind: { action: 'record_application' },
    },
    {
      name: 'run_installed_script',
      description: 'collides with a builtin',
      script: 'application-store',
    },
    {
      name: 'search_files',
      description: 'collides with a hidden semantic alias',
      script: 'application-store',
    },
    {
      name: 'read_multiple_files',
      description: 'collides with a hidden compatibility alias',
      script: 'application-store',
    },
    {
      name: 'run_script',
      description: 'collides with a hidden semantic alias',
      script: 'application-store',
    },
    {
      name: 'draft_connector_action',
      description: 'collides with a conditional builtin',
      script: 'application-store',
    },
    {
      name: 'writefile',
      description: 'normalizes to a canonical builtin',
      script: 'application-store',
    },
    {
      name: 'searchfiles',
      description: 'normalizes to a hidden alias',
      script: 'application-store',
    },
    {
      name: 'exitplanmode',
      description: 'normalizes to a non-callable tombstone',
      script: 'application-store',
    },
  ]);

  it('registers declared tools with schemas and keeps the builtin on a name collision', async () => {
    const server = await loadServer({ GEZEL_SCRIPT_TOOLS: SPECS });
    const dynamic = server._registeredTools.record_application;
    expect(dynamic).toBeDefined();
    expect(dynamic?.description).toBe('Track a new application in the pipeline.');
    expect(dynamic?.inputSchema).toBeDefined();
    // The colliding spec is skipped; run_installed_script stays the builtin.
    expect(server._registeredTools.run_installed_script?.description).toContain(
      'ALREADY-INSTALLED project script',
    );
    expect(server._registeredTools.search_files).toBeUndefined();
    expect(server._registeredTools.read_multiple_files).toBeUndefined();
    expect(server._registeredTools.run_script).toBeUndefined();
    expect(server._registeredTools.draft_connector_action).toBeUndefined();
    expect(server._registeredTools.writefile).toBeUndefined();
    expect(server._registeredTools.searchfiles).toBeUndefined();
    expect(server._registeredTools.exitplanmode).toBeUndefined();
  });

  it('does not disturb the frozen inventory contract for builtins', async () => {
    const server = await loadServer({ GEZEL_SCRIPT_TOOLS: SPECS });
    const registered = new Set(Object.keys(server._registeredTools));
    for (const name of platformAvailableAlwaysRegisteredTools) {
      expect(registered.has(name), `missing builtin ${name}`).toBe(true);
    }
    expect(registered.size).toBe(platformAvailableAlwaysRegisteredTools.length + 1);
  });

  it('GEZEL_MCP_EXCLUDE strips a dynamic tool', async () => {
    const server = await loadServer({
      GEZEL_SCRIPT_TOOLS: SPECS,
      GEZEL_MCP_EXCLUDE: 'record_application',
    });
    expect(server._registeredTools.record_application).toBeUndefined();
  });

  it('GEZEL_MCP_ALLOW gates dynamic tools like builtins', async () => {
    const allowed = await loadServer({
      GEZEL_SCRIPT_TOOLS: SPECS,
      GEZEL_MCP_ALLOW: 'record_application,list_scripts',
    });
    expect(allowed._registeredTools.record_application).toBeDefined();

    const filtered = await loadServer({
      GEZEL_SCRIPT_TOOLS: SPECS,
      GEZEL_MCP_ALLOW: 'list_scripts',
    });
    expect(filtered._registeredTools.record_application).toBeUndefined();
  });
});
