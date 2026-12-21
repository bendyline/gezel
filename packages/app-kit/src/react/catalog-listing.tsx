import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KnowledgeCatalogSource, KnowledgeDocumentSummary } from '../port/catalog-source.js';
import type { KnowledgeViewerLabels } from './catalog-viewer.js';
import {
  type LetterIndexEntry,
  buildLetterIndex,
  letterForDocument,
  showsLetterIndex,
} from './letter-index.js';

const PAGE_SIZE = 50;
/** How far ahead of an edge the next page starts loading. */
const EDGE_PREFETCH_MARGIN = '600px 0px';

type Edge = 'before' | 'after';

/** The run of the listing that is loaded, starting at position `start`. */
interface ListingWindow {
  /** Null while the first page loads. */
  readonly documents: readonly KnowledgeDocumentSummary[] | null;
  readonly start: number;
  readonly total: number;
}

/** What to do with the scroll position once the window it was planned for is on screen. */
type ScrollPlan =
  | { readonly kind: 'top' }
  | { readonly kind: 'row'; readonly documentId: string; readonly block: 'start' | 'reveal' }
  | { readonly kind: 'keep'; readonly scrollHeight: number; readonly scrollTop: number };

const NOTHING_LOADED: ListingWindow = { documents: null, start: 0, total: 0 };

const rowsIn = (scroller: HTMLElement) =>
  Array.from(scroller.querySelectorAll<HTMLElement>('[data-document-id]'));
const rowFor = (scroller: HTMLElement, documentId: string) =>
  rowsIn(scroller).find((row) => row.dataset.documentId === documentId);

/**
 * `start` puts the row at the top. `reveal` centers it, unless it is already
 * in view. Not `scrollIntoView`, which also scrolls everything around the list.
 */
function scrollToRow(scroller: HTMLElement, row: HTMLElement, block: 'start' | 'reveal'): void {
  const view = scroller.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  if (block === 'start') scroller.scrollTop += box.top - view.top;
  else if (box.top < view.top || box.bottom > view.bottom) {
    scroller.scrollTop += box.top - view.top - (scroller.clientHeight - box.height) / 2;
  }
}

export interface CatalogListingProps {
  readonly source: Pick<KnowledgeCatalogSource, 'documents' | 'initials'>;
  readonly topicId: string | null;
  readonly title: string;
  readonly documentId: string | null;
  /** A change brings the open document back into view, as when a narrow layout shows the list again. */
  readonly isShown: boolean;
  readonly labels: KnowledgeViewerLabels;
  readonly onOpen: (documentId: string) => void;
}

/**
 * The documents of a topic as one continuous list. Pages load as either edge
 * comes near, so a jump to a letter or to the open document can start anywhere
 * and scrolling still reaches both ends.
 */
