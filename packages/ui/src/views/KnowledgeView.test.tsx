import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'light' }));

// jsdom can't drive squisq's layout machinery — the view's own logic
// (catalog roster, topic tree, doc list, search, provenance) is the target.
vi.mock('@bendyline/squisq-react', () => ({
  LinearDocView: ({ doc }: { doc: unknown }) => (
    <div data-testid="linear-doc-view">
      {doc ? 'doc' : 'no-doc'}
      <a href="knowledge://gezel-tests/shop-notes/shellac">See shellac</a>
      <a href="https://example.test/outside">Outside</a>
    </div>
  ),
  MediaContext: { Provider: ({ children }: { children: unknown }) => <>{children}</> },
}));

const { KnowledgeView } = await import('./KnowledgeView.js');
const { api } = await import('../api.js');

const CATALOG = {
  ref: {
    publisherId: 'gezel-tests',
    catalogId: 'shop-notes',
    version: '1.0.0',
    contentDigest: 'a'.repeat(64),
    storageScope: 'user' as const,
  },
  enabled: true,
  addedAt: '2026-01-01T00:00:00.000Z',
  mounted: true,
  name: 'Shop Notes',
  license: 'MIT',
  documents: 2,
  source: 'file' as const,
  updateAvailable: false,
};

const TOPICS = [
  {
    id: 'joinery',
    parentId: null,
    name: 'Joinery',
    description: null,
    sortKey: 'joinery',
    documentCount: 1,
    totalDocumentCount: 2,
  },
  {
    id: 'dovetail-work',
    parentId: 'joinery',
    name: 'Dovetail work',
    description: null,
    sortKey: 'dovetail',
    documentCount: 1,
    totalDocumentCount: 1,
  },
];

const DOC_META = {
  id: 'dovetails',
  title: 'Dovetail Joints',
  slug: 'dovetails',
  summary: 'Interlocking corners.',
  language: 'en',
  topicId: 'joinery',
  sourceUrl: 'https://example.test/dovetails',
  sourceRevision: null,
  sourceUpdatedAt: '2026-01-01T00:00:00.000Z',
  attribution: null,
  ordinal: null,
  meta: null,
};

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({ catalogs: [CATALOG] });
  vi.mocked(api.knowledgeCatalogTopics).mockResolvedValue({ topics: TOPICS });
  vi.mocked(api.knowledgeCatalogDocuments).mockResolvedValue({
    documents: [DOC_META],
    total: 1,
  });
  vi.mocked(api.readKnowledgeDocument).mockResolvedValue({
    ...DOC_META,
    markdown: '# Dovetail Joints\n\nTails and pins.',
  });
  vi.mocked(api.searchKnowledge).mockResolvedValue({ results: [] });
});

/** Which part a narrow window shows: the topics, the documents or the article. */
const shownPane = () =>
  screen.getByTestId('knowledge-view').querySelector<HTMLElement>('.gk-viewer-panes')?.dataset.pane;

