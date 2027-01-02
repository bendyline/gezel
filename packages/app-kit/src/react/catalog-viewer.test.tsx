import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type KnowledgeCatalogInfo,
  type KnowledgeCatalogSource,
  type KnowledgeDocument,
  type KnowledgeTopic,
  parseKnowledgeLink,
} from '../port/catalog-source.js';
import {
  KnowledgeCatalogViewer,
  type KnowledgeCatalogViewerProps,
  withoutRepeatedTitle,
} from './catalog-viewer.js';

afterEach(cleanup);

const catalog: KnowledgeCatalogInfo = {
  id: 'shop-notes',
  publisherId: 'tests',
  version: '1.0.0',
  name: 'Shop Notes',
  license: 'MIT',
  documents: 2,
};

const topics: KnowledgeTopic[] = [
  { id: 'joinery', parentId: null, name: 'Joinery', totalDocumentCount: 2 },
  { id: 'dovetails', parentId: 'joinery', name: 'Dovetail work', totalDocumentCount: 1 },
  { id: 'lost', parentId: 'no-such-topic', name: 'Lost shelf', totalDocumentCount: 0 },
];

function article(id: string, title: string, more: Partial<KnowledgeDocument> = {}) {
  return {
    id,
    title,
    slug: id,
    summary: null,
    ordinal: null,
    markdown: `# ${title}\n\nAbout ${title}.`,
    topicId: 'joinery',
    sourceUrl: null,
    sourceUpdatedAt: null,
    attribution: null,
    ...more,
  };
}

const dovetail = article('dovetail', 'Dovetail joints', {
  summary: 'Interlocking corners.',
  sourceUrl: 'https://example.test/dovetail',
  sourceUpdatedAt: '2026-01-02T00:00:00.000Z',
  attribution: { text: 'By Jane Doe' },
});
const shellac = article('finish/shellac', 'Shellac');

function sourceOf(documents: KnowledgeDocument[], more: Partial<KnowledgeCatalogSource> = {}) {
  return {
    topics: vi.fn(async () => topics),
    documents: vi.fn<KnowledgeCatalogSource['documents']>(async (request) => {
      const around = documents.findIndex(({ id }) => id === request.around);
      const offset = around >= 0 ? Math.max(0, around - 25) : (request.offset ?? 0);
      return {
        documents: documents.slice(offset, offset + request.limit),
        total: documents.length,
        offset,
      };
    }),
    read: vi.fn(async (id: string) => documents.find((document) => document.id === id) ?? null),
    search: vi.fn<KnowledgeCatalogSource['search']>(async () => []),
    ...more,
  };
}

/** Holds the open article, as an app does. */
function App(props: Partial<KnowledgeCatalogViewerProps> & { source: KnowledgeCatalogSource }) {
  const [documentId, setDocumentId] = useState(props.documentId ?? null);
  return (
    <KnowledgeCatalogViewer
      catalog={catalog}
      onOpenDocument={setDocumentId}
      renderArticle={({ markdown }) => (
        <div>
          <p>{markdown}</p>
          <a href="knowledge://tests/shop-notes/finish/shellac">Same catalog</a>
          <a href="knowledge://tests/garden/roses">Other catalog</a>
          <a href="#outside">Outside</a>
        </div>
      )}
      {...props}
      documentId={documentId}
    />
  );
}

const list = () => within(screen.getByRole('region', { name: 'Documents' }));
const reader = () => within(screen.getByRole('region', { name: 'Article' }));
const pane = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('.gk-viewer-panes')?.dataset.pane;

