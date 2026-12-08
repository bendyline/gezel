import { mkdtemp, rm } from 'node:fs/promises';
/**
 * ChatManager + app tools. Proves the full loop a connected app depends on:
 * it registers a tool, a gezel calls it, the daemon forwards the call to the
 * app, and the app's answer becomes the tool output the model sees — with the
 * same transcript, event and history trail as any other tool.
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppToolRelayEvent, ChatEvent } from '@bendyline/gezel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppToolRelayRegistry, type AppToolRelayStreamSink } from '../app-tools/relay-registry.js';
import type { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { type RunningService, startService } from '../service.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';

const noopMemory = {
  save: async () => {},
  search: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

const TRAVEL_TOOL = {
  name: 'add_travel_points',
  description: 'Award travel points to the traveller.',
  inputSchema: {
    type: 'object',
    properties: { points: { type: 'number' }, reason: { type: 'string' } },
    required: ['points'],
  },
};

let svc: RunningService;
let home: string;
let store: Store;
let events: ChatEventBus;
let manager: ChatManager;
let mock: MockProvider;
let relays: AppToolRelayRegistry;

/** A connected app that answers every call with `respond`. */
function connectApp(
  respond: (relayId: string, call: Extract<AppToolRelayEvent, { type: 'tool_call' }>) => void,
  opts: { appId?: string; gezelIds?: string[]; surfaceId?: string } = {},
): { relayId: string; seen: Array<Record<string, unknown>> } {
  const seen: Array<Record<string, unknown>> = [];
  const { relayId } = relays.open({ appId: opts.appId ?? 'qualla', appName: 'Qualla' });
  const sink: AppToolRelayStreamSink = {
    write(event) {
      if (event.type !== 'tool_call') return;
      seen.push({ tool: event.tool, args: event.arguments, gezelId: event.gezelId });
      queueMicrotask(() => respond(relayId, event));
    },
  };
  relays.attachStream(relayId, sink);
  relays.register(relayId, {
    projectId: 'default',
    ...(opts.gezelIds ? { gezelIds: opts.gezelIds } : {}),
    ...(opts.surfaceId ? { surfaceId: opts.surfaceId } : {}),
    tools: [TRAVEL_TOOL],
  });
  return { relayId, seen };
}

beforeEach(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  home = await mkdtemp(join(tmpdir(), 'gezel-app-tools-test-'));
  svc = await startService({ home });
  store = svc.context.store;
  events = new ChatEventBus();
  mock = new MockProvider({ name: 'openai' });
  relays = new AppToolRelayRegistry();
  manager = new ChatManager({
    store,
    events,
    memory: noopMemory,
    getPort: () => svc.port,
    getToken: () => svc.context.token,
    getCert: () => svc.cert?.certPem ?? null,
    home,
    providers: [['openai', mock]],
    catalog: svc.context.catalog,
    secrets: svc.context.secrets,
    history: svc.context.history,
    appToolRelays: relays,
  });
  await store.createGezel({ name: 'Ada', role: 'Developer' });
  await store.writeConfig({ provider: 'openai', toolFilterMode: 'never' });
}, 20_000);

afterEach(async () => {
  await manager?.drainBackground();
  await manager?.shutdown();
  await svc?.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  delete process.env.GEZEL_MOCK_PROVIDER;
});

