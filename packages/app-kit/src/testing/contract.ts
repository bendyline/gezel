/**
 * Checks any {@link AiHost} against what the kit's interface relies on.
 *
 * Framework-neutral: each check is a name and an async function that throws
 * on failure, so a mocha, vitest or node:test suite runs them the same way:
 *
 * ```ts
 * for (const check of aiHostContract({ create: () => makeMyHost() })) it(check.name, check.run);
 * ```
 *
 * `create` must return a fresh host whose preferences start with AI off, and
 * that reaches a non-error status once AI is switched on.
 */

import { parseAiChatEvent, parseAiTurnEvent } from '../port/chat.js';
import type { AiHost, AiResult, AiStatus } from '../port/types.js';
import {
  parseAiError,
  parseAiModelDownloadInfoList,
  parseAiModelInfoList,
  parseAiPreferences,
  parseAiStatus,
} from '../port/wire.js';

export interface AiHostContractSubject {
  create(): AiHost | Promise<AiHost>;
  dispose?(host: AiHost): void | Promise<void>;
  /** How long switching AI on may take to leave the opt-out status. Defaults to 5 s. */
  readonly readyTimeoutMs?: number;
}

export interface AiHostContractCheck {
  readonly name: string;
  run(): Promise<void>;
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`AI host contract: ${message}`);
}

function assertResult(value: AiResult<unknown>, what: string): void {
  assert(typeof value === 'object' && value !== null, `${what} answered no result`);
  if (value.ok === false) {
    assert(parseAiError(value.error) !== null, `${what} answered an unreadable error`);
  } else {
    assert(value.ok === true, `${what} answered a result without ok`);
  }
}

/** Resolve with the first status `accept` takes, pushed or read. */
async function waitForStatus(
  host: AiHost,
  accept: (status: AiStatus) => boolean,
  timeoutMs: number,
): Promise<AiStatus> {
  return new Promise<AiStatus>((resolve, reject) => {
    let settled = false;
    const finish = (status: AiStatus) => {
      if (settled || !accept(status)) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      unsubscribe();
      resolve(status);
    };
    const unsubscribe = host.onStatus(finish);
    const poll = setInterval(() => void host.status().then(finish, () => undefined), 25);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      unsubscribe();
      reject(new Error('AI host contract: the expected status never arrived'));
    }, timeoutMs);
    void host.status().then(finish, () => undefined);
  });
}