describe('<KnowledgeCatalogViewer>', () => {
  it('lists topics and documents, and opens an article with where it came from', async () => {
    const source = sourceOf([dovetail, shellac]);
    const { container } = render(<App source={source} />);
    expect(screen.getByRole('heading', { name: 'Shop Notes' })).toBeTruthy();
    expect(screen.getByText('2 documents · MIT · 1.0.0')).toBeTruthy();
    expect(pane(container)).toBe('topics');

    fireEvent.click(await list().findByRole('button', { name: /Dovetail joints/ }));
    expect(await reader().findByRole('heading', { name: 'Dovetail joints' })).toBeTruthy();
    expect(reader().getByText('Joinery · as of 2026-01-02')).toBeTruthy();
    expect(reader().getByText('MIT · By Jane Doe')).toBeTruthy();
    expect(reader().getByText('About Dovetail joints.')).toBeTruthy();
    expect(list().getByRole('button', { current: true }).textContent).toContain('Dovetail joints');
    expect(pane(container)).toBe('article');

    fireEvent.click(reader().getByRole('button', { name: /Documents/ }));
    expect(pane(container)).toBe('documents');
    expect(reader().getByRole('heading', { name: 'Dovetail joints' })).toBeTruthy();
  });

  it('shows what an article says of the fields it is given, and nothing for the rest', async () => {
    const source = sourceOf(
      [
        { ...dovetail, fields: { 'shop.tool': ['saw', 'router'], 'shop.glued': false } },
        { ...shellac, fields: { 'shop.tool': [], 'shop.coats': 1200.5, 'shop.rank': 0.2 } },
      ],
      {
        fields: async () => [
          {
            id: 'shop.tool',
            type: 'keyword',
            name: 'Tools',
            values: [{ id: 'saw', name: 'Dovetail saw' }],
          },
          { id: 'shop.glued', type: 'boolean', name: 'Glued' },
          { id: 'shop.coats', type: 'number', name: 'Coats' },
        ],
      },
    );
    render(<App source={source} documentId="dovetail" />);
    const shown = () =>
      reader()
        .queryAllByRole('term')
        .map((term) => `${term.textContent}: ${term.nextElementSibling?.textContent}`);
    await waitFor(() => expect(shown()).toEqual(['Tools: Dovetail saw, router', 'Glued: No']));

    fireEvent.click(await list().findByRole('button', { name: /Shellac/ }));
    await waitFor(() =>
      expect(shown()).toEqual(['Tools: None', `Coats: ${(1200.5).toLocaleString()}`]),
    );
  });

  it('shows an article all the same when its fields cannot be read', async () => {
    const source = sourceOf([{ ...dovetail, fields: { 'shop.tool': ['saw'] } }], {
      fields: async () => {
        throw new Error('no fields');
      },
    });
    render(<App source={source} documentId="dovetail" />);
    expect(await reader().findByText('About Dovetail joints.')).toBeTruthy();
    expect(reader().queryByRole('term')).toBeNull();
  });

  it('shows an address as text unless the app can open it', async () => {
    const source = sourceOf([dovetail]);
    const { unmount } = render(<App source={source} documentId="dovetail" />);
    expect(await reader().findByText('https://example.test/dovetail')).toBeTruthy();
    expect(reader().queryByRole('button', { name: 'Open source' })).toBeNull();
    unmount();

    const onOpenSource = vi.fn();
    render(<App source={source} documentId="dovetail" onOpenSource={onOpenSource} />);
    fireEvent.click(await reader().findByRole('button', { name: 'Open source' }));
    expect(onOpenSource).toHaveBeenCalledWith('https://example.test/dovetail');
    expect(reader().queryByText('https://example.test/dovetail')).toBeNull();
  });

  it('folds topics, opens one that is chosen, and never loses one without a parent', async () => {
    const source = sourceOf([dovetail]);
    render(<App source={source} />);
    expect(await screen.findByText('Lost shelf')).toBeTruthy();
    expect(screen.queryByText('Dovetail work')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Joinery/ }));
    expect(screen.getByText('Dovetail work')).toBeTruthy();
    await waitFor(() =>
      expect(source.documents).toHaveBeenLastCalledWith({
        topicId: 'joinery',
        limit: 50,
        offset: 0,
      }),
    );
    expect(list().getByRole('heading', { name: 'Joinery' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Collapse Joinery' }));
    expect(screen.queryByText('Dovetail work')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'All documents' }));
    await waitFor(() =>
      expect(source.documents).toHaveBeenLastCalledWith({ limit: 50, offset: 0 }),
    );
  });

  it('follows links within the catalog, hands on links to others, and leaves the rest alone', async () => {
    const source = sourceOf([dovetail, shellac]);
    const onOpenCatalogLink = vi.fn();
    render(<App source={source} documentId="dovetail" onOpenCatalogLink={onOpenCatalogLink} />);
    fireEvent.click(await reader().findByText('Other catalog'));
    expect(onOpenCatalogLink).toHaveBeenCalledWith({
      publisherId: 'tests',
      catalogId: 'garden',
      documentId: 'roses',
    });

    fireEvent.click(reader().getByText('Same catalog'));
    expect(await reader().findByRole('heading', { name: 'Shellac' })).toBeTruthy();
    expect(source.read).toHaveBeenLastCalledWith('finish/shellac');

    // `fireEvent` returns false when a handler prevented the default.
    expect(fireEvent.click(reader().getByText('Same catalog'))).toBe(false);
    expect(fireEvent.click(reader().getByText('Outside'))).toBe(true);
  });

  it('searches after a pause, and drops an answer that arrives too late', async () => {
    const answers = new Map<string, (titles: string[]) => void>();
    const source = sourceOf([dovetail], {
      search: (query) =>
        new Promise((resolve) => {
          answers.set(query, (titles) =>
            resolve(titles.map((title) => ({ id: title, documentId: 'dovetail', title }))),
          );
        }),
    });
    render(<App source={source} />);
    const box = screen.getByRole('searchbox', { name: 'Search' });
    fireEvent.change(box, { target: { value: 'dove' } });
    expect(screen.getByText('Searching…')).toBeTruthy();
    await waitFor(() => expect(answers.has('dove')).toBe(true));
    fireEvent.change(box, { target: { value: 'dovetail' } });
    await waitFor(() => expect(answers.has('dovetail')).toBe(true));

    answers.get('dovetail')?.(['Right']);
    expect(await list().findByText('Right')).toBeTruthy();
    answers.get('dove')?.(['Stale']);
    await Promise.resolve();
    expect(list().queryByText('Stale')).toBeNull();

    fireEvent.click(list().getByText('Right'));
    expect(await reader().findByRole('heading', { name: 'Dovetail joints' })).toBeTruthy();
    fireEvent.change(box, { target: { value: '' } });
    expect(await list().findByRole('heading', { name: 'All documents' })).toBeTruthy();
  });

  it('tells a failure from an empty answer', async () => {
    const broken = async () => {
      throw new Error('broken');
    };
    render(
      <App
        source={sourceOf([], { topics: broken, documents: broken, read: broken, search: broken })}
        documentId="dovetail"
      />,
    );
    expect(await screen.findByText('The topics could not be loaded.')).toBeTruthy();
    expect(await screen.findByText('The documents could not be loaded.')).toBeTruthy();
    expect(await screen.findByText('This article could not be opened.')).toBeTruthy();
    const box = screen.getByRole('searchbox', { name: 'Search' });
    fireEvent.change(box, { target: { value: 'x' } });
    expect(await screen.findByText('The search did not work. Try again.')).toBeTruthy();
    cleanup();

    render(<App source={sourceOf([])} documentId="gone" />);
    expect(await screen.findByText('This article is not in the catalog.')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'x' } });
    expect(await screen.findByText('No results for “x”.')).toBeTruthy();
  });

  it('shows the license and notice of the article before those of the catalog', async () => {
    const attribution = { license: 'CC BY-SA 4.0', notice: 'The OWASP Foundation' };
    render(<App source={sourceOf([{ ...shellac, attribution }])} documentId={shellac.id} />);
    expect(await reader().findByText('CC BY-SA 4.0 · The OWASP Foundation')).toBeTruthy();
  });

  it('has no footer when there is nothing to put in it', async () => {
    const { license: _license, ...unlicensed } = catalog;
    const { container } = render(
      <App source={sourceOf([shellac])} catalog={unlicensed} documentId={shellac.id} />,
    );
    expect(await reader().findByRole('heading', { name: 'Shellac' })).toBeTruthy();
    expect(container.querySelector('footer')).toBeNull();
  });

  it('lets the app add to it, and hands a search result back as it came', async () => {
    const hit = {
      id: 'h',
      documentId: 'dovetail',
      title: 'A photo',
      note: 'Photo',
      file: 'a.webp',
    };
    const onOpenDocument = vi.fn();
    const viewer = (documentId: string | null) => (
      <KnowledgeCatalogViewer
        catalog={catalog}
        source={{ ...source, search: async () => [hit] }}
        documentId={documentId}
        onOpenDocument={onOpenDocument}
        renderArticle={() => 'text'}
        header={<p>Choose a catalog</p>}
        overview={<p>Start here</p>}
        articleLead={({ title }) => <p>Before {title}</p>}
        articleActions={({ title }) => <button type="button">Ask about {title}</button>}
        renderHitImage={({ file }) => <img src={file} alt="Tails" />}
      />
    );
    const source = sourceOf([dovetail]);
    const { rerender } = render(viewer(null));
    expect(screen.getByText('Choose a catalog')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Shop Notes' })).toBeNull();
    expect(screen.getByText('Start here')).toBeTruthy();

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'tails' } });
    expect(await list().findByRole('img', { name: 'Tails' })).toBeTruthy();
    expect(list().getByText('Photo')).toBeTruthy();
    fireEvent.click(list().getByText('A photo'));
    expect(onOpenDocument).toHaveBeenCalledWith('dovetail', hit);

    rerender(viewer('dovetail'));
    expect(await reader().findByText('Before Dovetail joints')).toBeTruthy();
    expect(reader().getByRole('button', { name: 'Ask about Dovetail joints' })).toBeTruthy();
  });

  it('starts with the topics it is told to unfold, and reports each change', async () => {
    const onExpandedTopicsChange = vi.fn();
    render(
      <App
        source={sourceOf([dovetail])}
        initialExpandedTopics={['joinery']}
        onExpandedTopicsChange={onExpandedTopicsChange}
      />,
    );
    expect(await screen.findByText('Dovetail work')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^Joinery/ }));
    expect(onExpandedTopicsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Joinery' }));
    expect(onExpandedTopicsChange).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByRole('button', { name: 'Expand Joinery' }));
    expect(onExpandedTopicsChange).toHaveBeenLastCalledWith(['joinery']);
  });

  it('goes back to the topics when the app closes the article', async () => {
    const source = sourceOf([dovetail]);
    const viewer = (documentId: string | null) => (
      <KnowledgeCatalogViewer
        catalog={catalog}
        source={source}
        documentId={documentId}
        onOpenDocument={() => {}}
        renderArticle={() => null}
      />
    );
    const { container, rerender } = render(viewer('dovetail'));
    expect(await reader().findByRole('heading', { name: 'Dovetail joints' })).toBeTruthy();
    rerender(viewer(null));
    expect(reader().queryByRole('heading', { name: 'Dovetail joints' })).toBeNull();
    expect(pane(container)).toBe('topics');
  });

  it('starts afresh on another version of the catalog', async () => {
    const source = sourceOf([dovetail]);
    const viewer = (version: string) => (
      <KnowledgeCatalogViewer
        catalog={{ ...catalog, version }}
        source={source}
        documentId={null}
        onOpenDocument={() => {}}
        renderArticle={() => null}
      />
    );
    const { rerender } = render(viewer('1.0.0'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'x' } });
    rerender(viewer('2.0.0'));
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('');
    await waitFor(() => expect(source.topics).toHaveBeenCalledTimes(2));
  });
});

