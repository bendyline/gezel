import type { SearchMedia, UnifiedSearchResult } from '@bendyline/gezel';
import { formatKnowledgeUri, mediaSpanLabel } from '@bendyline/gezel';
import {
  type KnowledgeCatalogSource,
  KnowledgeCatalogViewer,
  type KnowledgeDocument,
  type KnowledgeSearchHit,
} from '@bendyline/gezel-app-kit/react';
import '@bendyline/gezel-app-kit/react/styles.css';
import type { KnowledgeCatalogStatus } from '@bendyline/gezel-client';
import type { MediaProvider } from '@bendyline/squisq';
import { LinearDocView, MediaContext } from '@bendyline/squisq-react';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { KnowledgeCatalogMark } from '../components/KnowledgeCatalogMark.js';
import { KnowledgeCatalogsDialog } from '../components/KnowledgeCatalogsDialog.js';
import { gezelChatThemeForMode, gezelReadingSurfaceForMode } from '../components/chat-theme.js';
import { queueComposerPrefill } from '../components/composer-prefill.js';
import { AuthedMediaPreview } from '../components/file-browser/FilePreview.js';
import { navigateToTab } from '../components/nav-actions.js';
import { consumeOpenKnowledge } from '../components/pending-open-knowledge.js';
import {
  useRestoredViewPart,
  useViewLocation,
} from '../components/view-history/ViewHistoryContext.js';
import type { ViewPart } from '../components/view-history/view-history.js';
import { MODEL_INVENTORY_CHANGED_EVENT, changedInventoryKey } from '../model-inventory.js';
import { Select } from '../primitives/index.js';
import { useEffectiveTheme } from '../theme.js';
import { inlineBundledAssets } from './handboek/bundled-assets.js';
import { createKnowledgeMediaProvider } from './knowledge/KnowledgeMediaProvider.js';
import '../styles/knowledge.css';

const CATALOG_KEY = 'gezel:knowledge:catalog';
const DOCUMENT_KEY = 'gezel:knowledge:document';
const EXPANDED_KEY_PREFIX = 'gezel:knowledge:expanded:';
/** The bundled Handboek, which has its own area; Knowledge leads with the person's catalogs. */
const HANDBOEK_CATALOG_ID = 'handboek';

/**
 * Where the Knowledge door last stood, from this browser's storage. A stored
 * Handboek place is not reused here: the Handboek area shares this view, and
 * reading it there made Knowledge open on "What is gezel?" (2026-11-09).
 */
function storedKnowledgeLocation(): KnowledgeLocation | null {
  try {
    const catalogId = window.localStorage.getItem(CATALOG_KEY);
    if (!catalogId || catalogId === HANDBOEK_CATALOG_ID) return null;
    return { catalogId, documentId: window.localStorage.getItem(DOCUMENT_KEY) };
  } catch {
    return null;
  }
}

/** The catalog Knowledge opens on: the person's own first, the Handboek only when it is all there is. */
export function preferredKnowledgeCatalog(
  catalogs: readonly { ref: { catalogId: string } }[],
): string | null {
  const own = catalogs.find((catalog) => catalog.ref.catalogId !== HANDBOEK_CATALOG_ID);
  return (own ?? catalogs[0])?.ref.catalogId ?? null;
}

