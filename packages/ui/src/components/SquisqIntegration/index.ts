export {
  createDocumentMediaProvider,
  createDocumentsContentContainer,
  deriveContainerScope,
} from './documents-container.js';

export {
  documentVersionBasename,
  isMarkdownDocumentPath,
  markdownCompanionDirectory,
  moveFileWithCompanion,
  rewriteDocumentCompanionRefs,
} from './document-companion.js';

export { createVersionCompatibleContentContainer } from './version-compatible-container.js';
export { createDataReferenceContainer } from './data-reference-container.js';

export {
  createArtifactsContentContainer,
  createProjectContentContainer,
} from './artifacts-container.js';

export {
  chooseOutsideInSource,
  importOutsideInDocument,
  isOutsideInMarkdownEditingEnabled,
  relinkMovedOutsideInCompanion,
  relativePath,
  renderOutsideInDocument,
  resolveOutsideInLayout,
  runtimePathForTarget,
  supportsOutsideInMarkdownEditing,
  withOutsideInMetadata,
  withOutsideInMarkdownEditing,
} from './outside-in.js';
export type { OutsideInFormat, OutsideInLayout } from './outside-in.js';
export { isOutsideInInternalPath } from '@bendyline/gezel';

export { importDroppedFiles } from './document-import.js';

export { createDocumentLinkProvider } from './document-link-provider.js';

export { gezelProofingIgnoreStore } from './proofing.js';
export { useProofingCapability } from './useProofingCapability.js';
