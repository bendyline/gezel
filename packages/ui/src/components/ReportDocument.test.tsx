import { fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusReportPanel } from '../views/home/StatusReportPanel.js';
import { ReportDocument } from './ReportDocument.js';
import { gezelReadingSurfaceForMode } from './chat-theme.js';

vi.mock('../api.js', () => ({
  api: { readProjectArtifact: vi.fn() },
}));

const { api } = await import('../api.js');
const readArtifact = vi.mocked(api.readProjectArtifact);

// Shaped like the handoff document: squisq makes the first paragraph a plain subtitle.
const REPORT = [
  '# Issues for review',
  '',
  'Flagged overnight.',
  '',
  '## src/save.ts',
  '',
  '### BW-4 · major · bug',
  '',
  '[`/repo/src/save.ts:12`](gezel-nav:src%2Fsave.ts#L12)',
].join('\n');

describe('a report read in place', () => {
  it('opens a file link at its line instead of following the scheme', async () => {
    readArtifact.mockResolvedValue({ content: REPORT } as never);
    const onOpenPath = vi.fn();
    const { container } = render(
      <ReportDocument projectId="p1" path="reports/issue-handoff.md" onOpenPath={onOpenPath} />,
    );
    const link = await waitFor(() => {
      const anchor = container.querySelector('a[href^="gezel-nav:"]');
      expect(anchor).not.toBeNull();
      return anchor!;
    });
    fireEvent.click(link);
    expect(onOpenPath).toHaveBeenCalledWith('src/save.ts', 12);
  });

  it('leaves the link inert where nothing would catch the click', async () => {
    readArtifact.mockResolvedValue({ content: REPORT } as never);
    const { container, findByText } = render(
      <ReportDocument projectId="p1" path="reports/issue-handoff.md" />,
    );
    await findByText('/repo/src/save.ts:12');
    expect(container.querySelector('a[href^="gezel-nav:"]')).toBeNull();
  });
});

// With the app light and the computer dark, a report was a near-black slab on
// Home's paper (2026-12-22): Squisq asks the computer unless it is told.
describe('the paper a report is on', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.theme;
  });

  it.each(['light', 'dark'] as const)('is the app’s when the app is %s', async (mode) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('dark') === (mode === 'light'),
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    document.documentElement.dataset.theme = mode;
    readArtifact.mockResolvedValue({ content: REPORT } as never);
    const paper = (root: HTMLElement) =>
      root.querySelector<HTMLElement>('.squisq-linear')?.style.background;
    const expected = document.createElement('i');
    expected.style.background = gezelReadingSurfaceForMode(mode).background;

    expect(expected.style.background).not.toBe('');
    const report = render(<ReportDocument projectId="p1" path="reports/notes.md" />);
    await report.findByText('Flagged overnight.');
    expect(paper(report.container)).toBe(expected.style.background);

    const status = render(
      <StatusReportPanel
        mode={mode}
        running={false}
        report={{
          headline: 'All quiet',
          report: REPORT,
          generatedAt: new Date().toISOString(),
          trigger: 'auto',
          actions: [],
        }}
      />,
    );
    expect(paper(status.container)).toBe(expected.style.background);
  });
});
