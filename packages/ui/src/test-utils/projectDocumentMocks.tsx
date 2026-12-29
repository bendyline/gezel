import { vi } from 'vitest';
import type {
  OutsideInLayout,
  renderOutsideInDocument,
} from '../components/SquisqIntegration/outside-in.js';

export const documentContainerMocks = {
  createArtifacts: vi.fn(() => ({})),
  createMedia: vi.fn(() => ({ dispose: vi.fn<() => void>() })),
  createVersionCompatible: vi.fn((container: unknown) => container),
};

export const outsideInMocks = {
  resolveLayout: vi.fn<(path: string) => OutsideInLayout | null>(() => null),
  chooseSource: vi.fn<() => string | null>(() => null),
  importDocument:
    vi.fn<
      (
        data: ArrayBuffer,
        layout: OutsideInLayout,
      ) => Promise<{
        markdown: string;
        container: { listFiles(): Promise<string[]> };
      }>
    >(),
  createContainer: vi.fn(() => ({})),
};

export const editorMocks = {
  setActiveView: vi.fn<(view: string) => void>(),
  setSelection: vi.fn<(selection: Record<string, number>) => void>(),
  revealLineInCenter: vi.fn<(line: number) => void>(),
  focus: vi.fn<() => void>(),
  getLineCount: vi.fn(() => 20),
  getLineMaxColumn: vi.fn(() => 24),
};

export const squisqEditorMock = {
  EditorShell: ({
    initialMarkdown,
    onChange,
    statusBarSlotRight,
    toolbarSlotRight,
    calcEngineFactory,
    initialView,
    fileName,
    readOnly,
    showFormattingControls,
  }: {
    initialMarkdown?: string;
    onChange?: (source: string) => void;
    statusBarSlotRight?: React.ReactNode;
    toolbarSlotRight?: React.ReactNode;
    calcEngineFactory?: unknown;
    initialView?: string;
    fileName?: string;
    readOnly?: boolean;
    showFormattingControls?: boolean;
  }) => (
    <div
      data-testid="editor"
      data-initial={initialMarkdown}
      data-calc-engine={typeof calcEngineFactory === 'function'}
      data-initial-view={initialView}
      data-file={fileName}
      data-readonly={String(Boolean(readOnly))}
      data-formatting={String(showFormattingControls ?? true)}
    >
      <div data-testid="editor-toolbar-right">{toolbarSlotRight}</div>
      {onChange && (
        <button type="button" data-testid="editor-emit" onClick={() => onChange('edited content')}>
          edit
        </button>
      )}
      <div data-testid="editor-status-bar-right">{statusBarSlotRight}</div>
    </div>
  ),
  useEditorContext: () => ({
    activeView: 'raw',
    setActiveView: editorMocks.setActiveView,
    monacoEditor: {
      getModel: () => ({
        getLineCount: editorMocks.getLineCount,
        getLineMaxColumn: editorMocks.getLineMaxColumn,
      }),
      setSelection: editorMocks.setSelection,
      revealLineInCenter: editorMocks.revealLineInCenter,
      focus: editorMocks.focus,
    },
  }),
  JsonEditor: ({
    onChange,
  }: {
    onChange: (next: Record<string, unknown>) => void;
  }) => (
    <div data-testid="json-editor">
      <button type="button" onClick={() => onChange({ language: 'French' })}>
        Use French
      </button>
      <button type="button" onClick={() => onChange({ language: 'Japanese' })}>
        Use Japanese
      </button>
    </div>
  ),
};

export const squisqIntegrationMock = {
  createDataReferenceContainer: (container: unknown) => container,
  createDocumentsContentContainer: () => ({}),
  createArtifactsContentContainer: documentContainerMocks.createArtifacts,
  createProjectContentContainer: outsideInMocks.createContainer,
  createDocumentMediaProvider: documentContainerMocks.createMedia,
  createVersionCompatibleContentContainer: documentContainerMocks.createVersionCompatible,
  createDocumentLinkProvider: () => async () => [],
  chooseOutsideInSource: outsideInMocks.chooseSource,
  importOutsideInDocument: outsideInMocks.importDocument,
  isOutsideInMarkdownEditingEnabled: () => false,
  isOutsideInInternalPath: () => false,
  relativePath: (from: string, to: string) => `${from}:${to}`,
  renderOutsideInDocument: vi.fn<typeof renderOutsideInDocument>(),
  markdownCompanionDirectory: (path: string) =>
    /\.md$/i.test(path) ? path.replace(/\.md$/i, '_files') : null,
  resolveOutsideInLayout: outsideInMocks.resolveLayout,
  supportsOutsideInMarkdownEditing: () => true,
  runtimePathForTarget: () => '_squisq/squisq-player.js',
  withOutsideInMetadata: (source: string) => source,
  withOutsideInMarkdownEditing: (source: string) => `squisq-updatefrommarkdown: true\n${source}`,
  deriveContainerScope: (p: string) => ({
    root: `${p.replace(/\.[^.]+$/, '')}_files`,
    parentDirectory: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '',
    companionName: `${p.replace(/^.*\//, '').replace(/\.[^.]+$/, '')}_files`,
    primaryDocumentFilename: p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p,
  }),
  documentVersionBasename: (p: string) =>
    (p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p).replace(/\.[^.]+$/, ''),
};

export function resetProjectDocumentMocks() {
  outsideInMocks.resolveLayout.mockReset().mockReturnValue(null);
  outsideInMocks.chooseSource.mockReset().mockReturnValue(null);
  outsideInMocks.importDocument.mockReset();
  outsideInMocks.createContainer.mockReset().mockReturnValue({});
  documentContainerMocks.createArtifacts.mockClear();
  documentContainerMocks.createMedia.mockClear();
  documentContainerMocks.createVersionCompatible.mockClear();
  editorMocks.setActiveView.mockClear();
  editorMocks.setSelection.mockClear();
  editorMocks.revealLineInCenter.mockClear();
  editorMocks.focus.mockClear();
}
