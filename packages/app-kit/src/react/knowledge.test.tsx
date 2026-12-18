import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiChatKnowledge, AiKnowledgeCatalog } from '../port/knowledge.js';
import { createFakeAiHost } from '../testing/fake-host.js';
import { AiProvider } from './context.js';
import { KnowledgeCatalogs, KnowledgeSources } from './knowledge.js';

afterEach(cleanup);

const science: AiKnowledgeCatalog = {
  id: 'science',
  name: 'Science',
  description: 'Science reference',
  version: '2',
  installedVersion: '1',
  enabled: true,
  updateAvailable: true,
  downloadBytes: 1_000,
  documents: 20,
  state: 'installed',
  percent: null,
  message: null,
};
const history: AiKnowledgeCatalog = {
  ...science,
  id: 'history',
  name: 'History',
  description: 'History reference',
  installedVersion: null,
  enabled: false,
  updateAvailable: false,
  state: 'available',
};

function renderCatalogs(options: Parameters<typeof createFakeAiHost>[0] = {}) {
  const host = createFakeAiHost({
    preferences: { enabled: true },
    knowledge: { catalogs: [science, history] },
    ...options,
  });
  const view = render(
    <AiProvider host={host}>
      <KnowledgeCatalogs />
    </AiProvider>,
  );
  return { host, ...view };
}

describe('<KnowledgeCatalogs>', () => {
  it('keeps downloaded catalogs in collapsed rows, each changed only by a gesture', async () => {
    const { host, container } = renderCatalogs();
    const bin = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('.gk-knowledge-bin');
      if (!found) throw new Error('no bin yet');
      return found;
    });
    expect(bin.textContent).toContain('Science');
    expect(bin.textContent).not.toContain('History');
    const toggle = within(bin).getByRole('button', { expanded: false });
    expect(toggle.textContent).toContain('In use · Update available');
    fireEvent.click(toggle);
    expect(bin.textContent).toContain('Version 1 · 20 documents · 0.0 MB');
    expect(host.knowledgeActions).toEqual([]);

    await act(async () => {
      fireEvent.click(within(bin).getByRole('button', { name: 'Remove Science…' }));
    });
    expect(host.knowledgeActions).toEqual([]);
    await act(async () => {
      fireEvent.click(within(bin).getByRole('button', { name: 'Confirm removal' }));
    });
    expect(host.knowledgeActions).toEqual([{ action: 'remove', catalogId: 'science' }]);
  });

  it('adds catalogs from a dialog, still-to-add first, with matches marked', async () => {
    const { host } = renderCatalogs();
    fireEvent.click(await screen.findByRole('button', { name: 'Add catalog…' }));
    const dialog = await screen.findByRole('dialog');
    const names = Array.from(
      dialog.querySelectorAll('.gk-knowledge-catalog-name'),
      (name) => name.textContent,
    );
    expect(names).toEqual(['History', 'Science']);
    const search = within(dialog).getByRole('searchbox');
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: 'HIST' } });
    expect(dialog.querySelector('mark')?.textContent).toBe('Hist');
    fireEvent.change(search, { target: { value: 'geology' } });
    expect(dialog.querySelector('.gk-knowledge-search-status')?.textContent).toBe(
      'No catalogs match “geology”.',
    );
    fireEvent.change(search, { target: { value: '' } });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Download History' }));
    });
    expect(host.knowledgeActions).toEqual([{ action: 'install', catalogId: 'history' }]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says catalogs need their model, and downloads it only when asked', async () => {
    const { host } = renderCatalogs({
      knowledge: {
        catalogs: [science],
        improvement: { downloadBytes: 23_856_961, downloading: false },
      },
    });
    expect(
      await screen.findByText(/Your catalogs need a 23 MB model to find relevant passages\./),
    ).toBeTruthy();
    expect(host.knowledgeActions).toEqual([]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Download the model' }));
    });
    expect(host.knowledgeActions).toEqual([{ action: 'improve' }]);
  });

  it('explains a provider without catalogs, with nothing to press', async () => {
    const reason = 'Knowledge catalogs need a connected AI app.';
    const host = createFakeAiHost({ preferences: { enabled: true } });
    const knowledge = {
      state: async () => ({
        ok: false as const,
        error: { code: 'unsupported' as const, message: reason },
      }),
      update: async () => ({ ok: true as const, value: null }),
    };
    render(
      <AiProvider host={host}>
        <KnowledgeCatalogs knowledge={knowledge} />
      </AiProvider>,
    );
    const section = await screen.findByRole('region', { name: 'Knowledge catalogs' });
    await waitFor(() => expect(section.textContent).toContain(reason));
    expect(within(section).queryByRole('alert')).toBeNull();
    expect(within(section).queryByRole('button')).toBeNull();
  });

  it('renders the app’s own dialog when given one', async () => {
    renderCatalogs();
    cleanup();
    const host = createFakeAiHost({
      preferences: { enabled: true },
      knowledge: { catalogs: [science, history] },
    });
    render(
      <AiProvider host={host}>
        <KnowledgeCatalogs
          labels={{ addCatalog: 'Add a library…' }}
          renderDialog={({ title, children, footer }) => (
            <section aria-label={`App dialog: ${title}`}>
              {children}
              {footer}
            </section>
          )}
        />
      </AiProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add a library…' }));
    expect(screen.getByRole('region', { name: 'App dialog: Add knowledge catalog' })).toBeTruthy();
  });
});

describe('<KnowledgeSources>', () => {
  const used: AiChatKnowledge = {
    outcome: 'used',
    sources: [
      { catalogId: 'science', name: 'Science', titles: ['Aphid'] },
      { catalogId: 'workspace', name: 'This workspace', titles: ['Rose bed › Pests'] },
    ],
    evidence: [
      { title: 'Aphid', catalogId: 'science', text: 'one' },
      {
        title: 'Rose bed › Pests',
        catalogId: 'workspace',
        text: 'two',
        uri: 'knowledge://local/workspace/garden/rose%20bed.md#line=3-9',
      },
    ],
  };

  it('names each cited document’s place, and opens it only where that is offered', () => {
    const { container, rerender } = render(<KnowledgeSources knowledge={used} />);
    expect(container.querySelector('summary')?.textContent).toContain('2 sources');
    expect(Array.from(container.querySelectorAll('li'), (item) => item.textContent)).toEqual([
      'Aphid',
      'Rose bed › Pests · garden/rose bed.md, lines 3–9',
    ]);
    expect(container.querySelector('.gk-sources-note')).toBeNull();
    const opened: unknown[] = [];
    rerender(<KnowledgeSources knowledge={used} onOpenNote={(note) => opened.push(note)} />);
    fireEvent.click(container.querySelector('.gk-sources-note') as HTMLElement);
    expect(opened).toEqual([
      { catalogId: 'workspace', path: 'garden/rose bed.md', lineStart: 3, lineEnd: 9 },
    ]);
  });

  it('says why nothing was cited, and shows nothing when no catalog is in use', () => {
    const { container, rerender } = render(<KnowledgeSources knowledge={{ outcome: 'none' }} />);
    expect(container.textContent).toContain('No matching knowledge');
    rerender(<KnowledgeSources knowledge={null} />);
    expect(container.textContent).toBe('');
  });
});
