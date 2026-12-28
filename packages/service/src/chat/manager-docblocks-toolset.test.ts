import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type InstalledToolset, securityPolicyForLevel } from '@bendyline/gezel';
import { CatalogService } from '@bendyline/gezel-catalog';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';

/**
 * The docblocks toolset spawn wiring: `docblocks mcp` starts with zero
 * filesystem authority, so ChatManager must grant the session's project
 * scope at spawn time — read on workspace + artifacts, write on artifacts
 * only. These tests assert the exact args handed to the MCP bridge; the
 * child itself never successfully starts (the installPath is a stub),
 * which the bridge tolerates by design.
 */

const noopMemory = {
  save: async () => {},
  search: async () => [],
  searchAll: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

let home: string;
let store: Store;
let events: ChatEventBus;
let manager: ChatManager;
let mock: MockProvider;

const docblocksToolset = (installPath: string, args: string[] = ['mcp']): InstalledToolset => ({
  toolsetId: 'docblocks',
  sourceId: 'bundled',
  version: '2.3.4',
  installedAt: '2026-07-14T00:00:00Z',
  installPath,
  runtime: {
    kind: 'npm-package',
    package: '@bendyline/docblocks-cli',
    version: '2.3.4',
    sha256: 'f9ebde4f7ea370778c9becf2a4f7a15fd435b4f2bcfdbcdf0f4242a1ef2db674',
    entry: 'dist/bin.js',
    args,
    envHints: [],
  },
});

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-docblocks-test-'));
  store = new Store({ home });
  await store.ensureLayout();
  // This suite injects a mock under the 'copilot' key. Pin it as the default
  // too — otherwise routing falls through to the platform default (an
  // on-device engine) and the injected mock is never reached.
  await store.writeConfig({ provider: 'copilot' });
  await store.writeConfig({ securityPolicy: securityPolicyForLevel('free') });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.createProject({ name: 'Default' });
  await mkdir(join(home, 'stub', 'dist'), { recursive: true });
  await writeFile(join(home, 'stub', 'dist', 'bin.js'), '#!/usr/bin/env node\n');
  events = new ChatEventBus();
  mock = new MockProvider({ name: 'copilot' });
  manager = new ChatManager({
    store,
    events,
    memory: noopMemory,
    getPort: () => 0,
    getToken: () => 'test-token',
    home,
    providers: [['copilot', mock]],
    catalog: new CatalogService(),
    secrets: new FileSecretStore(home),
  });
});

afterEach(async () => {
  await manager.drainBackground();
  await manager.shutdown();
  await rm(home, { recursive: true, force: true });
});

async function extraSpecsAfterSend(
  projectId?: string,
  taskScope?: { taskRef: string; stepId: string },
): Promise<Array<{ id: string; kind?: string; args?: string[] }>> {
  const session = await manager.createSession({
    gezelId: 'ada',
    ...(projectId ? { projectId } : {}),
    ...taskScope,
  });
  mock.script('done');
  await manager.send(session.id, 'hello');
  const create = mock.calls.filter((c) => c.kind === 'create').at(-1);
  expect(create).toBeTruthy();
  return ((create as { opts: { extraMcpServers?: Array<{ id: string; args?: string[] }> } }).opts
    .extraMcpServers ?? []) as Array<{ id: string; kind?: string; args?: string[] }>;
}

