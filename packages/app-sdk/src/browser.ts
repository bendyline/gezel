/**
 * `@bendyline/gezel-app-sdk/browser` — browser entry.
 *
 * Browsers can't read `~/.gezel/runtime/` and can't speak to the
 * loopback HTTPS server without a trust anchor anyway, so the browser
 * variant requires the app to supply both `baseUrl` and an existing
 * `token`. The {@link connect} flow with an `existingToken` still
 * works in the browser; full discovery+consent does not.
 *
 * Apps that ship as a browser frontend with a desktop helper should
 * have the helper do the discovery + consent (using the Node entry)
 * and pass the resolved `baseUrl + token` into the browser via
 * postMessage / config.
 *
 * `registerAppTools` is here too: it needs only fetch and streams, so a
 * renderer that holds a `product` token can offer tools of its own (the
 * Office task pane registers its document tools this way).
 */
export { registerAppTools } from './app-tools.js';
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
export type {
  AppSubject,
  AppToolBaseContext,
  AppToolCallContext,
  AppToolDefinition,
  AppTurnToolContext,
  AppToolHandlerResult,
  AppToolsRegistration,
  RegisterAppToolsInput,
  AuthorizedConnection,
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatMessage,
  ChatMessageContent,
  ChatMessageRole,
  AppAiActivity,
  AppAiActivityMemory,
  AppAiActivityModel,
  AppChatProgress,
  ChatRequest,
  ChatStream,
  ChatTool,
  ChatToolCall,
  ConnectInput,
  EmbeddingsRequest,
  EmbeddingsResponse,
  EnsureModelEvent,
  EnsureModelInput,
  EnsureModelResult,
  ModelListEntry,
  ModelListResponse,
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
