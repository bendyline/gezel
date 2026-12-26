/**
 * ChatManager + fixed-function gezels. These gezels skip the LLM
 * entirely — `runSend` dispatches to `runFixedFunctionSend`, which
 * forwards the user's message text to a pre-declared MCP tool via
 * the per-session bridge pool. The provider is never invoked.
 *
 * The tests below script no provider replies; if `MockProvider`'s
 * `sendAndWait` were reached, the session would hang waiting for a
 * scripted reply that never arrives. So a passing test is itself
 * proof the LLM path was bypassed. We additionally assert
 * `mock.toolCallOutputs` stays empty (the LLM-path bridge wasn't
 * invoked) and that the on-disk side effect of the chosen tool
 * lands as expected.
 */
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Store } from '../fs/store.js';
import type { MemoryManager } from '../memory/manager.js';
import { MockProvider } from '../providers/mock.js';
import { type RunningService, startService } from '../service.js';
import { TaskManager } from '../tasks/manager.js';
import { ChatEventBus } from './events.js';
import { ChatManager } from './manager.js';
import { turnCancelReasonOf } from './turn-cancel-marker.js';

const noopMemory = {
  save: async () => {},
  search: async () => [],
  reindex: async () => 0,
  writeSummary: async () => {},
  getRecent: async () => '',
} as unknown as MemoryManager;

let svc: RunningService;
let home: string;
let store: Store;
let events: ChatEventBus;
let manager: ChatManager;
let mock: MockProvider;

beforeEach(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  home = await mkdtemp(join(tmpdir(), 'gezel-mgr-ff-test-'));
  svc = await startService({ home });
  store = svc.context.store;
  // `provider` pins the injected mock: without it, routing falls through to
  // the platform default (an on-device engine) and the mock is never reached.
  await store.writeConfig({ provider: 'copilot' });
  events = new ChatEventBus();
  mock = new MockProvider({ name: 'copilot' });
  manager = new ChatManager({
    store,
    events,
    memory: noopMemory,
    getPort: () => svc.port,
    getToken: () => svc.context.token,
    getCert: () => svc.cert?.certPem ?? null,
    home,
    providers: [['copilot', mock]],
    catalog: svc.context.catalog,
    secrets: svc.context.secrets,
  });
}, 20_000);

afterEach(async () => {
  await manager?.shutdown();
  await svc?.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  delete process.env.GEZEL_MOCK_PROVIDER;
});

/**
 * Test through `write_document` rather than `generate_image` so the
 * test doesn't depend on having an image engine installed. The
 * shape of the path (user text → promptKey arg → MCP tool → side
 * effect on disk) is identical; `generate_image` is the same code
 * path with a different tool name and arg shape.
 */
function makeWriteDocFf() {
  return {
    name: 'Picasso',
    role: 'Image generator',
    frontmatter: {
      fixedFunction: {
        tool: 'write_document',
        promptKey: 'content',
        defaults: { path: 'ff-out.md' },
      },
    },
  };
}

