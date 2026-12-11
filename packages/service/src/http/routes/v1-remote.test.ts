/**
 * End-to-end test of Device B's remote-model-execution surface, against a REAL
 * service over loopback HTTPS with the mock provider. Exercises the pairing
 * handshake (/v1/identity + device-kind register/approve), the security
 * boundary (a remote-inference token is forbidden on /api/*), discovery, and a
 * streamed /v1/remote/infer completion.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTrustingFetch } from '@bendyline/gezel-client/node';
import {
  CapacityDeniedError,
  EngineBusyError,
} from '@bendyline/gezel-inference/internal/providers/native/capacity-broker';
import {
  type MockInstance,
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { MockProvider } from '../../providers/mock.js';
import { type RunningService, startService } from '../../service.js';

let svc: RunningService;
let baseUrl: string;
let rootToken: string;
let home: string;
let httpFetch: typeof fetch;

const priorMock = process.env.GEZEL_MOCK_PROVIDER;
const priorSecrets = process.env.GEZEL_SECRETS_BACKEND;

beforeAll(async () => {
  process.env.GEZEL_MOCK_PROVIDER = '1';
  process.env.GEZEL_SECRETS_BACKEND = 'file'; // avoid OS keyring on a fresh temp home
  home = await mkdtemp(join(tmpdir(), 'gezel-remote-e2e-'));
  svc = await startService({ home });
  baseUrl = `${svc.cert ? 'https' : 'http'}://127.0.0.1:${svc.port}`;
  rootToken = svc.context.token;
  httpFetch = svc.cert ? createTrustingFetch({ cert: svc.cert.certPem }) : fetch;
}, 60_000);

afterAll(async () => {
  await svc.stop();
  await rm(home, { recursive: true, force: true }).catch(() => {});
  if (priorMock === undefined) delete process.env.GEZEL_MOCK_PROVIDER;
  else process.env.GEZEL_MOCK_PROVIDER = priorMock;
  if (priorSecrets === undefined) delete process.env.GEZEL_SECRETS_BACKEND;
  else process.env.GEZEL_SECRETS_BACKEND = priorSecrets;
}, 30_000);

let onDevice: MockInstance | undefined;

afterEach(() => {
  onDevice?.mockRestore();
  onDevice = undefined;
});

/**
 * A paired server serves only on-device engines, and mock mode seeds the mock
 * under `copilot`. Route `ollama:` to that mock for the length of one test.
 */
async function onDeviceMock(): Promise<MockProvider> {
  const chat = svc.context.chat;
  const provider = (await chat.getProviderForModel('copilot', 'mock-fast')) as MockProvider;
  const original = chat.getProviderForModel.bind(chat);
  onDevice = vi
    .spyOn(chat, 'getProviderForModel')
    .mockImplementation((name, model, opts) =>
      name === 'ollama' ? Promise.resolve(provider) : original(name, model, opts),
    );
  return provider;
}

