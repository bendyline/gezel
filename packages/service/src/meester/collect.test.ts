import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityTracker } from '../fs/activity-tracker.js';
import { Store } from '../fs/store.js';
import { HistoryManager } from '../history/manager.js';
import { TaskManager } from '../tasks/manager.js';
import {
  collectProjectContexts,
  holdsPersonsWork,
  renderProjectContextSections,
} from './collect.js';

let home: string;
let store: Store;
let history: HistoryManager;
let tasks: TaskManager;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-collect-'));
  history = new HistoryManager(home);
  store = new Store({ home, history });
  await store.ensureLayout();
  await store.ensureDefaultProject();
  tasks = new TaskManager(store, history);
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// The status line drafted follow-up chores about paused night fix sweeps
// (2026-10-08, 2026-10-09). The runtime's own night work is not the person's.
describe('what the Meester status line sees', () => {
  it("leaves out the runtime's night fix sweep and keeps the person's tasks", async () => {
    await tasks.create(
      'default',
      {
        title: 'Nightly fixes — 40 open issues',
        assignee: { kind: 'user' },
        steps: [{ id: 'triage', name: 'Triage', prompt: 'Triage the leads.' }],
        entryStepId: 'triage',
        nightShift: { enabled: true, onceADay: true },
      },
      { origin: { kind: 'boekwachter-issue', issueRef: 'BW-1', path: 'src/a.ts' } },
    );
    await tasks.create('default', {
      title: 'Plan the launch',
      assignee: { kind: 'user' },
      steps: [{ id: 'plan', name: 'Plan', prompt: 'Plan it.' }],
      entryStepId: 'plan',
    });

    const contexts = await collectProjectContexts(
      {
        store,
        history,
        activity: { lastActivityAt: async () => null } as unknown as ActivityTracker,
      },
      { now: new Date(), excludeEventKinds: [] },
    );

    const titles = contexts.flatMap((c) => c.openTasks.map((t) => t.title));
    expect(titles).toContain('Plan the launch');
    expect(titles).not.toContain('Nightly fixes — 40 open issues');
  });

  // A new install was told "your night-shift oversight review is ready" and
  // handed a draft about it, from the review's own creation event (2027-01-02).
  it("leaves out the nightly review's events and chats, and the runtime's bookkeeping", async () => {
    const collect = () =>
      collectProjectContexts(
        {
          store,
          history,
          activity: { lastActivityAt: async () => null } as unknown as ActivityTracker,
        },
        { now: new Date(), excludeEventKinds: [] },
      );
    const night = { enabled: true, onceADay: true };
    const review = await tasks.create('default', {
      title: 'Night-shift oversight: project review',
      assignee: { kind: 'user' },
      steps: [{ id: 'oversight', name: 'Oversight', prompt: 'Review.' }],
      entryStepId: 'oversight',
      nightShift: night,
    });
    const meester = await store.createGezel({ name: 'Wren', role: 'Meester' });
    const startedAt = new Date().toISOString();
    const reviewChat = {
      version: 1 as const,
      id: 'overnight-review',
      gezelId: meester.id,
      projectId: 'default',
      providerName: 'copilot' as const,
      providerState: {},
      title: 'Overnight review chat',
      taskRef: review.ref,
      createdAt: startedAt,
      lastActivityAt: startedAt,
      messages: [],
    };
    await store.writeSession(reviewChat);
    expect(await store.listSessions({ projectId: 'default' })).toHaveLength(1);
    await history.log({
      kind: 'tool.called',
      projectId: 'default',
      summary: 'Tool list_projects ran (55ms)',
      details: { name: 'list_projects', sessionId: reviewChat.id },
    });
    await history.log({
      kind: 'night-shift.window-settled',
      projectId: 'default',
      summary: 'Night shift 2027-01-01: 0 task(s), 1 report(s), 0 proposal(s)',
      details: { windowKey: '2027-01-01', ran: true },
    });
    await history.log({
      kind: 'prompt.compiled',
      projectId: 'default',
      summary: 'System prompt of ~3179 tokens + 35 tools',
      details: { sessionId: 'someone-else' },
    });

    const quiet = (await collect()).find((c) => c.project.id === 'default')!;
    expect(quiet.openTasks).toEqual([]);
    expect(quiet.sessionTitles).toEqual([]);
    expect(quiet.events.map((e) => e.kind)).not.toContain('task.created');
    expect(renderProjectContextSections([quiet]).join('\n')).not.toMatch(
      /oversight|overnight|Night shift|System prompt|list_projects/i,
    );
    expect(holdsPersonsWork(quiet)).toBe(false);

    await tasks.create('default', {
      title: 'Plan the launch',
      assignee: { kind: 'user' },
      steps: [{ id: 'plan', name: 'Plan', prompt: 'Plan it.' }],
      entryStepId: 'plan',
    });
    const own = (await collect()).find((c) => c.project.id === 'default')!;
    expect(own.events.map((e) => e.summary).join('\n')).toContain('Plan the launch');
    expect(holdsPersonsWork(own)).toBe(true);
  });

  it('tells the model the time in the person’s zone, not UTC', async () => {
    const [context] = await collectProjectContexts(
      {
        store,
        history,
        activity: {
          lastActivityAt: async () => '2027-01-02T05:48:00.000Z',
        } as unknown as ActivityTracker,
      },
      { now: new Date(), excludeEventKinds: [] },
    );
    const at = '2027-01-02T05:31:12.000Z';
    const section = renderProjectContextSections(
      [
        {
          ...context!,
          events: [{ id: 'e1', at, kind: 'task.created', summary: 'Created task "Roof"' }],
        },
      ],
      'America/Los_Angeles',
    ).join('\n');
    expect(section).toContain('Last activity: Jan 1, 9:48 PM');
    expect(section).toContain('- Jan 1, 9:31 PM: Created task "Roof"');
    expect(section).not.toContain('05:31');
  });

  // "Project Default is waiting for your input!" (2026-10-31).
  it('introduces Default as the person’s everyday requests, never as a project', async () => {
    const named = await store.createProject({ name: 'Squisq', description: 'Docs editor.' });
    const contexts = await collectProjectContexts(
      {
        store,
        history,
        activity: { lastActivityAt: async () => null } as unknown as ActivityTracker,
      },
      { now: new Date(), excludeEventKinds: [] },
    );
    const sections = renderProjectContextSections(contexts);
    const everyday = sections.find((s) => s.includes('(id: default)'))!;
    expect(everyday.split('\n')[0]).toBe('## Everyday requests (id: default)');
    expect(everyday).not.toContain('default project');
    expect(everyday).not.toContain('Project "Default"');
    expect(sections.find((s) => s.includes(`(id: ${named.id})`))).toContain('## Project "Squisq"');
  });
});
