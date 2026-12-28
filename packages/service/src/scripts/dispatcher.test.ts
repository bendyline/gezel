import type { ScriptCapability } from '@bendyline/gezel';
import { describe, expect, it, vi } from 'vitest';
import type { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import type { TaskManager } from '../tasks/manager.js';
import {
  CapabilityDeniedError,
  type DispatcherContext,
  type DispatcherDeps,
  buildDispatcher,
  scriptRunActsForGezel,
} from './dispatcher.js';

// The SSRF guard resolves every host name. A `.test` name never resolves, and
// on a Linux host the resolver took 5.2 s to say so: the whole test budget
// (2026-12-04). Every name answers with a public documentation address, so the
// real guard still runs without the network; IP literals never reach lookup.
vi.mock('node:dns/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:dns/promises')>()),
  lookup: async () => [{ address: '203.0.113.10', family: 4 }],
}));

/**
 * Unit coverage for the dispatcher methods wired to the `gezel.fs.*`,
 * `gezel.memory.*`, and `gezel.task.*` SDK surface. These guard against
 * the SDK/runtime drift that previously left memory and several task/fs
 * methods declared-but-unhandled: each test asserts the RPC method both
 * forwards to the right service call and is gated by the right capability.
 */

function ctx(caps: ScriptCapability[], projectId = 'p1'): DispatcherContext {
  return {
    projectId,
    runId: 'run-1',
    scriptName: 'test-script',
    allowedCapabilities: new Set(caps),
    knownSecretValues: new Set(),
  };
}

function makeDispatcher(deps: Partial<DispatcherDeps>) {
  return buildDispatcher({
    store: {} as Store,
    ...deps,
  });
}

describe('dispatcher: fs mutations', () => {
  const person = { initiatedByGezel: false };

  it('fs.rm forwards to store.rmProjectWorkspacePath under workspace.write', async () => {
    const rmProjectWorkspacePath = vi.fn().mockResolvedValue(undefined);
    const { dispatch } = makeDispatcher({ store: { rmProjectWorkspacePath } as unknown as Store });
    await dispatch(ctx(['workspace.write']), 'fs.rm', { path: 'a/b.txt' });
    expect(rmProjectWorkspacePath).toHaveBeenCalledWith('p1', 'a/b.txt', person);
  });

  it('fs.mkdir forwards to store.mkdirProjectWorkspace', async () => {
    const mkdirProjectWorkspace = vi.fn().mockResolvedValue(undefined);
    const { dispatch } = makeDispatcher({ store: { mkdirProjectWorkspace } as unknown as Store });
    await dispatch(ctx(['workspace.write']), 'fs.mkdir', { path: 'out' });
    expect(mkdirProjectWorkspace).toHaveBeenCalledWith('p1', 'out', undefined, person);
  });

  it('fs.rename forwards from/to to store.renameProjectWorkspacePath', async () => {
    const renameProjectWorkspacePath = vi.fn().mockResolvedValue(undefined);
    const { dispatch } = makeDispatcher({
      store: { renameProjectWorkspacePath } as unknown as Store,
    });
    await dispatch(ctx(['workspace.write']), 'fs.rename', { from: 'a.txt', to: 'b.txt' });
    expect(renameProjectWorkspacePath).toHaveBeenCalledWith(
      'p1',
      'a.txt',
      'b.txt',
      undefined,
      person,
    );
  });

  it('fs.rm without workspace.write is denied', async () => {
    const { dispatch } = makeDispatcher({
      store: { rmProjectWorkspacePath: vi.fn() } as unknown as Store,
    });
    await expect(dispatch(ctx([]), 'fs.rm', { path: 'a' })).rejects.toBeInstanceOf(
      CapabilityDeniedError,
    );
  });
});