export function CatalogListing(props: CatalogListingProps) {
  const { source, topicId, title, documentId, isShown, labels, onOpen } = props;
  const [listing, setListing] = useState(NOTHING_LOADED);
  const [hasFailed, setHasFailed] = useState(false);
  const [loadingEdges, setLoadingEdges] = useState<ReadonlySet<Edge>>(new Set());
  const [letters, setLetters] = useState<readonly LetterIndexEntry[]>([]);
  const [topIndex, setTopIndex] = useState(0);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const beforeRef = useRef<HTMLButtonElement>(null);
  const afterRef = useRef<HTMLButtonElement>(null);
  const listingRef = useRef(listing);
  listingRef.current = listing;
  const documentIdRef = useRef(documentId);
  documentIdRef.current = documentId;
  // Counts replaced windows, so a page asked for at an edge of the old one is dropped.
  const generation = useRef(0);
  // The last request to replace the window wins.
  const replaceSequence = useRef(0);
  const inFlight = useRef(new Set<Edge>());
  const scrollPlan = useRef<ScrollPlan | null>(null);
  const isFirstTopic = useRef(true);
  const pendingReveal = useRef<string | null>(null);

  const load = useCallback(
    (request: { offset: number; limit?: number } | { around: string }) =>
      source.documents({ ...(topicId ? { topicId } : {}), limit: PAGE_SIZE, ...request }),
    [source, topicId],
  );

  const replaceWindow = useCallback(
    async (
      request: { offset: number } | { around: string },
      plan: (documents: readonly KnowledgeDocumentSummary[]) => ScrollPlan | null,
    ): Promise<boolean> => {
      const sequence = ++replaceSequence.current;
      const page = await load(request);
      if (sequence !== replaceSequence.current) return false;
      const nextPlan = plan(page.documents);
      if (!nextPlan) return false;
      generation.current++;
      scrollPlan.current = nextPlan;
      setListing({
        documents: page.documents,
        start: page.offset ?? ('offset' in request ? request.offset : 0),
        total: page.total,
      });
      return true;
    },
    [load],
  );

  const reveal = useCallback(
    (id: string) => {
      const { documents } = listingRef.current;
      if (!documents) {
        pendingReveal.current = id;
        return;
      }
      const scroller = scrollerRef.current;
      if (documents.some((document) => document.id === id)) {
        const row = scroller && rowFor(scroller, id);
        if (row) scrollToRow(scroller, row, 'reveal');
        return;
      }
      // A document outside this topic is not in the listing. Leave the list where it is.
      void replaceWindow({ around: id }, (page) =>
        page.some((document) => document.id === id)
          ? { kind: 'row', documentId: id, block: 'reveal' }
          : null,
      ).catch(() => {});
    },
    [replaceWindow],
  );
  const revealRef = useRef(reveal);
  revealRef.current = reveal;

  // A new topic starts over. The first one opens at the document being read, to save a jump.
  useEffect(() => {
    generation.current++;
    replaceSequence.current++;
    // The ref too, so that a reveal from this same commit waits instead of reading the old window.
    listingRef.current = NOTHING_LOADED;
    setListing(NOTHING_LOADED);
    setHasFailed(false);
    setTopIndex(0);
    const around = isFirstTopic.current ? documentIdRef.current : null;
    isFirstTopic.current = false;
    let isCurrent = true;
    replaceWindow(around ? { around } : { offset: 0 }, (page) =>
      around && page.some((document) => document.id === around)
        ? { kind: 'row', documentId: around, block: 'reveal' }
        : { kind: 'top' },
    ).catch(() => {
      if (isCurrent) setHasFailed(true);
    });
    return () => {
      isCurrent = false;
    };
  }, [replaceWindow]);

  useEffect(() => {
    let isCurrent = true;
    setLetters([]);
    source.initials?.(topicId ?? undefined).then(
      (initials) => {
        if (isCurrent) setLetters(buildLetterIndex(initials));
      },
      // The list works without its letters.
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [source, topicId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: isShown only says when. A wide layout always shows the list.
  useEffect(() => {
    if (documentId) revealRef.current(documentId);
  }, [documentId, isShown]);

  // Asked for while the listing was loading. It has to be on screen first.
  useEffect(() => {
    const waiting = pendingReveal.current;
    if (!listing.documents || !waiting) return;
    pendingReveal.current = null;
    revealRef.current(waiting);
  }, [listing]);

  const loadEdge = useCallback(
    async (edge: Edge) => {
      const { documents, start, total } = listingRef.current;
      if (!documents || inFlight.current.has(edge)) return;
      const end = start + documents.length;
      if (edge === 'after' ? end >= total : start <= 0) return;
      const offset = edge === 'after' ? end : Math.max(0, start - PAGE_SIZE);
      const asked = generation.current;
      inFlight.current.add(edge);
      setLoadingEdges(new Set(inFlight.current));
      try {
        const page = await load(edge === 'after' ? { offset } : { offset, limit: start - offset });
        if (asked !== generation.current) return;
        const scroller = scrollerRef.current;
        if (edge === 'before' && scroller) {
          // Rows arrive above what is being looked at. Keep that still.
          const { scrollHeight, scrollTop } = scroller;
          scrollPlan.current = { kind: 'keep', scrollHeight, scrollTop };
        }
        setListing(({ documents: loaded, start: from }) => ({
          documents:
            edge === 'after'
              ? [...(loaded ?? []), ...page.documents]
              : [...page.documents, ...(loaded ?? [])],
          start: edge === 'after' ? from : offset,
          // A page with nothing in it ends the list, whatever the total said.
          total: edge === 'after' && page.documents.length === 0 ? offset : page.total,
        }));
      } catch {
        // The button at the edge stays, and a click tries again.
      } finally {
        inFlight.current.delete(edge);
        setLoadingEdges(new Set(inFlight.current));
      }
    },
    [load],
  );

  const measureTop = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const rows = rowsIn(scroller);
    // Positions are fractions of a pixel. A row with less than one left is gone.
    const top = scroller.getBoundingClientRect().top + 1;
    // This runs while scrolling, and a list can hold thousands of rows by then.
    let low = 0;
    let high = rows.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((rows[middle]?.getBoundingClientRect().bottom ?? 0) > top) high = middle;
      else low = middle + 1;
    }
    setTopIndex(low);
  }, []);

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const plan = scrollPlan.current;
    if (!scroller || !plan || !listing.documents) return;
    scrollPlan.current = null;
    if (plan.kind === 'top') scroller.scrollTop = 0;
    else if (plan.kind === 'keep') {
      scroller.scrollTop = plan.scrollTop + scroller.scrollHeight - plan.scrollHeight;
    } else {
      const row = rowFor(scroller, plan.documentId);
      if (row) scrollToRow(scroller, row, plan.block);
    }
    measureTop();
  }, [listing, measureTop]);

  // A new observer for each window reports whether an edge is still near, which
  // is what loads page after page on a tall screen instead of stopping after one.
  useEffect(() => {
    const root = scrollerRef.current;
    if (!root || !listing.documents || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            void loadEdge(entry.target === beforeRef.current ? 'before' : 'after');
          }
        }
      },
      { root, rootMargin: EDGE_PREFETCH_MARGIN },
    );
    if (beforeRef.current) observer.observe(beforeRef.current);
    if (afterRef.current) observer.observe(afterRef.current);
    return () => observer.disconnect();
  }, [listing, loadEdge]);

  const frame = useRef<number | null>(null);
  const onScroll = () => {
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null;
      measureTop();
    });
  };
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const jumpTo = (offset: number) => {
    const scroller = scrollerRef.current;
    const loaded = listing.documents?.[offset - listing.start];
    const row = loaded && scroller && rowFor(scroller, loaded.id);
    if (row) {
      scrollToRow(scroller, row, 'start');
      measureTop();
      return;
    }
    void replaceWindow({ offset }, ([first]) =>
      first ? { kind: 'row', documentId: first.id, block: 'start' } : { kind: 'top' },
    ).catch(() => {});
  };

  const { documents, start, total } = listing;
  const end = start + (documents?.length ?? 0);
  const topDocument = documents?.[topIndex];
  const currentLetter = topDocument ? letterForDocument(topDocument) : null;

  return (
    <>
      <h3 className="gk-viewer-list-title">{title}</h3>
      {hasFailed && (
        <p className="gk-hint gk-hint--error" role="alert">
          {labels.listFailed}
        </p>
      )}
      <div className="gk-viewer-list">
        {documents && showsLetterIndex(letters, total, PAGE_SIZE) && (
          <nav className="gk-viewer-letters" aria-label={labels.letters}>
            {letters.map(({ letter, offset }) => (
              <button
                key={letter}
                type="button"
                className="gk-viewer-letter"
                disabled={offset === null}
                aria-current={letter === currentLetter ? 'true' : undefined}
                aria-label={letter === '#' ? labels.symbols : letter}
                onClick={() => {
                  if (offset !== null) jumpTo(offset);
                }}
              >
                {letter}
              </button>
            ))}
          </nav>
        )}
        <div className="gk-viewer-scroll" ref={scrollerRef} onScroll={onScroll}>
          {documents && start > 0 && (
            <button
              ref={beforeRef}
              type="button"
              className="gk-button gk-viewer-more"
              disabled={loadingEdges.has('before')}
              onClick={() => void loadEdge('before')}
            >
              {loadingEdges.has('before') ? labels.loading : labels.earlier(start)}
            </button>
          )}
          <ul className="gk-viewer-rows">
            {documents?.map((document) => (
              <li key={document.id} data-document-id={document.id}>
                <DocumentRow
                  title={document.title}
                  detail={document.summary}
                  isOpen={document.id === documentId}
                  onOpen={() => onOpen(document.id)}
                />
              </li>
            ))}
          </ul>
          {documents && end < total && (
            <button
              ref={afterRef}
              type="button"
              className="gk-button gk-viewer-more"
              disabled={loadingEdges.has('after')}
              onClick={() => void loadEdge('after')}
            >
              {loadingEdges.has('after') ? labels.loading : labels.more(total - end)}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export interface DocumentRowProps {
  readonly title: string;
  readonly note?: string | undefined;
  readonly detail?: string | null | undefined;
  readonly image?: ReactNode;
  readonly isOpen: boolean;
  readonly onOpen: () => void;
}

export function DocumentRow({ title, note, detail, image, isOpen, onOpen }: DocumentRowProps) {
  return (
    <button
      type="button"
      className="gk-viewer-row"
      aria-current={isOpen ? 'true' : undefined}
      onClick={onOpen}
    >
      {image}
      <span className="gk-viewer-row-text">
        <span className="gk-viewer-row-title">{title}</span>
        {note && <span className="gk-viewer-row-detail">{note}</span>}
        {detail && <span className="gk-viewer-row-detail">{detail}</span>}
      </span>
    </button>
  );
}