describe('ChatManager — fixed-function gezels', () => {
  it('skips the LLM and forwards user text to the named MCP tool', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    const reply = await manager.send(session.id, 'hello from the user');

    // No provider sendAndWait should have been invoked — the LLM
    // path's bridge tracker stays empty. (If it had been invoked
    // and we hadn't scripted a reply, the test would have hung.)
    expect(mock.toolCallOutputs).toHaveLength(0);

    // The user text landed in the configured `promptKey` argument
    // (`content`) — verifiable on disk because `write_document`
    // wrote it under the configured `path` default.
    const onDisk = await readFile(join(home, 'documents', 'ff-out.md'), 'utf8');
    expect(onDisk).toBe('hello from the user');

    // The assistant message carries the tool call so the UI can
    // render the "thinking" expando.
    expect(reply.role).toBe('assistant');
    expect(reply.toolCalls?.length).toBe(1);
    expect(reply.toolCalls![0]!.name).toBe('write_document');
    expect(reply.toolCalls![0]!.success).toBe(true);

    // User and assistant messages persisted in order.
    const disk = await store.getSession(gezel.id, session.id);
    expect(disk?.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(disk?.messages[0]!.content).toBe('hello from the user');
  }, 30_000);

  it('releases the session lock so a later send is dispatched instead of parked forever', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    await manager.send(session.id, 'first request');

    // Fixed-function turns return before the LLM-shaped runSend cleanup.
    // The outer send boundary must still release the per-session lock;
    // otherwise this later handoff is enqueued behind a turn that no
    // longer exists and therefore can never trigger a queue drain.
    expect(manager.inflightInfo(session.id)).toBeNull();
    const second = await manager.send(session.id, 'later handoff');

    expect(second.role).toBe('assistant');
    expect(manager.inflightInfo(session.id)).toBeNull();
    expect(manager.listQueued()).toHaveLength(0);
    const disk = await store.getSession(gezel.id, session.id);
    expect(disk?.messages.map((message) => message.content)).toEqual([
      'first request',
      expect.any(String),
      'later handoff',
      expect.any(String),
    ]);
    expect(await readFile(join(home, 'documents', 'ff-out.md'), 'utf8')).toBe('later handoff');
  }, 30_000);

  it('lists its turn as in flight while the tool runs', async () => {
    // The timeline drops any live bubble whose session the in-flight list
    // leaves out; a fixed-function turn has no provider state to list it by.
    const gezel = await store.createGezel(makeWriteDocFf());
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });
    let listed: ReturnType<typeof manager.listInflight>[number] | undefined;
    let gezelActive = false;
    let projectActive = false;
    events.subscribe(session.id, (e) => {
      if (e.type !== 'user_message') return;
      listed = manager.listInflight().find((turn) => turn.sessionId === session.id);
      gezelActive = manager.isGezelActive(gezel.id);
      projectActive = manager.isProjectActive(session.projectId);
    });

    await manager.send(session.id, 'hello from the user');

    expect(listed).toMatchObject({
      gezelId: gezel.id,
      projectId: session.projectId,
      userText: 'hello from the user',
    });
    expect(gezelActive).toBe(true);
    expect(projectActive).toBe(true);
    expect(manager.listInflight()).toHaveLength(0);
  }, 30_000);

  it('user text overrides any colliding default on the prompt key', async () => {
    const gezel = await store.createGezel({
      name: 'Picasso',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'write_document',
          promptKey: 'content',
          // `content` here is shadowed by the user's message text.
          defaults: { path: 'override-test.md', content: 'BACKGROUND' },
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    await manager.send(session.id, 'WINNING TEXT');

    const onDisk = await readFile(join(home, 'documents', 'override-test.md'), 'utf8');
    expect(onDisk).toBe('WINNING TEXT');
  }, 30_000);

  it('keeps the declared generate_image tool callable on the fixed-function surface', async () => {
    const gezel = await store.createGezel({
      name: 'Picasso',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    const reply = await manager.send(session.id, 'a tiny abstract compass');

    expect(reply.warnings).toBeUndefined();
    expect(reply.toolCalls?.map((call) => call.name)).toEqual(['generate_image']);
    expect(reply.toolCalls?.[0]?.success).toBe(true);
    expect(reply.toolCalls?.[0]?.argsFull).toBe('prompt: a tiny abstract compass');
    const generatedDir = join(home, 'projects', 'default', 'artifacts', 'generated');
    const entries = await (await import('node:fs/promises')).readdir(generatedDir);
    expect(entries.some((name) => name.endsWith('.png'))).toBe(true);
    expect(manager.inflightInfo(session.id)).toBeNull();
  }, 30_000);

  it('reads size words out of the message, and "make it 16:9" redraws the same picture', async () => {
    const gezel = await store.createGezel({
      name: 'Eduardo',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
          defaults: { width: 1024, height: 1024, steps: 4 },
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    const first = await manager.send(session.id, 'a lighthouse at dusk as a phone wallpaper');
    const args = first.toolCalls?.[0]?.argsFull ?? '';
    expect(first.toolCalls?.[0]?.success).toBe(true);
    expect(args).toContain('prompt: a lighthouse at dusk');
    expect(args).not.toContain('phone wallpaper');
    expect(args).toContain('aspectRatio: 9:16');
    // The default's square pixels give way to the shape the person named.
    expect(args).not.toContain('width: 1024');
    expect(args).toContain('steps: 4');
    expect(first.content).toContain('(9:16) image');
    expect(first.content).toContain('Prompt: a lighthouse at dusk');

    const prev = (await store.getSession(gezel.id, session.id))?.lastImageGeneration;
    expect(prev).toMatchObject({ prompt: 'a lighthouse at dusk', aspectRatio: '9:16' });
    expect(prev!.height!).toBeGreaterThan(prev!.width!);

    const reshaped = await manager.send(session.id, 'make it 16:9');
    const again = reshaped.toolCalls?.[0]?.argsFull ?? '';
    expect(again).toContain('prompt: a lighthouse at dusk');
    expect(again).toContain('aspectRatio: 16:9');
    expect(again).toContain(`seed: ${prev!.seed}`);
  }, 30_000);

  it('keeps the message as written when the person dismissed what was read from it', async () => {
    const gezel = await store.createGezel({
      name: 'Eduardo',
      role: 'Image generator',
      frontmatter: { fixedFunction: { tool: 'generate_image', promptKey: 'prompt' } },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });
    const reply = await manager.send(session.id, 'a poster that reads 16:9 cinema', {
      imageCues: 'off',
    });
    const args = reply.toolCalls?.[0]?.argsFull ?? '';
    expect(args).toContain('prompt: a poster that reads 16:9 cinema');
    expect(args).not.toContain('aspectRatio');
  }, 30_000);

  it('applies the strip picks over the gezel defaults, and a follow-up keeps the size', async () => {
    const gezel = await store.createGezel({
      name: 'Eduardo',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
          defaults: { width: 1024, height: 1024 },
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });
    const first = await manager.send(session.id, 'a red tram in the rain', {
      imageSettings: { aspectRatio: '16:9', quality: 'draft' },
    });
    const args = first.toolCalls?.[0]?.argsFull ?? '';
    expect(args).toContain('aspectRatio: 16:9');
    expect(args).toContain('quality: draft');
    expect(args).not.toContain('width: 1024');

    const prev = (await store.getSession(gezel.id, session.id))?.lastImageGeneration;
    expect(prev).toMatchObject({ aspectRatio: '16:9', quality: 'draft' });
    mock.script('PROMPT: a red tram in the rain, at night\nAVOID: none');
    const followUp = await manager.send(session.id, 'make it night');
    const followArgs = followUp.toolCalls?.[0]?.argsFull ?? '';
    // The shape it was asked for, not its pixels, which the tool would cap.
    expect(followArgs).toContain('aspectRatio: 16:9');
    expect(followArgs).toContain('quality: draft');
    expect(followArgs).not.toContain('width: 1024');
  }, 30_000);

  it('draws in the strip style, keeps it for a follow-up, and "No style" leaves it out', async () => {
    const gezel = await store.createGezel({
      name: 'Eduardo',
      role: 'Image generator',
      frontmatter: { fixedFunction: { tool: 'generate_image', promptKey: 'prompt' } },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });
    const first = await manager.send(session.id, 'a red tram in the rain', {
      imageSettings: { style: 'pixel-art' },
    });
    expect(first.toolCalls?.[0]?.argsFull ?? '').toContain('style: pixel-art');
    expect((await store.getSession(gezel.id, session.id))?.lastImageGeneration).toMatchObject({
      style: 'pixel-art',
    });

    mock.script('PROMPT: a red tram in the rain, at night\nAVOID: none');
    const followUp = await manager.send(session.id, 'make it night');
    expect(followUp.toolCalls?.[0]?.argsFull ?? '').toContain('style: pixel-art');

    mock.script('PROMPT: a red tram in the rain, at dawn\nAVOID: none');
    const plain = await manager.send(session.id, 'make it dawn', { imageSettings: { style: '' } });
    expect(plain.toolCalls?.[0]?.argsFull ?? '').not.toContain('pixel-art');
  }, 30_000);

  it('threads a removal follow-up as a seed-stable revise with a negative prompt', async () => {
    const gezel = await store.createGezel({
      name: 'Eduardo',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    const first = await manager.send(
      session.id,
      'woodcut style image of a dutch artisan craftsman',
    );
    expect(first.toolCalls?.[0]?.success).toBe(true);

    // The generation is persisted on the session for follow-up threading.
    const afterFirst = await store.getSession(gezel.id, session.id);
    const prev = afterFirst?.lastImageGeneration;
    expect(prev?.prompt).toBe('woodcut style image of a dutch artisan craftsman');
    expect(prev?.artifactPath).toMatch(/^generated\/image-.*\.png$/);
    expect(prev?.seed).toBeTypeOf('number');

    // Script the one-shot composer reply the refinement will request.
    mock.script(
      'PROMPT: woodcut style image of a dutch artisan craftsman, clean lower margin\nAVOID: lettering, text',
    );
    const second = await manager.send(session.id, 'no lettering at the bottom?');

    expect(second.toolCalls?.[0]?.success).toBe(true);
    const args = second.toolCalls?.[0]?.argsFull ?? '';
    expect(args).toContain('woodcut style image of a dutch artisan craftsman, clean lower margin');
    expect(args).toContain('negativePrompt: lettering, text');
    expect(args).toContain(`seed: ${prev!.seed}`);
    // A removal must NOT go through img2img — the unwanted element is
    // baked into the init latents; seed-stable txt2img drops it instead.
    expect(args).not.toContain('inputImages');

    const afterSecond = await store.getSession(gezel.id, session.id);
    expect(afterSecond?.lastImageGeneration?.prompt).toContain('clean lower margin');
  }, 30_000);

  it('threads an additive follow-up as an img2img edit of the previous image', async () => {
    const gezel = await store.createGezel({
      name: 'Eduardo',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    await manager.send(session.id, 'woodcut style image of a dutch artisan craftsman');
    const prev = (await store.getSession(gezel.id, session.id))?.lastImageGeneration;
    expect(prev?.artifactPath).toBeDefined();

    mock.script(
      'PROMPT: woodcut style image of a dutch artisan craftsman wearing a red hat\nAVOID: none',
    );
    const second = await manager.send(session.id, 'add a red hat');

    expect(second.toolCalls?.[0]?.success).toBe(true);
    const args = second.toolCalls?.[0]?.argsFull ?? '';
    expect(args).toContain('wearing a red hat');
    expect(args).toContain('inputImages');
    expect(args).toContain(prev!.artifactPath);
    expect(args).toContain('strength: 0.6');

    // The mock image provider actually received the source image.
    const imageProvider = (await svc.context.imageProvider.current()) as unknown as {
      lastInputImageCount: number;
    };
    expect(imageProvider.lastInputImageCount).toBe(1);
  }, 30_000);

  it('falls back to deterministic composition when the composer one-shot fails', async () => {
    const gezel = await store.createGezel({
      name: 'Eduardo',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    await manager.send(session.id, 'woodcut style image of a dutch artisan craftsman');

    // Composer one-shot errors → heuristic composition: previous prompt
    // kept, removal routed into the negative prompt.
    mock.scriptSendFailure('engine busy');
    const second = await manager.send(session.id, 'no lettering at the bottom?');

    expect(second.toolCalls?.[0]?.success).toBe(true);
    const args = second.toolCalls?.[0]?.argsFull ?? '';
    expect(args).toContain('prompt: woodcut style image of a dutch artisan craftsman');
    expect(args).toContain('negativePrompt: lettering at the bottom');
  }, 30_000);

  it('honors an inline image-file handoff path without polluting the image prompt', async () => {
    const gezel = await store.createGezel({
      name: 'Picasso',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });
    const reply = await manager.send(
      session.id,
      '[Message from Ada]: A friendly hand-drawn bakery logo with a wheat sprig and clear circular silhouette.\n\n' +
        '[Deliverable expected as an IMAGE FILE at `assets/logo.png`. Your first assistant action should be the tool call `generate_image({ prompt, saveAs: "assets/logo.png" })`; reply with the path.]',
    );

    expect(reply.toolCalls?.[0]?.success).toBe(true);
    expect(reply.toolCalls?.[0]?.argsFull).toContain('saveAs: assets/logo.png');
    expect(reply.toolCalls?.[0]?.argsFull).toContain('friendly hand-drawn bakery logo');
    expect(reply.toolCalls?.[0]?.argsFull).not.toContain('Deliverable expected');
    expect(reply.toolCalls?.[0]?.argsFull).not.toContain('generate_image');
    await expect(
      stat(join(await store.projectWorkspaceDir('default'), 'assets', 'logo.png')),
    ).resolves.toBeDefined();
  }, 30_000);

  it('uses a task image brief and writes the exact step deliverable path', async () => {
    const project = await store.createProject({
      name: 'Mountain Sunset',
      about:
        'Create a stylized sunset over layered mountain silhouettes, with warm amber light and a clean editorial illustration style.',
      missionObjectives:
        '- Render the requested mountain sunset as a real raster image.\n- Save the final asset as sunset.png in the workspace.',
      mode: 'solo',
    });
    const gezel = await store.createGezel({
      name: 'Picasso',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'generate_image',
          promptKey: 'prompt',
        },
      },
    });
    const task = await new TaskManager(store).create(project.id, {
      title: 'Render the mountain sunset',
      description:
        'Produce the requested warm, stylized sunset illustration over layered mountains for the project.',
      assignee: { kind: 'gezel', gezelId: gezel.id },
      steps: [
        {
          name: 'Render image',
          suggestedRole: 'image-generator',
          deliverable: { path: 'sunset.png', kind: 'image-set', minBytes: 100 },
        },
      ],
    });
    const session = await manager.createSession({
      gezelId: gezel.id,
      projectId: project.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
    });

    const reply = await manager.send(
      session.id,
      `You've been assigned task ${task.ref}. Follow the step instructions already in your prompt.`,
    );

    expect(reply.toolCalls?.[0]?.success).toBe(true);
    expect(reply.toolCalls?.[0]?.argsFull).toContain('saveAs: sunset.png');
    expect(reply.toolCalls?.[0]?.argsFull).toContain(
      'stylized sunset over layered mountain silhouettes',
    );
    expect(reply.toolCalls?.[0]?.argsFull).not.toContain("You've been assigned task");
    await expect(
      stat(join(await store.projectWorkspaceDir(project.id), 'sunset.png')),
    ).resolves.toBeDefined();
  }, 30_000);

  // Meester-run craftbooks land in Default, whose seeded about/mission say
  // what the bucket is for — nothing a picture should be drawn from.
  it("keeps Default's seeded project docs out of the image brief", async () => {
    expect((await store.getProject('default'))?.about).toContain('catch-all');
    const gezel = await store.createGezel({
      name: 'Picasso',
      role: 'Image generator',
      frontmatter: { fixedFunction: { tool: 'generate_image', promptKey: 'prompt' } },
    });
    const task = await new TaskManager(store).create('default', {
      title: 'Render a bowl of pasta',
      description: 'A steaming bowl of tagliatelle for the title slide.',
      assignee: { kind: 'gezel', gezelId: gezel.id },
      steps: [
        {
          name: 'Render image',
          suggestedRole: 'image-generator',
          deliverable: { path: 'pasta.png', kind: 'image-set', minBytes: 100 },
        },
      ],
    });
    const session = await manager.createSession({
      gezelId: gezel.id,
      projectId: 'default',
      taskRef: task.ref,
      stepId: task.activeStepId,
    });

    const reply = await manager.send(session.id, `You've been assigned task ${task.ref}.`);

    const args = reply.toolCalls?.[0]?.argsFull ?? '';
    expect(args).toContain('steaming bowl of tagliatelle');
    expect(args).not.toContain('catch-all');
    expect(args).not.toContain('promoted into a project');
  }, 30_000);

  describe('an image editor', () => {
    async function makeEditor() {
      const gezel = await store.createGezel({
        name: 'Rembrandt',
        role: 'Image editor',
        frontmatter: {
          fixedFunction: { tool: 'generate_image', promptKey: 'prompt', requiresInputImage: true },
        },
      });
      return { gezel, session: await manager.ensureOrCreateSession({ gezelId: gezel.id }) };
    }

    /** A picture uploaded through the composer, as the sent message refers to it. */
    async function attachPicture(name: string): Promise<string> {
      const engine = await svc.context.imageProvider.current();
      const { png } = await engine.generate({ prompt: name, width: 32, height: 24 });
      const path = `prompts/2026-10-27-0001/message_files/${name}.png`;
      await store.writeProjectArtifactBinary('default', path, png);
      return `![${name}](artifacts/${path})`;
    }

    it('turns away a message with no picture before calling the tool', async () => {
      const { gezel, session } = await makeEditor();
      const reply = await manager.send(session.id, 'make the sky a sunset');
      expect(reply.content).toBe('Nothing to edit yet. Attach a picture, then say what to change.');
      expect(reply.warnings?.length).toBe(1);
      expect(reply.toolCalls).toBeUndefined();
      const disk = await store.getSession(gezel.id, session.id);
      expect(disk?.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    }, 30_000);

    it('edits the attached picture, keeping the words as the instruction', async () => {
      const { session } = await makeEditor();
      const picture = await attachPicture('car');
      const reply = await manager.send(session.id, `${picture}\n\nMake the car blue.`);

      expect(reply.toolCalls?.[0]?.success).toBe(true);
      const args = reply.toolCalls?.[0]?.argsFull ?? '';
      // "Make" stays: an edit is an instruction, not a caption to clean.
      expect(args).toContain('Make the car blue.');
      expect(args).not.toContain('![car]');
      expect(args).toContain('prompts/2026-10-27-0001/message_files/car.png');
      expect(args).toContain('requireEdit');
      expect(reply.content).toMatch(/^Edited \d+×\d+ image with /);
      const engine = (await svc.context.imageProvider.current()) as unknown as {
        lastInputImageCount: number;
      };
      expect(engine.lastInputImageCount).toBe(1);
    }, 30_000);

    it('keeps editing its last picture when a follow-up attaches none', async () => {
      const { gezel, session } = await makeEditor();
      await manager.send(session.id, `${await attachPicture('car')} Make the car blue.`);
      const prev = (await store.getSession(gezel.id, session.id))?.lastImageGeneration;
      expect(prev?.artifactPath).toBeDefined();

      const second = await manager.send(session.id, 'Now add a dog beside it.');
      const args = second.toolCalls?.[0]?.argsFull ?? '';
      expect(args).toContain(prev!.artifactPath);
      expect(args).toContain('Now add a dog beside it.');
    }, 30_000);

    it('asks what to change when only a picture arrives', async () => {
      const { session } = await makeEditor();
      const reply = await manager.send(session.id, await attachPicture('car'));
      expect(reply.content).toBe('Say what to change in the picture.');
      expect(reply.toolCalls).toBeUndefined();
    }, 30_000);
  });

  describe('a video gezel given a picture', () => {
    async function makeVideoGezel(requiresInputImage = false) {
      const gezel = await store.createGezel({
        name: 'Lumière',
        role: 'Video generator',
        frontmatter: {
          fixedFunction: {
            tool: 'generate_video',
            promptKey: 'prompt',
            ...(requiresInputImage ? { requiresInputImage: true } : {}),
          },
        },
      });
      await store.writeConfig({ provider: 'copilot', videoGenerationConfirmation: 'always-allow' });
      return { gezel, session: await manager.ensureOrCreateSession({ gezelId: gezel.id }) };
    }

    async function attachPicture(name: string): Promise<string> {
      const engine = await svc.context.imageProvider.current();
      const { png } = await engine.generate({ prompt: name, width: 32, height: 24 });
      const path = `prompts/2026-11-09-0001/message_files/${name}.png`;
      await store.writeProjectArtifactBinary('default', path, png);
      return `![${name}](artifacts/${path})`;
    }

    it('animates the attached picture and keeps its markdown out of the prompt', async () => {
      const { session } = await makeVideoGezel();
      const reply = await manager.send(
        session.id,
        `${await attachPicture('cat')}\n\nthe cat turns its head and blinks, the camera drifting slowly closer as the afternoon light shifts across the windowsill and dust floats in the beam`,
      );
      expect(reply.toolCalls?.[0]?.success).toBe(true);
      const args = reply.toolCalls?.[0]?.argsFull ?? '';
      expect(args).not.toContain('![cat]');
      expect(args).toContain('prompts/2026-11-09-0001/message_files/cat.png');
      expect(args).toContain('requireImageToVideo');
      expect(reply.content).toMatch(/^Animated your picture into a \d+×\d+ video with /);
      const engine = (await svc.context.videoProvider.current()) as unknown as {
        lastInputImageBytes: number;
      };
      expect(engine.lastInputImageBytes).toBeGreaterThan(0);
    }, 30_000);

    it('moves a picture sent without words gently instead of inventing a scene', async () => {
      const { session } = await makeVideoGezel();
      const reply = await manager.send(session.id, await attachPicture('lake'));
      expect(reply.toolCalls?.[0]?.argsFull ?? '').toContain('the camera slowly pushes in');
    }, 30_000);

    it('turns away a message without a picture when it only animates', async () => {
      const { session } = await makeVideoGezel(true);
      const reply = await manager.send(session.id, 'a waterfall at dawn');
      expect(reply.content).toBe(
        'Nothing to animate yet. Attach a picture, then say how it should move.',
      );
      expect(reply.toolCalls).toBeUndefined();
    }, 30_000);
  });

  it('does not write about.md for fixed-function gezels', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());

    // about.md should NOT exist on disk for a fixed-function gezel.
    await expect(stat(join(home, 'gezels', gezel.id, 'about.md'))).rejects.toThrow();

    // The detail's `about` field is empty, since there's no file.
    const detail = await store.getGezel(gezel.id);
    expect(detail?.about).toBe('');
  });

  it('rejects updateGezelAbout on fixed-function gezels', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());
    await expect(store.updateGezelAbout(gezel.id, '## Some about\n\nhi')).rejects.toThrow(
      /fixed-function/,
    );
  });

  it('stops the tool on Stop and never writes over the message sent after it', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });
    let release!: () => void;
    const slowRender = new Promise<string>((resolve) => {
      release = () => resolve('late picture');
    });
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const stopTool = vi.fn(async () => {});
    const bridges = (manager as unknown as { fixedFunctionBridges: Map<string, unknown> })
      .fixedFunctionBridges;
    bridges.set(session.id, {
      hasTool: () => true,
      stop: stopTool,
      callTool: (_name: string, _args: unknown, opts?: { signal?: AbortSignal }) => {
        started();
        return Promise.race([
          slowRender,
          new Promise((_, reject) =>
            opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
        ]);
      },
    });
    const completed: string[] = [];
    events.subscribe(session.id, (e) => {
      if (e.type === 'complete') completed.push(e.message.content);
    });

    const first = manager.send(session.id, 'a slow picture').then(
      () => 'finished',
      (err) => turnCancelReasonOf(err),
    );
    await running;
    await manager.cancelInflight(session.id, 'user-stop');
    const second = await manager.send(session.id, 'a quick one');
    release();

    expect(await first).toBe('user-stop');
    expect(stopTool).toHaveBeenCalledOnce();
    expect(completed).toEqual([second.content]);
    const disk = await store.getSession(gezel.id, session.id);
    expect(disk?.messages.map((m) => m.synthetic ?? m.content)).toEqual(
      expect.arrayContaining(['a slow picture', 'a quick one', second.content]),
    );
    expect(disk?.messages.some((m) => m.content.includes('late picture'))).toBe(false);
  }, 30_000);

  it('leaves a stopped bubble when nothing was sent after the stopped picture', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    (manager as unknown as { fixedFunctionBridges: Map<string, unknown> }).fixedFunctionBridges.set(
      session.id,
      {
        hasTool: () => true,
        stop: async () => {},
        callTool: (_name: string, _args: unknown, opts?: { signal?: AbortSignal }) => {
          started();
          return new Promise((_, reject) =>
            opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          );
        },
      },
    );

    const turn = manager.send(session.id, 'a slow picture').catch(() => {});
    await running;
    await manager.cancelInflight(session.id, 'user-stop');
    await turn;

    const disk = await store.getSession(gezel.id, session.id);
    expect(disk?.messages.map((m) => m.synthetic ?? m.role)).toEqual(['user', 'turn-aborted']);
    expect(disk?.messages[1]?.warnings).toHaveLength(1);
  }, 30_000);

  it('persists an error assistant bubble when the configured tool is unknown', async () => {
    const gezel = await store.createGezel({
      name: 'Picasso',
      role: 'Image generator',
      frontmatter: {
        fixedFunction: {
          tool: 'this_tool_does_not_exist',
          promptKey: 'prompt',
        },
      },
    });
    const session = await manager.ensureOrCreateSession({ gezelId: gezel.id });

    const reply = await manager.send(session.id, 'will fail');
    expect(reply.role).toBe('assistant');
    expect(reply.content).toMatch(/this_tool_does_not_exist/);
    expect(reply.warnings?.length).toBeGreaterThan(0);

    // The user message still persisted, with a paired assistant
    // bubble explaining the failure (no orphan user bubble).
    const disk = await store.getSession(gezel.id, session.id);
    expect(disk?.messages.length).toBe(2);
    expect(manager.inflightInfo(session.id)).toBeNull();
  }, 30_000);

  it('names the step tool policy when it strips the fixed tool', async () => {
    const project = await store.createProject({ name: 'Sunset', mode: 'solo' });
    const gezel = await store.createGezel({
      name: 'Picasso',
      role: 'Image generator',
      frontmatter: { fixedFunction: { tool: 'generate_image', promptKey: 'prompt' } },
    });
    const task = await new TaskManager(store).create(project.id, {
      title: 'Render the sunset',
      description: 'Render a stylized sunset over mountains and save it as sunset.png.',
      assignee: { kind: 'gezel', gezelId: gezel.id },
      steps: [
        {
          name: 'Build',
          suggestedRole: 'image-generator',
          toolPolicy: { disallowBuiltinToolsets: ['images'] },
        },
      ],
    });
    const session = await manager.createSession({
      gezelId: gezel.id,
      projectId: project.id,
      taskRef: task.ref,
      stepId: task.activeStepId,
    });

    const reply = await manager.send(session.id, 'Render it.');
    expect(reply.content).toContain(`of task ${task.ref} does not allow generate_image`);
    expect(reply.content).not.toMatch(/check the install/);
  }, 30_000);

  it('updateGezelFixedFunctionDefaults persists new defaults to disk', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());

    const updated = await store.updateGezelFixedFunctionDefaults(gezel.id, {
      path: 'ff-out-2.md',
    });
    expect(updated.fixedFunction?.defaults).toEqual({ path: 'ff-out-2.md' });

    // Reload from disk to confirm the gezel.md round-trip is clean
    // (the YAML serializer handles nested defaults objects).
    const reloaded = await store.getGezel(gezel.id);
    expect(reloaded?.fixedFunction?.defaults).toEqual({ path: 'ff-out-2.md' });
    expect(reloaded?.fixedFunction?.tool).toBe('write_document');
    expect(reloaded?.fixedFunction?.promptKey).toBe('content');
  }, 30_000);

  it('clearing fixed-function defaults via null wipes them from disk', async () => {
    const gezel = await store.createGezel(makeWriteDocFf());
    const cleared = await store.updateGezelFixedFunctionDefaults(gezel.id, null);
    expect(cleared.fixedFunction?.defaults).toBeUndefined();

    const reloaded = await store.getGezel(gezel.id);
    expect(reloaded?.fixedFunction?.defaults).toBeUndefined();
    expect(reloaded?.fixedFunction?.tool).toBe('write_document');
  });

  it('updateGezelFixedFunctionDefaults rejects a non-fixed-function gezel', async () => {
    const gezel = await store.createGezel({ name: 'Ada', role: 'Developer' });
    await expect(store.updateGezelFixedFunctionDefaults(gezel.id, { foo: 'bar' })).rejects.toThrow(
      /not a fixed-function/,
    );
  });
});
