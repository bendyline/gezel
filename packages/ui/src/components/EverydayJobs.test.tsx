import { type Project, shippedInterestAreas } from '@bendyline/gezel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api.js';
import { resetReads } from '../data/api-reads.js';
import { EverydayJobs } from './EverydayJobs.js';
import { ReportResult } from './ResultReport.js';
import { jobsFor } from './everyday-jobs.js';
import { FirstRunProvider } from './first-run-context.js';
import { everydayGroups } from './search-everyday.js';

vi.mock('../api.js', async () => ({
  api: (await import('../test-utils/mockApi.js')).createMockApi(),
}));
beforeEach(() => {
  vi.clearAllMocks();
  resetReads();
});
it('places relevant jobs first for every offered interest without requiring a catalog', () => {
  for (const { id } of shippedInterestAreas()) expect(jobsFor([id])[0]?.areas).toContain(id);
  expect(jobsFor(['business'], '', 2).map((j) => j.title)).toEqual([
    'Draft a reply',
    'Prepare a quote',
  ]);
  expect(jobsFor(['learning'], '', 2).map((j) => j.title)).toEqual([
    'Make a class quiz',
    'Plan a lesson',
  ]);
});
it('offers saving without starting a missing model and keeps the edited brief', async () => {
  const created = vi.fn();
  vi.mocked(api.createTask).mockResolvedValue({ status: 'draft' } as never);
  render(
    <FirstRunProvider value>
      <EverydayJobs only={['business']} onCreated={created} />
    </FirstRunProvider>,
  );
  fireEvent.click(screen.getByText('Draft a reply'));
  fireEvent.click(screen.getByText('Try an example'));
  expect(screen.queryByText('Start now')).toBeNull();
  const save = screen.getByText('Save draft');
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(created).toHaveBeenCalledOnce());
  expect(api.createTask).toHaveBeenCalledWith(
    'default',
    expect.objectContaining({ status: 'draft', description: expect.stringContaining('pickup') }),
  );
  expect(api.activateTask).not.toHaveBeenCalled();
});
it('keeps the brief and says so when no Meester can start it', async () => {
  const created = vi.fn();
  vi.mocked(api.createTask).mockResolvedValue({
    status: 'draft',
    assignee: { kind: 'user' },
  } as never);
  render(
    <FirstRunProvider value={false}>
      <EverydayJobs only={['business']} onCreated={created} />
    </FirstRunProvider>,
  );
  fireEvent.click(screen.getByText('Draft a reply'));
  fireEvent.click(screen.getByText('Try an example'));
  const start = await screen.findByText('Start now');
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Your brief is saved. Choose who works on it, then start it.',
  );
  expect(screen.getByText('Open saved task')).toBeVisible();
  expect(created).not.toHaveBeenCalled();
  expect(api.activateTask).not.toHaveBeenCalled();
});
it('offers a new project only on repeat, without moving the first task', async () => {
  vi.mocked(api.listTasks).mockResolvedValueOnce({
    tasks: [
      {
        title: 'Plan a lesson',
        projectId: 'default',
        craftbook: { steps: [{ id: 'everyday-brief' }] },
      },
    ],
  } as never);
  vi.mocked(api.createProject).mockResolvedValueOnce({ id: 'science' } as never);
  vi.mocked(api.createTask).mockResolvedValueOnce({ status: 'draft' } as never);
  render(
    <FirstRunProvider value>
      <EverydayJobs only={['learning']} onCreated={vi.fn()} />
    </FirstRunProvider>,
  );
  fireEvent.click(screen.getByText('Plan a lesson'));
  fireEvent.click(await screen.findByLabelText('Keep these together'));
  fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Science' } });
  fireEvent.click(screen.getByText('Try an example'));
  fireEvent.click(screen.getByText('Save draft'));
  await waitFor(() =>
    expect(api.createTask).toHaveBeenCalledWith(
      'science',
      expect.objectContaining({ title: 'Plan a lesson' }),
    ),
  );
  expect(api.createProject).toHaveBeenCalledOnce();
});
it('finds a saved export before a plan with the same words and retains file scope', () => {
  const groups = everydayGroups(
    'quote',
    [],
    [
      {
        project: { id: 'one', name: 'Bakery' } as Project,
        file: { path: 'quotes/order.pdf', kind: 'workspace' },
        at: '2026-09-10T00:00:00Z',
        state: 'final',
        title: 'Quote · exported copy 2',
      },
    ],
    ['business'],
    5,
  );
  expect(groups[0]?.items[0]).toMatchObject({
    projectId: 'one',
    source: 'workspace',
    title: 'Quote · exported copy 2',
    subtitle: expect.stringContaining('Bakery · PDF'),
  });
  expect(groups[1]?.items[0]?.title).toBe('Prepare a quote');
});
it('opens a public issue preview only on explicit choice, without the private note', async () => {
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    render(<ReportResult kind="media" />);
    fireEvent.click(screen.getByText('Report this result'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Mia in second grade' } });
    fireEvent.click(screen.getByText('Preview'));
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Review on GitHub'));
    expect(open).toHaveBeenCalledOnce();
    const link = String(open.mock.calls[0]?.[0]);
    expect(link).toContain('github.com/bendyline/gezel/issues/new');
    expect(link).not.toContain('Mia');
    expect(screen.getByText(/Finish on GitHub/)).toBeVisible();
  } finally {
    open.mockRestore();
  }
});
