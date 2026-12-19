/**
 * `@bendyline/gezel-app-kit/testing` — a fake {@link AiHost} for interface
 * tests, and a contract suite that checks any {@link AiHost}.
 */
export type { AiHost } from './port/types.js';
export { aiHostContract } from './testing/contract.js';
export type { AiHostContractCheck, AiHostContractSubject } from './testing/contract.js';
export { createFakeModelLibrary, fakeLibraryModel } from './testing/fake-library.js';
export type { FakeImports, FakeModelLibrary } from './testing/fake-library.js';
export { createFakeAiHost } from './testing/fake-host.js';
export type {
  FakeAiHost,
  FakeAiHostOptions,
  FakeKnowledgeOptions,
  FakeTurnRun,
} from './testing/fake-host.js';