describe('a long listing', () => {
  const documents = Array.from({ length: 300 }, (_, index) =>
    article(`doc-${index}`, `Doc ${index}`, {
      slug: `${index < 120 ? 'a' : 'm'}-${String(index).padStart(3, '0')}`,
    }),
  );
  const initials = async () => [
    { initial: 'a', offset: 0 },
    { initial: 'm', offset: 120 },
  ];

  it('jumps to a letter and loads on from there in both directions', async () => {
    const source = sourceOf(documents, { initials });
    render(<App source={source} />);
    expect(await list().findByText('Doc 0')).toBeTruthy();
    const letters = within(await list().findByRole('navigation', { name: 'Jump to letter' }));
    expect(letters.getByRole<HTMLButtonElement>('button', { name: 'B' }).disabled).toBe(true);

    fireEvent.click(letters.getByRole('button', { name: 'M' }));
    expect(await list().findByText('Doc 120')).toBeTruthy();
    expect(list().queryByText('Doc 0')).toBeNull();

    fireEvent.click(list().getByRole('button', { name: 'Show earlier (120)' }));
    expect(await list().findByText('Doc 70')).toBeTruthy();
    fireEvent.click(list().getByRole('button', { name: 'Show more (130 left)' }));
    expect(await list().findByText('Doc 219')).toBeTruthy();
    expect(list().getByRole('button', { name: 'Show earlier (70)' })).toBeTruthy();
  });

  it.each([false, true])('opens at the article being read (strict: %s)', async (isStrict) => {
    const app = <App source={sourceOf(documents)} documentId="doc-200" />;
    render(isStrict ? <StrictMode>{app}</StrictMode> : app);
    const row = await list().findByRole('button', { name: 'Doc 200' });
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(list().queryByText('Doc 0')).toBeNull();
  });

  it('moves to an article that a link opened', async () => {
    const source = sourceOf([...documents, shellac]);
    render(<App source={source} documentId="doc-0" />);
    expect(await list().findByText('Doc 0')).toBeTruthy();
    fireEvent.click(await reader().findByText('Same catalog'));
    expect(await list().findByRole('button', { name: 'Shellac', current: true })).toBeTruthy();
    expect(list().queryByText('Doc 0')).toBeNull();
  });

  it('ends when a page comes back empty, whatever total was promised', async () => {
    const source = sourceOf([], {
      documents: async ({ offset = 0 }) => ({
        documents: offset === 0 ? documents.slice(0, 50) : [],
        total: 1000,
      }),
    });
    render(<App source={source} />);
    fireEvent.click(await list().findByRole('button', { name: 'Show more (950 left)' }));
    await waitFor(() => expect(list().queryByRole('button', { name: /Show more/ })).toBeNull());
  });
});

