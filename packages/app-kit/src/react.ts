/**
 * `@bendyline/gezel-app-kit/react` — AI settings for an app's interface.
 *
 * ```tsx
 * import { AiProvider, AiSettings } from '@bendyline/gezel-app-kit/react';
 * import '@bendyline/gezel-app-kit/react/styles.css';
 *
 * <AiProvider host={window.sentinelAi} labels={{ appName: 'Sentinel' }}>
 *   <AiSettings />
 * </AiProvider>
 * ```
 *
 * `useAiSettings()` gives the same state and actions without markup, and the
 * pieces (`AiEnableControls`, `ModelPicker`, `ModelDownloads`,
 * `ProviderSwitch`) can be placed in the app's own layout. Works with React
 * 18 and 19.
 */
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
  AiActivity,
  AiActivityMemory,
  AiActivityModel,
  ReadAiActivity,
} from './port/activity.js';
export type { AiGezelLinkAway, AiGezelLinkState } from './port/gezel-link.js';
export type { AiHost } from './port/types.js';
export {
  AiEnableControls,
  AiSettings,
  ModelDownloads,
  ModelPicker,
  ProviderSwitch,
} from './react/components.js';
export type { AiSettingsProps } from './react/components.js';
export { AiProvider, useAiKit } from './react/context.js';
export type { AiKitContextValue, AiProviderProps } from './react/context.js';
export {
  DEFAULT_AI_KIT_LABELS,
  aiStatusSentence,
  downloadOptionLabel,
  formatDownloadSize,
  hasLowScore,
  modelOptionLabel,
  recommendedActionLabel,
} from './react/labels.js';
export type { AiKitLabels } from './react/labels.js';
export {
  ModelDownloadSession,
  modelDownloadsFor,
  useModelDownloadSnapshot,
} from './react/model-downloads.js';
export type { ModelDownloadSnapshot } from './react/model-downloads.js';
export { NativeDialog } from './react/dialog.js';
export type { KitDialogProps } from './react/dialog.js';
export { DEFAULT_MODEL_LIBRARY_LABELS } from './react/library-labels.js';
export type { ModelLibraryLabels } from './react/library-labels.js';
export { AddModelDialog, ModelLibraryView, ModelList } from './react/model-library.js';
export type {
  AddModelDialogProps,
  ModelLibraryMode,
  ModelLibraryViewProps,
  ModelListProps,
} from './react/model-library.js';
export { useModelLibrary } from './react/use-model-library.js';
export type { ModelLibraryState } from './react/use-model-library.js';
export type {
  AiCommandLine,
  AiLibraryBuild,
  AiLibraryChange,
  AiLibraryFit,
  AiLibraryModel,
  AiLibraryState,
  AiModelRunsOn,
  AiModelSource,
  AiModelTransfer,
  CommandLineLibrary,
  ModelLibrary,
} from './port/library.js';
export {
  DEFAULT_KNOWLEDGE_LABELS,
  DEFAULT_KNOWLEDGE_SOURCE_LABELS,
  KnowledgeCatalogs,
  KnowledgeSources,
  sizedArticle,
  useKnowledgeCatalogs,
} from './react/knowledge.js';
export type {
  KnowledgeCatalogsProps,
  KnowledgeCatalogsState,
  KnowledgeDialogProps,
  KnowledgeLabels,
  KnowledgeSourceLabels,
  KnowledgeSourcesProps,
} from './react/knowledge.js';
export {
  Chat,
  ChatComposer,
  ChatList,
  ChatPicker,
  ChatTranscript,
  DEFAULT_CHAT_LABELS,
} from './react/chat.js';
export type {
  ChatComposerProps,
  ChatLabels,
  ChatListProps,
  ChatPickerProps,
  ChatProps,
  ChatTranscriptProps,
} from './react/chat.js';
export { createMemoryChatStore, fitHistory, useChatSession } from './react/chat-session.js';
export type {
  ChatAttachment,
  ChatConversation,
  ChatPart,
  ChatRun,
  ChatRunEvent,
  ChatRunOutcome,
  ChatRunRequest,
  ChatRunner,
  ChatSessionOptions,
  ChatSessionState,
  ChatStep,
  ChatStepField,
  ChatStore,
  ChatSummary,
  ChatTool,
  ChatTurn,
} from './react/chat-session.js';
export {
  DEFAULT_GENERATION_LABELS,
  GenerationStatus,
  modelShortName,
} from './react/generation.js';
export type {
  GenerationLabels,
  GenerationState,
  GenerationStatusProps,
} from './react/generation.js';
export {
  DEFAULT_KNOWLEDGE_VIEWER_LABELS,
  KnowledgeCatalogViewer,
} from './react/catalog-viewer.js';
export type {
  KnowledgeCatalogViewerProps,
  KnowledgeViewerLabels,
} from './react/catalog-viewer.js';
export { DEFAULT_ENGINE_PILL_LABELS, EnginePill } from './react/engine-pill.js';
export type { EnginePillLabels, EnginePillProps } from './react/engine-pill.js';
export { DEFAULT_GEZEL_LINK_LABELS, GezelLinkSetting } from './react/gezel-link.js';
export type { GezelLinkLabels, GezelLinkSettingProps } from './react/gezel-link.js';
export { useAiKnowledge } from './react/use-ai-knowledge.js';
export { useAiSettings } from './react/use-ai-settings.js';
export type { AiSettingsState } from './react/use-ai-settings.js';
export {
  isAiOffered,
  isAiOptedOut,
  useLiveAiStatus,
  useOptionalAiStatus,
} from './react/use-ai-status.js';
