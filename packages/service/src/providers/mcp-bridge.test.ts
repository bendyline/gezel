import { mkdtemp, readFile, rm } from 'node:fs/promises';
/**
 * End-to-end test for McpBridge: spawns the real @bendyline/gezel-mcp server
 * as a subprocess and drives it through the bridge. Verifies that the SDK
 * client can list tools and invoke them — which is the exact path the
 * OpenAI provider uses when a session has MCP servers configured.
 *
 * Runs against a live gezel service with GEZEL_MOCK_PROVIDER=1 so no real
 * credentials are needed. Tools that hit the API (list_documents, etc.)
 * exercise the full loop.
 */
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import { gezelPaths } from '@bendyline/gezel/paths';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type RunningService, startService } from '../service.js';
import { evaluateStepGate } from '../tasks/step-gate.js';
import { McpBridge } from './mcp-bridge.js';
import { UnresolvedToolFailureLedger } from './unresolved-tool-failure-ledger.js';

const require = createRequire(import.meta.url);

// These tests spawn a real gezel-mcp child process and several poll for
// kickoff sessions that are created asynchronously after start_project /
// start_job returns. The 5s default test timeout is too tight under
// full-suite CPU contention (multiple test files each spawning MCP
// servers), so give every test in this file headroom — matching the 30s
// per-test budget the sibling manager-mcp.test.ts already uses.
vi.setConfig({ testTimeout: 30_000 });

let svc: RunningService;
let bridge: McpBridge;
let mcpPath: string;
let bridgeEnv: Record<string, string>;
let serviceHome: string | undefined;

async function waitForProjectSessionText(projectId: string, pattern: RegExp): Promise<string> {
  // The kickoff macros return once the entry step is ENQUEUED on the task
  // runner; the handoff session and its seed message only exist after a
  // runner tick dispatches it and the fire-and-forget send lands. Drive
  // both ends rather than racing a wall clock: `wake()` shares the live
  // ticker's overlap guard, and `drainBackground()` awaits the detached send.
  // A timed poll passed here for months and then failed on CI, where the
  // 5s ticker and a per-session MCP child spawn on a loaded 4-vCPU runner
  // outran the window — a slow machine must not change the outcome.
  let seen = 0;
  for (let pass = 0; pass < 10; pass++) {
    // Drain first so slots and writes from earlier tests' unawaited
    // kickoffs settle before this pass measures anything.
    await svc.context.chat.drainBackground();
    await svc.context.taskRunner.wake();
    await svc.context.chat.drainBackground();
    const sessions = await svc.context.store.listSessions({ projectId });
    for (const summary of sessions) {
      const session = await svc.context.store.getSession(summary.gezelId, summary.id);
      const text = session?.messages.map((m) => m.content).join('\n') ?? '';
      if (pattern.test(text)) return text;
    }
    seen = sessions.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // Returning '' here produced the useless "expected '' to contain …" on the
  // caller's assertion. Fail where the information is.
  throw new Error(
    `no session under project ${projectId} matched ${pattern} after 10 runner passes (${seen} session(s) present)`,
  );
}

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  // This file asserts on the MCP tool surface, never on recall quality — the
  // only memory reference is that `search_memory` is registered. But
  // `start_project` writes project memories, and the first `embed()` in the
  // process pays a one-shot sentence-transformer init that measured ~26 s
  // here, landing inside the first `start_project` test and eating almost all
  // of its 30 s budget: any CPU contention then tipped it into a timeout or
  // starved the kickoff poll below. Skip the embedder; the same 53 assertions
  // hold and the file drops from ~50 s to ~14 s.
  process.env.GEZEL_DISABLE_EMBEDDINGS = '1';
  serviceHome = await mkdtemp(join(tmpdir(), 'gezel-mcp-bridge-'));
  svc = await startService({ home: serviceHome });

  const scheme = svc.cert ? 'https' : 'http';
  const baseUrl = `${scheme}://127.0.0.1:${svc.port}`;
  const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
  // Create a gezel + the default project so the MCP tools have context.
  await httpFetch(`${baseUrl}/api/gezels`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${svc.context.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name: 'Ada', role: 'Developer' }),
  });

  mcpPath = require.resolve('@bendyline/gezel-mcp/dist/server.js');

  bridge = new McpBridge();
  // The gezel-mcp child reads `GEZEL_CERT_PATH` to build a trusting
  // dispatcher; without it (HTTPS-disabled run) the child uses plain
  // fetch. Mirrors what `chat/manager.ts` does in production.
  const env: Record<string, string> = {
    GEZEL_BASE_URL: baseUrl,
    GEZEL_TOKEN: svc.context.token,
    GEZEL_AGENT_ID: 'ada',
    GEZEL_PROJECT_ID: 'default',
    GEZEL_HOME: svc.context.home,
    // This end-to-end suite retains direct-client coverage for compatibility
    // handlers. Ordinary model sessions omit this and advertise only
    // start_project; inventory/session-surface tests assert that default.
    GEZEL_MCP_LEGACY_TOOLS: '1',
  };
  if (svc.cert) env.GEZEL_CERT_PATH = gezelPaths(svc.context.home).runtime.cert;
  bridgeEnv = env;
  await bridge.start({
    command: 'node',
    args: [mcpPath],
    env,
  });
}, 30_000);

/**
 * A bridge whose session is BOUND to a task, for the `tasks/<num>/` artifact
 * tests. An unbound session writing into a live task's own folder is refused
 * on purpose (`taskScopedWriteRefusal`); in production a writer there is the
 * task's own step session or one of its fanout shards, never a lobby chat.
 */
let taskBoundBridge: McpBridge | null = null;
async function boundBridge(): Promise<McpBridge> {
  if (taskBoundBridge) return taskBoundBridge;
  const made = new McpBridge();
  await made.start({
    command: 'node',
    args: [mcpPath],
    env: { ...bridgeEnv, GEZEL_TASK_REF: 'default/1' },
  });
  taskBoundBridge = made;
  return made;
}

afterAll(async () => {
  await taskBoundBridge?.stop();
  await bridge?.stop();
  await svc?.stop();
  if (serviceHome) {
    await rm(serviceHome, { recursive: true, force: true }).catch(() => {});
  }
  delete process.env.GEZEL_MOCK_PROVIDER;
});

