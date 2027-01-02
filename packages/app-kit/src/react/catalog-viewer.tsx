import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type KnowledgeCatalogInfo,
  type KnowledgeCatalogLink,
  type KnowledgeCatalogSource,
  type KnowledgeDocument,
  type KnowledgeField,
  type KnowledgeFieldValue,
  type KnowledgeSearchHit,
  type KnowledgeTopic,
  parseKnowledgeLink,
} from '../port/catalog-source.js';
import { CatalogListing, DocumentRow } from './catalog-listing.js';

const SEARCH_DELAY_MS = 250;

export interface KnowledgeViewerLabels {
  readonly topics: string;
  readonly documents: string;
  readonly article: string;
  readonly allDocuments: string;
  readonly search: string;
  readonly results: string;
  readonly searching: string;
  readonly noResults: (query: string) => string;
  readonly searchFailed: string;
  readonly expand: (topic: string) => string;
  readonly collapse: (topic: string) => string;
  readonly letters: string;
  /** The name of the `#` in the letters. */
  readonly symbols: string;
  readonly loading: string;
  readonly earlier: (count: number) => string;
  readonly more: (count: number) => string;
  readonly topicsFailed: string;
  readonly listFailed: string;
  readonly articleFailed: string;
  readonly articleMissing: string;
  /** Shown before an article is open, unless the app has an `overview`. */
  readonly overview: (catalog: string) => string;
  readonly updated: (date: string) => string;
  readonly openSource: string;
  readonly documentCount: (count: number) => string;
  /** The two values of a yes-or-no field, and a field an article says it has nothing for. */
  readonly yes: string;
  readonly no: string;
  readonly none: string;
}

export const DEFAULT_KNOWLEDGE_VIEWER_LABELS: KnowledgeViewerLabels = Object.freeze({
  topics: 'Topics',
  documents: 'Documents',
  article: 'Article',
  allDocuments: 'All documents',
  search: 'Search',
  results: 'Search results',
  searching: 'Searching…',
  noResults: (query: string) => `No results for “${query}”.`,
  searchFailed: 'The search did not work. Try again.',
  expand: (topic: string) => `Expand ${topic}`,
  collapse: (topic: string) => `Collapse ${topic}`,
  letters: 'Jump to letter',
  symbols: 'Numbers and symbols',
  loading: 'Loading…',
  earlier: (count: number) => `Show earlier (${count.toLocaleString()})`,
  more: (count: number) => `Show more (${count.toLocaleString()} left)`,
  topicsFailed: 'The topics could not be loaded.',
  listFailed: 'The documents could not be loaded.',
  articleFailed: 'This article could not be opened.',
  articleMissing: 'This article is not in the catalog.',
  overview: (catalog: string) => `Search ${catalog}, or choose something to read.`,
  updated: (date: string) => `as of ${date}`,
  openSource: 'Open source',
  documentCount: (count: number) =>
    `${count.toLocaleString()} ${count === 1 ? 'document' : 'documents'}`,
  yes: 'Yes',
  no: 'No',
  none: 'None',
});

export interface KnowledgeCatalogViewerProps<Hit extends KnowledgeSearchHit = KnowledgeSearchHit> {
  readonly catalog: KnowledgeCatalogInfo;
  /** Keep the same object between renders. A new one loads everything again. */
  readonly source: KnowledgeCatalogSource<Hit>;
  /** The open article. The app holds it, so that it can be linked to and gone back to. */
  readonly documentId: string | null;
  /** `hit` is the search result that was opened, if it was one. */
  readonly onOpenDocument: (documentId: string, hit?: Hit) => void;
  /**
   * Draw an article's Markdown. The kit brings no renderer, so the app decides
   * what an article may do: which links work, and whether images may load.
   * Render `knowledge:` links as links, and the viewer follows them. The
   * Markdown comes without a first heading that only repeats the title.
   */
  readonly renderArticle: (document: KnowledgeDocument) => ReactNode;
  /** An article linked to another catalog. Without this, such a link does nothing. */
  readonly onOpenCatalogLink?: (link: KnowledgeCatalogLink) => void;
  /** Open an article's original address. Without this, the address is shown as text. */
  readonly onOpenSource?: (url: string) => void;
  /** In place of the catalog's name and facts: a choice of catalogs, or news about an update. */
  readonly header?: ReactNode;
  /** In place of an article while none is open. */
  readonly overview?: ReactNode;
  /** More buttons for an article, such as to ask a model about it. */
  readonly articleActions?: (document: KnowledgeDocument) => ReactNode;
  /** Above an article's text, such as the recording that a search found in it. */
  readonly articleLead?: (document: KnowledgeDocument) => ReactNode;
  /** A picture beside a search result. */
  readonly renderHitImage?: (hit: Hit) => ReactNode;
  /** The topics that start unfolded, for an app that remembers them. */
  readonly initialExpandedTopics?: readonly string[];
  readonly onExpandedTopicsChange?: (topicIds: readonly string[]) => void;
  readonly labels?: Partial<KnowledgeViewerLabels>;
}