describe('KnowledgeView', () => {
  it('renders the catalog TOC and opens a document with provenance', async () => {
    render(<KnowledgeView />);
    expect(await screen.findByRole('heading', { name: 'Shop Notes' })).toBeInTheDocument();
    expect(await screen.findByText('Joinery')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Joinery' }));
    expect(await screen.findByText('Dovetail work')).toBeInTheDocument();

    fireEvent.click(await screen.findByText('Dovetail Joints'));
    await waitFor(() =>
      expect(api.readKnowledgeDocument).toHaveBeenCalledWith('shop-notes', 'dovetails'),
    );
    expect(await screen.findByTestId('linear-doc-view')).toHaveTextContent('doc');
    expect(screen.getByRole('button', { name: 'Copy citation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open source' })).toBeInTheDocument();
  });

  it('search answers the keystroke and lists cited results', async () => {
    vi.mocked(api.searchKnowledge).mockResolvedValue({
      results: [
        {
          kind: 'knowledge',
          id: 'knowledge:shop-notes:abc',
          title: 'Dovetail Joints',
          snippet: 'Tails and pins interlock…',
          documentId: 'dovetails',
          catalogId: 'shop-notes',
          uri: 'knowledge://gezel-tests/shop-notes/dovetails',
          relevance: 0.8,
          tier: 'strong',
          score: 296,
        },
      ],
    });
    render(<KnowledgeView />);
    const box = await screen.findByLabelText('Search this catalog…');
    fireEvent.change(box, { target: { value: 'dovetail' } });
    expect(await screen.findByText('Search results')).toBeInTheDocument();
    await waitFor(() => expect(api.searchKnowledge).toHaveBeenCalled());
    expect(await screen.findByText('Tails and pins interlock…')).toBeInTheDocument();
  });

  it('opens a photo hit on its photo, and the next article without it', async () => {
    vi.mocked(api.fetchKnowledgeAsset).mockResolvedValue(new Blob(['webp']));
    vi.mocked(api.searchKnowledge).mockResolvedValue({
      results: [
        {
          kind: 'knowledge',
          id: 'knowledge:shop-notes:photo',
          title: 'Dovetail Joints',
          snippet: 'Tails laid out',
          documentId: 'dovetails',
          catalogId: 'shop-notes',
          uri: 'knowledge://gezel-tests/shop-notes/dovetails',
          relevance: 0.8,
          tier: 'strong',
          score: 296,
          media: {
            modality: 'image',
            assetPath: 'assets/tails.webp',
            mimeType: 'image/webp',
            attribution: { license: 'CC BY 4.0' },
          },
        },
      ],
    });
    const { container } = render(<KnowledgeView />);
    fireEvent.change(await screen.findByLabelText('Search this catalog…'), {
      target: { value: 'tails' },
    });
    expect(await screen.findByText('Photo')).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector('.knowledge-doc-thumb')).not.toBeNull());

    fireEvent.click(screen.getByText('Tails laid out'));
    expect(await screen.findByText('Photo · CC BY 4.0')).toBeInTheDocument();
    fireEvent.click(screen.getByText('See shellac'));
    await waitFor(() => expect(screen.queryByText('Photo · CC BY 4.0')).not.toBeInTheDocument());
  });

  it('shows the article again when another part of Gezel opens the one already open', async () => {
    render(<KnowledgeView />);
    fireEvent.click(await screen.findByText('Dovetail Joints'));
    expect(await screen.findByTestId('linear-doc-view')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
    expect(shownPane()).toBe('documents');
    act(() => {
      window.dispatchEvent(
        new CustomEvent('gezel:open-knowledge-document', {
          detail: { catalogId: 'shop-notes', documentId: 'dovetails' },
        }),
      );
    });
    await waitFor(() => expect(shownPane()).toBe('article'));
    expect(await screen.findByTestId('linear-doc-view')).toBeInTheDocument();
  });

  it('shows subtree totals on topic rows', async () => {
    render(<KnowledgeView />);
    const joinery = (await screen.findByText('Joinery')).closest('button');
    expect(joinery).toHaveTextContent('2');
    fireEvent.click(screen.getByRole('button', { name: 'Expand Joinery' }));
    const shelf = (await screen.findByText('Dovetail work')).closest('button');
    expect(shelf).toHaveTextContent('1');
  });

  it('folds parent topics behind a chevron and remembers what was open', async () => {
    const { unmount } = render(<KnowledgeView />);
    await screen.findByText('Joinery');
    expect(screen.queryByText('Dovetail work')).not.toBeInTheDocument();

    const expand = screen.getByRole('button', { name: 'Expand Joinery' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(await screen.findByText('Dovetail work')).toBeInTheDocument();
    const collapse = screen.getByRole('button', { name: 'Collapse Joinery' });
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(collapse.getAttribute('aria-controls') ?? '')).toContainElement(
      screen.getByText('Dovetail work'),
    );
    expect(screen.queryByRole('button', { name: 'Expand Dovetail work' })).not.toBeInTheDocument();
    unmount();

    render(<KnowledgeView />);
    expect(await screen.findByText('Dovetail work')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Joinery' }));
    expect(screen.queryByText('Dovetail work')).not.toBeInTheDocument();
    expect(
      JSON.parse(window.localStorage.getItem('gezel:knowledge:expanded:shop-notes') ?? ''),
    ).toEqual([]);
  });

  it('opens a parent topic when its name is picked, and only the chevron closes it', async () => {
    render(<KnowledgeView />);
    fireEvent.click(await screen.findByRole('button', { name: /^Joinery/ }));
    expect(await screen.findByText('Dovetail work')).toBeInTheDocument();
    await waitFor(() =>
      expect(api.knowledgeCatalogDocuments).toHaveBeenCalledWith(
        'shop-notes',
        expect.objectContaining({ topicId: 'joinery' }),
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /^Joinery/ }));
    expect(screen.getByText('Dovetail work')).toBeInTheDocument();
  });

  it('follows a knowledge:// link inside a document and leaves other links alone', async () => {
    render(<KnowledgeView />);
    fireEvent.click(await screen.findByText('Dovetail Joints'));
    expect(await screen.findByTestId('linear-doc-view')).toBeInTheDocument();
    fireEvent.click(screen.getByText('See shellac'));
    await waitFor(() =>
      expect(api.readKnowledgeDocument).toHaveBeenCalledWith('shop-notes', 'shellac'),
    );
    const outside = screen.getByText('Outside');
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    outside.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('reopens the list around the document being read', async () => {
    window.localStorage.setItem('gezel:knowledge:catalog', 'shop-notes');
    window.localStorage.setItem('gezel:knowledge:document', 'dovetails');
    render(<KnowledgeView />);
    await waitFor(() =>
      expect(api.knowledgeCatalogDocuments).toHaveBeenCalledWith(
        'shop-notes',
        expect.objectContaining({ around: 'dovetails' }),
      ),
    );
    expect(await screen.findByRole('button', { name: /Dovetail Joints/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('pins an A–Z index beside a long alphabetical listing and jumps to a letter', async () => {
    const page = (offset: number) =>
      Array.from({ length: 50 }, (_, i) => ({
        ...DOC_META,
        id: `doc-${offset + i}`,
        title: `Doc ${offset + i}`,
        slug: `${offset + i < 120 ? 'a' : 'm'}-doc-${offset + i}`,
      }));
    vi.mocked(api.knowledgeCatalogDocuments).mockImplementation(async (_catalog, opts) => ({
      documents: page(opts?.offset ?? 0),
      total: 300,
      offset: opts?.offset ?? 0,
    }));
    vi.mocked(api.knowledgeCatalogDocumentInitials).mockResolvedValue({
      initials: [
        { initial: 'a', offset: 0, count: 120 },
        { initial: 'm', offset: 120, count: 180 },
      ],
    });
    render(<KnowledgeView />);
    const index = await screen.findByRole('navigation', { name: 'Jump to letter' });
    expect(index.closest('.gk-viewer-scroll')).toBeNull();
    expect(screen.getByRole('button', { name: 'B' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'M' }));
    expect(await screen.findByText('Doc 120')).toBeInTheDocument();
    expect(api.knowledgeCatalogDocuments).toHaveBeenLastCalledWith(
      'shop-notes',
      expect.objectContaining({ offset: 120 }),
    );
    expect(screen.queryByText('Doc 0')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show earlier (120)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show more (130 left)' })).toBeInTheDocument();
  });

  it('leaves a short or curated listing without an index', async () => {
    render(<KnowledgeView />);
    expect(await screen.findByText('Dovetail Joints')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Jump to letter' })).not.toBeInTheDocument();
  });

  it('shows the install pointer when no catalog is registered', async () => {
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({ catalogs: [] });
    render(<KnowledgeView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Browse knowledge catalogs' }));
    expect(await screen.findByRole('dialog', { name: 'Knowledge catalogs' })).toBeInTheDocument();
    expect(await screen.findByTestId('knowledge-catalog-manager')).toBeInTheDocument();
  });

  it('opens catalog management in a dialog instead of leaving for Settings', async () => {
    const { peekPendingSettingsSection, clearPendingSettingsSection } = await import(
      '../settings-nav.js'
    );
    clearPendingSettingsSection();
    render(<KnowledgeView />);
    expect(await screen.findByRole('heading', { name: 'Shop Notes' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Catalog' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add knowledge catalogs' }));
    const dialog = await screen.findByRole('dialog', { name: 'Knowledge catalogs' });
    expect(dialog).toContainElement(await screen.findByTestId('knowledge-catalog-manager'));
    expect(peekPendingSettingsSection()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Knowledge catalogs' })).not.toBeInTheDocument(),
    );
  });

  it('shows each catalog with its reference mark, falling back to a book glyph', async () => {
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({
      catalogs: [
        CATALOG,
        {
          ...CATALOG,
          ref: { ...CATALOG.ref, catalogId: 'garden-notes' },
          name: 'Garden Notes',
          logoUrl: 'data:image/webp;base64,UklGRg==',
        },
      ],
    });
    render(<KnowledgeView />);
    const header = (await screen.findByRole('heading', { name: 'Shop Notes' })).closest(
      '.knowledge-catalog-header',
    );
    expect(header?.querySelector('.knowledge-mark--lg .knowledge-mark-glyph')).not.toBeNull();
    const picker = screen.getByRole('combobox', { name: 'Catalog' });
    expect(picker.querySelector('.knowledge-mark--sm')).not.toBeNull();
  });

  it('puts the add key beside the catalog picker when there is more than one catalog', async () => {
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({
      catalogs: [
        CATALOG,
        {
          ...CATALOG,
          ref: { ...CATALOG.ref, catalogId: 'garden-notes' },
          name: 'Garden Notes',
        },
      ],
    });
    render(<KnowledgeView />);
    const picker = await screen.findByRole('combobox', { name: 'Catalog' });
    const addKey = screen.getByRole('button', { name: 'Add knowledge catalogs' });
    expect(addKey.parentElement).toBe(picker.parentElement);
  });

  const HANDBOEK = {
    ...CATALOG,
    ref: { ...CATALOG.ref, publisherId: 'bendyline', catalogId: 'handboek' },
    name: 'Gezel Help',
    source: 'bundled' as const,
  };

  // The Knowledge door opened "What is gezel?" in the Handboek (2026-11-09).
  it('opens the Handboek’s overview, not its welcome article, after a stale selection', async () => {
    window.localStorage.setItem('gezel:knowledge:catalog', 'removed-catalog');
    window.localStorage.setItem('gezel:knowledge:document', 'removed-document');
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({ catalogs: [HANDBOEK] });
    render(<KnowledgeView />);
    expect(await screen.findByRole('heading', { name: 'Gezel Help' })).toBeInTheDocument();
    expect(await screen.findByText(/Only Gezel Help is here so far/)).toBeInTheDocument();
    expect(api.readKnowledgeDocument).not.toHaveBeenCalledWith('handboek', 'welcome');
  });

  it('leads with the person’s own catalog, even after reading the Handboek area', async () => {
    window.localStorage.setItem('gezel:knowledge:catalog', 'handboek');
    window.localStorage.setItem('gezel:knowledge:document', 'welcome');
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({ catalogs: [HANDBOEK, CATALOG] });
    render(<KnowledgeView />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Shop Notes' })).toBeInTheDocument(),
    );
    expect(api.readKnowledgeDocument).not.toHaveBeenCalled();
  });

  it('opens the Handboek area on its welcome article and leaves the door’s memory alone', async () => {
    window.localStorage.setItem('gezel:knowledge:catalog', 'shop-notes');
    vi.mocked(api.listKnowledgeCatalogs).mockResolvedValue({ catalogs: [HANDBOEK, CATALOG] });
    render(<KnowledgeView initialCatalogId="handboek" />);
    await waitFor(() =>
      expect(api.readKnowledgeDocument).toHaveBeenCalledWith('handboek', 'welcome'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
    await waitFor(() => expect(shownPane()).toBe('documents'));
    expect(window.localStorage.getItem('gezel:knowledge:catalog')).toBe('shop-notes');
  });

  it('keeps the article open when going back to the list, so its row stays marked', async () => {
    render(<KnowledgeView />);
    fireEvent.click(await screen.findByText('Dovetail Joints'));
    expect(await screen.findByTestId('linear-doc-view')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Documents' }));
    await waitFor(() => expect(shownPane()).toBe('documents'));
    expect(screen.getByRole('button', { name: /Dovetail Joints/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });
});
