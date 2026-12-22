import { describe, expect, it } from 'vitest';
import * as electronMain from './electron-main.js';
import * as electronPreload from './electron-preload.js';
import * as host from './host.js';
import * as root from './index.js';
import * as react from './react.js';
import * as testing from './testing.js';

/**
 * The published surface, pinned. An export that appears or disappears
 * without anyone noticing is a contract change nobody reviewed; updating
 * these lists is the deliberate act, and the diff is the review. Type-only
 * exports carry no runtime value, so they do not appear here.
 */
describe('published surface', () => {
  it('root entry', () => {
    expect(Object.keys(root).sort()).toEqual([
      'AI_KNOWLEDGE_ARTICLE_LIMITS',
      'AI_TURN_LIMITS',
      'AI_WIRE_LIMITS',
      'READ_REFERENCE_TOOL',
      'SEARCH_REFERENCES_TOOL',
      'WORKSPACE_KNOWLEDGE_CATALOG_ID',
      'WORKSPACE_KNOWLEDGE_NAME',
      'aiTurnToolSignal',
      'articleListBlock',
      'chatOnce',
      'citationParts',
      'citationsToFootnotes',
      'createReferenceRunner',
      'isAiChatPurpose',
      'isBoundedString',
      'isModelReady',
      'isWorkspaceEvidence',
      'knowledgeChatEvent',
      'knowledgeOf',
      'knowledgeSources',
      'mergeAiKnowledge',
      'noteLink',
      'parseAiChatEvent',
      'parseAiChatKnowledge',
      'parseAiChatProgress',
      'parseAiChatRequest',
      'parseAiCommandLines',
      'parseAiError',
      'parseAiGezelLinkState',
      'parseAiKnowledgeAction',
      'parseAiKnowledgeArticlePage',
      'parseAiKnowledgeArticleRequest',
      'parseAiKnowledgeArticles',
      'parseAiKnowledgeCatalog',
      'parseAiKnowledgeQuery',
      'parseAiKnowledgeState',
      'parseAiLibraryChange',
      'parseAiLibraryModels',
      'parseAiModelDocbench',
      'parseAiModelDownloadInfo',
      'parseAiModelDownloadInfoList',
      'parseAiModelInfo',
      'parseAiModelInfoList',
      'parseAiModelInstallEvent',
      'parseAiModelReview',
      'parseAiPreferences',
      'parseAiPreferencesPatch',
      'parseAiProgress',
      'parseAiStatus',
      'parseAiTurnCompletion',
      'parseAiTurnEvent',
      'parseAiTurnMessage',
      'parseAiTurnMessages',
      'parseAiTurnRequest',
      'parseAiTurnTool',
      'parseAiTurnToolCall',
      'parseAiTurnToolResult',
      'parseAiWorkspacePassages',
      'parseWorkspacePassageUri',
      'referencePassagesBlock',
      'selectModel',
      'stripCitationMarkers',
      'withWorkspaceCatalogId',
      'workspacePassageUri',
    ]);
  });

  it('host entry', () => {
    expect(Object.keys(host).sort()).toEqual([
      'AiHostError',
      'DEFAULT_AI_PREFERENCES',
      'buildChatCompletionBody',
      'createErrorTranslator',
      'createKitHost',
      'createModelLibrary',
      'isLocalEngineModel',
      'requestMayReason',
      'toAiLibrary',
      'toAiModelDownloadList',
      'toAiModelList',
      'toAiProgress',
    ]);
  });

  it('Electron entries', () => {
    expect(Object.keys(electronMain).sort()).toEqual([
      'DEFAULT_CHANNEL_PREFIX',
      'aiChannels',
      'registerAiHostIpc',
    ]);
    expect(Object.keys(electronPreload).sort()).toEqual([
      'DEFAULT_CHANNEL_PREFIX',
      'createAiHostBridge',
    ]);
  });

  it('react entry', () => {
    expect(Object.keys(react).sort()).toEqual([
      'AddModelDialog',
      'AiEnableControls',
      'AiProvider',
      'AiSettings',
      'Chat',
      'ChatComposer',
      'ChatList',
      'ChatPicker',
      'ChatTranscript',
      'DEFAULT_AI_KIT_LABELS',
      'DEFAULT_CHAT_LABELS',
      'DEFAULT_ENGINE_PILL_LABELS',
      'DEFAULT_GENERATION_LABELS',
      'DEFAULT_GEZEL_LINK_LABELS',
      'DEFAULT_KNOWLEDGE_LABELS',
      'DEFAULT_KNOWLEDGE_SOURCE_LABELS',
      'DEFAULT_KNOWLEDGE_VIEWER_LABELS',
      'DEFAULT_MODEL_LIBRARY_LABELS',
      'EnginePill',
      'GenerationStatus',
      'GezelLinkSetting',
      'KnowledgeCatalogViewer',
      'KnowledgeCatalogs',
      'KnowledgeSources',
      'ModelDownloadSession',
      'ModelDownloads',
      'ModelLibraryView',
      'ModelList',
      'ModelPicker',
      'NativeDialog',
      'ProviderSwitch',
      'aiStatusSentence',
      'createMemoryChatStore',
      'downloadOptionLabel',
      'fitHistory',
      'formatDownloadSize',
      'hasLowScore',
      'isAiOffered',
      'isAiOptedOut',
      'modelDownloadsFor',
      'modelOptionLabel',
      'modelShortName',
      'recommendedActionLabel',
      'sizedArticle',
      'useAiKit',
      'useAiKnowledge',
      'useAiSettings',
      'useChatSession',
      'useKnowledgeCatalogs',
      'useLiveAiStatus',
      'useModelDownloadSnapshot',
      'useModelLibrary',
      'useOptionalAiStatus',
    ]);
  });

  it('testing entry', () => {
    expect(Object.keys(testing).sort()).toEqual([
      'aiHostContract',
      'createFakeAiHost',
      'createFakeModelLibrary',
      'fakeLibraryModel',
    ]);
  });
});