function readExpandedTopics(catalogId: string): string[] {
  try {
    const raw = window.localStorage.getItem(EXPANDED_KEY_PREFIX + catalogId);
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeExpandedTopics(catalogId: string, ids: readonly string[]): void {
  try {
    window.localStorage.setItem(EXPANDED_KEY_PREFIX + catalogId, JSON.stringify(ids));
  } catch {
    /* private mode */
  }
}

/** A search hit that opens an article; a photo, clip or recording comes with its media. */
interface KnowledgeHit extends KnowledgeSearchHit {
  media?: SearchMedia;
}

/**
 * One catalog as the daemon serves it. `onRead` hears the title of each
 * article, which the view stack names its places by.
 */
function catalogSource(
  catalogId: string,
  onRead: (read: { requested: string; title: string }) => void,
): KnowledgeCatalogSource<KnowledgeHit> {
  return {
    topics: async () => (await api.knowledgeCatalogTopics(catalogId)).topics,
    documents: (request) => api.knowledgeCatalogDocuments(catalogId, request),
    initials: async (topicId) =>
      (await api.knowledgeCatalogDocumentInitials(catalogId, topicId ? { topicId } : {})).initials,
    read: async (documentId) => {
      const document = await api.readKnowledgeDocument(catalogId, documentId);
      onRead({ requested: documentId, title: document.title });
      return document;
    },
    search: async (query) => {
      const { results } = await api.searchKnowledge({
        query,
        maxResults: 20,
        catalogs: [catalogId],
      });
      return results.flatMap(articleHit);
    },
  };
}

function articleHit(result: UnifiedSearchResult): KnowledgeHit[] {
  const { id, documentId, title, snippet, media } = result;
  if (!documentId) return [];
  return [
    {
      id,
      documentId,
      title,
      ...(snippet ? { snippet } : {}),
      ...(media ? { media, note: mediaSpanLabel(media) } : {}),
    },
  ];
}

/** Where the Knowledge view stood, as the view stack keeps it. */
interface KnowledgeLocation {
  catalogId: string;
  documentId: string | null;
}

function knowledgeLocationOf(part: ViewPart | undefined): KnowledgeLocation | null {
  const value = part?.value as Partial<KnowledgeLocation> | undefined;
  if (!value || typeof value.catalogId !== 'string') return null;
  return {
    catalogId: value.catalogId,
    documentId: typeof value.documentId === 'string' ? value.documentId : null,
  };
}

/**
 * The Knowledge browser: installed reference catalogs, read in the app kit's
 * viewer (docs/decisions/0041-catalog-viewer-in-app-kit.md). This view chooses
 * the catalog, keeps the place in the view stack, and adds what only Gezel has:
 * catalog marks, media hits, citations and asking about an article.
 *
 * Document selection stays internal to the view: encyclopedia articles
 * never flood the global navigation model. They are places in the view stack
 * all the same, so Back returns to the article read before, as in a browser.
 */
export function KnowledgeView({ initialCatalogId }: { initialCatalogId?: string } = {}) {
  const [catalogs, setCatalogs] = useState<KnowledgeCatalogStatus[] | null>(null);
  // Back to Knowledge reopens the article it was left on.
  const restoredPart = useRestoredViewPart('knowledge');
  const restored = knowledgeLocationOf(restoredPart);
  // The Handboek area is this view opened on the Handboek. It neither reads
  // nor writes the Knowledge door's remembered place.
  const handboekArea = initialCatalogId === HANDBOEK_CATALOG_ID;
  const [stored] = useState(() => (initialCatalogId ? null : storedKnowledgeLocation()));
  const [selectedCatalogId, setSelectedCatalogId] = useState<string | null>(() => {
    if (restored) return restored.catalogId;
    if (initialCatalogId) return initialCatalogId;
    return stored?.catalogId ?? null;
  });
  const [selectedDocId, setSelectedDocId] = useState<string | null>(() => {
    if (restored) return restored.documentId;
    if (handboekArea) return 'welcome';
    return stored?.documentId ?? null;
  });
  const lastCatalogRef = useRef<string | null>(null);
  const [lastRead, setLastRead] = useState<{ requested: string; title: string } | null>(null);
  // The media hit that opened the current document: shown above the article,
  // a clip or recording starting at the matched moment.
  const [playing, setPlaying] = useState<{ documentId: string; media: SearchMedia } | null>(null);
  // Counts the times another part of Gezel sent the person here, so that the
  // viewer shows the article again even when it is the one already open.
  const [arrivals, setArrivals] = useState(0);
  const [managingCatalogs, setManagingCatalogs] = useState(false);

  // The view stack: an article (or a catalog's front page) is a place.
  // Declared ahead of the effects that correct the selection, so their
  // replaceNext lands on the report it is meant for.
  const catalogName = catalogs?.find((c) => c.ref.catalogId === selectedCatalogId)?.name;
  const docTitle = lastRead && lastRead.requested === selectedDocId ? lastRead.title : undefined;
  const knowledgeLocation = useViewLocation('knowledge', {
    part:
      catalogs && selectedCatalogId
        ? {
            key: `${selectedCatalogId}:${selectedDocId ?? ''}`,
            value: { catalogId: selectedCatalogId, documentId: selectedDocId },
            label: docTitle ?? catalogName ?? selectedCatalogId,
          }
        : null,
    onRestore: (part) => {
      const location = knowledgeLocationOf(part);
      if (!location) return;
      setSelectedCatalogId(location.catalogId);
      setSelectedDocId(location.documentId);
      setPlaying(null);
    },
  });
  const replaceNextLocation = knowledgeLocation.replaceNext;

  // Catalog roster + queued search-intent consumption (mount only).
  useEffect(() => {
    let alive = true;
    const arrive = (intent: { catalogId: string; documentId?: string; media?: SearchMedia }) => {
      setSelectedCatalogId(intent.catalogId);
      if (!intent.documentId) return;
      setSelectedDocId(intent.documentId);
      setPlaying(intent.media ? { documentId: intent.documentId, media: intent.media } : null);
      setArrivals((count) => count + 1);
    };
    const queued = consumeOpenKnowledge();
    if (queued) arrive(queued);
    const refresh = () => {
      api
        .listKnowledgeCatalogs()
        .then((r) => {
          if (!alive) return;
          const mounted = r.catalogs.filter((c) => c.mounted);
          setCatalogs(mounted);
        })
        .catch(() => {
          if (alive) setCatalogs([]);
        });
    };
    refresh();
    const onInventoryChanged = (event: Event) => {
      if (changedInventoryKey(event) === 'knowledge') refresh();
    };
    window.addEventListener(MODEL_INVENTORY_CHANGED_EVENT, onInventoryChanged);
    const onOpenDocument = (e: Event) => {
      const detail = (
        e as CustomEvent<{ catalogId?: string; documentId?: string; media?: SearchMedia }>
      ).detail;
      if (detail?.catalogId) arrive({ ...detail, catalogId: detail.catalogId });
    };
    window.addEventListener('gezel:open-knowledge-document', onOpenDocument);
    return () => {
      alive = false;
      window.removeEventListener(MODEL_INVENTORY_CHANGED_EVENT, onInventoryChanged);
      window.removeEventListener('gezel:open-knowledge-document', onOpenDocument);
    };
  }, []);

  useEffect(() => {
    if (!catalogs || catalogs.some((catalog) => catalog.ref.catalogId === selectedCatalogId))
      return;
    const next = preferredKnowledgeCatalog(catalogs);
    if (next === selectedCatalogId) return;
    if (next) replaceNextLocation(`${next}:`);
    setSelectedCatalogId(next);
    setSelectedDocId(null);
  }, [catalogs, selectedCatalogId, replaceNextLocation]);

  useEffect(() => {
    if (handboekArea) return;
    try {
      if (selectedCatalogId) window.localStorage.setItem(CATALOG_KEY, selectedCatalogId);
      if (selectedDocId) window.localStorage.setItem(DOCUMENT_KEY, selectedDocId);
    } catch {
      /* private mode */
    }
  }, [selectedCatalogId, selectedDocId, handboekArea]);

  // Only the Handboek area opens the Handboek on its welcome article. The
  // Knowledge door lands on a catalog's overview, its list beside an empty
  // reader, rather than in the middle of an article nobody asked for.
  useEffect(() => {
    if (selectedCatalogId === lastCatalogRef.current) return;
    lastCatalogRef.current = selectedCatalogId;
    if (handboekArea && selectedCatalogId === HANDBOEK_CATALOG_ID && !selectedDocId) {
      replaceNextLocation('handboek:welcome');
      setSelectedDocId('welcome');
    }
  }, [handboekArea, selectedCatalogId, selectedDocId, replaceNextLocation]);

  const selectedCatalog = useMemo(
    () => catalogs?.find((c) => c.ref.catalogId === selectedCatalogId) ?? null,
    [catalogs, selectedCatalogId],
  );
  const version = selectedCatalog?.ref.version;
  const source = useMemo(
    () => (selectedCatalogId ? catalogSource(selectedCatalogId, setLastRead) : null),
    [selectedCatalogId],
  );

  // Catalog images resolve through the daemon (bearer-authed, so never a
  // bare <img src>); one provider per mounted catalog version, disposed —
  // blob URLs revoked — when either changes.
  const mediaProvider = useMemo(
    () =>
      selectedCatalogId
        ? createKnowledgeMediaProvider({
            catalogId: selectedCatalogId,
            ...(version ? { version } : {}),
          })
        : null,
    [selectedCatalogId, version],
  );
  const fetchAsset = useCallback(
    (path: string) =>
      api.fetchKnowledgeAsset(selectedCatalogId ?? '', path, version ? { version } : {}),
    [selectedCatalogId, version],
  );
  const providerRef = useRef(mediaProvider);
  useEffect(() => {
    providerRef.current = mediaProvider;
    return () => providerRef.current?.dispose?.();
  }, [mediaProvider]);

  const catalogsDialog = (
    <KnowledgeCatalogsDialog open={managingCatalogs} onOpenChange={setManagingCatalogs} />
  );

  if (catalogs !== null && catalogs.length === 0) {
    return (
      <div className="knowledge-view" data-testid="knowledge-view">
        <div className="knowledge-empty">
          <h2>Knowledge</h2>
          <p className="muted">
            No knowledge catalogs are installed yet. A catalog is a searchable, citable reference
            library — install one and Gezel can look things up and cite its sources.
          </p>
          <button type="button" onClick={() => setManagingCatalogs(true)}>
            Browse knowledge catalogs
          </button>
        </div>
        {catalogsDialog}
      </div>
    );
  }

  const onlyHelp =
    !handboekArea &&
    catalogs?.every((catalog) => catalog.ref.catalogId === HANDBOEK_CATALOG_ID) === true;

  return (
    <div className="knowledge-view" data-testid="knowledge-view">
      {catalogs && selectedCatalog && source && mediaProvider && (
        <KnowledgeCatalogViewer
          key={arrivals}
          catalog={{
            id: selectedCatalog.ref.catalogId,
            publisherId: selectedCatalog.ref.publisherId,
            version: selectedCatalog.ref.version,
            name: selectedCatalog.name ?? selectedCatalog.ref.catalogId,
            ...(selectedCatalog.license ? { license: selectedCatalog.license } : {}),
          }}
          source={source}
          documentId={selectedDocId}
          onOpenDocument={(documentId, hit) => {
            setSelectedDocId(documentId);
            setPlaying(hit?.media ? { documentId, media: hit.media } : null);
          }}
          onOpenCatalogLink={({ publisherId, catalogId, documentId }) => {
            const installed = catalogs.some(
              ({ ref }) => ref.catalogId === catalogId && ref.publisherId === publisherId,
            );
            if (!installed) return;
            setSelectedCatalogId(catalogId);
            setSelectedDocId(documentId);
            setPlaying(null);
          }}
          onOpenSource={(url) => window.open(url, '_blank', 'noopener,noreferrer')}
          header={
            <CatalogHeader
              catalogs={catalogs}
              selected={selectedCatalog}
              onSelect={(catalogId) => {
                setSelectedCatalogId(catalogId);
                setSelectedDocId(null);
              }}
              onAdd={() => setManagingCatalogs(true)}
            />
          }
          overview={
            <div className="knowledge-overview">
              <p className="placeholder">
                Search {selectedCatalog.name ?? 'this catalog'}, or pick a topic or a document on
                the left to read it here. Gezel can look things up in it and cite what it read.
              </p>
              {onlyHelp && (
                <p className="placeholder">
                  Only Gezel Help is here so far. Add a reference catalog, such as a cookbook or a
                  field guide, to look things up in your own subjects.{' '}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setManagingCatalogs(true)}
                  >
                    Browse knowledge catalogs
                  </button>
                </p>
              )}
            </div>
          }
          articleLead={(document) =>
            playing?.documentId === document.id && (
              <figure className="knowledge-reader-media">
                <AuthedMediaPreview
                  kind={playing.media.modality}
                  path={playing.media.assetPath}
                  fetchBlob={fetchAsset}
                  {...(playing.media.startMs === undefined
                    ? {}
                    : { startMs: playing.media.startMs })}
                />
                <figcaption className="muted small">
                  {mediaSpanLabel(playing.media)}
                  {attributionText(playing.media.attribution)}
                </figcaption>
              </figure>
            )
          }
          renderArticle={(document) => (
            <MediaContext.Provider value={mediaProvider}>
              <KnowledgeArticle
                document={document}
                isHandboek={selectedCatalogId === HANDBOEK_CATALOG_ID}
              />
            </MediaContext.Provider>
          )}
          articleActions={(document) => (
            <ArticleActions key={document.id} catalog={selectedCatalog} document={document} />
          )}
          renderHitImage={({ media }) =>
            media?.modality === 'image' && (
              <KnowledgeMediaThumb provider={mediaProvider} path={media.assetPath} />
            )
          }
          initialExpandedTopics={readExpandedTopics(selectedCatalog.ref.catalogId)}
          onExpandedTopicsChange={(ids) => writeExpandedTopics(selectedCatalog.ref.catalogId, ids)}
          labels={VIEWER_LABELS}
        />
      )}
      {catalogsDialog}
    </div>
  );
}

const VIEWER_LABELS = {
  search: 'Search this catalog…',
  updated: (date: string) => `snapshot ${date}`,
};

/**
 * The library being read and, with more than one installed, the choice of
 * another. The add key sits beside whichever of the two comes first.
 */
function CatalogHeader({
  catalogs,
  selected,
  onSelect,
  onAdd,
}: {
  catalogs: readonly KnowledgeCatalogStatus[];
  selected: KnowledgeCatalogStatus;
  onSelect: (catalogId: string) => void;
  onAdd: () => void;
}) {
  const hasPicker = catalogs.length > 1;
  const addKey = (
    <button
      type="button"
      className="gz-key gz-key--icon"
      aria-label="Add knowledge catalogs"
      title="Add knowledge catalogs"
      onClick={onAdd}
      data-testid="knowledge-add-catalog"
    >
      <svg
        width={14}
        height={14}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        focusable="false"
        aria-hidden="true"
      >
        <line x1="12" y1="5" x2="12" y2="19" />
        <line x1="5" y1="12" x2="19" y2="12" />
      </svg>
    </button>
  );
  return (
    <>
      {hasPicker && (
        <div className="knowledge-rail-catalog-row knowledge-rail-catalog-row--picker">
          <Select.Root value={selected.ref.catalogId} onValueChange={onSelect}>
            <Select.Trigger aria-label="Catalog" className="knowledge-catalog-picker">
              <Select.Value />
            </Select.Trigger>
            <Select.Content className="knowledge-catalog-picker-menu" align="start">
              {catalogs.map((c) => {
                const name = c.name ?? c.ref.catalogId;
                return (
                  <Select.Item
                    key={c.ref.catalogId}
                    value={c.ref.catalogId}
                    textValue={name}
                    trailing={
                      c.documents !== undefined ? (
                        <span className="knowledge-catalog-option-count">
                          {c.documents.toLocaleString()}
                        </span>
                      ) : undefined
                    }
                  >
                    <span className="knowledge-catalog-option">
                      <KnowledgeCatalogMark catalog={c} size="sm" />
                      <span className="knowledge-catalog-option-name">{name}</span>
                    </span>
                  </Select.Item>
                );
              })}
            </Select.Content>
          </Select.Root>
          {addKey}
        </div>
      )}
      <div className="knowledge-rail-catalog-row">
        <div className="knowledge-catalog-header">
          <KnowledgeCatalogMark catalog={selected} size="lg" />
          <div className="knowledge-catalog-heading">
            <h2 className="knowledge-catalog-name">{selected.name ?? selected.ref.catalogId}</h2>
            <p className="knowledge-catalog-meta">
              {selected.documents !== undefined && (
                <span>{`${selected.documents.toLocaleString()} documents`}</span>
              )}
              <span>
                {[selected.license, `v${selected.ref.version}`].filter(Boolean).join(' · ')}
              </span>
            </p>
          </div>
        </div>
        {!hasPicker && addKey}
      </div>
    </>
  );
}

/** An article's text in Gezel's reading type. */
function KnowledgeArticle({
  document,
  isHandboek,
}: {
  document: KnowledgeDocument;
  isHandboek: boolean;
}) {
  const effectiveTheme = useEffectiveTheme();
  const doc = useMemo(() => {
    const markdown = isHandboek ? inlineBundledAssets(document.markdown) : document.markdown;
    try {
      return markdownToDoc(parseMarkdown(markdown), { articleId: document.id });
    } catch {
      return null;
    }
  }, [document, isHandboek]);
  if (!doc) return <p className="error small">This document could not be rendered.</p>;
  return (
    <LinearDocView
      doc={doc}
      className="gezel-article-view"
      theme={gezelChatThemeForMode(effectiveTheme)}
      surface={gezelReadingSurfaceForMode(effectiveTheme)}
      imageDisplayMode="inline"
      showCover={false}
      linkSchemes={['knowledge']}
    />
  );
}

function ArticleActions({
  catalog,
  document,
}: {
  catalog: KnowledgeCatalogStatus;
  document: KnowledgeDocument;
}) {
  const [copied, setCopied] = useState(false);
  const { publisherId, catalogId } = catalog.ref;
  const citation = formatKnowledgeUri({ publisherId, catalogId, documentId: document.id });
  const copyCitation = () => {
    void navigator.clipboard?.writeText(citation).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  };
  const askAGezel = () => {
    queueComposerPrefill(
      'default',
      `I'm reading "${document.title}" (${citation}). Can you help me with a question about it?\n\n`,
    );
    navigateToTab({ kind: 'project', id: 'default' });
  };
  return (
    <>
      <button type="button" onClick={copyCitation}>
        {copied ? 'Copied' : 'Copy citation'}
      </button>
      <button type="button" onClick={askAGezel}>
        Ask about this
      </button>
    </>
  );
}

/** A photo hit's thumbnail, resolved through the catalog's media provider (bearer-authed). */
function KnowledgeMediaThumb({ provider, path }: { provider: MediaProvider; path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void provider.resolveUrl(path).then((resolved) => {
      if (alive && resolved.startsWith('blob:')) setUrl(resolved);
    });
    return () => {
      alive = false;
    };
  }, [provider, path]);
  return url ? <img className="knowledge-doc-thumb" src={url} alt="" /> : null;
}

/** ` · CC BY 4.0, Jane Doe` from a media row's attribution, or nothing. */
function attributionText(attribution: Record<string, unknown> | undefined): string {
  if (!attribution) return '';
  const parts = ['license', 'author', 'credit']
    .map((key) => attribution[key])
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
  return parts.length ? ` · ${parts.join(', ')}` : '';
}