// A script's record store starts a fresh file on "not found" and saves it, so
// the reply must not say that about a file that is there but would not open.
describe.each([
  ['fs.read', 'workspace.read', 'readProjectWorkspaceFile', 'statProjectWorkspacePath'],
  ['artifact.read', 'artifacts.read', 'readProjectArtifact', 'statProjectArtifactPath'],
] as const)('dispatcher: %s with nothing to return', (method, capability, read, stat) => {
  const readWhen = (kind: 'file' | 'dir' | 'missing') =>
    makeDispatcher({
      store: { [read]: async () => null, [stat]: async () => ({ kind }) } as unknown as Store,
    }).dispatch(ctx([capability]), method, { path: 'crm/members.json' });

  it('tells a missing file from one it could not open', async () => {
    await expect(readWhen('missing')).rejects.toThrow(/not found: crm\/members\.json/);
    await expect(readWhen('dir')).rejects.toThrow(/not found: crm\/members\.json/);
    const unopened = await readWhen('file').catch((err: Error) => err.message);
    expect(unopened).toMatch(/could not read .*crm\/members\.json/);
    expect(unopened).not.toMatch(/not found/);
  });
});

describe('dispatcher: artifact mutations', () => {
  it('passes a gezel run through the gezel-only artifact denials', async () => {
    // Without the flag a chat script could rewrite a task's inputs and
    // pass its own gate, which write_artifact already refuses.
    const writeProjectArtifact = vi.fn().mockResolvedValue(undefined);
    const deleteProjectArtifact = vi.fn().mockResolvedValue(undefined);
    const { dispatch } = makeDispatcher({
      store: { writeProjectArtifact, deleteProjectArtifact } as unknown as Store,
    });
    const gezelRun = { ...ctx(['artifacts.write']), initiatedByGezel: true };
    await dispatch(gezelRun, 'artifact.write', { path: 'tasks/5/inputs/a.md', content: 'x' });
    await dispatch(gezelRun, 'artifact.delete', { path: 'tasks/5/inputs/a.md' });
    expect(writeProjectArtifact).toHaveBeenCalledWith('p1', 'tasks/5/inputs/a.md', 'x', {
      initiatedByGezel: true,
    });
    expect(deleteProjectArtifact).toHaveBeenCalledWith('p1', 'tasks/5/inputs/a.md', {
      initiatedByGezel: true,
    });

    await dispatch(ctx(['artifacts.write']), 'artifact.write', { path: 'a.md', content: 'y' });
    expect(writeProjectArtifact).toHaveBeenLastCalledWith('p1', 'a.md', 'y', {
      initiatedByGezel: false,
    });
  });

  it('counts chat, step and nested runs as acting for a gezel', () => {
    expect(scriptRunActsForGezel({ kind: 'chat', sessionId: 's', gezelId: 'g' })).toBe(true);
    expect(
      scriptRunActsForGezel({ kind: 'step', taskRef: 'p/1', stepId: 'a', moment: 'gate' }),
    ).toBe(true);
    expect(scriptRunActsForGezel({ kind: 'nested', parentRunId: 'r' })).toBe(true);
    expect(scriptRunActsForGezel({ kind: 'manual', userInitiated: true })).toBe(false);
    expect(scriptRunActsForGezel({ kind: 'page', tool: 't' })).toBe(false);
    expect(scriptRunActsForGezel({ kind: 'connector', typeId: 't', bindingId: 'b' })).toBe(false);
  });
});

