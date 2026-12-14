import { expect, it } from 'vitest';
import type { PortableModelRoutingHost } from './model-routing.js';
import { assertPortableTaskReady } from './task-readiness.js';
import { portableFixture } from './test-files.js';

/** A device with no on-device model and no paired computer. */
const noModels = {
  inference: { models: async () => ({ models: [] }) },
  providers: async () => [],
  remotes: { server: async () => null, check: async () => 'offline', admit: async () => undefined },
} as unknown as PortableModelRoutingHost;

it('asks for a model only for a step that will reach one', async () => {
  const { store } = portableFixture();
  await store.ensureLayout();
  await store.writeConfig({
    securityPolicy: {
      level: 'lockdown',
      allowFileEdits: true,
      allowExternalChat: true,
      allowExternalServices: false,
      allowScriptExecution: true,
      allowAppNetwork: true,
    },
  });
  const gezel = await store.createGezel({ name: 'Noor', role: 'Generalist' });
  const base = {
    description: 'Prepare a useful report, check its result, and preserve the finished work.',
    assignee: { kind: 'gezel' as const, gezelId: gezel.id },
  };
  const hook = { name: 'storeRecords', scope: 'standard' as const };
  const scripted = await store.createTask('default', {
    ...base,
    title: 'Scripted',
    steps: [{ name: 'Prepare', terminal: true, onEnter: { ...hook, autoAdvanceOnSuccess: true } }],
  });
  const handedOn = await store.createTask('default', {
    ...base,
    title: 'Handed to the model',
    steps: [{ name: 'Prepare', terminal: true, onEnter: hook }],
  });
  const host = { store, hasScripts: true, routing: noModels };

  await expect(assertPortableTaskReady(scripted, host)).resolves.toBeUndefined();
  await expect(assertPortableTaskReady(handedOn, host)).rejects.toMatchObject({ status: 409 });
});
