import { describe, expect, it } from 'vitest';
import type { MobileProvider } from '../schemas/mobile-provider.js';
import { portableFixture } from './test-files.js';
import { resolvePortableTurnModel } from './turn-model.js';

const provider: MobileProvider = {
  id: 'llama-cpp',
  name: 'Imported GGUF model',
  locality: 'on-device',
  availability: 'available',
  contextTokens: 16384,
  maxOutputTokens: 4096,
  capabilities: {
    text: true,
    tools: false,
    structuredChat: true,
    structuredOutput: false,
    images: false,
    foregroundOnly: true,
  },
};

async function modelWithWindow(contextTokens: number) {
  const { store } = portableFixture();
  await store.ensureLayout();
  const gezel = await store.createGezel({ name: 'Noor', role: 'Generalist' });
  const session = await store.createSession({ gezelId: gezel.id, providerName: 'llama-cpp' });
  return resolvePortableTurnModel({
    route: { kind: 'local', providerId: 'llama-cpp', provider },
    config: await store.readConfig(),
    session,
    context: await store.getProjectContext(session.projectId, session.gezelId),
    inventory: {
      selectedModelId: 'model',
      models: [{ id: 'model', name: 'Model', sizeBytes: 1024, contextTokens }],
    },
    catalogModelFor: () => undefined,
    hasNativeChat: true,
    messageAlreadySaved: false,
  });
}

describe('the prompt a phone model gets for its window', () => {
  it('uses the desktop prompt when the window holds it', async () => {
    const model = await modelWithWindow(16384);
    expect(model.contextSize).toBe(16384);
    expect(model.structuredChat).toBeDefined();
  });

  it('uses the short prompt at 4K, which the desktop prompt does not fit', async () => {
    const model = await modelWithWindow(4096);
    expect(model.contextSize).toBe(4096);
    expect(model.structuredChat).toBeUndefined();
  });
});