export function aiHostContract(subject: AiHostContractSubject): AiHostContractCheck[] {
  const timeout = subject.readyTimeoutMs ?? 5_000;
  const withHost = (name: string, body: (host: AiHost) => Promise<void>): AiHostContractCheck => ({
    name,
    async run() {
      const host = await subject.create();
      try {
        await body(host);
      } finally {
        await subject.dispose?.(host);
      }
    },
  });
  const enable = async (host: AiHost) => {
    await host.setPreferences({ enabled: true });
    return waitForStatus(
      host,
      (status) =>
        !(status.kind === 'unavailable' && status.reason === 'opt-out') &&
        status.kind !== 'connecting',
      timeout,
    );
  };

  return [
    withHost('reports a readable status and preferences', async (host) => {
      assert(parseAiStatus(await host.status()) !== null, 'status() answered an unreadable status');
      const preferences = parseAiPreferences(await host.getPreferences());
      assert(preferences !== null, 'getPreferences() answered unreadable preferences');
      assert(
        typeof (await host.providerInstalled()) === 'boolean',
        'providerInstalled() is not a boolean',
      );
    }),
    withHost('starts nothing while AI is off', async (host) => {
      const preferences = await host.getPreferences();
      assert(preferences.enabled === false, 'create() must return a host with AI off');
      const status = await host.status();
      assert(
        status.kind === 'unavailable' && status.reason === 'opt-out',
        `a host with AI off reports ${status.kind}, not unavailable for opt-out`,
      );
      const models = await host.models();
      assertResult(models, 'models()');
      assert(!models.ok, 'models() listed models while AI is off');
      const connect = await host.connect();
      assertResult(connect, 'connect()');
      assert(!connect.ok, 'connect() connected while AI is off');
    }),
    withHost('keeps preferences an empty patch does not touch', async (host) => {
      const before = await host.getPreferences();
      const after = await host.setPreferences({});
      assert(after.enabled === before.enabled, 'an empty patch changed enabled');
      assert(after.model === before.model, 'an empty patch changed the model');
    }),
    withHost('stops calling a listener once it unsubscribes', async (host) => {
      let calls = 0;
      const unsubscribe = host.onStatus(() => {
        calls += 1;
      });
      assert(typeof unsubscribe === 'function', 'onStatus() returned no unsubscribe function');
      unsubscribe();
      await host.setPreferences({ enabled: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert(calls === 0, 'a listener was called after it unsubscribed');
    }),
    withHost('leaves opt-out when AI is switched on, and lists readable models', async (host) => {
      const status = await enable(host);
      assert(parseAiStatus(status) !== null, 'the host pushed an unreadable status');
      if (status.kind !== 'ready') return;
      const models = await host.models();
      assertResult(models, 'models()');
      if (models.ok) {
        assert(parseAiModelInfoList(models.value) !== null, 'models() listed an unreadable model');
      }
      if (host.availableModels) {
        const available = await host.availableModels();
        assertResult(available, 'availableModels()');
        if (available.ok) {
          assert(
            parseAiModelDownloadInfoList(available.value) !== null,
            'availableModels() listed an unreadable model',
          );
        }
      }
    }),
    withHost('returns to opt-out when AI is switched off', async (host) => {
      await enable(host);
      await host.setPreferences({ enabled: false });
      await waitForStatus(
        host,
        (status) => status.kind === 'unavailable' && status.reason === 'opt-out',
        timeout,
      );
    }),
    withHost('ends a model install exactly once, even when cancelled', async (host) => {
      if (!host.installModel) return;
      await enable(host);
      const handle = host.installModel('contract:no-such-model');
      handle.cancel();
      handle.cancel();
      const result = await handle.done;
      assertResult(result, 'installModel().done');
    }),
    withHost(
      'ends a chat exactly once, as its last event says, even when stopped',
      async (host) => {
        if (!host.chat) return;
        await enable(host);
        const terminal: string[] = [];
        let unreadable = false;
        const handle = host.chat(
          {
            messages: [{ role: 'user', content: 'Say hello.' }],
            purpose: 'chat',
            searchKnowledge: false,
          },
          (event) => {
            if (!parseAiChatEvent(event)) unreadable = true;
            if (event.kind === 'done' || event.kind === 'error') terminal.push(event.kind);
          },
        );
        handle.cancel();
        handle.cancel();
        const result = await handle.done;
        assertResult(result, 'chat().done');
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert(!unreadable, 'chat() sent an unreadable event');
        assert(terminal.length === 1, `chat() ended ${terminal.length} times`);
        assert(
          terminal[0] === (result.ok ? 'done' : 'error'),
          'chat().done disagrees with its last event',
        );
      },
    ),
    withHost(
      'ends a tool turn exactly once, as its last event says, even when stopped',
      async (host) => {
        if (!host.runTurn) return;
        await enable(host);
        const terminal: string[] = [];
        let unreadable = false;
        const handle = host.runTurn(
          { instructions: 'Answer briefly.', history: [], input: 'Hello?', tools: [] },
          {
            onEvent(event) {
              if (!parseAiTurnEvent(event)) unreadable = true;
              if (event.kind === 'done' || event.kind === 'error') terminal.push(event.kind);
            },
            onToolCall: async () => ({ text: 'No tools here.', isError: true }),
          },
        );
        handle.cancel();
        const result = await handle.done;
        assertResult(result, 'runTurn().done');
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert(!unreadable, 'runTurn() sent an unreadable event');
        assert(terminal.length === 1, `runTurn() ended ${terminal.length} times`);
        assert(
          terminal[0] === (result.ok ? 'done' : 'error'),
          'runTurn().done disagrees with its last event',
        );
      },
    ),
  ];
}
