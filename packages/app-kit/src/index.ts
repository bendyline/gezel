/**
 * `@bendyline/gezel-app-kit` — the host-neutral AI port.
 *
 * Types and wire parsers only: no React, no Node, no Electron, no Gezel SDK.
 * Safe to import from a renderer, a preload, a worker or a main process.
 *
 * - `./host` implements {@link AiHost} over a Gezel app SDK connection.
 * - `./electron-main` and `./electron-preload` carry it across Electron's
 *   process boundary.
 * - `./react` draws it.
 * - `./testing` fakes it and checks an implementation against the contract.
 */
export type {
  AiConnectionStep,
  AiError,
  AiErrorCode,
  AiHost,
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
  AiModelInstallEvent,
  AiModelInstallHandle,
  AiModelToolTurns,
  AiPreferences,
  AiPreferencesPatch,
  AiProgress,
  AiProviderInfo,
  AiResult,
  AiStatus,
  AiUnavailableReason,
} from './port/types.js';
export {
  AI_WIRE_LIMITS,
  isBoundedString,
  parseAiError,
  parseAiModelDocbench,
  parseAiModelDownloadInfo,
  parseAiModelDownloadInfoList,
  parseAiModelInfo,
  parseAiModelInfoList,
  parseAiModelInstallEvent,
  parseAiPreferences,
  parseAiPreferencesPatch,
  parseAiProgress,
  parseAiStatus,
} from './port/wire.js';
export { isModelReady, selectModel } from './port/models.js';
export type {
  AiChatEvidence,
  AiChatKnowledge,
  AiChatKnowledgeSource,
  AiKnowledgeAPI,
  AiKnowledgeAction,
  AiKnowledgeArticle,
  AiKnowledgeArticlePage,
  AiKnowledgeArticleRequest,
  AiKnowledgeCatalog,
  AiKnowledgePassage,
  AiKnowledgeState,
  AiWorkspacePassage,
  WorkspacePassageReference,
} from './port/knowledge.js';
export {
  AI_KNOWLEDGE_ARTICLE_LIMITS,
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  WORKSPACE_KNOWLEDGE_NAME,
  knowledgeChatEvent,
  knowledgeSources,
  mergeAiKnowledge,
  parseAiChatKnowledge,
  parseAiKnowledgeAction,
  parseAiKnowledgeArticlePage,
  parseAiKnowledgeArticleRequest,
  parseAiKnowledgeArticles,
  parseAiKnowledgeCatalog,
  parseAiKnowledgeQuery,
  parseAiKnowledgeState,
  parseAiWorkspacePassages,
  parseWorkspacePassageUri,
  withWorkspaceCatalogId,
  workspacePassageUri,
} from './port/knowledge.js';
export type {
  AiCommandLine,
  AiLibraryBuild,
  AiLibraryChange,
  AiLibraryFit,
  AiLibraryModel,
  AiLibraryState,
  AiModelCheck,
  AiModelReview,
  AiModelRunsOn,
  AiModelSource,
  AiModelTransfer,
  CommandLineLibrary,
  ModelImportLibrary,
  ModelLibrary,
} from './port/library.js';
export {
  parseAiCommandLines,
  parseAiLibraryChange,
  parseAiLibraryModels,
  parseAiModelReview,
} from './port/library.js';
export type {
  AiActivity,
  AiActivityMemory,
  AiActivityModel,
  ReadAiActivity,
} from './port/activity.js';
export { parseAiGezelLinkState } from './port/gezel-link.js';
export type { AiGezelLinkAway, AiGezelLinkState } from './port/gezel-link.js';
export type {
  KnowledgeCatalogInfo,
  KnowledgeCatalogLink,
  KnowledgeCatalogSource,
  KnowledgeDocument,
  KnowledgeDocumentInitial,
  KnowledgeDocumentPage,
  KnowledgeDocumentRequest,
  KnowledgeDocumentSummary,
  KnowledgeField,
  KnowledgeFieldValue,
  KnowledgeSearchHit,
  KnowledgeTopic,
} from './port/catalog-source.js';
export type {
  AiChatCompletion,
  AiChatEvent,
  AiChatHandle,
  AiChatMessage,
  AiChatProgress,
  AiChatPurpose,
  AiChatRequest,
  AiResponseFormat,
  AiTurnCompletion,
  AiTurnEvent,
  AiTurnFinishReason,
  AiTurnHandle,
  AiTurnHandlers,
  AiTurnMessage,
  AiTurnRequest,
  AiTurnTool,
  AiTurnToolCall,
  AiTurnToolCallPayload,
  AiTurnToolCallRecord,
  AiTurnToolResult,
} from './port/chat.js';
export {
  AI_TURN_LIMITS,
  aiTurnToolSignal,
  isAiChatPurpose,
  parseAiChatEvent,
  parseAiChatProgress,
  parseAiChatRequest,
  parseAiTurnCompletion,
  parseAiTurnEvent,
  parseAiTurnMessage,
  parseAiTurnMessages,
  parseAiTurnRequest,
  parseAiTurnTool,
  parseAiTurnToolCall,
  parseAiTurnToolResult,
} from './port/chat.js';
export { chatOnce } from './port/chat-once.js';
export type { ChatApi, ChatOutcome } from './port/chat-once.js';
export {
  READ_REFERENCE_TOOL,
  SEARCH_REFERENCES_TOOL,
  articleListBlock,
  createReferenceRunner,
  knowledgeOf,
  referencePassagesBlock,
} from './port/references.js';
export type {
  ReferenceRunner,
  ReferenceSources,
  ReferenceStep,
  TurnReferences,
} from './port/references.js';
export {
  citationParts,
  citationsToFootnotes,
  isWorkspaceEvidence,
  noteLink,
  stripCitationMarkers,
} from './port/citations.js';