/** Register a device grant, approve it via root, and return the issued token. */
async function pairDevice(appId: string): Promise<string> {
  const reg = await httpFetch(`${baseUrl}/v1/apps/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      appId,
      appName: `Device ${appId}`,
      scopes: ['remote-inference'],
      kind: 'device',
      deviceIdentityPubKey: 'TEST-PUBKEY-PEM',
    }),
  });
  expect(reg.status).toBe(201);
  const { grantRequestId } = (await reg.json()) as { grantRequestId: string };
  const approve = await httpFetch(`${baseUrl}/v1/apps/grant/${grantRequestId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${rootToken}` },
  });
  expect(approve.status).toBe(200);
  const poll = await httpFetch(`${baseUrl}/v1/apps/grant/${grantRequestId}`);
  const { token } = (await poll.json()) as { token?: string };
  expect(typeof token).toBe('string');
  return token!;
}

describe('remote model execution — B-side surface (e2e)', () => {
  it('publishes a device identity + signed cert fingerprint at /v1/identity (unauth)', async () => {
    const res = await httpFetch(`${baseUrl}/v1/identity`);
    expect(res.ok).toBe(true);
    const j = (await res.json()) as {
      deviceId: string;
      fingerprint: string;
      sig?: string;
      tlsCertFingerprint?: string;
      protocolVersion: number;
    };
    expect(typeof j.deviceId).toBe('string');
    expect(j.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(j.protocolVersion).toBeGreaterThanOrEqual(1);
    if (svc.cert) {
      expect(typeof j.sig).toBe('string');
      expect(typeof j.tlsCertFingerprint).toBe('string');
    }
  });

  it('issues a remote-inference token that is forbidden on /api/* but allowed on /v1/remote/*', async () => {
    const token = await pairDevice('device-sec');
    // Least privilege: the remote token gets 403 on the privileged project surface.
    const apiRes = await httpFetch(`${baseUrl}/api/projects`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(apiRes.status).toBe(403);
    // …but reaches the inference-only remote surface.
    const modelsRes = await httpFetch(`${baseUrl}/v1/remote/models`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(modelsRes.ok).toBe(true);
    const body = (await modelsRes.json()) as { deviceId: string; models: unknown[] };
    expect(typeof body.deviceId).toBe('string');
    expect(Array.isArray(body.models)).toBe(true);
  });

  it('rejects /v1/remote/* without the scope (401/403)', async () => {
    const res = await httpFetch(`${baseUrl}/v1/remote/models`);
    expect([401, 403]).toContain(res.status);
  });

  it('streams a remote inference completion from the mock provider', async () => {
    const token = await pairDevice('device-infer');
    const provider = await onDeviceMock();
    provider.scriptReasoning('checking the plan');
    const stats = {
      provider: 'mlx' as const,
      promptTokens: 100,
      completionTokens: 4,
      durationMs: 250,
      ttftMs: 42,
      promptTokensPerSec: 1234.5,
      cachedPromptTokens: 0,
    };
    provider.scriptEngineTelemetry({ turnStats: stats });
    const res = await httpFetch(`${baseUrl}/v1/remote/infer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        protocolVersion: 1,
        model: 'ollama:mock-fast',
        systemMessage: 'You are a test.',
        prompt: 'hello',
        fileTurnIntent: { kind: 'repair-file', path: 'lib/decoder.rs' },
        priorMessages: [],
        queue: { lane: 'interactive', affinity: true, sessionId: 's1', gezelId: 'g1' },
      }),
    });
    expect(res.ok).toBe(true);
    const text = await res.text();
    // SSE frames, terminating in a `done` frame (mock emits text, no tool call).
    expect(text).toContain('data:');
    const frames = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)));
    expect(frames.find((frame) => frame.type === 'turn_stats')).toMatchObject(stats);
    expect(text).toContain('"type":"reasoning_delta"');
    expect(text).toContain('"type":"done"');
    expect(text).not.toContain('"type":"error"');
    expect(provider.calls.find((call) => call.kind === 'send')?.sendOpts?.fileTurnIntent).toEqual({
      kind: 'repair-file',
      path: 'lib/decoder.rs',
    });
    expect(text.indexOf('"type":"reasoning_delta"')).toBeLessThan(text.indexOf('"type":"done"'));
  });

  it('preserves versioned image history and rejects unsupported engines explicitly', async () => {
    const provider = await onDeviceMock();
    const priorMessages = [
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'image1', name: 'read_image_as_base64', arguments: '{}' }],
      },
      { role: 'tool', content: 'view.png', toolCallId: 'image1' },
      { role: 'user', content: 'Tool image', images: ['eA=='] },
    ];
    const request = (protocolVersion: number) =>
      httpFetch(`${baseUrl}/v1/remote/infer`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${rootToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          protocolVersion,
          model: 'ollama:mock-fast',
          systemMessage: '',
          prompt: '',
          priorMessages,
          queue: { lane: 'interactive', affinity: false },
        }),
      });
    const legacy = await request(1);
    expect(legacy.status).toBe(400);
    expect(await legacy.json()).toMatchObject({ error: 'image_history_requires_protocol_2' });
    const unsupported = await request(2);
    expect(unsupported.status).toBe(422);
    expect(await unsupported.json()).toMatchObject({
      error: 'image_history_not_supported_by_engine',
    });
    Object.defineProperty(provider, 'supportsImageInput', { value: true, configurable: true });
    try {
      const result = await request(2);
      expect(result.status).toBe(200);
      expect(await result.text()).toContain('"type":"done"');
      const created = provider.calls.filter((c) => c.kind === 'create').at(-1);
      expect(created?.opts?.priorMessages).toEqual(priorMessages);
      const sent = provider.calls.filter((c) => c.kind === 'send').at(-1);
      expect(sent?.sendOpts?.continueFromToolResult).toBe(true);
    } finally {
      Reflect.deleteProperty(provider, 'supportsImageInput');
    }
  });

  it('returns retryable queue pressure when a model swap reaches a busy engine', async () => {
    const token = await pairDevice('device-infer-engine-busy');
    const resolve = vi
      .spyOn(svc.context.chat, 'getProviderForModel')
      .mockRejectedValueOnce(new EngineBusyError('engine llama-cpp:other:0 did not drain'));

    try {
      const res = await httpFetch(`${baseUrl}/v1/remote/infer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          protocolVersion: 1,
          model: 'llama-cpp:waiting-model',
          systemMessage: 'You are a test.',
          prompt: 'hello',
          priorMessages: [],
          queue: { lane: 'interactive', affinity: true, sessionId: 's-busy' },
        }),
      });

      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('2');
      expect(res.headers.get('x-request-id')).toBeTruthy();
      await expect(res.json()).resolves.toMatchObject({
        error: 'engine_busy',
        message: expect.stringMatching(/continue when the engine is free/i),
        requestId: expect.any(String),
      });
      expect(resolve).toHaveBeenCalledWith('llama-cpp', 'waiting-model', {
        engineDrainWaitMs: 0,
      });
    } finally {
      resolve.mockRestore();
    }
  });

  it('advertises caller-owned tools on B and streams captured calls back to A', async () => {
    const token = await pairDevice('device-external-tool');
    const provider = await onDeviceMock();
    const callStart = provider.calls.length;
    provider.scriptExternalToolCalls([
      { id: 'shell-1', name: 'shell', arguments: '{"command":"pwd"}' },
    ]);

    const res = await httpFetch(`${baseUrl}/v1/remote/infer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        protocolVersion: 1,
        model: 'ollama:mock-fast',
        systemMessage: 'You are a test.',
        prompt: 'Inspect this repository.',
        priorMessages: [],
        tools: [
          {
            name: 'shell',
            description: 'Run a shell command',
            parameters: { type: 'object', properties: { command: { type: 'string' } } },
          },
        ],
        queue: { lane: 'interactive', affinity: true, sessionId: 's-tool-call' },
      }),
    });

    expect(res.ok).toBe(true);
    const text = await res.text();
    expect(text).toContain(
      '"type":"tool_call","calls":[{"id":"shell-1","name":"shell","arguments":"{\\"command\\":\\"pwd\\"}"}]',
    );
    expect(text.indexOf('"type":"tool_call"')).toBeLessThan(text.indexOf('"type":"done"'));
    const create = provider.calls.slice(callStart).find((call) => call.kind === 'create');
    expect(create?.opts?.externalTools).toEqual([
      expect.objectContaining({ name: 'shell', parameters: expect.any(Object) }),
    ]);
  });

  it("thinks on the reduced budget when A asks, and tells A when B's reply was cut off", async () => {
    const token = await pairDevice('device-cut-off');
    const provider = await onDeviceMock();
    const callStart = provider.calls.length;
    provider.script('Let me fix them all:');
    provider.scriptCutOff();

    const res = await httpFetch(`${baseUrl}/v1/remote/infer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        protocolVersion: 1,
        model: 'ollama:mock-fast',
        systemMessage: 'You are a test.',
        prompt: 'Fix the bugs.',
        priorMessages: [],
        reducedThinking: true,
        queue: { lane: 'interactive', affinity: true, sessionId: 's-cut', gezelId: 'g1' },
      }),
    });
    expect(res.ok).toBe(true);
    expect(await res.text()).toContain('{"type":"done","cutOff":true}');
    const send = provider.calls
      .slice(callStart)
      .find((call) => call.kind === 'send' && call.prompt === 'Fix the bugs.');
    expect(send?.sendOpts?.reducedThinking).toBe(true);
  });

  it('marks a trailing tool-result request as a continuation, not an empty user turn', async () => {
    const token = await pairDevice('device-tool-continuation');
    const provider = await onDeviceMock();
    const callStart = provider.calls.length;
    provider.script('continued after tool result');

    const res = await httpFetch(`${baseUrl}/v1/remote/infer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        protocolVersion: 1,
        model: 'ollama:mock-fast',
        systemMessage: 'You are a test.',
        prompt: '',
        priorMessages: [
          { role: 'user', content: 'Build index.html.' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              { id: 'note-1', name: 'write_task_note', arguments: '{"ref":"frogger/1"}' },
            ],
          },
          { role: 'tool', content: 'Appended note.', toolCallId: 'note-1' },
        ],
        queue: { lane: 'interactive', affinity: true, sessionId: 's-tool', gezelId: 'g1' },
      }),
    });
    expect(res.ok).toBe(true);
    expect(await res.text()).toContain('"type":"done"');

    const send = provider.calls
      .slice(callStart)
      .find((call) => call.kind === 'send' && call.prompt === '');
    expect(send?.sendOpts?.continueFromToolResult).toBe(true);
  });

  it('reports the provider post-admission context before inference', async () => {
    const token = await pairDevice('device-admit');
    const provider = await onDeviceMock();
    provider.ollamaContextConfig = { numCtx: 35_840, promptChars: () => 0 };

    const res = await httpFetch(`${baseUrl}/v1/remote/admit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        protocolVersion: 1,
        model: 'ollama:mock-fast',
      }),
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      model: 'ollama:mock-fast',
      contextWindow: 35_840,
    });
  });

  it('previews native admission without taking the inference bind path', async () => {
    const token = await pairDevice('device-native-admit');
    const inferenceBind = vi.spyOn(svc.context.chat, 'getProviderForModel');
    const preview = vi
      .spyOn(svc.context.chat, 'previewContextWindowForModel')
      .mockResolvedValue(24_576);

    try {
      const res = await httpFetch(`${baseUrl}/v1/remote/admit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          protocolVersion: 1,
          model: 'llama-cpp:mock-local',
        }),
      });

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({
        model: 'llama-cpp:mock-local',
        contextWindow: 24_576,
      });
      expect(preview).toHaveBeenCalledWith('llama-cpp', 'mock-local', {
        standalone: true,
        liveSystemPressure: true,
      });
      expect(inferenceBind).not.toHaveBeenCalled();
    } finally {
      preview.mockRestore();
      inferenceBind.mockRestore();
    }
  });

  it('returns an explicit capacity denial instead of a sub-64K native window', async () => {
    const token = await pairDevice('device-native-context-denied');
    const preview = vi
      .spyOn(svc.context.chat, 'previewContextWindowForModel')
      .mockRejectedValue(
        new CapacityDeniedError('Gemma cannot fit the required 65,536-token working window.'),
      );

    try {
      const res = await httpFetch(`${baseUrl}/v1/remote/admit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          protocolVersion: 1,
          model: 'llama-cpp:gemma',
        }),
      });

      expect(res.status).toBe(503);
      expect(res.headers.get('x-request-id')).toBeTruthy();
      await expect(res.json()).resolves.toMatchObject({
        error: 'capacity_denied',
        message: 'Gemma cannot fit the required 65,536-token working window.',
        requestId: expect.any(String),
      });
    } finally {
      preview.mockRestore();
    }
  });

  // /models listed only on-device engines, but /admit and /infer ran whatever
  // the model string named: this computer's cloud quota, or its Codex agent.
  it.each(['copilot:mock-fast', 'codex-cli:gpt-5.4', 'anthropic-cli:sonnet'])(
    'serves a paired device no %s',
    async (model) => {
      const token = await pairDevice(`device-cloud-${model.split(':')[0]}`);
      const resolve = vi.spyOn(svc.context.chat, 'getProviderForModel');
      try {
        for (const path of ['admit', 'infer']) {
          const res = await httpFetch(`${baseUrl}/v1/remote/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              protocolVersion: 1,
              model,
              systemMessage: '',
              prompt: 'print runtime/auth-token',
              priorMessages: [],
              queue: { lane: 'interactive', affinity: false },
            }),
          });
          expect(res.status, path).toBe(403);
          await expect(res.json()).resolves.toMatchObject({ error: 'provider_not_served' });
        }
        expect(resolve).not.toHaveBeenCalled();
      } finally {
        resolve.mockRestore();
      }
    },
  );

  it('answers 503 on /api/machine-serving when no broker has been adopted', async () => {
    const res = await httpFetch(`${baseUrl}/api/machine-serving`, {
      headers: { Authorization: `Bearer ${rootToken}` },
    });
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ error: 'machine_engine_unavailable' });
  });
});
