import type { CraftbookSummary } from '@bendyline/gezel';
import { GezelApiError } from '@bendyline/gezel-client';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import { primitivesMock } from '../test-utils/primitivesMock.js';

const layout = vi.hoisted(() => ({ compact: false }));
vi.mock('../components/useCompactLayout.js', () => ({ useCompactLayout: () => layout.compact }));
vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../primitives/index.js', () => primitivesMock);
vi.mock('./CraftbookEditor.js', () => ({
  CraftbookEditor: ({ craftbookId }: { craftbookId: string }) => (
    <div data-testid="mock-craftbook-editor">{craftbookId}</div>
  ),
}));

const { CraftbooksView } = await import('./CraftbooksView.js');
const { api } = await import('../api.js');

const CRAFTBOOKS: CraftbookSummary[] = [
  {
    id: 'release-review',
    name: 'Release review',
    description: 'Check a release before shipping.',
    source: 'local',
    stepCount: 3,
  },
  {
    id: 'battle-report',
    name: 'Historical battle report',
    description: 'Research and publish a battle report.',
    source: 'bundled',
    stepCount: 6,
  },
];

describe('CraftbooksView', () => {
  beforeEach(() => {
    layout.compact = false;
    vi.mocked(api.listCraftbooks).mockResolvedValue({ craftbooks: CRAFTBOOKS } as never);
  });

  it('on a phone, shows the library first and opens a book in its place', async () => {
    layout.compact = true;
    const user = userEvent.setup();
    const { container } = render(<CraftbooksView />);

    const rail = container.querySelector('.craftbooks-sidebar')!;
    const editor = container.querySelector('.craftbooks-detail')!;
    await screen.findByText('Release review');
    // The first book is selected for desktop, but a phone lands on the list.
    expect(rail).not.toHaveAttribute('hidden');
    expect(editor).toHaveAttribute('hidden');

    await user.click(screen.getByRole('button', { name: /Historical battle report/ }));
    expect(rail).toHaveAttribute('hidden');
    expect(editor).not.toHaveAttribute('hidden');
    expect(within(editor as HTMLElement).getByTestId('mock-craftbook-editor')).toHaveTextContent(
      'battle-report',
    );

    await user.click(screen.getByRole('button', { name: 'Back to plans' }));
    expect(rail).not.toHaveAttribute('hidden');
    expect(editor).toHaveAttribute('hidden');
  });

  it('keeps creation, search, and the list together in the left rail', async () => {
    render(<CraftbooksView />);

    const rail = screen.getByRole('complementary', { name: 'Plan library' });
    const search = within(rail).getByRole('searchbox', { name: 'Search plans' });
    const create = within(rail).getByRole('button', { name: '+ New plan' });

    expect(search.closest('.craftbooks-toolbar')).toContainElement(create);
    expect(rail.querySelector('.craftbooks-list')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Plan editor' })).not.toContainElement(rail);

    await waitFor(() => {
      expect(screen.getByTestId('mock-craftbook-editor')).toHaveTextContent('release-review');
    });
  });

  // A new owner landed on the catalog's alphabetical first, "A/B Ad Copy
  // Variations", open in its step editor (2026-11-09).
  it('opens on an explanation, not the catalog’s first plan, when the person has none', async () => {
    vi.mocked(api.listCraftbooks).mockResolvedValue({
      craftbooks: CRAFTBOOKS.filter((c) => c.source === 'bundled'),
    } as never);
    render(<CraftbooksView />);

    await screen.findByRole('button', { name: /Historical battle report/ });
    expect(screen.queryByTestId('mock-craftbook-editor')).toBeNull();
    expect(screen.getByRole('region', { name: 'Plan editor' })).toHaveTextContent(
      /A plan is a recipe your crew follows step by step/,
    );
  });

  // The dialog once rebuilt the plan from the fields it knew of, so a copy
  // asked for no inputs and had none of its scripts or hooks.
  it('has the service copy a plan the new one is based on, and opens the copy', async () => {
    vi.mocked(api.copyCraftbook).mockResolvedValue({
      craftbook: { id: 'historical-battle-report-copy' },
    } as never);
    render(<CraftbooksView />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+ New plan' }));
    await user.click(screen.getByRole('radio', { name: /Based on existing/ }));
    await user.click(
      within(screen.getByRole('list', { name: 'Pick a plan to copy' })).getByRole('button', {
        name: /Historical battle report/,
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(api.copyCraftbook).toHaveBeenCalledWith('battle-report', {
        name: 'Historical battle report copy',
        source: 'bundled',
      }),
    );
    expect(api.createCraftbook).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId('mock-craftbook-editor')).toHaveTextContent(
        'historical-battle-report-copy',
      ),
    );
  });

  it('says why the service would not make a plan', async () => {
    const reason = 'This plan cannot be saved: step "Build" leads nowhere.';
    vi.mocked(api.createCraftbook).mockRejectedValue(
      new GezelApiError('Gezel API error 422 on POST /api/craftbooks', 422, { error: reason }),
    );
    render(<CraftbooksView />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '+ New plan' }));
    await user.type(screen.getByLabelText(/Name/), 'My plan');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText(reason)).toBeInTheDocument();
  });

  it('filters the grouped list from the rail search', async () => {
    render(<CraftbooksView />);
    const user = userEvent.setup();

    await screen.findByRole('button', { name: /Historical battle report/ });
    await user.type(screen.getByRole('searchbox', { name: 'Search plans' }), 'battle');

    expect(screen.queryByRole('button', { name: /Release review/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Historical battle report/ })).toBeInTheDocument();
  });
});
