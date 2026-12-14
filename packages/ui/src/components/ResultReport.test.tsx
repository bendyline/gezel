import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api.js';
import { resetReads } from '../data/api-reads.js';
import { ReportResultButton } from './ReportResultButton.js';
import { SavedResultReports } from './ResultReport.js';

vi.mock('../api.js', async () => ({
  api: (await import('../test-utils/mockApi.js')).createMockApi(),
}));

function configure(config: { debugMode?: boolean; distributionProfile?: 'standard' | 'store' }) {
  vi.mocked(api.getConfig).mockResolvedValue(config as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetReads();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('ReportResultButton', () => {
  it('stays hidden outside store builds and debug mode', async () => {
    configure({ distributionProfile: 'standard', debugMode: false });
    render(<ReportResultButton kind="answer" />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Report this result' })).toBeNull();
  });

  it('shows in debug mode', async () => {
    configure({ distributionProfile: 'standard', debugMode: true });
    render(<ReportResultButton kind="answer" />);
    expect(await screen.findByRole('button', { name: 'Report this result' })).toBeVisible();
  });

  it('asks for a reason, keeps the note out of the issue and saves it redacted', async () => {
    configure({ distributionProfile: 'store' });
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    vi.mocked(api.saveResultReport).mockImplementation(async (report) => ({
      ...report,
      excerpt: 'Mia in second grade, [email]',
      savedAt: '2026-12-13T10:00:00.000Z',
    }));
    render(<ReportResultButton kind="media" variant="flag" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Report this result' }));

    const github = await screen.findByRole('button', { name: 'Open GitHub issue' });
    expect(github).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Privacy' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Mia in second grade, mia@example.com' },
    });
    expect(screen.getByText('Generated picture or media · Privacy')).toBeVisible();

    fireEvent.click(github);
    expect(open).toHaveBeenCalledOnce();
    const link = String(open.mock.calls[0]?.[0]);
    expect(link).toContain('github.com/bendyline/gezel/issues/new');
    expect(link).not.toContain('Mia');
    await waitFor(() =>
      expect(api.saveResultReport).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'media',
          reason: 'Privacy',
          excerpt: 'Mia in second grade, mia@example.com',
        }),
      ),
    );
    expect(await screen.findByText(/Finish on GitHub/)).toBeVisible();
  });

  it('shows the host refusing a save past the limit', async () => {
    configure({ distributionProfile: 'store' });
    vi.mocked(api.saveResultReport).mockRejectedValue(
      new Error('You already have 50 saved reports. Delete one in Settings, then save this one.'),
    );
    render(<ReportResultButton kind="answer" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Report this result' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Other' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save for later' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('50 saved reports');
  });
});

describe('SavedResultReports', () => {
  it('lists saved reports newest first and deletes one', async () => {
    configure({ distributionProfile: 'store' });
    vi.mocked(api.listResultReports).mockResolvedValue([
      { id: '00000000-0000-4000-8000-000000000001', kind: 'answer', reason: 'Other' },
      {
        id: '00000000-0000-4000-8000-000000000002',
        kind: 'file',
        reason: 'Privacy',
        savedAt: '2026-12-13T10:00:00.000Z',
      },
    ]);
    vi.mocked(api.deleteResultReport).mockResolvedValue({ ok: true });
    render(<SavedResultReports />);
    const rows = await screen.findAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('File · Privacy');
    expect(rows[1]).toHaveTextContent('Answer · Other');

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0]!);
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1));
    expect(api.deleteResultReport).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000002');
  });

  it('renders nothing where reports are not offered', async () => {
    configure({ distributionProfile: 'standard' });
    const { container } = render(<SavedResultReports />);
    await waitFor(() => expect(api.getConfig).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(api.listResultReports).not.toHaveBeenCalled();
  });
});
