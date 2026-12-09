import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatSession, CreateTaskRequest } from '@bendyline/gezel';
import { CatalogService } from '@bendyline/gezel-catalog';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatEventBus } from '../chat/events.js';
import { ChatManager } from '../chat/manager.js';
import { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import type { ScriptRunner } from '../scripts/runner.js';
import { FileSecretStore } from '../secrets/file-store.js';
import { GateFaultNotifier } from './gate-fault-notice.js';
import { TaskManager } from './manager.js';

/**
 * A gate script from the book that cannot run leaves the step worker with
 * nothing it may do, so the session that launched the task (and wrote the
 * book) is told what broke and how to fix it — once.
 */

let home: string;
let store: Store;
let tasks: TaskManager;
let delivered: Array<{ sessionId: string; text: string }>;

const BOOK_ID = 'weekly-report';
const SCRIPT = 'checkReport';

function scriptRun(result: { status: 'ok' | 'error'; error?: string; output?: unknown }) {
  return {
    id: `run-${Math.random().toString(36).slice(2)}`,
    projectId: 'default',
    scriptName: SCRIPT,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    trigger: { kind: 'manual' as const, userInitiated: true },
    inputs: {},
    calls: [],
    logs: '',
    ...result,
  };
}

function runScriptsWith(result: Parameters<typeof scriptRun>[0]): void {
  tasks.setScriptRunner({ run: async () => scriptRun(result) } as unknown as ScriptRunner);
}

function notifyThrough(notifier: GateFaultNotifier): void {
  tasks.setGateScriptFaultHook(async ({ task, fault }) => {
    await notifier.notify(task, fault);
  });
}

async function writeThread(
  id: string,
  projectId = 'default',
  messages: ChatSession['messages'] = [],
) {
  await store.writeSession({
    version: 1,
    id,
    gezelId: 'ada',
    projectId,
    providerName: 'copilot',
    title: 'Writing a book',
    createdAt: '2026-12-01T00:00:00.000Z',
    lastActivityAt: '2026-12-01T00:00:00.000Z',
    messages,
    providerState: {},
  });
}

/** A task started from a book whose completion gate runs the book's own script. */
async function startBookTask(launch: Pick<CreateTaskRequest, 'createdBy' | 'launchSessionId'>) {
  const created = await tasks.create('default', {
    title: 'Weekly report',
    description: 'Write the weekly report and check it.',
    assignee: { kind: 'user' },
    ...launch,
    steps: [
      {
        name: 'Write the report',
        assignee: { kind: 'user' },
        gate: { at: 'completion', scripts: [{ name: SCRIPT, scope: 'craftbook' }] } as never,
      },
      { name: 'Done', assignee: { kind: 'user' } },
    ],
  });
  const record = (await store.readTask('default', created.num))!;
  await store.writeTask({
    ...record,
    craftbook: { ...record.craftbook, scripts: { [SCRIPT]: 'return;' } },
    sourceCraftbookIds: [{ role: 'main', catalogId: BOOK_ID }],
  });
  return { num: created.num, ref: record.ref, stepId: record.craftbook.steps[0]!.id };
}

async function pauseOnce(num: number, stepId: string) {
  const current = await tasks.get('default', num);
  if (current?.status === 'paused') await tasks.setStatus('default', num, 'active');
  return tasks.completeStepChecked('default', num, stepId, undefined, { cause: 'model' });
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-gate-fault-notice-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.writeConfig({ provider: 'copilot' });
  await store.createProject({ name: 'Default' });
  await store.createProject({ name: 'Elsewhere' });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  tasks = new TaskManager(store);
  delivered = [];
  notifyThrough(
    new GateFaultNotifier({
      store,
      deliver: async (sessionId, text) => {
        delivered.push({ sessionId, text });
        return true;
      },
    }),
  );
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('a gate script from the book that cannot run', () => {
  it('tells the gezel session that launched the task, once, with what broke', async () => {
    await writeThread('s-launch');
    const { num, ref, stepId } = await startBookTask({
      createdBy: { kind: 'gezel', gezelId: 'ada' },
      launchSessionId: 's-launch',
    });
    runScriptsWith({
      status: 'error',
      error: 'SyntaxError: Illegal return statement (/tmp/gezel-task-a1b2c3d4e5/run.ts:3)',
    });

    const held = await pauseOnce(num, stepId);
    expect(held.status).toBe('held');
    expect((await tasks.get('default', num))?.status).toBe('paused');
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.sessionId).toBe('s-launch');
    const text = delivered[0]!.text;
    expect(text).toContain(`Task ${ref}, started from your book "${BOOK_ID}"`);
    expect(text).toContain(`gate script "${SCRIPT}" could not run`);
    expect(text).toContain('Illegal return statement');
    expect(text).toContain(`\`craftbook_write\` (the book "${BOOK_ID}", not the task)`);
    expect(text).toContain('Leave the paused task for the person.');

    // The person reads the same remedy on the paused task.
    const notes = await tasks.listNotes('default', num, stepId);
    const note = notes.find((n) => n.text.includes('Gate unavailable — task paused'));
    expect(note?.text).toContain(`correct the script \`${SCRIPT}\` in the book \`${BOOK_ID}\``);
    expect(note?.text).not.toContain('set the task active and retry');

    // A retried pause reports the same fault, with a fresh temp folder.
    runScriptsWith({
      status: 'error',
      error: 'SyntaxError: Illegal return statement (/tmp/gezel-task-f6e5d4c3b2/run.ts:3)',
    });
    expect((await pauseOnce(num, stepId)).status).toBe('held');
    expect(delivered).toHaveLength(1);
  });

  it('does not repeat a notice the thread already holds, after a restart', async () => {
    await writeThread('s-launch');
    const { num, stepId } = await startBookTask({
      createdBy: { kind: 'gezel', gezelId: 'ada' },
      launchSessionId: 's-launch',
    });
    runScriptsWith({ status: 'error', error: 'gateResult takes (passed, message)' });
    await pauseOnce(num, stepId);
    expect(delivered).toHaveLength(1);
    await writeThread('s-launch', 'default', [
      { role: 'user', origin: 'system', content: delivered[0]!.text, at: new Date().toISOString() },
    ]);

    // A fresh notifier remembers nothing; the thread does.
    notifyThrough(
      new GateFaultNotifier({
        store,
        deliver: async (sessionId, text) => {
          delivered.push({ sessionId, text });
          return true;
        },
      }),
    );
    await pauseOnce(num, stepId);
    expect(delivered).toHaveLength(1);
  });

  it('says nothing for an ordinary rejection of the work', async () => {
    await writeThread('s-launch');
    const { num, stepId } = await startBookTask({
      createdBy: { kind: 'gezel', gezelId: 'ada' },
      launchSessionId: 's-launch',
    });
    runScriptsWith({
      status: 'ok',
      output: { decision: 'reject', message: 'Write the report before finishing this step.' },
    });

    const held = await pauseOnce(num, stepId);
    expect(held.status).toBe('held');
    if (held.status === 'held') expect(held.gate.infrastructureError).toBeUndefined();
    expect(delivered).toHaveLength(0);
  });

  it('starts no turn when the person launched the task themselves', async () => {
    await writeThread('s-person');
    const { num, stepId } = await startBookTask({
      createdBy: { kind: 'user' },
      launchSessionId: 's-person',
    });
    runScriptsWith({ status: 'error', error: 'input "file" must be a string' });

    const held = await pauseOnce(num, stepId);
    expect(held.status).toBe('held');
    if (held.status === 'held') expect(held.gate.infrastructureError).toBe(true);
    expect((await tasks.get('default', num))?.status).toBe('paused');
    expect(delivered).toHaveLength(0);
  });

  it('leaves a launching session in another project alone', async () => {
    await writeThread('s-elsewhere', 'elsewhere');
    const { num, stepId } = await startBookTask({
      createdBy: { kind: 'gezel', gezelId: 'ada' },
      launchSessionId: 's-elsewhere',
    });
    runScriptsWith({ status: 'error', error: 'SyntaxError: Illegal return statement' });
    await pauseOnce(num, stepId);
    expect(delivered).toHaveLength(0);
  });
});

describe('the notice through the chat manager', () => {
  const noopMemory = {
    search: async () => [],
    searchAll: async () => [],
    reindex: async () => 0,
    writeSummary: async () => {},
    getRecent: async () => '',
  } as unknown as MemoryManager;

  it('arrives as a runtime message, never the person’s, and the gezel answers it', async () => {
    const chat = new ChatManager({
      store,
      events: new ChatEventBus(),
      memory: noopMemory,
      getPort: () => 0,
      getToken: () => 'test-token',
      home,
      providers: [['copilot', new MockProvider({ name: 'copilot' })]],
      catalog: new CatalogService(),
      secrets: new FileSecretStore(home),
    });
    try {
      notifyThrough(
        new GateFaultNotifier({
          store,
          deliver: (sessionId, text) => chat.deliverRuntimeNotice({ sessionId, text }),
        }),
      );
      await writeThread('s-launch');
      const { num, stepId } = await startBookTask({
        createdBy: { kind: 'gezel', gezelId: 'ada' },
        launchSessionId: 's-launch',
      });
      runScriptsWith({ status: 'error', error: 'SyntaxError: Illegal return statement' });
      await pauseOnce(num, stepId);
      await chat.drainBackground();

      const thread = (await store.findSessionById('s-launch'))!;
      const notice = thread.messages.find((m) => m.role === 'user');
      expect(notice?.origin).toBe('system');
      expect(notice?.content).toContain('Illegal return statement');
      expect(thread.messages.some((m) => m.role === 'assistant')).toBe(true);
    } finally {
      await chat.drainBackground();
      await chat.shutdown();
    }
  });
});
