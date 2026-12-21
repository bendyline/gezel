/**
 * `@bendyline/gezel-app-kit/host` — an {@link AiHost} over the Gezel app SDK.
 *
 * Runs where the SDK runs: an Electron main process (with
 * `connectDesktopEmbedding`) or a Capacitor webview (with the runtime's
 * embedding connection). It imports neither: the app's connector does, and
 * hands back a connection. For knowledge and chat it reuses the SDK's own
 * `knowledgeContext`, loaded from `@bendyline/gezel-app-sdk/browser` (an
 * optional peer) on first use.
 *
 * ```ts
 * import { connectDesktopEmbedding, detectGezel } from '@bendyline/gezel-app-sdk/host';
 * import { createKitHost } from '@bendyline/gezel-app-kit/host';
 *
 * const ai = createKitHost({
 *   connector: {
 *     detect: async () => ({ ...(await detectGezel()), canHost: true }),
 *     connect: (request) => connectDesktopEmbedding({ appId, appName, tokenStorage, host }, request),
 *     forget: () => tokenStorage.delete(appId),
 *   },
 *   preferences: myPreferenceStore,
 *   wording: { appName: 'Sentinel' },
 * });
 * await ai.start();
 * ```
 */
export type { AiHost } from './port/types.js';
export { AiHostError, createErrorTranslator } from './host/errors.js';
export type { ErrorTranslator, ErrorWording } from './host/errors.js';
export {
  DEFAULT_AI_PREFERENCES,
  createKitHost,
  toAiProgress,
} from './host/kit-host.js';
export type {
  KitConnectOptions,
  KitConnection,
  KitConnector,
  KitDetection,
  KitHost,
  KitHostOptions,
  KitModelCommandLines,
  KitModelImportReview,
  KitModelImports,
  KitModelManager,
  KitModelProgress,
  KitPreferenceStore,
  KitSdk,
} from './host/kit-host.js';
export type {
  KitChatMessage,
  KitKnowledgeClient,
  KitKnowledgeContext,
  KitKnowledgePassage,
} from './host/knowledge.js';
export {
  buildChatCompletionBody,
  isLocalEngineModel,
  requestMayReason,
} from './host/chat.js';
export type {
  ChatBody,
  ChatBodyInput,
  KitAppClient,
  KitTurnResult,
  KitTurnWireEvent,
} from './host/chat.js';
export { createModelLibrary, toAiLibrary } from './host/library.js';
export type { HostModelLibrary, ModelLibraryOptions } from './host/library.js';
export { toAiModelDownloadList, toAiModelList } from './host/models.js';
export type { KitModelEntry, ModelPolicy } from './host/models.js';