describe('McpBridge', () => {
  it('starts from a bootstrap code in place of the session token; an unknown code starts nothing', async () => {
    const store = svc.context.tokenStore;
    store.issueSession({
      appId: 'session:code-start',
      projectId: 'default',
      gezelId: 'ada',
      team: false,
    });
    const code = store.issueSessionBootstrap('session:code-start');
    const { GEZEL_TOKEN: _token, ...withoutToken } = bridgeEnv;
    const coded = new McpBridge();
    try {
      await coded.start({
        command: 'node',
        args: [mcpPath],
        env: { ...withoutToken, GEZEL_TOKEN_CODE: code, GEZEL_SESSION_ID: 'code-start' },
      });
      await svc.context.store.writeProjectArtifact(
        'default',
        'tests/coded.md',
        'hello from a coded start',
      );
      const read = await coded.callToolRich('read_artifact', { path: 'tests/coded.md' });
      expect(read.text).toContain('hello from a coded start');
    } finally {
      await coded.stop();
    }
    const replay = new McpBridge();
    await expect(
      replay.start({
        command: 'node',
        args: [mcpPath],
        env: { ...withoutToken, GEZEL_TOKEN_CODE: 'not-a-code-the-service-issued' },
      }),
    ).rejects.toThrow();
    await replay.stop().catch(() => {});
    store.revokeSession('session:code-start');
  }, 60_000);

  it('flags a structured artifact read when the provider-visible text was capped', async () => {
    const path = 'tests/truncated-read-evidence.md';
    await svc.context.store.writeProjectArtifact('default', path, 'line\n'.repeat(5_000));
    const events: Array<{
      deliveredResultTruncated?: boolean;
      structuredContent?: Record<string, unknown>;
    }> = [];
    const previous = bridge.onToolCall;
    bridge.onToolCall = (info) => {
      if (info.name === 'read_artifact') events.push(info);
    };
    try {
      const clipped = await bridge.callToolRich('read_artifact', { path }, { budgetChars: 1_000 });
      expect(clipped.text).toContain('tool output truncated');
      expect(events.at(-1)?.deliveredResultTruncated).toBe(true);
      expect(events.at(-1)?.structuredContent?.totalLines).toBeGreaterThan(1_000);
      const ranged = await bridge.callToolRich(
        'read_artifact',
        { path, startLine: 1, endLine: 10 },
        { budgetChars: 1_000 },
      );
      expect(ranged.text).not.toContain('tool output truncated');
      expect(events.at(-1)?.deliveredResultTruncated).toBe(false);
    } finally {
      bridge.onToolCall = previous;
    }
  });
  it('prepares headroom for the actual result before recording delivery evidence', async () => {
    const path = 'tests/result-headroom.md';
    await svc.context.store.writeProjectArtifact('default', path, 'complete source\n'.repeat(600));
    const order: string[] = [];
    const previous = bridge.onToolCall;
    bridge.onToolCall = (info) => {
      order.push('receipt');
      expect(info.deliveredResultTruncated).toBe(false);
    };
    try {
      const result = await bridge.callToolRich(
        'read_artifact',
        { path },
        {
          budgetChars: 1_000,
          numCtxTokens: 32_768,
          prepareOutputBudget: async (chars) => {
            order.push('prepare');
            expect(chars).toBeGreaterThan(8_000);
            return chars;
          },
        },
      );
      expect(result.text).not.toContain('tool output truncated');
      expect(result.text).toBe('complete source\n'.repeat(600).trimEnd());
      expect(order).toEqual(['prepare', 'receipt']);
    } finally {
      bridge.onToolCall = previous;
    }
  });

  it.each(['throw', 'NaN', 'negative'])(
    'retains the original cap if headroom preparation returns %s',
    async (mode) => {
      const path = `tests/headroom-fallback-${mode}.md`;
      await svc.context.store.writeProjectArtifact('default', path, 'source\n'.repeat(600));
      const prepare = vi.fn(async () => {
        if (mode === 'throw') throw new Error('recovery unavailable');
        return mode === 'NaN' ? Number.NaN : -1;
      });
      const result = await bridge.callToolRich(
        'read_artifact',
        { path },
        {
          budgetChars: 1_000,
          prepareOutputBudget: prepare,
        },
      );
      expect(result.text).toContain('tool output truncated');
      expect(prepare).toHaveBeenCalledOnce();
    },
  );

  it('lists the expected gezel-mcp tools', () => {
    const tools = bridge.getOpenAITools();
    const names = tools.map((t) => t.name);
    // Spot-check the major categories.
    expect(names).toContain('list_dir');
    expect(names).toContain('read_file');
    expect(names).toContain('list_artifacts');
    expect(names).toContain('write_artifact');
    expect(names).toContain('list_documents');
    expect(names).toContain('read_document');
    expect(names).toContain('write_document');
    expect(names).toContain('search_memory');
    // Team-management tools (meester surface).
    expect(names).toContain('list_gezels');
    expect(names).toContain('create_gezel');
    expect(names).toContain('update_gezel');
    expect(names).toContain('list_projects');
    expect(names).toContain('start_project');
    expect(names).toContain('start_job');
    expect(names).toContain('update_project');
    // `create_project` is intentionally NOT exposed as an MCP tool —
    // `start_project` is the single project-creation entry point for
    // models. The underlying API stays available for direct HTTP
    // consumers but the model never sees both.
    expect(names).not.toContain('create_project');
    // The role-shaped consultation macro — collapses ensure_gezel +
    // ask_gezel into one call.
    expect(names).toContain('ask_specialist');
  });

  it('hasTool returns true for known names, false for bogus ones', () => {
    expect(bridge.hasTool('list_dir')).toBe(true);
    expect(bridge.hasTool('definitely_not_a_tool')).toBe(false);
  });

  // A router model read assignee kind="gezel" as "have a gezel do it" and
  // left gezelId out; the old arg shape aborted the whole call on
  // `assignee.kind="gezel" requires gezelId`, which cost a Meester turn its
  // craftbook route. A kind without an id means "no one in particular" —
  // exactly what an unassigned task already does.
  it('creates a task when assignee names a kind but no gezel', async () => {
    const out = await bridge.callTool('create_task', {
      project: 'default',
      title: 'Kind without an id',
      description:
        'Reproduces the router turn that sent assignee {kind:"gezel"} with no gezelId at all.',
      assignee: { kind: 'gezel' },
      steps: [{ name: 'Do the thing' }],
    });
    expect(out).not.toContain('requires gezelId');
    expect(out).toMatch(/default\/\d+/);
  });

  it('resolves a display name in the assignee argument to the gezel id', async () => {
    const out = await bridge.callTool('create_task', {
      project: 'default',
      title: 'Named assignee',
      description: 'The model reaches for the friendly name it sees in chat, not the slug.',
      assignee: 'Ada',
      steps: [{ name: 'Do the thing' }],
    });
    const ref = out.match(/default\/\d+/)?.[0];
    expect(ref).toBeDefined();
    const task = await svc.context.tasks.get('default', Number(ref?.split('/')[1]));
    expect(task?.assignee).toEqual({ kind: 'gezel', gezelId: 'ada' });
  });

  // gemma4-12b's path through its own role-less recipe (2026-10-31): a whole
  // new book with no `create` and no target, an invocation that nobody could
  // start, and the assignment that should start it.
  it('creates a book from a bare craftbook_write and starts its unowned entry once assigned', async () => {
    const content = JSON.stringify({
      name: 'Roleless intake',
      steps: [
        { id: 'analyze', name: 'Analyze the list', prompt: 'Read the list.', next: 'report' },
        { id: 'report', name: 'Write the report', prompt: 'Write it.', terminal: true },
      ],
    });
    const created = await bridge.callTool('craftbook_write', { content, format: 'json' });
    expect(created).toContain('Created craftbook "Roleless intake"');
    const bookId = created.match(/\(([^)]+)\)/)?.[1];
    expect(bookId).toBeDefined();

    // As in the trial: a project with no lead (Default hands unowned steps to
    // its lead) and stepwise execution (generalist mode pins every step on
    // one recruited gezel, and the mock provider counts as hosted).
    const project = await svc.context.store.createProject({ name: 'Roleless intake run' });
    const prior = (await svc.context.store.readConfig()).generalistMode;
    await svc.context.store.writeConfig({ generalistMode: 'off' });
    let invoked: string;
    try {
      invoked = await bridge.callTool('invoke_craftbook', {
        craftbookId: bookId!,
        project: project.id,
        description: 'Run the role-less intake recipe so its first step needs an owner.',
      });
    } finally {
      await svc.context.store.writeConfig({ generalistMode: prior ?? 'auto' });
    }
    expect(invoked).toContain('Nobody was assigned to start its first step "Analyze the list"');
    expect(invoked).not.toContain('is underway');
    const ref = invoked.match(/task (\S+\/\d+)/)?.[1];
    expect(ref).toBeDefined();
    const dispatched = async () =>
      (
        await svc.context.history.listEvents({
          projectId: project.id,
          kinds: ['task.entry.dispatched'],
        })
      ).filter((event) => (event.details as { ref?: string } | undefined)?.ref === ref);
    expect(await dispatched()).toEqual([]);

    await bridge.callTool('assign_task', { ref: ref!, assignee: 'ada' });
    expect(await dispatched()).toHaveLength(1);
  });

  it('reads the whole task-note feed by default from a step-scoped session', async () => {
    const task = await svc.context.tasks.create('default', {
      title: 'Cross-step notes',
      assignee: { kind: 'gezel', gezelId: 'ada' },
      steps: [
        { id: 'scope', name: 'Scope' },
        { id: 'report', name: 'Report' },
      ],
    });
    await svc.context.tasks.appendNote('default', task.num, {
      stepId: 'scope',
      text: '## Scope — PR #28',
      author: { kind: 'gezel', gezelId: 'ada', name: 'Ada' },
    });

    const scopedBridge = new McpBridge();
    await scopedBridge.start({
      command: 'node',
      args: [mcpPath],
      env: {
        ...bridgeEnv,
        GEZEL_TASK_REF: task.ref,
        GEZEL_STEP_ID: 'report',
      },
    });

    try {
      const wholeTask = await scopedBridge.callTool('read_task_notes', { ref: task.ref });
      expect(wholeTask).toContain(`Loaded 1 note for ${task.ref}.`);
      expect(wholeTask).toContain('## Scope — PR #28');

      const reportOnly = await scopedBridge.callTool('read_task_notes', {
        ref: task.ref,
        stepId: 'report',
      });
      expect(reportOnly).toContain(`Loaded 0 notes for ${task.ref}/report.`);
      expect(reportOnly).not.toContain('## Scope — PR #28');
    } finally {
      await scopedBridge.stop();
    }
  });

  it('accepts legacy and miscased spellings end-to-end (alias dispatch)', async () => {
    // Pinned gilde role prompts still teach `readFile`/`readdir`, and small
    // models guess spellings from training priors — either must reach the
    // renamed tool through the real gezel-mcp subprocess, while never
    // appearing in the advertised list.
    const advertised = new Set(bridge.getOpenAITools().map((t) => t.name));
    expect(advertised.has('read_file')).toBe(true);
    expect(advertised.has('readFile')).toBe(false);
    expect(advertised.has('readdir')).toBe(false);
    expect(advertised.has('grep_files')).toBe(true);
    expect(advertised.has('search_files')).toBe(false);

    expect(bridge.hasTool('readFile')).toBe(true);
    expect(bridge.hasTool('read-file')).toBe(true);
    expect(bridge.hasTool('search_files')).toBe(true);

    const viaLegacy = await bridge.callTool('readdir', { path: '.' });
    expect(viaLegacy).not.toContain('not found');
    const viaCanonical = await bridge.callTool('list_dir', { path: '.' });
    expect(viaLegacy).toBe(viaCanonical);

    const viaLegacySearch = await bridge.callTool('search_files', {
      pattern: 'definitely-absent',
      literal: true,
    });
    const viaCanonicalGrep = await bridge.callTool('grep_files', {
      pattern: 'definitely-absent',
      literal: true,
    });
    expect(viaLegacySearch).toBe(viaCanonicalGrep);
  });

  // Static-decision hooks (the shape `buildAutoAllowHook` produces for
  // `autoAllow` toolsets) resolve with no ScriptRunner wired — this
  // bridge never has one. Proves the auto-allow path works standalone.
  describe('static-decision craftbook hooks', () => {
    it('denies a matching tool via a static deny hook (no runner)', async () => {
      bridge.installCraftbookHooks('cb-deny', [
        { phase: 'PreToolUse', matcher: '^list_dir$', decision: 'deny', label: 'blocked for test' },
      ]);
      try {
        const out = await bridge.callTool('list_dir', { path: '.' });
        expect(out).toContain('blocked for test');
      } finally {
        bridge.uninstallCraftbookHooks('cb-deny');
      }
    });

    it('lets a matching tool run via a static allow hook (no runner)', async () => {
      bridge.installCraftbookHooks('cb-allow', [
        { phase: 'PreToolUse', matcher: '^list_dir$', decision: 'allow', label: 'auto-allowed' },
      ]);
      try {
        const out = await bridge.callTool('list_dir', { path: '.' });
        // An allow decision is a no-op: the call proceeds and the result
        // is the real tool output, not the hook's deny reason.
        expect(out).not.toContain('blocked by hook');
      } finally {
        bridge.uninstallCraftbookHooks('cb-allow');
      }
    });

    it('does not gate tools the matcher misses', async () => {
      bridge.installCraftbookHooks('cb-narrow', [
        { phase: 'PreToolUse', matcher: '^camera_snapshot$', decision: 'deny' },
      ]);
      try {
        const out = await bridge.callTool('list_dir', { path: '.' });
        expect(out).not.toContain('blocked by hook');
      } finally {
        bridge.uninstallCraftbookHooks('cb-narrow');
      }
    });

    it('routes ask decisions through askUser: approve proceeds, decline/unset deny', async () => {
      bridge.installCraftbookHooks('cb-ask', [
        { phase: 'PreToolUse', matcher: '^list_dir$', decision: 'ask', label: 'careful check' },
      ]);
      try {
        // No askUser wired → fail closed (guardrails must not silently pass).
        bridge.askUser = undefined;
        const unset = await bridge.callTool('list_dir', { path: '.' });
        expect(unset).toContain('cancelled by user');

        // User approves → the call proceeds to the real tool.
        bridge.askUser = async () => true;
        const approved = await bridge.callTool('list_dir', { path: '.' });
        expect(approved).not.toContain('cancelled by user');

        // User declines → deny with the cancel reason.
        bridge.askUser = async () => false;
        const declined = await bridge.callTool('list_dir', { path: '.' });
        expect(declined).toContain('cancelled by user');
      } finally {
        bridge.uninstallCraftbookHooks('cb-ask');
        bridge.askUser = undefined;
      }
    });
  });

  it('advertises each tool with an OpenAI-compatible schema', () => {
    for (const t of bridge.getOpenAITools()) {
      expect(t.type).toBe('function');
      expect(typeof t.name).toBe('string');
      expect(t.parameters).toBeTypeOf('object');
    }
  });

  it('callTool(list_documents) returns text content', async () => {
    const out = await bridge.callTool('list_documents', {});
    expect(typeof out).toBe('string');
    // A fresh home is seeded with the one starter document, so the listing
    // is never empty. Rows are `dir `/`file` prefixed — no emoji.
    expect(out).toMatch(/No documents found|^\s*(dir|file) /m);
    expect(out).not.toMatch(/📄|📁/);
  });

  it('callTool(write_document) + callTool(read_document) round-trips content', async () => {
    const writeResult = await bridge.callTool('write_document', {
      path: 'e2e/hello.md',
      content: '# Hello from MCP bridge\n\nTest content.',
    });
    expect(writeResult).toMatch(/Wrote document/);

    const readResult = await bridge.callTool('read_document', {
      path: 'e2e/hello.md',
    });
    expect(readResult).toContain('Hello from MCP bridge');
    expect(readResult).toContain('Test content.');
  });

  it('saves a Markdown artifact line for line, so a one-per-line verdict stays one per line', async () => {
    // Prose normalization once joined these into one line, and the review
    // gate then rejected a correct verdict (invoice-run, 2026-11-01).
    const verdict = [
      'One invoice per billable client: PASS',
      'Every amount traces to a ledger entry: PASS',
      'Due dates match client terms: PASS',
    ].join('\n');
    expect(
      await bridge.callTool('write_artifact', { path: 'reviews/verdict.md', content: verdict }),
    ).toMatch(/Wrote reviews\/verdict\.md/);
    expect(await bridge.callTool('read_artifact', { path: 'reviews/verdict.md' })).toContain(
      'One invoice per billable client: PASS\nEvery amount traces to a ledger entry: PASS\n',
    );
  });

  it('reads a workspace path that starts with the drawer name as the workspace', async () => {
    expect(
      await bridge.callTool('write_file', {
        path: 'project/workspace/drawer-result.json',
        content: '{"total":28}\n',
      }),
    ).toMatch(/drawer-result\.json/);
    expect(await bridge.callTool('read_file', { path: 'drawer-result.json', raw: true })).toContain(
      '{"total":28}',
    );
  });

  it('refuses text written to a raster image path and names a way to make one', async () => {
    const refused = await bridge.callTool('write_file', {
      path: 'assets/logo.png',
      content: 'A minimalist fox logo in orange.',
    });
    expect(refused).toContain('assets/logo.png is a raster image');
    expect(refused).toContain('generate_image({ prompt, saveAs: "assets/logo.png" })');
    expect(await bridge.callTool('list_dir', { path: 'assets' })).not.toContain('logo.png');
    expect(
      await bridge.callTool('write_artifact', { path: 'logo.webp', content: 'not an image' }),
    ).toContain('logo.webp is a raster image');
    expect(
      await bridge.callTool('write_file', {
        path: 'assets/logo.svg',
        content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>\n',
      }),
    ).toMatch(/logo\.svg/);
  });

  it('refuses text written to an office document path in either drawer', async () => {
    const artifact = await bridge.callTool('write_artifact', {
      path: 'tasks/eval/report.docx',
      content: '{ "id": "fdf6f8d7", "artifactUri": "docblocks://artifact/1" }',
    });
    expect(artifact).toContain('Not written: `tasks/eval/report.docx` is a .docx file');
    expect(artifact).not.toContain('copy_artifact_to_workspace');
    expect(await bridge.callTool('list_artifacts', { path: 'tasks/eval' })).not.toContain(
      'report.docx',
    );
    const workspace = await bridge.callTool('write_file', {
      path: 'deliverables/deck.pptx',
      content: '# Quarterly review\n\n---\n\n## Revenue',
    });
    expect(workspace).toContain('`deliverables/deck.pptx` is a .pptx file');
    expect(workspace).toContain(
      'copy_artifact_to_workspace({ source: "<artifact path>", dest: "deliverables/deck.pptx" })',
    );
    expect(
      await bridge.callTool('append_to_file', { path: 'notes.pdf', content: 'more' }),
    ).toContain('`notes.pdf` is a .pdf file');
  });

  it('says a listed folder does not exist instead of calling it empty', async () => {
    await bridge.callTool('write_file', { path: 'store/repairs.json', content: '{}\n' });
    expect(await bridge.callTool('list_dir', { path: 'store/repairs' })).toBe(
      'No folder or file exists at `store/repairs`. Did you mean `store/repairs.json`?',
    );
    expect(await bridge.callTool('list_dir', { path: 'store/repairs.json' })).toBe(
      '`store/repairs.json` is a file, not a folder. Read the file instead.',
    );
  });

  it('steers workspace paths away from artifact tools', async () => {
    await bridge.callTool('write_file', {
      path: 'surface/bug_report.md',
      content: '# Workspace report\n\nThis belongs to the project workspace.\n',
    });

    const wrongRead = await bridge.callTool('read_artifact', { path: 'surface/bug_report.md' });
    expect(wrongRead).not.toMatch(/ERROR:/);
    expect(wrongRead).toContain('[Rerouted read_artifact → read_file]');
    expect(wrongRead).toContain('This belongs to the project workspace.');

    const reroutedGrep = await bridge.callTool('grep_artifact', {
      path: 'surface',
      pattern: 'belongs to the project workspace',
      caseInsensitive: false,
      contextLines: 1,
      maxMatches: 7,
    });
    expect(reroutedGrep).not.toMatch(/ERROR:/);
    expect(reroutedGrep).toContain('Rerouted grep_artifact');
    expect(reroutedGrep).toContain(
      'grep_files({"path":"surface","pattern":"belongs to the project workspace","caseInsensitive":false,"contextLines":1,"maxResults":7})',
    );
    expect(reroutedGrep).toContain('surface/bug_report.md:3:');

    const wrongWrite = await bridge.callTool('write_artifact', {
      path: 'surface/bug_report.md',
      content: '# Wrong drawer\n',
    });
    expect(wrongWrite).toMatch(/ERROR:/);
    expect(wrongWrite).toContain('Refusing write_artifact');
    expect(wrongWrite).toContain('not update the project');

    const readBack = await bridge.callTool('read_file', { path: 'surface/bug_report.md' });
    expect(readBack).toContain('# Workspace report');
    expect(readBack).toContain('This belongs to the project workspace.');
  });

  /**
   * `write_artifact` refuses a path a workspace file already holds, so a model
   * does not mistake a side-drawer copy for an update to the project. A Gemma 4
   * E4B owner wrote its report into the workspace by mistake and was then
   * refused the drawer its task reads, three times, until the turn aborted with
   * nothing delivered (review re-measurement, 2026-11-12). Here the session is
   * bound to a task whose step checks the report in the drawer.
   */
  describe('write_artifact beside a workspace file at the same path', () => {
    let deliverableProjectId: string;
    let taskBridge: McpBridge;

    beforeAll(async () => {
      const { store, tasks } = svc.context;
      deliverableProjectId = (await store.createProject({ name: 'research' })).id;
      const task = await tasks.create(deliverableProjectId, {
        title: 'Cited report',
        description: 'Write the cited report.',
        assignee: { kind: 'user' },
        createdBy: { kind: 'user' },
        steps: [
          {
            id: 'outcome',
            name: 'Write the report',
            prompt: 'Write tasks/eval/report.md in the artifacts drawer.',
            terminal: true,
            gate: {
              checks: [
                { kind: 'minBytes', file: 'tasks/eval/report.md', artifact: true, bytes: 10 },
              ],
            },
          },
        ],
        entryStepId: 'outcome',
      } as never);
      await store.writeProjectWorkspaceFile(
        deliverableProjectId,
        'tasks/eval/report.md',
        'written here by mistake',
      );
      await store.writeProjectWorkspaceFile(
        deliverableProjectId,
        'notes/plan.md',
        'a project file',
      );
      taskBridge = new McpBridge();
      await taskBridge.start({
        command: 'node',
        args: [mcpPath],
        env: { ...bridgeEnv, GEZEL_PROJECT_ID: deliverableProjectId, GEZEL_TASK_REF: task.ref },
      });
    }, 30_000);

    afterAll(async () => {
      await taskBridge?.stop();
    });

    async function text(tool: string, args: Record<string, unknown>) {
      const res = await taskBridge.callTool(tool, args);
      return typeof res === 'string' ? res : JSON.stringify(res);
    }

    it('writes the deliverable the task reads from the drawer, and says the workspace copy stays', async () => {
      const out = await text('write_artifact', {
        path: 'tasks/eval/report.md',
        content: '# Report\n\nThe answer, with its sources.\n',
      });
      expect(out).toContain('Wrote tasks/eval/report.md');
      expect(out).toContain('The task reads tasks/eval/report.md from the artifacts drawer');
      expect(out).not.toContain('Refusing write_artifact');
      const { store } = svc.context;
      expect(
        await store.readProjectArtifact(deliverableProjectId, 'tasks/eval/report.md'),
      ).toContain('The answer, with its sources.');
      expect(
        await store.readProjectWorkspaceFile(deliverableProjectId, 'tasks/eval/report.md'),
      ).toBe('written here by mistake');
    });

    it('still refuses a side-drawer copy of a project file the task does not read', async () => {
      const out = await text('write_artifact', { path: 'notes/plan.md', content: 'a copy' });
      expect(out).toContain('Refusing write_artifact');
    });
  });

  it('does not cross pool authorization when workspace grep is registered but hidden', async () => {
    const restricted = new McpBridge();
    await restricted.start({
      command: 'node',
      args: [mcpPath],
      env: { ...bridgeEnv, GEZEL_MCP_AUTHORIZED_TOOLS: 'grep_artifact' },
    });
    try {
      expect(restricted.hasTool('grep_artifact')).toBe(true);
      // Bridge-backed providers keep a broad child-server registration, then
      // hide and reject out-of-role tools at the pool layer. The child must
      // still honor that separate authorization for internal reroutes.
      expect(restricted.hasTool('grep_files')).toBe(true);
      const out = await restricted.callTool('grep_artifact', {
        path: 'surface',
        pattern: 'workspace',
      });
      expect(out).toMatch(/ERROR:/);
      expect(out).toContain('grep_files is not authorized for this session');
      expect(out).toContain('Retryable: false');
      expect(out).toContain(
        'grep_files({"path":"surface","pattern":"workspace","caseInsensitive":true,"contextLines":0,"maxResults":20})',
      );
    } finally {
      await restricted.stop();
    }
  });

  it('does not cross pool authorization when a read is routed to the other drawer', async () => {
    await bridge.callTool('write_file', {
      path: 'surface/workspace-only.md',
      content: '# Workspace only\n',
    });
    await bridge.callTool('write_artifact', {
      path: 'surface/artifact-only.md',
      content: '# Artifact only\n',
    });

    const artifactOnly = new McpBridge();
    await artifactOnly.start({
      command: 'node',
      args: [mcpPath],
      env: { ...bridgeEnv, GEZEL_MCP_AUTHORIZED_TOOLS: 'read_artifact' },
    });
    try {
      const out = await artifactOnly.callTool('read_artifact', {
        path: 'surface/workspace-only.md',
      });
      expect(out).toMatch(/ERROR:/);
      expect(out).toContain('read_file is not authorized for this session');
      expect(out).toContain('Retryable: false');
    } finally {
      await artifactOnly.stop();
    }

    const workspaceOnly = new McpBridge();
    await workspaceOnly.start({
      command: 'node',
      args: [mcpPath],
      env: { ...bridgeEnv, GEZEL_MCP_AUTHORIZED_TOOLS: 'read_file' },
    });
    try {
      const out = await workspaceOnly.callTool('read_file', {
        path: 'surface/artifact-only.md',
      });
      expect(out).toMatch(/ERROR:/);
      expect(out).toContain('read_artifact is not authorized for this session');
      expect(out).toContain('Retryable: false');
    } finally {
      await workspaceOnly.stop();
    }
  });

  it('redirects source deliverables written to artifacts into the workspace', async () => {
    const redirected = await bridge.callTool('write_artifact', {
      path: 'index.html',
      content: '<!doctype html><html><body><h1>Pet shop</h1></body></html>',
    });

    expect(redirected).not.toMatch(/ERROR:/);
    expect(redirected).toContain('project workspace');
    expect(redirected).toContain('write_file');

    const workspaceFile = await bridge.callTool('read_file', { path: 'index.html' });
    expect(workspaceFile).toContain('<h1>Pet shop</h1>');

    const missingArtifact = await bridge.callTool('read_artifact', { path: 'index.html' });
    expect(missingArtifact).not.toMatch(/ERROR:/);
    expect(missingArtifact).toContain('[Rerouted read_artifact → read_file]');
    expect(missingArtifact).toContain('<h1>Pet shop</h1>');
  });

  it('keeps per-task folder writes in the artifacts drawer even with code-like extensions', async () => {
    // tasks/<num>/ is by-construction working material: an html/css
    // deliverable there must not be redirected into the workspace the way
    // a bare index.html is (test above).
    const written = await (await boundBridge()).callTool('write_artifact', {
      path: 'tasks/1/report.html',
      content: '<!doctype html><html><body><h1>Task report</h1></body></html>',
    });
    expect(written).not.toMatch(/ERROR:/);
    expect(written).not.toContain('project workspace');

    const readBack = await (await boundBridge()).callTool('read_artifact', {
      path: 'tasks/1/report.html',
    });
    expect(readBack).toContain('<h1>Task report</h1>');
  });

  it.each([
    ['approve', 'Amounts reconcile PASS\nNumbers continue PASS\nDue dates match terms PASS\n'],
    ['reject', 'Amounts reconcile PASS\nNumbers continue PASS\nDue dates match terms FAIL\n'],
  ])('preserves Markdown verdict lines so the gate can %s them', async (decision, content) => {
    const path = 'tasks/1/criteria.md';
    const scoped = await boundBridge();
    const written = await scoped.callTool('write_artifact', { path, content });
    expect(written).not.toMatch(/ERROR:/);
    const stored = await svc.context.store.readProjectArtifact('default', path);
    expect(stored).toBe(content);
    const outcome = await evaluateStepGate({
      gate: {
        at: 'completion',
        checks: [
          { kind: 'contains', file: path, pattern: '\\bPASS\\s*$', flags: 'm', artifact: true },
          { kind: 'notContains', file: path, pattern: '\\bFAIL\\s*$', flags: 'm', artifact: true },
        ],
        scripts: [],
        maxAttempts: 4,
        legacy: false,
      },
      ws: { read: async () => null, list: async () => [], readArtifact: async () => stored },
      runScript: vi.fn(),
    });
    expect(outcome.decision).toBe(decision);
  });

  it('preserves the previous JSON artifact when a replacement is truncated or malformed', async () => {
    const path = 'tasks/1/coverage.json';
    const complete = '{"reviewedFiles":["a.ts","b.ts"]}';
    const scoped = await boundBridge();
    const first = await scoped.callTool('write_artifact', { path, content: complete });
    expect(first).not.toMatch(/ERROR:/);

    const rejected = await scoped.callTool('write_artifact', {
      path,
      content: '{"reviewedFiles":["a.ts",',
    });
    expect(rejected).toContain('not valid JSON');
    expect(rejected).toContain('previous artifact was left unchanged');

    const readBack = await scoped.callTool('read_artifact', { path });
    expect(readBack).toBe(complete);
  });

  it('redirects exact expected markdown deliverables from side drawers into the workspace', async () => {
    const expectedBridge = new McpBridge();
    await expectedBridge.start({
      command: 'node',
      args: [mcpPath],
      env: {
        ...bridgeEnv,
        GEZEL_EXPECTED_DELIVERABLE: JSON.stringify({
          kind: 'file',
          filePath: 'reports/release-notes.md',
        }),
      },
    });

    try {
      const artifactRedirect = await expectedBridge.callTool('write_artifact', {
        path: 'reports/release-notes.md',
        content: '# Release notes\n\n- First workspace pass from the artifact drawer.\n',
      });
      expect(artifactRedirect).not.toMatch(/ERROR:/);
      expect(artifactRedirect).toContain('expected deliverable is a workspace file');

      let workspaceFile = await expectedBridge.callTool('read_file', {
        path: 'reports/release-notes.md',
      });
      expect(workspaceFile).toContain('First workspace pass');

      const documentRedirect = await expectedBridge.callTool('write_document', {
        path: 'reports/release-notes.md',
        content: '# Release notes\n\n- Second workspace pass from the document library.\n',
      });
      expect(documentRedirect).not.toMatch(/ERROR:/);
      expect(documentRedirect).toContain('expected deliverable is a workspace file');

      workspaceFile = await expectedBridge.callTool('read_file', {
        path: 'reports/release-notes.md',
      });
      expect(workspaceFile).toContain('Second workspace pass');

      const missingArtifact = await expectedBridge.callTool('read_artifact', {
        path: 'reports/release-notes.md',
      });
      expect(missingArtifact).not.toMatch(/ERROR:/);
      expect(missingArtifact).toContain('[Rerouted read_artifact → read_file]');
      expect(missingArtifact).toContain('Second workspace pass');
    } finally {
      await expectedBridge.stop();
    }
  });

  it('callTool(list_documents) reflects newly-written files', async () => {
    // After the previous test wrote a doc, it should appear in the listing.
    const out = await bridge.callTool('list_documents', { recursive: true });
    expect(out).toContain('e2e/hello.md');
  });

  it('list_gezels returns the seeded ada gezel', async () => {
    const out = await bridge.callTool('list_gezels', {});
    expect(out).toContain('Ada');
  });

  it('create_gezel + list_gezels shows the new gezel', async () => {
    await bridge.callTool('create_gezel', {
      role: 'Reviewer',
      about:
        '## Identity\n\nYou are a reviewer gezel. You look at artifacts and give ' +
        'terse, actionable critique. Prefer concrete line-level feedback over ' +
        'abstractions.\n',
    });
    const listing = await bridge.callTool('list_gezels', {});
    expect(listing).toContain('Reviewer');
  });

  it('list_projects contains the default project', async () => {
    const out = await bridge.callTool('list_projects', {});
    expect(out.toLowerCase()).toContain('default');
  });

  it('start_project + update_project round-trip', async () => {
    // `create_project` is no longer an MCP tool; `start_project` is
    // the crew-mode macro and exercises the same underlying
    // `api.createProject` HTTP route alongside its voorman / task /
    // message side-effects. The test only asserts the round-trip on
    // the project itself; the side-effects are exercised separately.
    const create = await bridge.callTool('start_project', {
      name: 'Alpha',
      about:
        'Alpha is a test project used by the MCP bridge integration tests. It exists to prove the create/update round-trip via the start_project macro.',
      missionObjectives: '- Prove start_project + update_project work end-to-end\n- Nothing else',
      taskDescription:
        'Verify that the project created by the macro can be updated end-to-end through the bridge.',
    });
    expect(create).toContain('Alpha');
    const match = create.match(/\(([a-z0-9-]+)\)/);
    expect(match).not.toBeNull();
    const id = match![1]!;
    // The work lands in the workspace, so a kickoff project shows that tab
    // even before anything in it reads as a codebase.
    expect((await svc.context.store.getProject(id))?.tabVisibility).toEqual({ workspace: true });

    await bridge.callTool('update_project', { id, description: 'updated' });
    const listing = await bridge.callTool('list_projects', {});
    expect(listing).toContain('updated');
  });

  it('start_project selects flat staffing internally without advertising a job macro', async () => {
    const flatBridge = new McpBridge();
    const flatEnv: Record<string, string> = {
      ...bridgeEnv,
      GEZEL_GENERALIST_KICKOFF: 'on',
    };
    delete flatEnv.GEZEL_MCP_LEGACY_TOOLS;
    await flatBridge.start({ command: 'node', args: [mcpPath], env: flatEnv });
    try {
      const advertised = new Set(flatBridge.getOpenAITools().map((tool) => tool.name));
      expect(advertised.has('start_project')).toBe(true);
      expect(advertised.has('start_job')).toBe(false);

      const create = await flatBridge.callTool('start_project', {
        name: 'Flat Project Kickoff',
        about:
          'A focused single-deliverable project that proves staffing density is selected behind the one model-facing project kickoff.',
        missionObjectives:
          '- Create one concrete workspace deliverable\n- Keep the model-facing concept a project',
        taskDescription:
          'Build the requested small project deliverable and verify it without creating a separate crew.',
      });

      expect(create).toContain('Started project "Flat Project Kickoff"');
      expect(create).toContain('as lead (template: builder)');
      expect(create).not.toContain('Started job');
      const projectId = create.match(/\(([a-z0-9-]+)\)/)?.[1];
      expect(projectId).toBeTruthy();
      expect((await svc.context.store.getProject(projectId!))?.mode).toBe('solo');
      expect((await svc.context.store.getProject(projectId!))?.tabVisibility).toEqual({
        workspace: true,
      });

      // "Fix" reads as making work, but a brief that names no file says
      // nothing about index.html, so a gate on it could never pass.
      const fix = await flatBridge.callTool('start_project', {
        name: 'Backup Script Repair',
        about:
          'Fix the bug in my nightly backup script so it stops skipping the photos folder and reports what it copied.',
        missionObjectives: '- The backup copies every folder\n- The summary lists what it copied',
        taskDescription: 'Fix the bug in my backup script that skips the photos folder.',
      });
      const fixProjectId = fix.match(/\(([a-z0-9-]+)\)/)?.[1];
      expect(fixProjectId).toBeTruthy();
      const [fixSummary] = await svc.context.tasks.list({ projectId: fixProjectId! });
      const fixTask = await svc.context.tasks.get(fixProjectId!, fixSummary!.num);
      const gates = fixTask?.craftbook.steps.map((step) => [step.advanceWhen, step.gate]);
      expect(gates?.length).toBeGreaterThan(0);
      expect(JSON.stringify(gates)).not.toContain('index.html');

      // One Builder runs both projects. Every kickoff used to add a crew
      // member, and seven of ten arrived that way in one session.
      const first = await svc.context.store.getProject(projectId!);
      const second = await svc.context.store.getProject(fixProjectId!);
      expect(first?.voormanGezelId).toBeTruthy();
      expect(second?.voormanGezelId).toBe(first?.voormanGezelId);
      expect(fix).toContain('takes it on as lead');
    } finally {
      await flatBridge.stop();
    }
  });

  it('start_project reuses the crew lead the person already has', async () => {
    const start = (name: string) =>
      bridge.callTool('start_project', {
        name,
        about: `${name} is a test project that proves a second crew project is led by the crew lead the first one recruited, not by a new crew member.`,
        missionObjectives: '- Coordinate the crew on one written plan\n- Nothing else',
        taskDescription: `Plan the ${name} work with the crew and write down who does what.`,
      });
    const leadOf = async (result: string) => {
      const id = result.match(/\(([a-z0-9-]+)\)/)?.[1];
      expect(id).toBeTruthy();
      const project = await svc.context.store.getProject(id!);
      expect(project?.mode ?? 'crew').toBe('crew');
      return project?.voormanGezelId;
    };

    const first = await leadOf(await start('Harvest Fair Crew'));
    const again = await start('Winter Market Crew');

    expect(first).toBeTruthy();
    expect(await leadOf(again)).toBe(first);
    expect(again).toContain('takes it on as crew lead');
  });

  it('start_project starts a typed project with its first task', async () => {
    const create = await bridge.callTool('start_project', {
      name: 'Lisbon Weekend',
      about: 'Plan a trip to Lisbon next spring for the two of us.',
      missionObjectives: '- A day-by-day plan\n- Where to stay',
      taskDescription: 'Plan a long weekend in Lisbon next spring for the two of us.',
    });
    expect(create).toContain('as a ');
    expect(create).not.toContain('could not start');
    const projectId = create.match(/\(([a-z0-9-]+)\)/)?.[1];
    expect(projectId).toBeTruthy();
    const [task] = await svc.context.tasks.list({ projectId: projectId! });
    expect(task).toBeTruthy();
  });

  it('start_project kickoff keeps build deliverable and image guidance on the task (D1: no chat notify)', async () => {
    const create = await bridge.callTool('start_project', {
      name: 'Pet Shop Regression',
      about:
        'Pet Shop Regression is a single-page website project used to ensure kickoff handoffs start with real workspace deliverables instead of design-only planning.',
      missionObjectives:
        '- Build a responsive single-page website\n- Generate a custom PNG logo\n- Reference that PNG from the HTML with an img tag',
      taskDescription:
        'Build the single-page pet shop website and generate/integrate a custom PNG logo, ensuring the image is correctly referenced in the final HTML output.',
    });
    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;

    // The steering rides the TASK now — every step session reads it under
    // `### Current task`, not a one-shot chat bubble.
    const [task] = await svc.context.tasks.list({ projectId });
    expect(task).toBeTruthy();
    const description = task!.description ?? '';
    expect(description).toContain('write_file({ path: "index.html"');
    expect(description).toContain('not `workspace/index.html`');
    expect(description).toContain('Do not impose an artificial byte/line cap');
    expect(description).not.toContain('under ~2.5 KB');
    expect(description).toContain('message_gezel');
    expect(description).toContain('image-generator');
    expect(description).toContain('generate_image');
    expect(description).toContain(
      'expectedDeliverable: { kind: "file", filePath: "assets/logo.png" }',
    );
    expect(description).toContain('<img src="assets/logo.png">');

    // …and the worker starts in a task-scoped ENTRY handoff, not a chat notify.
    const entryText = await waitForProjectSessionText(
      projectId,
      new RegExp(`You've been assigned task ${task!.ref}`),
    );
    expect(entryText).toContain('advance_task_step');
  });

  // The UX review's first request: a trip became a Developer building
  // index.html while the catalog shipped a Trip Planner.
  it('start_project sends a trip to the Trip Planner type, filled from the brief', async () => {
    const create = await bridge.callTool('start_project', {
      name: 'Family trip to Portugal',
      about:
        'Plan a family trip to Portugal next spring: two adults and two kids, about ten days, Lisbon and the Algarve.',
      missionObjectives: '- A day-by-day plan the family can follow\n- A packing list',
    });
    expect(create).toContain('as a Trip Planner project');
    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;
    const project = await svc.context.store.getProject(projectId);
    expect(project?.projectType?.id).toBe('trip-planner');
    const trip = JSON.parse(
      await readFile(
        join(await svc.context.store.projectWorkspaceDir(projectId), 'trip.json'),
        'utf8',
      ),
    ) as { destination: string; startDate: string };
    // Read from the brief, never the schema placeholders.
    expect(trip).toMatchObject({ destination: 'Portugal', startDate: 'next spring' });

    const [task] = await svc.context.tasks.list({ projectId });
    expect(task!.craftbook.steps).toHaveLength(1);
    const step = task!.craftbook.steps[0]!;
    // Grows past its seed: the type's script tools write it, which the edit
    // gate would never count.
    expect(step.advanceWhen).toMatchObject({ file: 'trip.json', requireChange: false });
    expect(step.advanceWhen!.minBytes).toBeGreaterThan(50);
    // The board reads the shape the trip tools write. A lead given the file
    // tools wrote trip.json by hand and the board showed "0 days planned".
    expect(step.toolPolicy?.disallowBuiltinToolsets).toContain('workspace-fs-write');
    expect(step.description).toContain('`plan_day`');
    // A page-only tool is never offered to the model.
    expect(step.description).not.toContain('mark_packed');
    expect(JSON.stringify(task)).not.toContain('index.html');
  });

  it('start_project writes up a goal that asks for no building, by the role that writes it', async () => {
    const create = await bridge.callTool('start_project', {
      name: 'Kitchen renovation timeline',
      about:
        'Organize the kitchen renovation: what happens in which order, who to call, and a rough schedule for the next three months.',
      missionObjectives: '- A clear schedule\n- A list of who to call and when',
    });
    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;
    const [task] = await svc.context.tasks.list({ projectId });
    expect(task!.title).toBe('Kitchen renovation timeline');
    const entry = task!.craftbook.steps.find((s) => s.id === task!.craftbook.entryStepId)!;
    expect(entry.advanceWhen?.file).toBe('kitchen-renovation-timeline.md');
    expect(entry.prompt).toContain('a written document');
    // Nobody on the crew is a Developer building a page.
    expect(task!.craftbook.steps.map((s) => s.suggestedRole)).not.toContain('developer');
    expect(JSON.stringify(task!.craftbook)).not.toMatch(/"file":"index\.html"/);
  });

  it('start_project appends the standard build guard to custom kickoff text', async () => {
    const create = await bridge.callTool('start_project', {
      name: 'Custom Kickoff Guard',
      about:
        'Custom Kickoff Guard is a browser game project used to verify custom kickoff text cannot bypass the standard workspace-file guidance.',
      missionObjectives:
        '- Build a playable browser game\n- Ship the actual game as workspace/index.html\n- Deliver code and tests for the game logic',
      taskDescription:
        'Build the playable browser game as one self-contained HTML file at workspace/index.html and add automated tests.',
      kickoffMessage:
        'Start the project by delivering a single index.html file that contains the entire game logic.',
    });
    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;

    // The custom kickoffMessage folds into the task description as a
    // meester note — it can no longer bypass the standard build guard.
    const [task] = await svc.context.tasks.list({ projectId });
    const description = task!.description ?? '';
    expect(description).toContain(
      'Note from the meester: Start the project by delivering a single index.html file',
    );
    expect(description).toContain('write_file({ path: "index.html"');
    expect(description).toContain('not `workspace/index.html`');
    expect(description).toContain('Do not impose an artificial byte/line cap');
  });

  it('start_job promotes website plus generated-logo asks to crew project', async () => {
    const create = await bridge.callTool('start_job', {
      name: 'Pet Shop Solo Promotion',
      about:
        'Pet Shop Solo Promotion is a single-page website with a custom AI-generated logo asset that must be part of the shipped page.',
      missionObjectives:
        '- Build the pet shop website\n- Generate a custom PNG logo\n- Reference the logo from the HTML with an img tag',
      taskDescription:
        'Build the single-page pet shop website and use the image-generation tool to produce a custom PNG logo that the HTML displays.',
      specialistRole: 'builder',
    });
    expect(create).toContain('Started project "Pet Shop Solo Promotion"');
    expect(create).toContain('as crew lead');

    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;

    // The promoted crew project's task carries the image-delegation recipe.
    const [task] = await svc.context.tasks.list({ projectId });
    const description = task!.description ?? '';
    expect(description).toContain('message_gezel');
    expect(description).toContain('image-generator');
    expect(description).toContain('generate_image');
  });

  it('start_job fills missing mission fields instead of schema-failing small-model calls', async () => {
    // Earlier macro tests intentionally do not await their fire-and-forget
    // kickoff sends. Drain those before measuring this handoff so its poll
    // window covers this job, not unrelated work queued by previous tests.
    await svc.context.chat.drainBackground();

    const create = await bridge.callTool('start_job', {
      name: 'Tic-Tac-Toe Solo Fallback',
      about:
        'Build a playable browser tic-tac-toe game as a single HTML file at workspace/index.html.',
      missionObjectives: [
        'Create a single HTML file at workspace/index.html',
        'Allow two players to take turns',
        'Display the winner when the game ends',
      ],
    });

    expect(create).toContain('Started project "Tic-Tac-Toe Solo Fallback"');
    expect(create).not.toContain('failed');

    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;

    // Solo fallback: the task description carries the write_file guidance
    // and the step carries an ENFORCED deliverable (the old notify's
    // advisory expectedDeliverable became an advanceWhen + gate).
    const [task] = await svc.context.tasks.list({ projectId });
    const description = task!.description ?? '';
    expect(description).toContain('write_file({ path: "index.html"');
    expect(description).toContain('not `workspace/index.html`');
    const entryStep = task!.craftbook.steps[0]!;
    expect(entryStep.advanceWhen?.file).toBe('index.html');
    const entryText = await waitForProjectSessionText(
      projectId,
      new RegExp(`You've been assigned task ${task!.ref}`),
    );
    expect(entryText).toBeTruthy();
    expect(create).toContain('template: builder');
  });

  it('start_job gives an image job to the Illustrator, never the direct image gezel', async () => {
    const create = await bridge.callTool('start_job', {
      name: 'Sunset Role Alias',
      about:
        'Render a single stylized sunset-over-mountains PNG image and save it in the workspace.',
      missionObjectives:
        '- Produce a PNG image\n- Save the generated image as workspace/sunset.png',
      taskDescription:
        'Render a stylized sunset over mountains as a PNG image. Save the final image to workspace/sunset.png.',
      specialistRole: 'image_generator',
    });

    expect(create).toContain('Started project "Sunset Role Alias"');
    // A catalog that predates the Illustrator keeps the role's own template.
    const hasIllustrator = await svc.context.catalog
      .get('gezel-template', 'illustrator')
      .then((item) => item !== null)
      .catch(() => false);
    expect(create).toContain(`template: ${hasIllustrator ? 'illustrator' : 'image-generator'}`);

    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;

    // The image deliverable is enforced on the step: inferSourceDeliverablePath
    // picked up sunset.png, so the entry step gates on the actual PNG landing.
    const [task] = await svc.context.tasks.list({ projectId });
    expect(task!.craftbook.steps[0]!.advanceWhen?.file).toBe('sunset.png');
  });

  it('update_project sets about, missionObjectives, and voormanGezelId', async () => {
    // Pre-create a gezel to be the voorman.
    const createGezel = await bridge.callTool('create_gezel', {
      role: 'Voorman',
      about:
        '## Identity\n\nYou are a voorman — the foreman of this project. ' +
        'You plan work, delegate to the right gezels, and keep tasks moving ' +
        'through their phases.\n',
    });
    const gezelMatch = createGezel.match(/id: ([a-z0-9-]+)/);
    expect(gezelMatch).not.toBeNull();
    const voormanId = gezelMatch![1]!;

    const createProj = await bridge.callTool('start_project', {
      name: 'Gamma',
      about:
        'Gamma is the project used by the voorman-round-trip test — it gets a voorman, about text, and mission objectives applied via update_project.',
      missionObjectives: '- Voorman id round-trips\n- about + mission persist',
      taskDescription:
        'Stand up the project shell so the test can re-assign the voorman and rewrite about/mission via update_project.',
    });
    const projMatch = createProj.match(/\(([a-z0-9-]+)\)/);
    expect(projMatch).not.toBeNull();
    const projectId = projMatch![1]!;

    await bridge.callTool('update_project', {
      id: projectId,
      voormanGezelId: voormanId,
      about: 'Project Gamma about text.',
      missionObjectives: '- Goal 1\n- Goal 2',
    });

    // list_projects should now mention the crew lead id.
    const listing = await bridge.callTool('list_projects', {});
    expect(listing).toContain('crew lead:');
  });

  it('update_task warns that assignee changes do not notify the gezel', async () => {
    const create = await bridge.callTool('start_project', {
      name: 'Notify Regression',
      about:
        'Notify Regression is a test project for task reassignment guidance when a voorman hands work to another gezel.',
      missionObjectives: '- Assign a task\n- Ensure the assignee is explicitly messaged',
      taskDescription:
        'Build a concrete deliverable and make sure reassignment guidance tells the model to notify the target gezel.',
    });
    const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;
    const ref = create.match(/Created task (\S+)/)![1]!;
    const created = await bridge.callTool('create_gezel', {
      role: 'developer',
      about:
        '## Identity\n\nYou are a developer gezel who turns clear implementation asks into files in the project workspace.\n',
    });
    const gezelId = created.match(/id: ([a-z0-9-]+)/)![1]!;

    const updated = await bridge.callTool('update_task', {
      ref,
      assignee: { kind: 'gezel', gezelId },
    });

    expect(updated).toContain('has NOT been notified');
    expect(updated).toContain('message_gezel');
    expect(updated).toContain('Writing task notes or changing assignee does not notify them');
  });

  describe('set_task_status verification gate (mission objectives)', () => {
    // petshop diagnosis: the Voorman wrote the page once,
    // then called set_task_status({ status: 'complete' }) ~1 min later
    // from prose, never having checked the deliverable against the
    // project's mission objectives. The gate forces the model to either
    // (a) supply a `verification` argument citing how each objective is
    // met, or (b) pick `paused` and keep working.
    it('rejects status=complete on a mission-objective project when verification is missing', async () => {
      const create = await bridge.callTool('start_project', {
        name: 'GatedClose',
        about:
          'GatedClose is the test project for the set_task_status verification gate. It carries explicit mission objectives so the gate fires on close.',
        missionObjectives: '- Page renders\n- Page has a clickable button',
        taskDescription: 'Build a single-page deliverable for the gated-close test.',
      });
      const projectIdMatch = create.match(/\(([a-z0-9-]+)\)/);
      expect(projectIdMatch).not.toBeNull();
      const projectId = projectIdMatch![1]!;

      const tasks = await bridge.callTool('list_tasks', { project: projectId });
      const taskRefMatch = tasks.match(/• (\S+\/\d+) \[/);
      expect(taskRefMatch).not.toBeNull();
      const ref = taskRefMatch![1]!;

      const closed = await bridge.callTool('set_task_status', { ref, status: 'complete' });
      expect(closed).toMatch(/Cannot mark.*complete yet/i);
      expect(closed).toContain('Mission objectives');
      expect(closed).toContain('verification');

      // Task is still active — the close was refused.
      const listing = await bridge.callTool('list_tasks', { project: projectId });
      expect(listing).toContain('[active]');
      expect(listing).not.toContain('[complete]');
    });

    it('rejects status=complete when verification claims an app but no workspace deliverable exists', async () => {
      const create = await bridge.callTool('start_job', {
        name: 'GatedCloseNoFile',
        about:
          'GatedCloseNoFile is a test project for app-like mission objectives without a real workspace deliverable.',
        missionObjectives: '- Ship a playable browser game\n- Write workspace/index.html',
        taskDescription: 'Build the playable browser game for the no-file close gate test.',
        specialistRole: 'developer',
      });
      const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;
      const tasks = await bridge.callTool('list_tasks', { project: projectId });
      const ref = tasks.match(/• (\S+\/\d+) \[/)![1]!;

      const closed = await bridge.callTool('set_task_status', {
        ref,
        status: 'complete',
        verification:
          'The game is playable and the UI shows a winner. Evidence: artifacts/plan.md describes the implementation.',
      });

      expect(closed).toMatch(/no shippable file/i);
      expect(closed).toContain('write_file');
      expect(closed).toContain('Artifact-only plans');

      const listing = await bridge.callTool('list_tasks', { project: projectId });
      expect(listing).toContain('[active]');
      expect(listing).not.toContain('[complete]');
    });

    it('accepts status=complete when verification is provided + writes it to task notes', async () => {
      const create = await bridge.callTool('start_job', {
        name: 'GatedCloseOk',
        about: 'GatedCloseOk is the happy-path project for the set_task_status verification gate.',
        missionObjectives: '- Index.html exists\n- Has clickable grid',
        taskDescription: 'Build the page for the verification-passes test.',
        specialistRole: 'developer',
      });
      const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;
      const tasks = await bridge.callTool('list_tasks', { project: projectId });
      const ref = tasks.match(/• (\S+\/\d+) \[/)![1]!;
      await svc.context.store.writeProjectWorkspaceFile(
        projectId,
        'index.html',
        '<!doctype html><html><body><button>Click</button><script>document.querySelector("button").onclick=()=>{};</script></body></html>',
      );

      const closed = await bridge.callTool('set_task_status', {
        ref,
        status: 'complete',
        verification:
          'Wrote workspace/index.html (4.2 KB), re-read it: contains a 3x3 grid + click handlers. Satisfies both objectives.',
      });
      expect(closed).toContain(`${ref} → complete`);

      // Status flipped.
      const listing = await bridge.callTool('list_tasks', { project: projectId });
      expect(listing).toContain('[complete]');

      // Verification persisted as a task note (audit log).
      const notes = await bridge.callTool('read_task_notes', { ref });
      expect(notes).toContain('Verification on close');
      expect(notes).toContain('3x3 grid');
    });

    it('does not gate non-complete statuses (paused/active/canceled go through unconditionally)', async () => {
      const create = await bridge.callTool('start_project', {
        name: 'GatedPaused',
        about:
          'GatedPaused tests that the gate ONLY fires on status=complete — paused, active, and canceled should land without verification.',
        missionObjectives:
          '- Verify paused status accepts no verification\n- Verify active status accepts no verification',
        taskDescription: 'Open task that will be paused mid-flight without verification.',
      });
      const projectId = create.match(/\(([a-z0-9-]+)\)/)![1]!;
      const tasks = await bridge.callTool('list_tasks', { project: projectId });
      const ref = tasks.match(/• (\S+\/\d+) \[/)![1]!;

      const paused = await bridge.callTool('set_task_status', { ref, status: 'paused' });
      expect(paused).toContain(`${ref} → paused`);
      expect(paused).not.toMatch(/Cannot mark/i);
    });

    it('repairs index.html draft plans by attaching deliverable gates instead of looping on status', async () => {
      const started = await bridge.callTool('start_plan', {
        goal: 'Build a self-contained index.html bug triage board for a small support team.',
        title: 'Draft Gate Recovery Plan',
      });
      const ref = started.match(/Drafting a plan in (\S+)\./)?.[1];
      expect(ref).toBeTruthy();

      const repaired = await bridge.callTool('set_task_status', { ref, status: 'active' });
      expect(repaired).toContain('Recovered from set_task_status on draft task');
      expect(repaired).toContain('set_step_deliverable');
      expect(repaired).toContain('remains a draft plan');

      const taskText = await bridge.callTool('get_task', { ref });
      expect(taskText).toContain(`Loaded task ${ref}.`);
      // The status lead sits between the header and the record.
      expect(taskText).toContain('Status: draft.');
      const task = JSON.parse(taskText.slice(taskText.indexOf('\n{') + 1));
      const implement = task.craftbook.steps.find(
        (step: { id: string }) => step.id === 'implement',
      );
      expect(task.status).toBe('draft');
      expect(implement.advanceWhen.file).toBe('index.html');
      expect(implement.gate.scripts[0].name).toBe('checkHtmlComplete');
    });
  });

  describe('copy_artifact_to_workspace (binary-safe artifact → workspace)', () => {
    // petshop case: model called write_file with image content
    // as a JSON-string body, ended up with a 4-byte logo.png. This tool
    // is the binary-safe path — the bytes are copied server-side, never
    // round-trip through a JSON string.
    it('preserves bytes when copying a binary artifact into the workspace', async () => {
      // PNG magic + 120 bytes of varied data, including bytes that
      // wouldn't survive a UTF-8 round-trip (0xFF, 0x80–0x9F). 128 bytes
      // total.
      const pngBytes = new Uint8Array([
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        ...Array.from({ length: 120 }, (_, i) => (i * 7 + 33) & 0xff),
      ]);

      // Drop the PNG into the artifacts drawer via the raw HTTP route —
      // there's no MCP-level tool to land raw bytes into artifacts
      // (image-generator is the producer in real life). The bridge's
      // env wires GEZEL_PROJECT_ID=default, so the artifact must live
      // in the `default` project for the bridge-driven tool to find it.
      const scheme = svc.cert ? 'https' : 'http';
      const baseUrl = `${scheme}://127.0.0.1:${svc.port}`;
      const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
      const upload = await httpFetch(
        `${baseUrl}/api/projects/default/artifacts/raw?path=${encodeURIComponent('test-logo.png')}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${svc.context.token}`,
            'Content-Type': 'application/octet-stream',
          },
          body: pngBytes,
        },
      );
      expect(upload.ok).toBe(true);

      const copied = await bridge.callTool('copy_artifact_to_workspace', {
        source: 'test-logo.png',
        dest: 'assets/logo.png',
      });
      expect(copied).toContain('Copied');
      expect(copied).toContain('128 bytes'); // 8 magic + 120 padding

      // Read the workspace file back as raw bytes and assert byte-equality
      // with the original PNG. This is the regression guard against the
      // petshop bug where bytes round-tripped through JSON.
      const readBack = await httpFetch(
        `${baseUrl}/api/projects/default/workspace/read?path=${encodeURIComponent('assets/logo.png')}&raw=1`,
        { headers: { Authorization: `Bearer ${svc.context.token}` } },
      );
      expect(readBack.ok).toBe(true);
      const got = new Uint8Array(await readBack.arrayBuffer());
      expect(got.length).toBe(pngBytes.length);
      for (let i = 0; i < pngBytes.length; i++) {
        expect(got[i]).toBe(pngBytes[i]);
      }
    });

    it('returns an error when the source artifact does not exist', async () => {
      const out = await bridge.callTool('copy_artifact_to_workspace', {
        source: 'does-not-exist.png',
        dest: 'assets/logo.png',
      });
      expect(out).toMatch(/ERROR:|artifact not found/);
    });
  });

  describe('validate (file integrity + parse checks)', () => {
    // The companion to the verification gate: model writes a deliverable,
    // calls validate to confirm shape before set_task_status({ complete }).
    // Should produce evidence the model can cite verbatim in `verification`.
    it('validates an HTML deliverable and returns PASS with structured checks', async () => {
      await bridge.callTool('write_file', {
        path: 'index.html',
        content:
          '<!DOCTYPE html><html><body><h1>Pets</h1><script>\nfunction go() { return 1; }\nconsole.log(go());\n</script></body></html>',
      });
      const out = await bridge.callTool('validate', { path: 'index.html' });
      expect(out).toContain('PASS');
      expect(out).toContain('script-tag-present');
      expect(out).toContain('script-body-parses');
      expect(out).toContain('runtime-load');
    });

    it('routes a 4-byte image to the copy_artifact_to_workspace hint', async () => {
      // Simulates the petshop bug shape — a "PNG" landed in
      // the workspace via write_file (UTF-8 round-trip), so it's
      // actually just 4 ASCII bytes. The validator should catch it via
      // magic-byte mismatch and point the model at the right repair.
      const scheme = svc.cert ? 'https' : 'http';
      const baseUrl = `${scheme}://127.0.0.1:${svc.port}`;
      const httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
      await httpFetch(`${baseUrl}/api/projects/default/workspace/file`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${svc.context.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ path: 'broken.png', content: 'abcd' }),
      });
      const out = await bridge.callTool('validate', { path: 'broken.png' });
      expect(out).toMatch(/FAIL/);
      expect(out).toMatch(/magic-bytes/);
      expect(out).toMatch(/copy_artifact_to_workspace/);
    });

    it('explains a bad source instead of echoing an HTTP status line', async () => {
      // The powerpoint-deck wall: the model passed the URI a conversion
      // tool handed back rather than the artifact path it saved, and got
      // "Gezel API error 404 on POST /api/projects/.../workspace/copy-from-artifact"
      // — a status line with nothing to act on. It then "fixed" the missing
      // workspace file by hand-writing markdown to deck.pptx, which the
      // container gate correctly failed, with a real PPTX already sitting
      // in the artifacts drawer the whole time.
      const out = await bridge.callTool('copy_artifact_to_workspace', {
        source: 'mock://docblocks/deck.pptx',
        dest: 'deliverables/d-day.pptx',
      });
      expect(out).toMatch(/artifact not found/i);
      expect(out).not.toMatch(/Gezel API error/);
      expect(out).toMatch(/list_artifacts/);
      expect(out).toMatch(/write_file` corrupts binaries|corrupts binaries/);
    });

    it('returns an actionable error with line + excerpt on a JS syntax error in HTML', async () => {
      await bridge.callTool('list_projects', {}); // ensure context exists
      // write_file refuses HTML with broken script body, so use
      // write_artifact (no syntax validation) to land the broken file
      // for validate to look at.
      await bridge.callTool('write_artifact', {
        path: 'broken-page.html',
        content: [
          '<!DOCTYPE html>',
          '<html><body><script>',
          'function broken( {', // syntax error
          '  return 1;',
          '}',
          '</script></body></html>',
        ].join('\n'),
        force: true,
      });
      const out = await bridge.callTool('validate', {
        path: 'broken-page.html',
        where: 'artifact',
      });
      expect(out).toMatch(/FAIL/);
      expect(out).toMatch(/at line \d+/);
      expect(out).toContain('← here');
    });
  });

  it('callTool with an unknown tool returns an ERROR string', async () => {
    // The SDK's callTool doesn't throw on MCP errors — it returns a result
    // with `isError: true` which our bridge coalesces into an "ERROR: ..."
    // string so the caller (OpenAI tool loop) can feed it back as output.
    const result = await bridge
      .callTool('this_tool_does_not_exist', {})
      .catch((err: unknown) => `CAUGHT: ${(err as Error).message}`);
    // Accept either "ERROR:" (normal path) or "CAUGHT:" (if the SDK starts
    // rejecting in the future — be forgiving).
    expect(result).toMatch(/ERROR:|CAUGHT:/);
  });

  describe('write_file syntax validation (HTML + JS/TS)', () => {
    it('replace_lines re-anchors the model with fresh line numbers after the edit', async () => {
      // gemma4-e4b-q8 fired two replace_lines against one stale read (line
      // numbers had shifted underneath it), missed, then fell back to
      // rewriting whole files — bookstore-openapi / codebase-evolution,
      // 2026-08-02. The edit result now states the shift and re-prints the
      // region renumbered, so a second edit can be aimed without a re-read.
      await bridge.callTool('write_file', {
        path: 'reanchor.txt',
        content: ['alpha', 'bravo', 'charlie', 'delta', 'echo'].join('\n'),
      });

      const out = await bridge.callTool('replace_lines', {
        path: 'reanchor.txt',
        startLine: 2,
        endLine: 2,
        content: ['bravo-one', 'bravo-two', 'bravo-three'].join('\n'),
      });

      expect(out).toContain('Edited reanchor.txt');
      expect(out).toContain('shifted by +2');
      expect(out).toContain('stale');
      // Fresh gutters for the region, so the next edit can target them.
      expect(out).toContain('2→bravo-one');
      expect(out).toContain('4→bravo-three');
      // `charlie` was line 3 before the edit and is line 5 after it.
      expect(out).toContain('5→charlie');
    });

    it('write_file persists a first-write HTML draft with unparseable inline <script>', async () => {
      // Mirrors the gemma4-e4b tictactoe failure mode:
      // 4 KB of valid HTML with one truncated `function` body, all
      // <script> tags balanced. Without the validator the file lands
      // and the model gets a Wrote confirmation; now the model gets a
      // parse error, but the first draft lands so read/repair tools can
      // recover without re-streaming the whole file.
      const brokenHtml =
        '<!DOCTYPE html><html><body><script>\nfunction reset() {\n  board = [];\n// missing close brace\nfor (let i = 0; i < 9; i++) {}\n</script></body></html>';
      const out = await bridge.callTool('write_file', {
        path: 'broken.html',
        content: brokenHtml,
      });
      expect(out).toMatch(/ERROR:|inline <script>/);
      expect(out).toContain('Invalid first draft broken.html was saved');

      const readBack = await bridge.callTool('read_file', { path: 'broken.html' });
      expect(readBack).toContain('function reset()');
      expect(readBack).toContain('// missing close brace');
    });

    it('completes a first-write truncated HTML partial (valid body) by appending the missing tail', async () => {
      // The source-write-guard wrapper auto-closes a truncated HTML write
      // when the JS so far parses: it appends the missing </script></body>
      // </html> rather than rejecting, so a model that ran out of output
      // budget mid-tail still lands a usable file. Genuinely broken bodies
      // still reach the server's reject/recover path (see the parse-error
      // cases below).
      const partialHtml = '<!DOCTYPE html><html><body><canvas></canvas><script>\nconst x = 1;\n';
      const out = await bridge.callTool('write_file', {
        path: 'partial-game.html',
        content: partialHtml,
      });
      expect(out).toMatch(/Wrote partial-game\.html/);

      const readBack = await bridge.callTool('read_file', { path: 'partial-game.html' });
      expect(readBack).toContain('<canvas>');
      expect(readBack).toContain('const x = 1;');
      expect(readBack).toContain('</script>');
      expect(readBack).toContain('</html>');
    });

    it('write_file preserves an existing file when a replacement HTML write has a balanced script parse error', async () => {
      await bridge.callTool('write_file', {
        path: 'keep-good-balanced.html',
        content: '<!DOCTYPE html><html><body><script>window.ok = true;</script></body></html>',
      });
      const out = await bridge.callTool('write_file', {
        path: 'keep-good-balanced.html',
        content:
          '<!DOCTYPE html><html><body><script>\nfunction reset() {\n  window.ok = false;\n</script></body></html>',
      });
      expect(out).toMatch(/ERROR:/);
      expect(out).toContain('Existing keep-good-balanced.html was left untouched');

      const readBack = await bridge.callTool('read_file', { path: 'keep-good-balanced.html' });
      expect(readBack).toContain('window.ok = true');
      expect(readBack).not.toContain('window.ok = false');
    });

    it('completes a truncated replacement HTML write (valid body) and overwrites', async () => {
      // The replacement body parses and isn't a destructive shrink, so the
      // wrapper closes the tail and the overwrite goes through. A much
      // shorter truncation is still refused by the destructive-overwrite
      // guard, and a balanced-but-unparseable replacement is preserved (see
      // the parse-error case above).
      await bridge.callTool('write_file', {
        path: 'keep-good.html',
        content: '<!DOCTYPE html><html><body><script>window.ok = true;</script></body></html>',
      });
      const out = await bridge.callTool('write_file', {
        path: 'keep-good.html',
        content: '<!DOCTYPE html><html><body><script>\nwindow.ok = false;\n',
      });
      expect(out).toMatch(/Wrote keep-good\.html/);

      const readBack = await bridge.callTool('read_file', { path: 'keep-good.html' });
      expect(readBack).toContain('window.ok = false');
      expect(readBack).toContain('</script>');
    });

    it('write_file accepts a clean HTML file', async () => {
      const okHtml = '<!DOCTYPE html><html><body><script>console.log("hi");</script></body></html>';
      const out = await bridge.callTool('write_file', {
        path: 'good.html',
        content: okHtml,
      });
      expect(out).toMatch(/Wrote good\.html/);
    });

    it('write_file repairs recoverable Gemma HTML write artifacts before persisting', async () => {
      const recoveredHtml =
        '<!DOCTYPE html><html><body><button id="cell"></button><script>\n' +
        'document.getElementById("cell").innerTextText = "X";\n' +
        '</script></body></html>\n""",path: "index.html"';
      const out = await bridge.callTool('write_file', {
        path: 'recovered-gemma.html',
        content: recoveredHtml,
      });
      expect(out).toMatch(/Wrote recovered-gemma\.html/);

      const readBack = await bridge.callTool('read_file', { path: 'recovered-gemma.html' });
      expect(readBack).toContain('.innerText = "X"');
      expect(readBack).not.toContain('innerTextText');
      expect(readBack).not.toContain('""",path');
      expect(readBack.trim()).toMatch(/<\/html>$/);
    });

    it('write_file rejects a .ts file with a syntax error', async () => {
      const out = await bridge.callTool('write_file', {
        path: 'lib.ts',
        content: 'export function f(x: number {\n  return x;\n}\n',
      });
      expect(out).toMatch(/syntax error/);
    });

    it('write_file accepts a clean .tsx file with type annotations', async () => {
      const out = await bridge.callTool('write_file', {
        path: 'Hello.tsx',
        content:
          'export function Hello(props: { name: string }) { return <span>{props.name}</span>; }\n',
      });
      expect(out).toMatch(/Wrote Hello\.tsx/);
    });
  });

  describe('tool-call event timing', () => {
    it('stamps startedAtMs at call start, consistent with durationMs', async () => {
      const captured: Array<{ name: string; startedAtMs?: number; durationMs: number }> = [];
      const prior = bridge.onToolCall;
      bridge.onToolCall = (info) => {
        captured.push({
          name: info.name,
          startedAtMs: info.startedAtMs,
          durationMs: info.durationMs,
        });
      };
      const before = Date.now();
      try {
        await bridge.callTool('write_file', { path: 'timing/probe.txt', content: 'tick\n' });
      } finally {
        bridge.onToolCall = prior;
      }
      const after = Date.now();
      const event = captured.find((c) => c.name === 'write_file');
      expect(event).toBeDefined();
      expect(event?.startedAtMs).toBeGreaterThanOrEqual(before);
      expect((event?.startedAtMs ?? 0) + (event?.durationMs ?? 0)).toBeLessThanOrEqual(after);
    });
  });

  // Layer 4: surgical-edit tools (replace_in_file / apply_patch /
  // insert_at_marker). Each round-trips through the real MCP subprocess
  // and the real service, exercising path safety, atomic write, diff
  // generation, and the structuredContent passthrough.
  describe('surgical-edit tools (Layer 4)', () => {
    it('replace_in_file rewrites a single occurrence and surfaces a unified diff via structuredContent', async () => {
      // Seed a file the model will edit.
      await bridge.callTool('write_file', {
        path: 'layer4/notes.md',
        content: 'hello world\nfoo bar\n',
      });
      // Capture the next tool-call event so we can inspect the diff
      // payload the bridge forwards via structuredContent.
      const captured: Array<{ name: string; structured?: Record<string, unknown> }> = [];
      const prior = bridge.onToolCall;
      bridge.onToolCall = (info) => {
        captured.push({ name: info.name, structured: info.structuredContent });
      };
      try {
        const out = await bridge.callTool('replace_in_file', {
          path: 'layer4/notes.md',
          find: 'foo bar',
          replace: 'FOO BAR',
        });
        expect(out).toMatch(/Edited layer4\/notes\.md \(\+1 −1\)/);
      } finally {
        bridge.onToolCall = prior;
      }
      // The bridge's `_invokeRaw` trims its text join, so a trailing
      // newline in the file content doesn't survive the read_file call.
      // Compare against the trimmed expected value to match.
      const readBack = await bridge.callTool('read_file', { path: 'layer4/notes.md', raw: true });
      expect(readBack).toBe('hello world\nFOO BAR');
      const event = captured.find((c) => c.name === 'replace_in_file');
      expect(event?.structured).toBeDefined();
      expect(event?.structured?.diff).toMatch(/-foo bar/);
      expect(event?.structured?.diff).toMatch(/\+FOO BAR/);
      expect(event?.structured?.addedLines).toBe(1);
      expect(event?.structured?.removedLines).toBe(1);
    });

    it('replace_in_file returns a clear error when the pattern matches multiple places', async () => {
      await bridge.callTool('write_file', {
        path: 'layer4/dupes.md',
        content: 'cat cat cat\n',
      });
      const out = await bridge.callTool('replace_in_file', {
        path: 'layer4/dupes.md',
        find: 'cat',
        replace: 'dog',
      });
      expect(out).toMatch(/ERROR:/);
      expect(out).toMatch(/specify occurrence/);
    });

    it('replace_in_file rejects and restores edits that break inline HTML scripts', async () => {
      const cleanHtml = '<html><body><script>const score = 1;</script></body></html>';
      await bridge.callTool('write_file', {
        path: 'layer4/replace-broken.html',
        content: cleanHtml,
      });

      const out = await bridge.callTool('replace_in_file', {
        path: 'layer4/replace-broken.html',
        find: 'const score = 1;',
        replace: 'const score = ;',
      });

      expect(out).toMatch(/ERROR:/);
      expect(out).toMatch(/failed source validation/);
      const readBack = await bridge.callTool('read_file', {
        path: 'layer4/replace-broken.html',
        raw: true,
      });
      expect(readBack).toBe(cleanHtml);
    });

    // A model building a large script across several inserts leaves the
    // file unparseable between steps. Without an opt-out every step is
    // rejected and rolled back, so the sequence can never converge.
    describe('provisional edit sequences (partial: true)', () => {
      const seed = 'const a = 1;\n/* MARK */\n';

      it('accepts an edit that breaks the file and keeps the provisional content', async () => {
        await bridge.callTool('write_file', { path: 'layer4/seq-a.js', content: seed });
        const out = await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-a.js',
          find: '/* MARK */',
          replace: 'function part1() {\n/* MARK */',
          partial: true,
        });
        expect(out).not.toMatch(/ERROR:/);
        expect(out).toMatch(/Provisional edit 1 of at most/);
        expect(out).toMatch(/NOT syntax-checked/);
        const readBack = await bridge.callTool('read_file', {
          path: 'layer4/seq-a.js',
          raw: true,
        });
        expect(readBack).toContain('function part1() {');
      });

      it('rejects the same edit without the flag, proving the gate still stands', async () => {
        await bridge.callTool('write_file', { path: 'layer4/seq-b.js', content: seed });
        const out = await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-b.js',
          find: '/* MARK */',
          replace: 'function part1() {\n/* MARK */',
        });
        expect(out).toMatch(/ERROR:/);
        const readBack = await bridge.callTool('read_file', {
          path: 'layer4/seq-b.js',
          raw: true,
        });
        expect(readBack).toBe(seed.trimEnd());
      });

      it('closes the sequence when a final non-partial edit makes it parse', async () => {
        await bridge.callTool('write_file', { path: 'layer4/seq-c.js', content: seed });
        await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-c.js',
          find: '/* MARK */',
          replace: 'function part1() {\n/* MARK */',
          partial: true,
        });
        const closed = await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-c.js',
          find: '/* MARK */',
          replace: '  return 1;\n}',
        });
        expect(closed).not.toMatch(/ERROR:/);
        expect(closed).not.toMatch(/Provisional edit/);
        const readBack = await bridge.callTool('read_file', {
          path: 'layer4/seq-c.js',
          raw: true,
        });
        expect(readBack).toContain('return 1;');
      });

      it('leaves the file alone when a close attempt still does not parse', async () => {
        await bridge.callTool('write_file', { path: 'layer4/seq-d.js', content: seed });
        await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-d.js',
          find: '/* MARK */',
          replace: 'function part1() {\n/* MARK */',
          partial: true,
        });
        const out = await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-d.js',
          find: '/* MARK */',
          replace: 'const b = ;',
        });
        expect(out).toMatch(/ERROR:/);
        expect(out).toMatch(/still an open provisional edit sequence/);
        // Rolling back mid-sequence would discard the model's progress to
        // reach a state no better than the one it is in.
        const readBack = await bridge.callTool('read_file', {
          path: 'layer4/seq-d.js',
          raw: true,
        });
        expect(readBack).toContain('function part1() {');
        expect(readBack).toContain('const b = ;');
      });

      it('closes the sequence when validate passes', async () => {
        await bridge.callTool('write_file', { path: 'layer4/seq-e.js', content: seed });
        await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-e.js',
          find: '/* MARK */',
          replace: 'function part1() { return 1; }\n/* MARK */',
          partial: true,
        });
        const out = await bridge.callTool('validate', { path: 'layer4/seq-e.js' });
        expect(out).toMatch(/PASS/);
        expect(out).toMatch(/now closed/);
      });

      // The literal shape that broke: an HTML shell whose game engine is
      // landed via insert_at_marker before `</body>`, in parts, with a
      // section marker left open between them. Every intermediate state
      // is unparseable by construction.
      it('lets insert_at_marker build a script across two calls (the incident shape)', async () => {
        const shell = [
          '<!DOCTYPE html>',
          '<html><body>',
          '<canvas id="c"></canvas>',
          '</body>',
          '</html>',
        ].join('\n');
        await bridge.callTool('write_file', { path: 'layer4/game.html', content: shell });

        const part1 = await bridge.callTool('insert_at_marker', {
          path: 'layer4/game.html',
          marker: '</body>',
          where: 'before',
          content: '<script>\nconst ctx = document.getElementById("c").getContext("2d");\n',
          partial: true,
        });
        expect(part1).not.toMatch(/ERROR:/);
        expect(part1).toMatch(/Provisional edit 1 of at most/);

        const part2 = await bridge.callTool('insert_at_marker', {
          path: 'layer4/game.html',
          marker: '</body>',
          where: 'before',
          content: 'function draw() { ctx.fillRect(0, 0, 1, 1); }\ndraw();\n</script>\n',
        });
        expect(part2).not.toMatch(/ERROR:/);
        expect(part2).not.toMatch(/Provisional edit/);

        const readBack = await bridge.callTool('read_file', {
          path: 'layer4/game.html',
          raw: true,
        });
        expect(readBack).toContain('<script>');
        expect(readBack).toContain('</script>');
        expect(readBack).toContain('function draw()');
        const validated = await bridge.callTool('validate', { path: 'layer4/game.html' });
        expect(validated).toMatch(/PASS/);
      });

      it('names the opening line when a provisional sequence closes on a broken comment', async () => {
        const shell = '<!DOCTYPE html>\n<html><body>\n<canvas id="c"></canvas>\n</body>\n</html>';
        await bridge.callTool('write_file', { path: 'layer4/game2.html', content: shell });
        const out = await bridge.callTool('insert_at_marker', {
          path: 'layer4/game2.html',
          marker: '</body>',
          where: 'before',
          content: '<script>\nconst a = 1;\n/* ===PART1-END===\n</script>\n',
        });
        expect(out).toMatch(/ERROR:/);
        // `<script>` lands on 4, `const a = 1;` on 5, the unclosed
        // comment on 6 — and 7 is the `</script>` the old message named.
        expect(out).toMatch(/opens a block comment at line 6/);
        expect(out).toMatch(/do not edit the last line of the script/i);
        expect(out).toMatch(/pass `partial: true` on the intermediate edits/);
      });

      it('reports the sequence as still open when validate fails', async () => {
        await bridge.callTool('write_file', { path: 'layer4/seq-f.js', content: seed });
        await bridge.callTool('replace_in_file', {
          path: 'layer4/seq-f.js',
          find: '/* MARK */',
          replace: 'function part1() {\n/* MARK */',
          partial: true,
        });
        const out = await bridge.callTool('validate', { path: 'layer4/seq-f.js' });
        expect(out).toMatch(/FAIL/);
        expect(out).toMatch(/still an open provisional edit sequence/);
      });
    });

    it('apply_patch applies a unified diff and returns the change envelope', async () => {
      await bridge.callTool('write_file', {
        path: 'layer4/patched.txt',
        content: 'one\ntwo\nthree\n',
      });
      const diff = [
        '--- a/layer4/patched.txt',
        '+++ b/layer4/patched.txt',
        '@@ -1,3 +1,3 @@',
        ' one',
        '-two',
        '+TWO',
        ' three',
        '',
      ].join('\n');
      const out = await bridge.callTool('apply_patch', {
        path: 'layer4/patched.txt',
        diff,
      });
      expect(out).toMatch(/Applied patch to layer4\/patched\.txt/);
      const readBack = await bridge.callTool('read_file', {
        path: 'layer4/patched.txt',
        raw: true,
      });
      expect(readBack).toBe('one\nTWO\nthree');
    });

    it('apply_patch rejects a multi-file diff with guidance', async () => {
      await bridge.callTool('write_file', { path: 'layer4/m1.txt', content: 'a\n' });
      await bridge.callTool('write_file', { path: 'layer4/m2.txt', content: 'b\n' });
      const diff = [
        '--- a/layer4/m1.txt',
        '+++ b/layer4/m1.txt',
        '@@ -1 +1 @@',
        '-a',
        '+A',
        '--- a/layer4/m2.txt',
        '+++ b/layer4/m2.txt',
        '@@ -1 +1 @@',
        '-b',
        '+B',
        '',
      ].join('\n');
      const out = await bridge.callTool('apply_patch', {
        path: 'layer4/m1.txt',
        diff,
      });
      expect(out).toMatch(/ERROR:/);
      expect(out).toMatch(/one-file-per-call/);
    });

    it('apply_patch rejects and restores edits that break JavaScript syntax', async () => {
      await bridge.callTool('write_file', {
        path: 'layer4/patch-broken.js',
        content: 'const score = 1;\n',
      });
      const diff = [
        '--- a/layer4/patch-broken.js',
        '+++ b/layer4/patch-broken.js',
        '@@ -1 +1 @@',
        '-const score = 1;',
        '+const score = ;',
        '',
      ].join('\n');

      const out = await bridge.callTool('apply_patch', {
        path: 'layer4/patch-broken.js',
        diff,
      });

      expect(out).toMatch(/ERROR:/);
      expect(out).toMatch(/failed source validation/);
      const readBack = await bridge.callTool('read_file', {
        path: 'layer4/patch-broken.js',
        raw: true,
      });
      expect(readBack).toBe('const score = 1;');
    });

    it('insert_at_marker drops content after the marker by default', async () => {
      await bridge.callTool('write_file', {
        path: 'layer4/exports.ts',
        content: "// EXPORTS\nexport * from './a.js';\n",
      });
      const out = await bridge.callTool('insert_at_marker', {
        path: 'layer4/exports.ts',
        marker: '// EXPORTS\n',
        content: "export * from './b.js';\n",
      });
      expect(out).toMatch(/Inserted/);
      const readBack = await bridge.callTool('read_file', { path: 'layer4/exports.ts', raw: true });
      expect(readBack).toBe("// EXPORTS\nexport * from './b.js';\nexport * from './a.js';");
    });

    it('insert_at_marker rejects when the marker is ambiguous', async () => {
      await bridge.callTool('write_file', {
        path: 'layer4/ambig.txt',
        content: 'X\nbody\nX\n',
      });
      const out = await bridge.callTool('insert_at_marker', {
        path: 'layer4/ambig.txt',
        marker: 'X',
        content: 'y',
      });
      expect(out).toMatch(/ERROR:/);
      expect(out).toMatch(/longer literal substring/);
    });

    it('insert_at_marker rejects and restores edits that break inline HTML scripts', async () => {
      const cleanHtml = '<html><body><script>\nconst score = 1;\n</script></body></html>';
      await bridge.callTool('write_file', {
        path: 'layer4/insert-broken.html',
        content: cleanHtml,
      });

      const out = await bridge.callTool('insert_at_marker', {
        path: 'layer4/insert-broken.html',
        marker: '<script>\n',
        content: 'const broken = ;\n',
      });

      expect(out).toMatch(/ERROR:/);
      expect(out).toMatch(/failed source validation/);
      const readBack = await bridge.callTool('read_file', {
        path: 'layer4/insert-broken.html',
        raw: true,
      });
      expect(readBack).toBe(cleanHtml);
    });
  });

  it('explains a misnested artifact path while preserving validation rejection and caller args', async () => {
    const args = { jsonContent: { passages: [{ id: 'p1' }, { path: 'misnested-report.json' }] } };
    const before = structuredClone(args);
    const result = await bridge.callToolRich('write_artifact', args);
    expect(result.isError).toBe(true);
    expect(result.text).toContain('`path` belongs at the top level');
    expect(result.text).toContain('`jsonContent.passages[1].path`');
    expect(args).toEqual(before);
    const read = await bridge.callToolRich('read_artifact', { path: 'misnested-report.json' });
    expect(read.isError).toBe(true);
  });

  describe('unresolved-failure ledger gate on advance_task_step', () => {
    const REJECTION =
      'ERROR: `convert_document` rejected by validator. Wrong type: `source` (got string, expected object).';

    afterEach(() => {
      bridge.failureLedger = undefined;
      bridge.grounding = undefined;
      bridge.onToolCall = undefined;
    });

    // squisq/38, 2026-11-09: the advance queued in the same batch as a
    // refused write_artifact spent a gate attempt on a file never written.
    it('holds the advance behind a write the grounding check refused, once', async () => {
      const ledger = new UnresolvedToolFailureLedger();
      bridge.failureLedger = ledger;
      bridge.grounding = {
        checkWrite: (tool) =>
          tool === 'write_artifact'
            ? {
                kind: 'reject',
                error:
                  'Not saved: 6 sentences state facts that no evidence in this conversation shows.',
              }
            : null,
        labelEvidence: () => null,
      };
      const write = await bridge.callToolRich('write_artifact', {
        path: 'tasks/38/audit.md',
        content: '# Audit',
      });
      expect(write.isError).toBe(true);

      const advance = { ref: 'default/1', stepId: 'audit' };
      const held = await bridge.callToolRich('advance_task_step', advance);
      expect(held.isError).toBe(true);
      expect(held.text).toContain('`advance_task_step` was not run');
      expect(held.text).toContain('`write_artifact` of `tasks/38/audit.md`: Not saved');
      // The hold is not filed as a failure of advance_task_step itself.
      expect(ledger.unresolved()).toEqual([]);

      const next = await bridge.callToolRich('advance_task_step', advance);
      expect(next.text).not.toContain('was not run');
    });

    it('refuses the advance without dispatching, then allows it once the tool succeeds', async () => {
      const ledger = new UnresolvedToolFailureLedger();
      bridge.failureLedger = ledger;
      const events: Array<{ name: string; success: boolean }> = [];
      bridge.onToolCall = (info) => {
        events.push({ name: info.name, success: info.success });
      };

      // Two identical rejections on a tool from another bridge — exactly
      // the DocBlocks shape that let task default/3 advance on a stale
      // artifact. The ledger is pool-scoped precisely so this is visible
      // to gezel-mcp's task tools.
      ledger.record('convert_document', REJECTION, true);
      ledger.record('convert_document', REJECTION, true);

      const blocked = await bridge.callToolRich('advance_task_step', {
        ref: 'default/1',
        stepId: 'publish',
      });
      expect(blocked.isError).toBe(true);
      expect(blocked.text).toContain('unresolved tool failure');
      expect(blocked.text).toContain('`convert_document` (2× identical)');
      // Refused before the wire, but still recorded as a failed call so
      // the refusal is auditable rather than invisible.
      expect(events).toEqual([{ name: 'advance_task_step', success: false }]);
      // Our own refusal must not be filed as a failure: it quotes the
      // original rejection, so re-recording it would make
      // `advance_task_step` show up as its own blocker.
      expect(ledger.unresolved().map((u) => u.toolName)).toEqual(['convert_document']);

      // Recovery: the tool finally works, so the gate lifts. The call now
      // reaches the real server — whatever it answers, it is no longer
      // our synthetic refusal.
      ledger.record('convert_document', 'docblocks://artifacts/f7c561a6', false);
      const allowed = await bridge.callToolRich('advance_task_step', {
        ref: 'default/1',
        stepId: 'publish',
      });
      expect(allowed.text).not.toContain('unresolved tool failure');
    });

    it('leaves the advance alone when the failure never repeated', async () => {
      const ledger = new UnresolvedToolFailureLedger();
      bridge.failureLedger = ledger;
      ledger.record('convert_document', REJECTION, true);

      const out = await bridge.callToolRich('advance_task_step', {
        ref: 'default/1',
        stepId: 'publish',
      });
      expect(out.text).not.toContain('unresolved tool failure');
    });
  });
});