/**
 * Browse, search and read one knowledge catalog. Needs no `<AiProvider>`, no
 * model and no network of its own: everything comes from `source`.
 */
export function KnowledgeCatalogViewer<Hit extends KnowledgeSearchHit = KnowledgeSearchHit>(
  props: KnowledgeCatalogViewerProps<Hit>,
) {
  const { publisherId, id, version } = props.catalog;
  // Another catalog, or another version of this one, starts afresh.
  return <CatalogViewer key={`${publisherId}/${id}@${version}`} {...props} />;
}

/** A narrow viewer shows one of its three parts at a time. */
type Pane = 'topics' | 'documents' | 'article';

function CatalogViewer<Hit extends KnowledgeSearchHit>(props: KnowledgeCatalogViewerProps<Hit>) {
  const { catalog, source, documentId, onOpenDocument } = props;
  const labels = { ...DEFAULT_KNOWLEDGE_VIEWER_LABELS, ...props.labels };
  const [topics, setTopics] = useState<readonly KnowledgeTopic[]>([]);
  const [haveTopicsFailed, setHaveTopicsFailed] = useState(false);
  const [topicId, setTopicId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [pane, setPane] = useState<Pane>(documentId ? 'article' : 'topics');
  const search = useSearch(source, query.trim());
  const fields = useFields(source);

  useEffect(() => {
    let isCurrent = true;
    setHaveTopicsFailed(false);
    source.topics().then(
      (found) => {
        if (isCurrent) setTopics(found);
      },
      () => {
        if (isCurrent) setHaveTopicsFailed(true);
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [source]);

  useEffect(() => {
    setPane(documentId ? 'article' : 'topics');
  }, [documentId]);

  const topicNames = useMemo(() => new Map(topics.map(({ id, name }) => [id, name])), [topics]);
  const chooseTopic = (id: string | null) => {
    setTopicId(id);
    setQuery('');
    setPane('documents');
  };
  const open = (id: string, hit?: Hit) => {
    onOpenDocument(id, hit);
    // Here too: opening the article that is already open changes nothing else.
    setPane('article');
  };

  const facts = [
    catalog.documents === undefined ? null : labels.documentCount(catalog.documents),
    catalog.license,
    catalog.version,
  ].filter(Boolean);

  return (
    <div className="gk-viewer">
      <div className="gk-viewer-panes" data-pane={pane}>
        <nav className="gk-viewer-topics" aria-label={labels.topics}>
          {props.header ?? (
            <div>
              <h2 className="gk-viewer-name">{catalog.name}</h2>
              <p className="gk-hint">{facts.join(' · ')}</p>
            </div>
          )}
          <input
            type="search"
            className="gk-viewer-search"
            placeholder={labels.search}
            aria-label={labels.search}
            value={query}
            onChange={({ target }) => {
              setQuery(target.value);
              if (target.value.trim()) setPane('documents');
            }}
          />
          {haveTopicsFailed && (
            <p className="gk-hint gk-hint--error" role="alert">
              {labels.topicsFailed}
            </p>
          )}
          <TopicTree
            topics={topics}
            topicId={topicId}
            labels={labels}
            initialExpanded={props.initialExpandedTopics}
            onExpandedChange={props.onExpandedTopicsChange}
            onChoose={chooseTopic}
          />
        </nav>

        <section className="gk-viewer-documents" aria-label={labels.documents}>
          <BackButton label={labels.topics} isFirst onClick={() => setPane('topics')} />
          {search ? (
            <>
              <h3 className="gk-viewer-list-title">{labels.results}</h3>
              <SearchResults
                {...{ search, labels, documentId }}
                renderImage={props.renderHitImage}
                onOpen={(hit) => open(hit.documentId, hit)}
              />
            </>
          ) : (
            <CatalogListing
              source={source}
              topicId={topicId}
              title={(topicId && topicNames.get(topicId)) || labels.allDocuments}
              documentId={documentId}
              isShown={pane === 'documents'}
              labels={labels}
              onOpen={open}
            />
          )}
        </section>

        <Article
          {...props}
          labels={labels}
          fields={fields}
          topicNames={topicNames}
          onOpenDocument={open}
          onBack={() => setPane('documents')}
        />
      </div>
    </div>
  );
}

function BackButton(props: { label: string; isFirst?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`gk-button gk-viewer-back${props.isFirst ? ' gk-viewer-back--topics' : ''}`}
      onClick={props.onClick}
    >
      <span aria-hidden="true">← </span>
      {props.label}
    </button>
  );
}

// ── topics ───────────────────────────────────────────────────────────

interface TopicTreeProps {
  readonly topics: readonly KnowledgeTopic[];
  readonly topicId: string | null;
  readonly labels: KnowledgeViewerLabels;
  readonly initialExpanded: readonly string[] | undefined;
  readonly onExpandedChange: ((topicIds: readonly string[]) => void) | undefined;
  readonly onChoose: (topicId: string | null) => void;
}

function TopicTree(props: TopicTreeProps) {
  const { topics, topicId, labels, onChoose } = props;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(props.initialExpanded));
  const listId = useId();
  const children = useMemo(() => childrenByParent(topics), [topics]);
  const isNested = children.size > 1;

  const setIsExpanded = (id: string, isExpanded: boolean) => {
    if (expanded.has(id) === isExpanded) return;
    const next = new Set(expanded);
    if (isExpanded) next.add(id);
    else next.delete(id);
    setExpanded(next);
    props.onExpandedChange?.([...next]);
  };

  const list = (parentId: string | null) => (
    <ul className="gk-viewer-tree" id={`${listId}-${parentId ?? ''}`}>
      {parentId === null && (
        <li>
          <div className="gk-viewer-topic-line" data-current={topicId === null}>
            {isNested && <span className="gk-viewer-toggle" />}
            <button
              type="button"
              className="gk-viewer-topic"
              aria-current={topicId === null ? 'true' : undefined}
              onClick={() => onChoose(null)}
            >
              {labels.allDocuments}
            </button>
          </div>
        </li>
      )}
      {children.get(parentId)?.map((topic) => {
        const isExpanded = expanded.has(topic.id);
        const hasChildren = children.has(topic.id);
        return (
          <li key={topic.id}>
            <div className="gk-viewer-topic-line" data-current={topic.id === topicId}>
              {hasChildren ? (
                <button
                  type="button"
                  className="gk-viewer-toggle"
                  aria-expanded={isExpanded}
                  aria-controls={isExpanded ? `${listId}-${topic.id}` : undefined}
                  aria-label={isExpanded ? labels.collapse(topic.name) : labels.expand(topic.name)}
                  onClick={() => setIsExpanded(topic.id, !isExpanded)}
                >
                  <Chevron />
                </button>
              ) : (
                isNested && <span className="gk-viewer-toggle" />
              )}
              <button
                type="button"
                className="gk-viewer-topic"
                aria-current={topic.id === topicId ? 'true' : undefined}
                onClick={() => {
                  // To choose a shelf is to ask what is on it. Only the chevron closes it.
                  if (hasChildren) setIsExpanded(topic.id, true);
                  onChoose(topic.id);
                }}
              >
                <span>{topic.name}</span>
                <span className="gk-viewer-count">{topic.totalDocumentCount.toLocaleString()}</span>
              </button>
            </div>
            {hasChildren && isExpanded && list(topic.id)}
          </li>
        );
      })}
    </ul>
  );
  return list(null);
}

/** Topics under their parent, in the order given. A parent that does not exist counts as none. */
function childrenByParent(
  topics: readonly KnowledgeTopic[],
): ReadonlyMap<string | null, readonly KnowledgeTopic[]> {
  const ids = new Set(topics.map(({ id }) => id));
  const children = new Map<string | null, KnowledgeTopic[]>();
  for (const topic of topics) {
    const parentId = topic.parentId !== null && ids.has(topic.parentId) ? topic.parentId : null;
    const siblings = children.get(parentId);
    if (siblings) siblings.push(topic);
    else children.set(parentId, [topic]);
  }
  return children;
}

function Chevron() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="9 6 15 12 9 18" />
    </svg>
  );
}