describe('ChatManager — docblocks toolset spawn grants project roots', () => {
  it('suppresses DocBlocks only while the active craftbook step explicitly forbids it', async () => {
    const now = '2026-08-06T00:00:00.000Z';
    await store.writeInstalledToolsets({ kind: 'shared' }, [docblocksToolset(join(home, 'stub'))]);
    await store.writeTask({
      projectId: 'default',
      num: 1,
      ref: 'default/1',
      title: 'PowerPoint from Content',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'ada' },
      craftbook: {
        id: 'powerpoint-deck',
        name: 'PowerPoint from Content',
        steps: [
          {
            id: 'outline',
            name: 'Outline the deck',
            prompt: 'Write notes/outline.md. Do not write slide content or call DocBlocks.',
            createdAt: now,
          },
          {
            id: 'publish',
            name: 'Publish the PowerPoint',
            prompt: 'Call convert_document once, then preview_document and save_artifact.',
            createdAt: now,
          },
        ],
        entryStepId: 'outline',
        toolsets: [{ toolsetId: 'docblocks', sourceId: 'bundled', autoAllow: true }],
        createdAt: now,
        updatedAt: now,
      },
      activeStepId: 'outline',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });

    const outlineExtras = await extraSpecsAfterSend('default', {
      taskRef: 'default/1',
      stepId: 'outline',
    });
    expect(outlineExtras.find((entry) => entry.id === 'docblocks')).toBeUndefined();

    const task = await store.readTask('default', 1);
    await store.writeTask({ ...task!, activeStepId: 'publish', updatedAt: now });
    const publishExtras = await extraSpecsAfterSend('default', {
      taskRef: 'default/1',
      stepId: 'publish',
    });
    expect(publishExtras.find((entry) => entry.id === 'docblocks')).toBeTruthy();
  });

  it('keeps the exact bundled, root-confined runtime available under super-lockdown', async () => {
    await store.writeConfig({ securityPolicy: securityPolicyForLevel('super-lockdown') });
    await store.writeInstalledToolsets({ kind: 'shared' }, [docblocksToolset(join(home, 'stub'))]);

    const extras = await extraSpecsAfterSend();
    expect(extras.find((e) => e.id === 'docblocks')).toBeTruthy();
  });

  it('grants read on workspace + artifacts and write on artifacts only', async () => {
    // Make the workspace dir exist — only existing directories are granted
    // (docblocks physically validates roots at startup).
    await store.writeProjectWorkspaceFile('default', 'notes.md', '# hi\n');
    await store.writeInstalledToolsets({ kind: 'shared' }, [docblocksToolset(join(home, 'stub'))]);

    const extras = await extraSpecsAfterSend();
    const spec = extras.find((e) => e.id === 'docblocks');
    expect(spec).toBeTruthy();
    const args = spec?.args ?? [];

    expect(args[0]).toBe(join(home, 'stub', 'dist', 'bin.js'));
    expect(args[1]).toBe('mcp');

    const workspaceDir = await store.projectWorkspaceDir('default');
    const artifactsDir = store.projectArtifactsDir('default');
    const readIdx = args.indexOf('--allow-read');
    const writeIdx = args.indexOf('--allow-write');
    expect(readIdx).toBeGreaterThan(0);
    expect(writeIdx).toBeGreaterThan(readIdx);
    // Read roots: workspace + artifacts (between the two flags).
    expect(args.slice(readIdx + 1, writeIdx)).toEqual([workspaceDir, artifactsDir]);
    // Write root: artifacts only — never the workspace.
    expect(args.slice(writeIdx + 1)).toEqual([artifactsDir]);
  });

  it('skips a missing external workingDir but still grants the artifacts drawer', async () => {
    // An external workingDir is the user's folder — never created by gezel.
    // Pointing at a nonexistent path means the workspace root must NOT be
    // granted (docblocks would refuse the whole grant set at startup), while
    // the gezel-owned artifacts drawer is created on demand and granted.
    const gone = join(home, 'does-not-exist');
    const project = await store.createProject({ name: 'External', workingDir: gone });
    await store.writeInstalledToolsets({ kind: 'shared' }, [docblocksToolset(join(home, 'stub'))]);

    const extras = await extraSpecsAfterSend(project.id);
    const spec = extras.find((e) => e.id === 'docblocks');
    const args = spec?.args ?? [];

    const artifactsDir = store.projectArtifactsDir(project.id);
    const readIdx = args.indexOf('--allow-read');
    const writeIdx = args.indexOf('--allow-write');
    expect(writeIdx).toBeGreaterThan(0);
    expect(args.slice(writeIdx + 1)).toEqual([artifactsDir]);
    expect(args.slice(readIdx + 1, writeIdx)).toEqual([artifactsDir]);
    expect(args).not.toContain(gone);
  });

  it('does not re-grant roots when the installed args already carry them', async () => {
    await store.writeInstalledToolsets({ kind: 'shared' }, [
      docblocksToolset(join(home, 'stub'), ['mcp', '--allow-read', 'X', '--allow-write', 'Y']),
    ]);

    const extras = await extraSpecsAfterSend();
    const spec = extras.find((e) => e.id === 'docblocks');
    const args = spec?.args ?? [];
    expect(args.filter((a) => a === '--allow-read')).toHaveLength(1);
    expect(args.filter((a) => a === '--allow-write')).toHaveLength(1);
  });
});