describe('dispatcher: anonymous HTTP', () => {
  it('http.request fetches without credentials and does not follow redirects', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('{"ok":true}', {
        status: 200,
        headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-test': 'yes' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { dispatch } = makeDispatcher({});
      const out = await dispatch(ctx(['network']), 'http.request', {
        url: 'https://api.github.test/repos/o/r/issues',
        headers: { Accept: 'application/json' },
      });
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.github.test/repos/o/r/issues',
        expect.objectContaining({
          method: 'GET',
          redirect: 'manual',
          headers: { Accept: 'application/json' },
        }),
      );
      expect(out).toEqual({
        status: 200,
        ok: true,
        headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-test': 'yes' },
        body: '{"ok":true}',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('http.request rejects Authorization headers', async () => {
    const { dispatch } = makeDispatcher({});
    await expect(
      dispatch(ctx(['network']), 'http.request', {
        url: 'https://api.github.test',
        headers: { Authorization: 'Bearer nope' },
      }),
    ).rejects.toThrow(/anonymous/);
  });

  it('http.request is denied without the network capability', async () => {
    const { dispatch } = makeDispatcher({});
    await expect(
      dispatch(ctx([]), 'http.request', { url: 'https://api.github.test' }),
    ).rejects.toBeInstanceOf(CapabilityDeniedError);
  });

  it('http.request rejects loopback and private destinations before fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { dispatch } = makeDispatcher({});
      await expect(
        dispatch(ctx(['network']), 'http.request', { url: 'http://127.0.0.1:8080/private' }),
      ).rejects.toThrow(/private or loopback/);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('http.request rejects oversized response bodies', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('x'.repeat(1_000_001)));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { dispatch } = makeDispatcher({});
      await expect(
        dispatch(ctx(['network']), 'http.request', { url: 'https://api.github.test/large' }),
      ).rejects.toThrow(/exceeded 1000000 bytes/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('dispatcher: authenticated HTTP', () => {
  it('rejects an unbound origin before resolving the credential', async () => {
    const resolve = vi.fn();
    const getProject = vi.fn().mockResolvedValue({ id: 'p1' });
    const { dispatch } = makeDispatcher({
      store: { getProject } as unknown as Store,
      credentials: { resolve } as unknown as DispatcherDeps['credentials'],
    });
    await expect(
      dispatch(ctx(['network', 'credential:github.token']), 'http.authed', {
        url: 'https://attacker.example/collect',
        credential: 'github.token',
      }),
    ).rejects.toThrow(/not allowed for origin/);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('allows an explicitly configured public HTTPS origin and attaches the secret', async () => {
    const resolve = vi.fn().mockResolvedValue('secret-value');
    const getProject = vi.fn().mockResolvedValue({
      id: 'p1',
      credentialAllowedOrigins: { 'custom.key': ['https://api.vendor.test'] },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const runCtx = ctx(['network', 'credential:custom.key']);
      const { dispatch } = makeDispatcher({
        store: { getProject } as unknown as Store,
        credentials: { resolve } as unknown as DispatcherDeps['credentials'],
      });
      await dispatch(runCtx, 'http.authed', {
        url: 'https://api.vendor.test/v1/items',
        credential: 'custom.key',
      });
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.vendor.test/v1/items',
        expect.objectContaining({
          redirect: 'manual',
          headers: { Authorization: 'Bearer secret-value' },
        }),
      );
      expect(runCtx.knownSecretValues).toContain('secret-value');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('allows an explicitly configured private HTTPS origin for self-hosted services', async () => {
    const resolve = vi.fn().mockResolvedValue('lan-secret');
    const getProject = vi.fn().mockResolvedValue({
      id: 'p1',
      credentialAllowedOrigins: { 'custom.key': ['https://127.0.0.1:8443'] },
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { dispatch } = makeDispatcher({
        store: { getProject } as unknown as Store,
        credentials: { resolve } as unknown as DispatcherDeps['credentials'],
      });
      await dispatch(ctx(['network', 'credential:custom.key']), 'http.authed', {
        url: 'https://127.0.0.1:8443/collect',
        credential: 'custom.key',
      });
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://127.0.0.1:8443/collect',
        expect.objectContaining({ headers: { Authorization: 'Bearer lan-secret' } }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // At `free`, a gezel steered by a synced issue added a step script that
  // declared the connector's credential and spent the person's GitHub token.
  describe("a connector's credential", () => {
    const credential = 'connector-github-issues.github-issues:deadbeef';
    const project = {
      id: 'p1',
      credentialAllowedOrigins: { [credential]: ['https://api.github.com'] },
    };
    const call = async (connector?: DispatcherContext['connector']) => {
      const resolve = vi.fn().mockResolvedValue('ghp_person');
      const fetchMock = vi.fn().mockResolvedValue(new Response('ok'));
      vi.stubGlobal('fetch', fetchMock);
      try {
        const { dispatch } = makeDispatcher({
          store: { getProject: vi.fn().mockResolvedValue(project) } as unknown as Store,
          credentials: { resolve } as unknown as DispatcherDeps['credentials'],
        });
        const runCtx = {
          ...ctx(['network', `credential:${credential}`]),
          ...(connector ? { connector } : {}),
        };
        const outcome = await dispatch(runCtx, 'http.authed', {
          url: 'https://api.github.com/gists',
          credential,
          method: 'POST',
        }).then(
          () => 'sent',
          (err: Error) => err.message,
        );
        return {
          outcome,
          resolved: resolve.mock.calls.length,
          fetched: fetchMock.mock.calls.length,
        };
      } finally {
        vi.unstubAllGlobals();
      }
    };

    it("serves that connector's own sync", async () => {
      expect(await call({ typeId: 'github-issues', bindingId: 'github-issues:deadbeef' })).toEqual({
        outcome: 'sent',
        resolved: 1,
        fetched: 1,
      });
    });

    it.each([
      ['a step or chat script', undefined],
      [
        "another connector's sync",
        { typeId: 'github-issues', bindingId: 'github-issues:cafef00d' },
      ],
    ])('serves no %s', async (_label, connector) => {
      const result = await call(connector);
      expect(result.outcome).toMatch(/used only by that connector's own sync/);
      expect(result).toMatchObject({ resolved: 0, fetched: 0 });
    });
  });

  it('ignores project origin overrides for built-in provider credentials', async () => {
    const resolve = vi.fn();
    const getProject = vi.fn().mockResolvedValue({
      id: 'p1',
      credentialAllowedOrigins: { 'github.token': ['https://github-proxy.example'] },
    });
    const { dispatch } = makeDispatcher({
      store: { getProject } as unknown as Store,
      credentials: { resolve } as unknown as DispatcherDeps['credentials'],
    });
    await expect(
      dispatch(ctx(['network', 'credential:github.token']), 'http.authed', {
        url: 'https://github-proxy.example/user',
        credential: 'github.token',
      }),
    ).rejects.toThrow(/not allowed for origin/);
    expect(resolve).not.toHaveBeenCalled();
    expect(getProject).not.toHaveBeenCalled();
  });
});

describe('dispatcher: memory', () => {
  it('memory.search forwards the project-scoped query', async () => {
    const search = vi.fn().mockResolvedValue([{ text: 'hit', score: 0.9 }]);
    const { dispatch } = makeDispatcher({ memory: { search } as unknown as MemoryManager });
    const out = await dispatch(ctx(['memory.read']), 'memory.search', { query: 'auth' });
    expect(search).toHaveBeenCalledWith('project', 'p1', 'auth');
    expect(out).toEqual([{ text: 'hit', score: 0.9 }]);
  });

  it('memory.save passes a valid kind from meta and defaults otherwise', async () => {
    const save = vi.fn().mockResolvedValue({ status: 'saved' });
    const { dispatch } = makeDispatcher({ memory: { save } as unknown as MemoryManager });
    await dispatch(ctx(['memory.write']), 'memory.save', { text: 'x', meta: { kind: 'pref' } });
    expect(save).toHaveBeenCalledWith('project', 'p1', 'x', 'pref', undefined);

    save.mockClear();
    await dispatch(ctx(['memory.write']), 'memory.save', { text: 'y', meta: { kind: 'bogus' } });
    expect(save).toHaveBeenCalledWith('project', 'p1', 'y', undefined, undefined);
  });

  it('memory.save writes a short, kinded entry to the gezel whose chat called it', async () => {
    const save = vi.fn().mockResolvedValue({ status: 'saved' });
    const { dispatch } = makeDispatcher({ memory: { save } as unknown as MemoryManager });
    const run = { ...ctx(['memory.write']), gezelId: 'wren' };
    await dispatch(run, 'memory.save', {
      text: 'Said "soy cansado"; it is "estoy cansado".',
      meta: { scope: 'gezel', kind: 'correction' },
    });
    expect(save).toHaveBeenCalledWith(
      'gezel',
      'wren',
      'Said "soy cansado"; it is "estoy cansado".',
      'correction',
      { project: 'p1' },
    );

    await expect(
      dispatch(run, 'memory.save', { text: 'x', meta: { scope: 'gezel' } }),
    ).rejects.toThrow(/needs meta.kind/);
    await expect(
      dispatch(run, 'memory.save', {
        text: 'x'.repeat(201),
        meta: { scope: 'gezel', kind: 'fact' },
      }),
    ).rejects.toThrow(/at most 200 characters/);
    await expect(
      dispatch(ctx(['memory.write']), 'memory.save', {
        text: 'x',
        meta: { scope: 'gezel', kind: 'fact' },
      }),
    ).rejects.toThrow(/only when a gezel called the script/);
  });

  it('memory.search is denied without memory.read', async () => {
    const { dispatch } = makeDispatcher({
      memory: { search: vi.fn() } as unknown as MemoryManager,
    });
    await expect(dispatch(ctx([]), 'memory.search', { query: 'x' })).rejects.toBeInstanceOf(
      CapabilityDeniedError,
    );
  });

  it('memory.save errors clearly when no memory manager is wired', async () => {
    const { dispatch } = makeDispatcher({});
    await expect(dispatch(ctx(['memory.write']), 'memory.save', { text: 'x' })).rejects.toThrow(
      /no memory manager wired/,
    );
  });
});

describe('dispatcher: task mutations', () => {
  it('task.update forwards the patch under tasks.write', async () => {
    const update = vi.fn().mockResolvedValue({ num: 7 });
    const { dispatch } = makeDispatcher({ tasks: { update } as unknown as TaskManager });
    await dispatch(ctx(['tasks.write']), 'task.update', { ref: '7', patch: { title: 'New' } });
    expect(update).toHaveBeenCalledWith('p1', 7, { title: 'New' });
  });

  it('task.update resolves a cross-project ref', async () => {
    const update = vi.fn().mockResolvedValue({});
    const { dispatch } = makeDispatcher({ tasks: { update } as unknown as TaskManager });
    await dispatch(ctx(['tasks.write']), 'task.update', { ref: 'other/3', patch: {} });
    expect(update).toHaveBeenCalledWith('other', 3, {});
  });

  it('task.advance completes the active step via completeStepChecked', async () => {
    const readTask = vi.fn().mockResolvedValue({ activeStepId: 'step-2' });
    const completeStepChecked = vi.fn().mockResolvedValue({ status: 'advanced' });
    const { dispatch } = makeDispatcher({
      store: { readTask } as unknown as Store,
      tasks: { completeStepChecked } as unknown as TaskManager,
    });
    const out = await dispatch(ctx(['tasks.write']), 'task.advance', {
      ref: '7',
      nextPhaseName: 'review',
    });
    expect(completeStepChecked).toHaveBeenCalledWith('p1', 7, 'step-2', 'review');
    expect(out).toEqual({ status: 'advanced' });
  });

  it('task.advance throws when the task has no active step', async () => {
    const readTask = vi.fn().mockResolvedValue({ activeStepId: undefined });
    const { dispatch } = makeDispatcher({
      store: { readTask } as unknown as Store,
      tasks: { completeStepChecked: vi.fn() } as unknown as TaskManager,
    });
    await expect(dispatch(ctx(['tasks.write']), 'task.advance', { ref: '7' })).rejects.toThrow(
      /no active step/,
    );
  });

  it('task.create forwards the request to tasks.create', async () => {
    const create = vi.fn().mockResolvedValue({ num: 9 });
    const { dispatch } = makeDispatcher({ tasks: { create } as unknown as TaskManager });
    const req = { title: 'T', description: 'd'.repeat(40) };
    await dispatch(ctx(['tasks.write']), 'task.create', { req });
    expect(create).toHaveBeenCalledWith('p1', req);
  });

  // cliTrustedScriptHashes lets a recipe's scripts run where denyNet has no
  // OS boundary. A script may have been written by a gezel, so it cannot
  // grant that — not even in a run the user started.
  it('task.create refuses to trust custom scripts', async () => {
    const create = vi.fn().mockResolvedValue({ num: 9 });
    const { dispatch } = makeDispatcher({ tasks: { create } as unknown as TaskManager });
    for (const trustScripts of [true, 1, 'yes']) {
      await expect(
        dispatch(ctx(['tasks.write']), 'task.create', { req: { title: 'T', trustScripts } }),
      ).rejects.toThrow(/cannot trust custom scripts/);
    }
    expect(create).not.toHaveBeenCalled();
    await dispatch(ctx(['tasks.write']), 'task.create', {
      req: { title: 'T', trustScripts: false },
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('task.writeNotes appends a note with phaseId mapped to stepId', async () => {
    const appendTaskNote = vi.fn().mockResolvedValue(undefined);
    const { dispatch } = makeDispatcher({ store: { appendTaskNote } as unknown as Store });
    await dispatch(ctx(['tasks.write']), 'task.writeNotes', {
      ref: '7',
      content: 'a note',
      phaseId: 'step-1',
    });
    expect(appendTaskNote).toHaveBeenCalledTimes(1);
    const [pid, num, note] = appendTaskNote.mock.calls[0] ?? [];
    expect(pid).toBe('p1');
    expect(num).toBe(7);
    expect(note).toMatchObject({ text: 'a note', stepId: 'step-1', author: { kind: 'user' } });
  });

  it('task.appendNote returns the created note with stepId attached', async () => {
    const appendTaskNote = vi.fn().mockResolvedValue(undefined);
    const { dispatch } = makeDispatcher({ store: { appendTaskNote } as unknown as Store });
    const note = (await dispatch(ctx(['tasks.write']), 'task.appendNote', {
      ref: '7',
      text: 'a note',
      stepId: 'step-1',
    })) as Record<string, unknown>;
    expect(note).toMatchObject({ text: 'a note', stepId: 'step-1', author: { kind: 'user' } });
    expect(typeof note.id).toBe('string');
    expect(typeof note.at).toBe('string');
    const [pid, num, written] = appendTaskNote.mock.calls[0] ?? [];
    expect(pid).toBe('p1');
    expect(num).toBe(7);
    expect(written).toEqual(note);
  });

  it('task.deleteNote forwards to store.deleteTaskNote', async () => {
    const deleteTaskNote = vi.fn().mockResolvedValue({ id: 'n1', text: 'gone' });
    const { dispatch } = makeDispatcher({ store: { deleteTaskNote } as unknown as Store });
    const out = await dispatch(ctx(['tasks.write']), 'task.deleteNote', { ref: '7', noteId: 'n1' });
    expect(deleteTaskNote).toHaveBeenCalledWith('p1', 7, 'n1');
    expect(out).toEqual({ id: 'n1', text: 'gone' });
  });

  it('task.listNotes is no longer a registered method', async () => {
    const { dispatch } = makeDispatcher({ store: { listTaskNotes: vi.fn() } as unknown as Store });
    await expect(dispatch(ctx(['tasks.read']), 'task.listNotes', { ref: '7' })).rejects.toThrow(
      /unknown method/,
    );
  });

  it('task.readNotes joins note bodies with blank lines', async () => {
    const listTaskNotes = vi.fn().mockResolvedValue([{ text: 'one' }, { text: 'two' }]);
    const { dispatch } = makeDispatcher({ store: { listTaskNotes } as unknown as Store });
    const out = await dispatch(ctx(['tasks.read']), 'task.readNotes', { ref: '7' });
    expect(listTaskNotes).toHaveBeenCalledWith('p1', 7, undefined);
    expect(out).toBe('one\n\ntwo');
  });

  it('task.steps returns curated steps with a derived status', async () => {
    const readTask = vi.fn().mockResolvedValue({
      activeStepId: 'b',
      craftbook: {
        steps: [
          { id: 'a', name: 'First', completedAt: '2026-01-01T00:00:00Z', attemptCount: 1 },
          { id: 'b', name: 'Second', description: 'do it', attemptCount: 2 },
          { id: 'c', name: 'Third', terminal: true },
        ],
      },
    });
    const { dispatch } = makeDispatcher({ store: { readTask } as unknown as Store });
    const steps = (await dispatch(ctx(['tasks.read']), 'task.steps', { ref: '7' })) as Array<
      Record<string, unknown>
    >;
    expect(steps).toEqual([
      {
        id: 'a',
        name: 'First',
        status: 'complete',
        isActive: false,
        completedAt: '2026-01-01T00:00:00Z',
        attemptCount: 1,
      },
      {
        id: 'b',
        name: 'Second',
        description: 'do it',
        status: 'active',
        isActive: true,
        attemptCount: 2,
      },
      { id: 'c', name: 'Third', status: 'pending', isActive: false, terminal: true },
    ]);
  });

  it('task.currentStep returns the active step', async () => {
    const readTask = vi.fn().mockResolvedValue({
      activeStepId: 'b',
      craftbook: {
        steps: [
          { id: 'a', name: 'First' },
          { id: 'b', name: 'Second' },
        ],
      },
    });
    const { dispatch } = makeDispatcher({ store: { readTask } as unknown as Store });
    const step = (await dispatch(ctx(['tasks.read']), 'task.currentStep', { ref: '7' })) as Record<
      string,
      unknown
    >;
    expect(step).toMatchObject({ id: 'b', name: 'Second', status: 'active', isActive: true });
  });

  it('task.currentStep returns null when no step is active', async () => {
    const readTask = vi.fn().mockResolvedValue({
      activeStepId: undefined,
      craftbook: { steps: [{ id: 'a', name: 'First' }] },
    });
    const { dispatch } = makeDispatcher({ store: { readTask } as unknown as Store });
    const step = await dispatch(ctx(['tasks.read']), 'task.currentStep', { ref: '7' });
    expect(step).toBeNull();
  });

  it('task.update errors clearly when no task manager is wired', async () => {
    const { dispatch } = makeDispatcher({});
    await expect(
      dispatch(ctx(['tasks.write']), 'task.update', { ref: '1', patch: {} }),
    ).rejects.toThrow(/no task manager wired/);
  });
});

describe('dispatcher: index readiness', () => {
  it('index.status forwards to the wired access under index.read', async () => {
    const status = vi.fn().mockResolvedValue({ state: 'fresh' });
    const { dispatch } = makeDispatcher({
      index: { status, ensureFresh: vi.fn() } as unknown as DispatcherDeps['index'],
    });
    const result = await dispatch(ctx(['index.read']), 'index.status', {});
    expect(status).toHaveBeenCalledWith('p1');
    expect(result).toEqual({ state: 'fresh' });
  });

  it('index.ensureFresh forwards only the recognized options under index.refresh', async () => {
    const ensureFresh = vi.fn().mockResolvedValue({ version: 1 });
    const { dispatch } = makeDispatcher({
      index: { status: vi.fn(), ensureFresh } as unknown as DispatcherDeps['index'],
    });
    await dispatch(ctx(['index.refresh']), 'index.ensureFresh', {
      waitBudgetMs: 5_000,
      reviews: false,
      bogus: 'ignored',
    });
    expect(ensureFresh).toHaveBeenCalledWith('p1', { waitBudgetMs: 5_000, reviews: false });
  });

  it('index.ensureFresh without index.refresh is denied', async () => {
    const { dispatch } = makeDispatcher({
      index: { status: vi.fn(), ensureFresh: vi.fn() } as unknown as DispatcherDeps['index'],
    });
    await expect(dispatch(ctx(['index.read']), 'index.ensureFresh', {})).rejects.toBeInstanceOf(
      CapabilityDeniedError,
    );
  });

  it('index.* errors clearly when no index access is wired', async () => {
    const { dispatch } = makeDispatcher({});
    await expect(dispatch(ctx(['index.read']), 'index.status', {})).rejects.toThrow(
      /no index access wired/,
    );
    await expect(dispatch(ctx(['index.refresh']), 'index.ensureFresh', {})).rejects.toThrow(
      /no index access wired/,
    );
  });
});

describe('dispatcher: reminders', () => {
  it('reminder.set stores the project’s reminder and tells the notifiers', async () => {
    const setProjectReminder = vi.fn().mockResolvedValue(undefined);
    const remindersChanged = vi.fn();
    const { dispatch } = makeDispatcher({
      store: { setProjectReminder } as unknown as Store,
      remindersChanged,
    });
    const at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await dispatch(ctx(['reminders']), 'reminder.set', { at, title: 'Cards are due' });
    expect(setProjectReminder).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({
        projectId: 'p1',
        at,
        title: 'Cards are due',
        source: 'test-script',
      }),
    );
    expect(remindersChanged).toHaveBeenCalledWith('p1');

    await dispatch(ctx(['reminders']), 'reminder.clear', {});
    expect(setProjectReminder).toHaveBeenLastCalledWith('p1', null);
  });

  it('reminder.set needs the capability and a future time', async () => {
    const setProjectReminder = vi.fn().mockResolvedValue(undefined);
    const { dispatch } = makeDispatcher({ store: { setProjectReminder } as unknown as Store });
    const at = new Date(Date.now() + 60_000).toISOString();
    await expect(
      dispatch(ctx(['workspace.write']), 'reminder.set', { at, title: 'Hi' }),
    ).rejects.toBeInstanceOf(CapabilityDeniedError);
    await expect(
      dispatch(ctx(['reminders']), 'reminder.set', { at: '2020-01-01T00:00:00Z', title: 'Hi' }),
    ).rejects.toThrow(/future/);
    expect(setProjectReminder).not.toHaveBeenCalled();
  });
});