describe('parseKnowledgeLink', () => {
  it('reads the document, without its fragment', () => {
    expect(parseKnowledgeLink('knowledge://tests/shop-notes/a%20b/c#line=3')).toEqual({
      publisherId: 'tests',
      catalogId: 'shop-notes',
      documentId: 'a b/c',
    });
  });

  it('refuses everything else', () => {
    for (const href of [
      'https://tests/shop-notes/a',
      'knowledge://tests/shop-notes',
      'knowledge://tests/shop-notes/',
      'knowledge://tests/shop-notes/%',
      'knowledge://tests/../a',
      `knowledge://tests/shop-notes/${'a'.repeat(513)}`,
    ]) {
      expect(parseKnowledgeLink(href)).toBeNull();
    }
  });
});

describe('withoutRepeatedTitle', () => {
  it('drops a first heading that only repeats the title', () => {
    expect(withoutRepeatedTitle('# **Dovetail joints:**\n\n\tcode', 'Dovetail Joints')).toBe(
      '\tcode',
    );
    expect(withoutRepeatedTitle('---\nid: a\n---\n\n# Dovetail\n\nTails.', 'Dovetail')).toBe(
      '---\nid: a\n---\n\nTails.',
    );
  });

  it('keeps any other heading', () => {
    for (const markdown of ['# Joinery\n\nTails.', 'Intro.\n\n# Dovetail', '## Dovetail\n']) {
      expect(withoutRepeatedTitle(markdown, 'Dovetail')).toBe(markdown);
    }
  });
});