// ── search ───────────────────────────────────────────────────────────

interface Search<Hit> {
  readonly query: string;
  /** Null until the answer arrives. */
  readonly hits: readonly Hit[] | 'failed' | null;
}

/** Null while there is nothing to search for. */
function useSearch<Hit extends KnowledgeSearchHit>(
  source: KnowledgeCatalogSource<Hit>,
  query: string,
): Search<Hit> | null {
  const [answer, setAnswer] = useState<Search<Hit> | null>(null);
  useEffect(() => {
    if (!query) return;
    let isCurrent = true;
    const answerWith = (hits: Search<Hit>['hits']) => {
      if (isCurrent) setAnswer({ query, hits });
    };
    const timer = setTimeout(() => {
      source.search(query).then(answerWith, () => answerWith('failed'));
    }, SEARCH_DELAY_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [source, query]);
  if (!query) return null;
  return answer?.query === query ? answer : { query, hits: null };
}

interface SearchResultsProps<Hit> {
  readonly search: Search<Hit>;
  readonly documentId: string | null;
  readonly labels: KnowledgeViewerLabels;
  readonly renderImage: ((hit: Hit) => ReactNode) | undefined;
  readonly onOpen: (hit: Hit) => void;
}

function SearchResults<Hit extends KnowledgeSearchHit>(props: SearchResultsProps<Hit>) {
  const { documentId, labels } = props;
  const { query, hits } = props.search;
  if (hits === 'failed') {
    return (
      <p className="gk-hint gk-hint--error" role="alert">
        {labels.searchFailed}
      </p>
    );
  }
  if (!hits?.length) {
    return <output className="gk-hint">{hits ? labels.noResults(query) : labels.searching}</output>;
  }
  return (
    <div className="gk-viewer-scroll">
      <ul className="gk-viewer-rows">
        {hits.map((hit) => (
          <li key={hit.id}>
            <DocumentRow
              title={hit.title}
              note={hit.note}
              detail={hit.snippet}
              image={props.renderImage?.(hit)}
              isOpen={hit.documentId === documentId}
              onOpen={() => props.onOpen(hit)}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── article ──────────────────────────────────────────────────────────

interface ArticleProps
  extends Pick<
    KnowledgeCatalogViewerProps,
    | 'catalog'
    | 'documentId'
    | 'renderArticle'
    | 'onOpenCatalogLink'
    | 'onOpenSource'
    | 'overview'
    | 'articleActions'
    | 'articleLead'
  > {
  readonly source: Pick<KnowledgeCatalogSource, 'read'>;
  readonly onOpenDocument: (documentId: string) => void;
  readonly labels: KnowledgeViewerLabels;
  readonly fields: readonly KnowledgeField[];
  readonly topicNames: ReadonlyMap<string, string>;
  readonly onBack: () => void;
}

function Article(props: ArticleProps) {
  const { catalog, labels, onOpenSource } = props;
  const { document, problem, isLoading } = useDocument(props.source, props.documentId);
  const scrollerRef = useRef<HTMLElement>(null);
  const shownId = document?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another article starts at its top
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [shownId]);

  // A catalog can have several sources, so what an article says of itself comes first.
  const { license = catalog.license, text, notice } = document?.attribution ?? {};
  const rights = [license, text ?? notice].filter(Boolean).join(' · ');
  const followLink = (event: MouseEvent) => {
    const href = (event.target as Element).closest('a[href]')?.getAttribute('href');
    const link = href ? parseKnowledgeLink(href) : null;
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    if (link.publisherId === catalog.publisherId && link.catalogId === catalog.id) {
      props.onOpenDocument(link.documentId);
    } else props.onOpenCatalogLink?.(link);
  };

  return (
    <section
      ref={scrollerRef}
      className="gk-viewer-article"
      aria-label={labels.article}
      aria-busy={isLoading}
    >
      <BackButton label={labels.documents} onClick={props.onBack} />
      {document ? (
        <>
          <header>
            <h2 className="gk-viewer-title">{document.title}</h2>
            <p className="gk-hint">
              {[
                props.topicNames.get(document.topicId),
                document.sourceUpdatedAt && labels.updated(document.sourceUpdatedAt.slice(0, 10)),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <FieldValues document={document} fields={props.fields} labels={labels} />
          </header>
          {props.articleLead?.(document)}
          <div className="gk-viewer-body" onClickCapture={followLink}>
            {props.renderArticle(document)}
          </div>
          {(rights || document.sourceUrl || props.articleActions) && (
            <footer className="gk-viewer-footer">
              <span>{rights}</span>
              {document.sourceUrl && !onOpenSource && <span>{document.sourceUrl}</span>}
              <span className="gk-actions">
                {document.sourceUrl && onOpenSource && (
                  <button
                    type="button"
                    className="gk-button"
                    onClick={() => onOpenSource(document.sourceUrl as string)}
                  >
                    {labels.openSource}
                  </button>
                )}
                {props.articleActions?.(document)}
              </span>
            </footer>
          )}
        </>
      ) : problem ? (
        <p className="gk-viewer-overview gk-hint--error" role="alert">
          {problem === 'missing' ? labels.articleMissing : labels.articleFailed}
        </p>
      ) : (
        !isLoading && (
          <div className="gk-viewer-overview">
            {props.overview ?? <p className="gk-hint">{labels.overview(catalog.name)}</p>}
          </div>
        )
      )}
    </section>
  );
}

interface FieldValuesProps {
  readonly document: KnowledgeDocument;
  readonly fields: readonly KnowledgeField[];
  readonly labels: KnowledgeViewerLabels;
}

/** What the article says of the catalog's fields. One it says nothing of is not shown as empty. */
function FieldValues({ document, fields, labels }: FieldValuesProps) {
  const stated = fields.flatMap((field) => {
    const value = document.fields?.[field.id];
    return value === undefined ? [] : [{ field, values: [value].flat() }];
  });
  if (!stated.length) return null;
  const text = (field: KnowledgeField, value: KnowledgeFieldValue) =>
    typeof value === 'boolean'
      ? value
        ? labels.yes
        : labels.no
      : typeof value === 'number'
        ? value.toLocaleString(undefined, { maximumFractionDigits: 20 })
        : (field.values?.find(({ id }) => id === value)?.name ?? value);
  return (
    <dl className="gk-viewer-fields">
      {stated.map(({ field, values }) => (
        <div key={field.id}>
          <dt>{field.name}</dt>
          <dd>{values.map((value) => text(field, value)).join(', ') || labels.none}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Empty until they are known, and when they cannot be: an article reads well without them. */
function useFields(source: Pick<KnowledgeCatalogSource, 'fields'>): readonly KnowledgeField[] {
  const [fields, setFields] = useState<readonly KnowledgeField[]>([]);
  useEffect(() => {
    let isCurrent = true;
    setFields([]);
    source.fields?.().then(
      (found) => {
        if (isCurrent) setFields(found);
      },
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [source]);
  return fields;
}

interface OpenDocument {
  /** The last one stays until the next has loaded, so that the page does not flash. */
  readonly document: KnowledgeDocument | null;
  readonly problem: 'missing' | 'failed' | null;
  readonly isLoading: boolean;
}

const NOTHING_OPEN: OpenDocument = { document: null, problem: null, isLoading: false };

function useDocument(
  source: Pick<KnowledgeCatalogSource, 'read'>,
  documentId: string | null,
): OpenDocument {
  const [open, setOpen] = useState<OpenDocument>(
    documentId ? { ...NOTHING_OPEN, isLoading: true } : NOTHING_OPEN,
  );
  useEffect(() => {
    if (!documentId) {
      setOpen(NOTHING_OPEN);
      return;
    }
    let isCurrent = true;
    const finish = (document: KnowledgeDocument | null, problem: OpenDocument['problem']) => {
      if (isCurrent) setOpen({ document, problem, isLoading: false });
    };
    setOpen((current) => ({ ...current, isLoading: true }));
    source.read(documentId).then(
      (found) => {
        if (!found) return finish(null, 'missing');
        const markdown = withoutRepeatedTitle(found.markdown, found.title);
        finish({ ...found, markdown }, null);
      },
      () => finish(null, 'failed'),
    );
    return () => {
      isCurrent = false;
    };
  }, [source, documentId]);
  return open;
}

const FIRST_HEADING =
  /^(\s*(?:---\r?\n[\s\S]*?\r?\n---\r?\n)?\s*)#[ \t]+([^\r\n]*)(?:\r?\n(?:[ \t]*\r?\n)*|$)/;

/**
 * The viewer shows the title, so an article that opens with the same heading
 * would show it twice. Front matter before the heading stays.
 */
export function withoutRepeatedTitle(markdown: string, title: string): string {
  const [start, before = '', heading = ''] = FIRST_HEADING.exec(markdown) ?? [];
  if (start === undefined || comparable(heading) !== comparable(title)) return markdown;
  return before + markdown.slice(start.length);
}

function comparable(text: string): string {
  return text
    .toLowerCase()
    .replace(/[*_`]/g, '')
    .replace(/[\s.!?:#]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}
