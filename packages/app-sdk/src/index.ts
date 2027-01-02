/**
 * `@bendyline/gezel-app-sdk` — Node entry.
 *
 * Build a third-party app against Gezel. {@link authorizeLocal} implements the
 * complete Node-native discovery + consent protocol for any grantable scope;
 * {@link connectLocal} wraps its result as a {@link GezelApp} with
 * OpenAI-compatible `chat`, `embeddings`, `models`, and `ensureModel`.
 *
 * Quickstart:
 *
 *   import { detectGezel, connect } from '@bendyline/gezel-app-sdk';
 *
 *   const status = await detectGezel();
 *   if (!status.running) throw new Error('start gezel first');
 *
 *   const app = await connect({
 *     appId: 'docblocks',
 *     appName: 'DocBlocks',
 *     scopes: ['openai'],
 *     tokenStorage: {
 *       async save(id, token) { await keychain.set(id, token); },
 *       async load(id) { return await keychain.get(id); },
 *     },
 *   });
 *
 *   const ensure = await app.ensureModel({ model: 'llama-cpp:gemma4-e2b-q4' });
 *   if (ensure.status === 'downloading') {
 *     for await (const ev of app.streamEnsureEvents(ensure.job_id!)) {
 *       if (ev.type === 'progress') console.log(`${ev.bytesWritten}/${ev.totalBytes}`);
 *     }
 *   }
 *
 *   const stream = await app.chat({
 *     model: 'llama-cpp:gemma4-e2b-q4',
 *     messages: [{ role: 'user', content: 'Hello' }],
 *     stream: true,
 *   });
 *   for await (const chunk of stream) {
 *     process.stdout.write(chunk.choices[0]?.delta?.content ?? '');
 *   }
 */
export { detectGezel, type DetectGezelOptions } from './detect.js';
export { authorize, connect } from './connect.js';
export { requestScopes, type RequestScopesInput } from './grant-flow.js';
export { authorizeLocal, authorizeLocalOwner, connectLocal } from './local.js';
export { GezelApp } from './client.js';
export {
  KnowledgeClient,
  type KnowledgeRetrieveInput,
  type KnowledgeState,
} from './knowledge-client.js';
export {
  type GeneratedImage,
  type ImageGenerateInput,
  type ImageGenerateOptions,
  type ImageModel,
  type ImageStyle,
  type ImageModelEnsureEvent,
  type ImageModelEnsureResult,
  type ImageProgress,
  type ImageSupport,
  ImagesClient,
} from './images-client.js';
export type {
  AppKnowledgeState,
  AppKnowledgeAction,
  AppKnowledgeCandidate,
  AppKnowledgeQuery,
  AppKnowledgeRelevance,
  AppKnowledgeRetrieval,
  AppKnowledgeArticle,
  AppKnowledgeArticleList,
  AppKnowledgeArticleQuery,
  AppKnowledgeArticleRead,
  AppKnowledgeArticleSummary,
  AppKnowledgeCounts,
  AppKnowledgeCountsQuery,
  AppKnowledgeFields,
  AppKnowledgeFieldsQuery,
  AppKnowledgeFieldValues,
  AppKnowledgeFilter,
  AppKnowledgeNotSearched,
} from '@bendyline/gezel-client/app-models';
export { registerAppTools } from './app-tools.js';
export { scopeNeedsVerificationCode } from './scopes.js';
export { GezelSdkError } from './errors.js';
export {
  GezelTurnError,
  runTurn,
  type AppTurnTool,
  type RunTurnInput,
  type RunTurnOptions,
  type RunTurnResult,
  type TurnConnection,
} from './turn.js';
export type {
  AppToolLoopSupport,
  AppTurnEvent,
  AppTurnFinishReason,
  AppTurnMessage,
  AppTurnUsage,
} from '@bendyline/gezel-client/app-models';
export {
  createTrustingFetch,
  createPatientFetch,
  type ManagedFetch,
  type CreateTrustingFetchOptions,
} from './tls.js';
export type {
  AppSubject,
  AppToolBaseContext,
  AppToolCallContext,
  AppToolDefinition,
  AppTurnToolContext,
  AppToolHandlerResult,
  AppToolsRegistration,
  RegisterAppToolsInput,
  DetectResult,
  ConnectInput,
  AuthorizedConnection,
  LocalConnectInput,
  LocalDaemonOptions,
  LocalDaemonMode,
  LocalAuthorizedConnection,
  LocalOwnerConnectInput,
  ChatMessage,
  ChatMessageContent,
  ChatMessageRole,
  AppAiActivity,
  AppAiActivityMemory,
  AppAiActivityModel,
  AppChatProgress,
  ChatRequest,
  ChatTool,
  ChatToolCall,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ChatStream,
  ModelListEntry,
  ModelListResponse,
  EnsureModelInput,
  EnsureModelResult,
  EnsureModelEvent,
  EmbeddingsRequest,
  EmbeddingsResponse,
  RequestOptions,
  SdkError,
} from './types.js';

export type {
  ChatResponseFormat,
  PortableFinishReason,
  PortableChatCompletionResponse,
  PortableChatCompletionChunk,
  ChatResponseFor,
  ChatStreamFor,
} from './types.js';

export * from './model-manager.js';
export * from './embedding.js';

export * from './knowledge-candidates.js';
export * from './knowledge-context.js';
