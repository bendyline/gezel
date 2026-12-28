import { GezelApiError } from '@bendyline/gezel-client';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../components/CraftbookChatPane.js', () => ({
  CraftbookChatPane: () => <div>AI pane</div>,
}));
vi.mock('../components/CraftbookStepPanel.js', () => ({
  CraftbookStepPanel: () => <div>Step panel</div>,
}));
vi.mock('../components/MarkdownField.js', () => ({
  MarkdownField: () => <div>Description field</div>,
}));
vi.mock('../components/DeepLinkDialogs.js', () => ({
  DeepLinkDialogs: ({ target }: { target: { kind: string; id: string } }) => (
    <div data-testid="plan-launch">{`${target.kind}:${target.id}`}</div>
  ),
}));
vi.mock('../components/StepTracker.js', () => ({
  StepTracker: (props: { onAddStep?: () => void; variant?: string }) => (
    <div data-testid="step-tracker" data-variant={props.variant}>
      Step tracker
      {props.onAddStep && (
        <button type="button" onClick={props.onAddStep}>
          Add step
        </button>
      )}
    </div>
  ),
}));

const { CraftbookEditor } = await import('./CraftbookEditor.js');
const { api } = await import('../api.js');

const craftbook = {
  id: 'review',
  name: 'Review changes',
  description: 'A careful review flow.',
  steps: [{ id: 'inspect', name: 'Inspect' }],
  entryStepId: 'inspect',
};

describe('CraftbookEditor', () => {
  beforeEach(() => {
    vi.mocked(api.getCraftbook).mockResolvedValue({ craftbook } as never);
    vi.mocked(api.listGezels).mockResolvedValue({ gezels: [] } as never);
    vi.mocked(api.listCraftbooks).mockResolvedValue({
      craftbooks: [{ id: 'review', source: 'local' }],
    } as never);
    vi.mocked(api.updateCraftbook).mockImplementation(
      async (_id, body) =>
        ({
          craftbook: { ...craftbook, ...body },
        }) as never,
    );
    vi.mocked(api.copyCraftbook).mockResolvedValue({
      craftbook: { ...craftbook, id: 'review-copy', name: 'Review changes (copy)' },
    } as never);
  });

  it('loads a local craftbook and persists a renamed title', async () => {
    render(<CraftbookEditor craftbookId="review" source="local" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit plan' }));
    const name = await screen.findByLabelText('Plan name');

    fireEvent.change(name, { target: { value: 'Release review' } });
    fireEvent.blur(name);

    await waitFor(() => {
      expect(api.updateCraftbook).toHaveBeenCalledWith(
        'review',
        expect.objectContaining({ name: 'Release review', entryStepId: 'inspect' }),
      );
    });
    expect(screen.getByText('Step panel')).toBeInTheDocument();
    expect(screen.getByTestId('step-tracker')).toHaveAttribute('data-variant', 'bench');
    expect(screen.getByTestId('step-tracker').parentElement).toHaveClass(
      'craftbook-bench-row',
      'has-docked-panel',
    );
  });

  it('shows Overview and AI assist as tabs beside the steps', async () => {
    render(<CraftbookEditor craftbookId="review" source="local" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit plan' }));
    expect(await screen.findByText('Step panel')).toBeInTheDocument();
    const row = screen.getByTestId('step-tracker').parentElement as HTMLElement;
    const overview = screen.getByRole('button', { name: 'Overview' });
    const assist = screen.getByRole('button', { name: 'AI assist' });
    expect(row).toContainElement(overview);
    expect(overview).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(overview);
    expect(screen.getByText('Description field')).toBeInTheDocument();
    expect(screen.queryByText('Step panel')).not.toBeInTheDocument();
    expect(overview).toHaveAttribute('aria-pressed', 'true');
    expect(row).toHaveClass('has-docked-panel');
    expect(row).not.toHaveClass('has-selected-step');

    fireEvent.click(assist);
    expect(screen.getByText('AI pane')).toBeInTheDocument();
    expect(screen.queryByText('Description field')).not.toBeInTheDocument();
    expect(row).not.toHaveClass('has-docked-panel');

    // An AI assist edit reloads the book without leaving the tab.
    const loads = vi.mocked(api.getCraftbook).mock.calls.length;
    window.dispatchEvent(new CustomEvent('gezel:craftbook-edited', { detail: { id: 'review' } }));
    await waitFor(() => expect(api.getCraftbook).toHaveBeenCalledTimes(loads + 1));
    expect(screen.getByText('AI pane')).toBeInTheDocument();
    expect(screen.queryByText('Step panel')).not.toBeInTheDocument();
  });

  it('adds a uniquely identified step to an editable craftbook', async () => {
    render(<CraftbookEditor craftbookId="review" source="local" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit plan' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add step' }));

    await waitFor(() => {
      expect(api.updateCraftbook).toHaveBeenCalledWith(
        'review',
        expect.objectContaining({
          steps: [
            { id: 'inspect', name: 'Inspect' },
            expect.objectContaining({ name: 'New step' }),
          ],
        }),
      );
    });
  });

  it('forks a bundled craftbook into a new editable tab', async () => {
    const openTab = vi.fn();
    window.addEventListener('gezel:open-tab', openTab);
    render(<CraftbookEditor craftbookId="review" source="bundled" />);

    expect(await screen.findByRole('heading', { name: 'Review changes' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Plan name')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Plan details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy to edit' }));

    // The service copies the plan itself: this page once sent the fields it
    // knew of, and the copy lost its inputs, scripts and hooks.
    await waitFor(() =>
      expect(api.copyCraftbook).toHaveBeenCalledWith('review', {
        name: 'Review changes (copy)',
        source: 'bundled',
      }),
    );
    expect((openTab.mock.calls[0]?.[0] as CustomEvent).detail).toMatchObject({
      kind: 'craftbook',
      id: 'review-copy',
      source: 'local',
    });
    window.removeEventListener('gezel:open-tab', openTab);
  });

  it('says why a plan could not be copied', async () => {
    const reason = 'This plan cannot be copied: step "Inspect" names a script that is not in it.';
    vi.mocked(api.copyCraftbook).mockRejectedValue(
      new GezelApiError('Gezel API error 422 on POST /api/craftbooks/review/copy', 422, {
        error: reason,
      }),
    );
    render(<CraftbookEditor craftbookId="review" source="bundled" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Plan details' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy to edit' }));
    expect(await screen.findByText(reason)).toBeInTheDocument();
  });

  // The Plans area offered "Copy to edit" as its only key, and no way to use
  // a plan (2026-11-09).
  it('leads with starting a task and keeps copying secondary', async () => {
    render(<CraftbookEditor craftbookId="review" source="bundled" />);
    const start = await screen.findByRole('button', { name: 'Start a task' });
    expect(start).toHaveClass('primary');
    expect(screen.queryByRole('button', { name: 'Copy to edit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Plan details' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );

    fireEvent.click(start);
    expect(screen.getByTestId('plan-launch')).toHaveTextContent('craftbook:review');
  });

  it('offers no start for a project’s own plan, which runs only in its project', async () => {
    render(<CraftbookEditor craftbookId="review" source="project" />);
    await screen.findByRole('heading', { name: 'Review changes' });
    expect(screen.queryByRole('button', { name: 'Start a task' })).toBeNull();
  });
});