describe('ChatManager + app tools', () => {
  it('runs a registered tool in the app and returns its answer to the model', async () => {
    const app = connectApp((relayId, call) =>
      relays.resolveCall(relayId, call.callId, {
        ok: true,
        content: `awarded ${(call.arguments as { points: number }).points} points`,
      }),
    );

    const session = await manager.createSession({ gezelId: 'ada' });
    const toolEvents: ChatEvent[] = [];
    events.subscribeAll((env) => {
      if (env.event.type === 'tool') toolEvents.push(env.event);
    });

    mock.scriptToolCalls([
      { name: 'add_travel_points', arguments: { points: 5, reason: 'booked a trip' } },
    ]);
    mock.script('Awarded the points.');
    await manager.send(session.id, 'Give the traveller 5 points for booking.');

    expect(app.seen).toEqual([
      { tool: 'add_travel_points', args: { points: 5, reason: 'booked a trip' }, gezelId: 'ada' },
    ]);
    expect(mock.toolCallOutputs.find(({ name }) => name === 'add_travel_points')?.output).toContain(
      'awarded 5 points',
    );

    // The transcript, the live event stream and the audit log treat it as an
    // ordinary tool call — an app tool is not a second class of tool.
    const persisted = await store.getSession('ada', session.id);
    const reply = persisted?.messages.find(({ content }) => content === 'Awarded the points.');
    expect(reply?.toolCalls?.[0]).toMatchObject({ name: 'add_travel_points', success: true });
    expect(toolEvents.map((e) => (e.type === 'tool' ? e.name : ''))).toContain('add_travel_points');
    const logged = await svc.context.history.listEvents({
      projectId: 'default',
      kinds: ['tool.called'],
    });
    expect(logged.some((entry) => JSON.stringify(entry).includes('add_travel_points'))).toBe(true);
  }, 30_000);

  it('holds a document session to the evidence it read before text reaches the document', async () => {
    const inserted: string[] = [];
    const { relayId } = relays.open({ appId: 'office', appName: 'Word' });
    relays.attachStream(relayId, {
      write(event) {
        if (event.type !== 'tool_call') return;
        if (event.tool === 'doc_insert_text')
          inserted.push((event.arguments as { text: string }).text);
        queueMicrotask(() =>
          relays.resolveCall(relayId, event.callId, {
            ok: true,
            content:
              event.tool === 'doc_read'
                ? 'Augustine Washington died in 1743, when George was 11.'
                : '{"inserted":true}',
          }),
        );
      },
    });
    relays.register(relayId, {
      projectId: 'default',
      tools: [
        {
          name: 'doc_read',
          description: 'Read the open document.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'doc_insert_text',
          description: 'Insert text into the open document.',
          inputSchema: {
            type: 'object',
            properties: { text: { type: 'string' } },
            required: ['text'],
          },
        },
      ],
    });

    // Ada is a Developer: the document tools alone put the session in factual mode.
    const session = await manager.createSession({ gezelId: 'ada' });
    mock.scriptToolCalls([
      { name: 'doc_read', arguments: {} },
      {
        name: 'doc_insert_text',
        // A year its cited evidence does not show is refused; an uncited one
        // would only be noted, unless the gezel is set to "Always cite"
        // (docs/factual-writing.md).
        arguments: {
          text: 'His father died in 1743 [1]. His brother Ezekiel was born in 1745 [1].',
        },
      },
      {
        name: 'doc_insert_text',
        arguments: { text: 'His father, Augustine Washington, died in 1743 [1].' },
      },
    ]);
    mock.script('Added a sentence about his father, who died in 1743 [1].');
    await manager.send(session.id, 'Add a sentence about his father.');

    const created = mock.calls.find((c) => c.kind === 'create');
    expect(created?.opts?.systemMessage).toContain('## Facts and sources');
    expect(created?.opts?.grounding).toBeDefined();
    expect(mock.toolCallOutputs.find(({ name }) => name === 'doc_read')?.output).toContain(
      '[1] Evidence from `doc_read`',
    );
    const refused = mock.toolCallOutputs.filter(({ name }) => name === 'doc_insert_text')[0];
    expect(refused?.output).toContain('Not inserted');
    expect(refused?.output).toContain('1745');
    expect(inserted).toEqual(['His father, Augustine Washington, died in 1743.']);

    const persisted = await store.getSession('ada', session.id);
    const reply = persisted?.messages.find(({ content }) => content.startsWith('Added a sentence'));
    expect(reply?.grounding?.evidence).toEqual([
      expect.objectContaining({ n: 1, kind: 'tool', tool: 'doc_read', title: 'the open document' }),
    ]);
    expect(reply?.grounding?.counts.supported).toBe(1);
    expect(reply?.grounding?.problems).toEqual([]);
  }, 30_000);

  it('tells the model the call failed when the app reports an error', async () => {
    connectApp((relayId, call) =>
      relays.resolveCall(relayId, call.callId, {
        ok: false,
        error: 'this traveller has no account',
      }),
    );

    const session = await manager.createSession({ gezelId: 'ada' });
    mock.scriptToolCalls([{ name: 'add_travel_points', arguments: { points: 1 } }]);
    mock.script('I could not award the points.');
    await manager.send(session.id, 'Award a point.');

    expect(mock.toolCallOutputs.find(({ name }) => name === 'add_travel_points')?.output).toContain(
      'this traveller has no account',
    );
    const persisted = await store.getSession('ada', session.id);
    const reply = persisted?.messages.find(
      ({ content }) => content === 'I could not award the points.',
    );
    expect(reply?.toolCalls?.[0]).toMatchObject({ name: 'add_travel_points', success: false });
  }, 30_000);

  it('picks up a tool registered after the session was already live', async () => {
    const session = await manager.createSession({ gezelId: 'ada' });
    mock.script('Nothing to do yet.');
    await manager.send(session.id, 'Hello.');
    // Let the turn's background work (titling, extraction) finish first: those
    // one-shots share this provider and would eat the scripted call below.
    await manager.drainBackground();

    connectApp((relayId, call) =>
      relays.resolveCall(relayId, call.callId, { ok: true, content: 'awarded later' }),
    );

    mock.scriptToolCalls([{ name: 'add_travel_points', arguments: { points: 2 } }]);
    mock.script('Awarded.');
    await manager.send(session.id, 'Now award 2 points.');

    expect(mock.toolCallOutputs.find(({ name }) => name === 'add_travel_points')?.output).toContain(
      'awarded later',
    );
  }, 40_000);

  it("withholds an app's tools from gezels it did not name", async () => {
    await store.createGezel({ name: 'Bram', role: 'Developer' });
    connectApp(
      (relayId, call) => relays.resolveCall(relayId, call.callId, { ok: true, content: 'awarded' }),
      { gezelIds: ['ada'] },
    );

    const session = await manager.createSession({ gezelId: 'bram' });
    mock.scriptToolCalls([{ name: 'add_travel_points', arguments: { points: 1 } }]);
    mock.script('That tool is not available to me.');

    // Bram was never offered the tool, so the call cannot resolve to Ada's
    // app. What matters is that it never reaches the app, not how it fails.
    await expect(manager.send(session.id, 'Award a point.')).rejects.toThrow(
      /no bridge has tool "add_travel_points"/,
    );
    expect(mock.toolCallOutputs.find(({ name }) => name === 'add_travel_points')).toBeUndefined();
  }, 30_000);

  it("offers a chat surface's tools only in the threads that surface drives", async () => {
    // The Office pane's case: its document tools must reach the thread the
    // pane is writing in, and not the same gezel's other chats — the
    // Meester's front-door chat in the desktop app above all.
    const app = connectApp(
      (relayId, call) => relays.resolveCall(relayId, call.callId, { ok: true, content: 'awarded' }),
      { gezelIds: ['ada'], surfaceId: 'pane-surface-1' },
    );
    const paneThread = await manager.createSession({ gezelId: 'ada' });
    const frontDoor = await manager.createSession({ gezelId: 'ada' });

    relays.noteUserMessage(paneThread.id, 'pane-surface-1');
    mock.scriptToolCalls([{ name: 'add_travel_points', arguments: { points: 1 } }]);
    mock.script('Awarded.');
    await manager.send(paneThread.id, 'Award a point.');
    expect(app.seen).toHaveLength(1);
    await manager.drainBackground();

    relays.noteUserMessage(frontDoor.id, undefined);
    mock.scriptToolCalls([{ name: 'add_travel_points', arguments: { points: 1 } }]);
    mock.script('That tool is not available to me.');
    await expect(manager.send(frontDoor.id, 'Award a point.')).rejects.toThrow(
      /no bridge has tool "add_travel_points"/,
    );
    expect(app.seen).toHaveLength(1);
  }, 40_000);

  it('briefs a thread the pane drives about its document, and nothing else', async () => {
    // The Word pane incident (2026-10-13): beside an empty document, a
    // Boekwachter in Default heard "Can you add some content on why Gezel is
    // awesome?", saw 120 tools and a project block about workspace files,
    // and asked which file to write. A thread about a document must be told
    // so, keep the document's tools and a small core, and hear the selection.
    const reads: string[] = [];
    const { relayId } = relays.open({ appId: 'office', appName: 'Word' });
    relays.attachStream(relayId, {
      write(event) {
        if (event.type !== 'tool_call') return;
        reads.push(event.tool);
        queueMicrotask(() =>
          relays.resolveCall(relayId, event.callId, {
            ok: true,
            content: '{"isEmpty":true,"text":"","documentIsEmpty":true}',
          }),
        );
      },
    });
    relays.register(relayId, {
      projectId: 'default',
      gezelIds: ['ada'],
      surfaceId: 'pane-surface-1',
      subject: {
        kind: 'document',
        app: 'Word',
        title: 'Untitled document',
        editable: true,
        stateTool: 'office_read_selection',
      },
      tools: [
        {
          name: 'office_read_selection',
          description: 'Read the selection in the open document.',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'doc_insert_text',
          description: 'Insert text into the open document.',
          inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        },
      ],
    });
    const thread = await manager.createSession({
      gezelId: 'ada',
      subject: {
        key: 'surface:pane-surface-1',
        kind: 'document',
        app: 'Word',
        title: 'Untitled document',
      },
    });
    relays.noteUserMessage(thread.id, 'pane-surface-1');
    mock.script('Here is a paragraph.');
    await manager.send(thread.id, 'Can you add some content on why Gezel is awesome?');

    const created = mock.calls.find((c) => c.kind === 'create');
    const system = created?.opts?.systemMessage ?? '';
    expect(system).toContain('## The document open beside this chat');
    expect(system).toContain('`office_read_selection`, `doc_insert_text`');
    expect(system).not.toContain('### Where work belongs');
    const allowed = [...(created?.opts?.toolAllowlist ?? [])];
    expect(allowed).toContain('search');
    expect(allowed).not.toContain('write_file');
    expect(allowed).not.toContain('write_artifact');

    expect(reads).toEqual(['office_read_selection']);
    const sent = mock.calls.find((c) => c.kind === 'send');
    expect(sent?.prompt).toBe(
      '[Word, "Untitled document": the document is empty.]\n\nCan you add some content on why Gezel is awesome?',
    );
    const persisted = await store.getSession('ada', thread.id);
    expect(persisted?.subject?.key).toBe('surface:pane-surface-1');
  }, 30_000);

  it('withholds app tools from a provider that runs its own tool loop', async () => {
    // Copilot and the CLI providers never reach an in-process server, so
    // advertising the tool in their prompt would promise a call they cannot
    // make. Registration is identical; only the provider differs.
    const copilotMock = new MockProvider({ name: 'copilot' });
    const copilotManager = new ChatManager({
      store,
      events,
      memory: noopMemory,
      getPort: () => svc.port,
      getToken: () => svc.context.token,
      getCert: () => svc.cert?.certPem ?? null,
      home,
      providers: [['copilot', copilotMock]],
      catalog: svc.context.catalog,
      secrets: svc.context.secrets,
      history: svc.context.history,
      appToolRelays: relays,
    });
    try {
      await store.writeConfig({ provider: 'copilot', toolFilterMode: 'never' });
      connectApp((relayId, call) =>
        relays.resolveCall(relayId, call.callId, { ok: true, content: 'awarded' }),
      );
      const session = await copilotManager.createSession({ gezelId: 'ada' });
      copilotMock.scriptToolCalls([{ name: 'add_travel_points', arguments: { points: 1 } }]);
      copilotMock.script('No such tool.');

      await expect(copilotManager.send(session.id, 'Award a point.')).rejects.toThrow(
        /no bridge has tool "add_travel_points"/,
      );
    } finally {
      await copilotManager.drainBackground();
      await copilotManager.shutdown();
      await store.writeConfig({ provider: 'openai', toolFilterMode: 'never' });
    }
  }, 30_000);
});