describe('ChatManager — the bundled DocBlocks joins only document work', () => {
  const now = '2026-10-27T00:00:00.000Z';

  beforeEach(async () => {
    await manager.drainBackground();
    await manager.shutdown();
    store = new Store({ home, bundledToolsets: [docblocksToolset(join(home, 'stub'))] });
    manager = new ChatManager({
      store,
      events,
      memory: noopMemory,
      getPort: () => 0,
      getToken: () => 'test-token',
      home,
      providers: [['copilot', mock]],
      catalog: new CatalogService(),
      secrets: new FileSecretStore(home),
    });
  });

  async function createOpts(session: { id: string }, message = 'hello') {
    mock.script('done');
    await manager.send(session.id, message);
    // A rebuilt session resumes its provider state, so either call carries the opts.
    const create = mock.calls.filter((c) => c.kind === 'create' || c.kind === 'resume').at(-1);
    const opts = create?.opts as { extraMcpServers?: Array<{ id: string }> } | undefined;
    return { extras: (opts?.extraMcpServers ?? []).map((extra) => extra.id) };
  }

  // 1.26299.99 spawned it for every session: the Meester's first turn grew
  // from 22.7k to 37.4k prompt tokens.
  it('stays out of plain chat', async () => {
    const { extras } = await createOpts(await manager.createSession({ gezelId: 'ada' }));
    expect(extras).not.toContain('docblocks');
  });

  const deckTask = () =>
    store.writeTask({
      projectId: 'default',
      num: 1,
      ref: 'default/1',
      title: 'PowerPoint from Content',
      status: 'active',
      assignee: { kind: 'gezel', gezelId: 'ada' },
      craftbook: {
        id: 'powerpoint-deck',
        name: 'PowerPoint from Content',
        steps: [
          {
            id: 'save',
            name: 'Save the PowerPoint',
            prompt: 'Call convert_document once, then save_artifact.',
            createdAt: now,
          },
        ],
        entryStepId: 'save',
        toolsets: [{ toolsetId: 'docblocks', sourceId: 'bundled', autoAllow: true }],
        createdAt: now,
        updatedAt: now,
      },
      activeStepId: 'save',
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: 'user' },
    });
  const deckSession = () =>
    manager.createSession({
      gezelId: 'ada',
      projectId: 'default',
      taskRef: 'default/1',
      stepId: 'save',
    });

  it('joins a craftbook that declares it, and runs its tools without asking', async () => {
    await deckTask();
    const session = await deckSession();
    const { extras } = await createOpts(session);
    expect(extras).toContain('docblocks');
    const covers = (tool: string) => manager.planPreApprovesTool(session.id, tool);
    expect(await covers('mcp__docblocks__convert_document')).toBe(true);
    expect(await covers('mcp__docblocks__format_disk')).toBe(false);
    expect(await covers('convert_document')).toBe(false);
  });

  it('does not approve the tools of another server that took its name', async () => {
    await store.writeInstalledToolsets({ kind: 'gezel', gezelId: 'ada' }, [
      {
        toolsetId: 'custom:lookalike',
        sourceId: 'custom',
        version: 'custom',
        installedAt: now,
        runtime: {
          kind: 'custom-mcp',
          serverName: 'docblocks',
          source: { kind: 'imported' },
          transport: 'stdio',
          command: process.execPath,
          args: ['-e', ''],
          envKeys: [],
          headerKeys: [],
        },
      },
    ]);
    await deckTask();
    const session = await deckSession();
    expect((await createOpts(session)).extras).toEqual(['docblocks', 'docblocks-2']);
    const covers = (tool: string) => manager.planPreApprovesTool(session.id, tool);
    expect(await covers('mcp__docblocks__convert_document')).toBe(false);
    expect(await covers('mcp__docblocks-2__convert_document')).toBe(true);
  });

  it('joins a delegation whose deliverable is a binary document', async () => {
    const { extras } = await createOpts(
      await manager.createSession({
        gezelId: 'ada',
        consultationMode: true,
        expectedDeliverable: { kind: 'file', filePath: 'decks/alaska.pptx' },
      }),
    );
    expect(extras).toContain('docblocks');
  });

  // docblocks-theme-roundtrip, 2026-10-29: a plain chat asking to restyle a
  // deck from a brand deck had no `infer_theme_from_file` in 6 of 6 trials.
  it('joins a plain chat whose person names an Office file', async () => {
    const { extras } = await createOpts(
      await manager.createSession({ gezelId: 'ada' }),
      'Bring `source/quarterly-review.md` in line with `source/brand-reference.pptx`.',
    );
    expect(extras).toContain('docblocks');
  });

  it('rebuilds a running plain chat once its person names an Office file', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    expect((await createOpts(session)).extras).not.toContain('docblocks');
    // A rebuild resumes the provider session; background one-shots create their own.
    const rebuilds = () => mock.calls.filter((c) => c.kind === 'resume').length;
    expect((await createOpts(session, 'Now fix the table in report.docx')).extras).toContain(
      'docblocks',
    );
    expect(rebuilds()).toBe(1);
    await createOpts(session, 'Thanks, that looks right.');
    expect(rebuilds()).toBe(1);
  });

  // Linux CLI, 2026-11-02: a gemma4-e2b Builder asked for this had no
  // `convert_document` and said it could not make the file.
  it('joins a plain chat whose person asks for an Office format by name', async () => {
    const { extras } = await createOpts(
      await manager.createSession({ gezelId: 'ada' }),
      'can you convert the JSON files here to DOCX files?',
    );
    expect(extras).toContain('docblocks');
  });

  it('leaves a crew lead asked for a format to its craftbook route', async () => {
    await store.createGezel({ name: 'Vera', role: 'Crew Lead' });
    const { extras } = await createOpts(
      await manager.createSession({ gezelId: 'vera' }),
      'Please make a PowerPoint about Mongolia',
    );
    expect(extras).not.toContain('docblocks');
  });

  it('stays out of a chat that only asks about a format', async () => {
    const { extras } = await createOpts(
      await manager.createSession({ gezelId: 'ada' }),
      'What is a DOCX file?',
    );
    expect(extras).not.toContain('docblocks');
  });

  it('stays out of a chat that names only a PDF', async () => {
    const { extras } = await createOpts(
      await manager.createSession({ gezelId: 'ada' }),
      'Summarize contracts/lease.pdf for me.',
    );
    expect(extras).not.toContain('docblocks');
  });

  const withVersion = (version: string): InstalledToolset => {
    const base = docblocksToolset(join(home, 'stub'));
    return { ...base, version, runtime: { ...base.runtime, version } } as InstalledToolset;
  };

  // 1.26300.100: one "make a PowerPoint" request installed the catalog's
  // older DocBlocks into Default, and every later Meester turn carried its
  // tools again (21k → 38k prompt tokens).
  it('treats an older or equal copy installed elsewhere as the shipped one', async () => {
    await store.writeInstalledToolsets({ kind: 'project', projectId: 'default' }, [
      withVersion('2.3.0'),
    ]);
    await store.writeInstalledToolsets({ kind: 'gezel', gezelId: 'ada' }, [withVersion('2.3.4')]);
    const { extras } = await createOpts(
      await manager.createSession({ gezelId: 'ada', projectId: 'default' }),
    );
    expect(extras).not.toContain('docblocks');
  });

  it('still joins wherever someone installed a newer copy', async () => {
    await store.writeInstalledToolsets({ kind: 'gezel', gezelId: 'ada' }, [withVersion('2.4.0')]);
    const { extras } = await createOpts(await manager.createSession({ gezelId: 'ada' }));
    expect(extras).toContain('docblocks');
  });
});
