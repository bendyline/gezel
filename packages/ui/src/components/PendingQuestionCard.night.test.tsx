import type { Question } from '@bendyline/gezel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

// Same jsdom gap the nav spec papers over: the markdown renderer reaches
// `useEffectiveTheme`, which subscribes to `window.matchMedia`.
vi.mock('../theme.js', () => ({ useEffectiveTheme: () => 'dark' }));

const COVERAGE_JSON = '{\n  "batchNumber": 18,\n  "reviewedFiles": []\n}\n';

vi.mock('../api.js', () => ({
  api: createMockApi({
    readDocument: vi.fn().mockResolvedValue({ content: COVERAGE_JSON, kind: 'artifact' }),
    retryTask: vi.fn().mockResolvedValue({ dispatched: true }),
    getNightShiftReview: vi.fn().mockResolvedValue({
      windowKey: '2026-08-25',
      windowStart: '2026-08-25T22:00:00.000Z',
      windowEnd: '2026-08-26T06:00:00.000Z',
      tasksCompleted: [
        {
          ref: 'default/18',
          title: 'Coverage sweep for PR-41',
          projectId: 'default',
          projectName: 'Default',
        },
      ],
      reports: [
        {
          projectId: 'default',
          projectName: 'Default',
          path: 'reports/night-2026-08-25.md',
          title: 'What the night shift found',
          actionCounts: { total: 3, suggested: 2, fired: 1, applied: 0, dismissed: 0 },
        },
      ],
      diffpacks: [],
    }),
  }),
}));

const { PendingQuestionCard } = await import('./PendingQuestionCard.js');
const { api } = await import('../api.js');
const { clearPendingSettingsSection, peekPendingSettingsSection } = await import(
  '../settings-nav.js'
);

function nightCard(over: Partial<Question> = {}): Question {
  return {
    id: 'q1',
    projectId: 'default',
    gezelId: 'wren',
    sessionId: '',
    prompt: 'The night shift finished 1 task and left 1 report for you.',
    choices: ['Dismiss'],
    allowWriteIn: false,
    multiSelect: false,
    createdAt: '2026-08-26T06:00:00.000Z',
    intent: {
      kind: 'night-shift-review',
      windowKey: '2026-08-25',
      tasksCompleted: 1,
      reports: [
        {
          projectId: 'default',
          path: 'reports/night-2026-08-25.md',
          title: 'What the night shift found',
          actionCount: 2,
        },
      ],
    },
    ...over,
  } as Question;
}

describe('night-shift review card', () => {
  it('reads as a hand-off note with the work named, not a tally', async () => {
    render(<PendingQuestionCard question={nightCard()} />);

    await screen.findByText(
      'The night shift finished 1 task and left 1 report for you. There are 2 suggested actions to review.',
    );
    // The work itself, not just its count.
    expect(screen.getByText('Coverage sweep for PR-41')).toBeTruthy();
    expect(screen.getByText('What the night shift found')).toBeTruthy();
  });

  // Landing on the owning project and hunting the artifacts drawer for the
  // file we just named by title is a step the user shouldn't have to take.
  // It opens in the project's file editor: the document tab is the
  // shared-library editor, whose autosave would copy it into the library.
  it('opens the named report itself', async () => {
    const tabs = vi.fn();
    const files = vi.fn();
    window.addEventListener('gezel:open-tab', tabs);
    window.addEventListener('gezel:open-file', files);
    render(<PendingQuestionCard question={nightCard()} />);

    fireEvent.click(await screen.findByText('What the night shift found'));
    window.removeEventListener('gezel:open-tab', tabs);
    window.removeEventListener('gezel:open-file', files);

    expect((tabs.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
      kind: 'project',
      id: 'default',
    });
    expect((files.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({
      projectId: 'default',
      path: 'reports/night-2026-08-25.md',
      source: 'artifacts',
    });
  });

  // The lead report is lifted into the column beside the card, so a row
  // linking to the page the reader is already looking at is noise.
  it('drops the report row for the report already on screen', async () => {
    vi.mocked(api.readDocument).mockResolvedValueOnce({
      content: '# What the night shift found\n\nOne finding.\n',
      kind: 'artifact',
    } as never);
    const { container } = render(
      <PendingQuestionCard
        question={nightCard({
          documentPath: 'projects/default/artifacts/reports/night-2026-08-25.md',
        })}
      />,
    );

    await screen.findByText('Coverage sweep for PR-41');
    expect(container.querySelector('.pending-question-document-panel')).not.toBeNull();
    expect(container.querySelectorAll('.pending-question-night-row')).toHaveLength(1);
  });

  // The regression this card was fixed for: a step's data deliverable was
  // counted as "1 report written" and dumped into the tall document column
  // as a raw literal. Old cards on disk still carry one.
  it('keeps a data attachment out of the document panel', async () => {
    const { container } = render(
      <PendingQuestionCard
        question={nightCard({ documentPath: 'projects/default/artifacts/coverage-18.json' })}
      />,
    );

    await screen.findByText('Coverage sweep for PR-41');
    expect(container.querySelector('.pending-question-document-panel')).toBeNull();
    expect(container.querySelector('.pending-question-splitwrap')).toBeNull();
  });

  // The review is unattended plumbing: it resumes itself when the next window
  // opens, so the card informs and asks nothing (2026-10-08).
  it('says a paused nightly review retries tonight, with nothing to press', async () => {
    const base = nightCard();
    render(
      <PendingQuestionCard
        question={nightCard({
          intent: {
            ...(base.intent as object),
            pausedReview: { projectId: 'default', num: 4 },
          } as Question['intent'],
        })}
      />,
    );

    await screen.findByText(
      /Your nightly review didn't finish; it tries again tonight on its own\./,
    );
    expect(screen.queryByRole('button', { name: /Resume/ })).toBeNull();
    expect(vi.mocked(api.retryTask)).not.toHaveBeenCalled();
  });

  it("gives a quiet night its fix, counts the sweep, and links the week's recap", async () => {
    const base = nightCard();
    const handler = vi.fn();
    window.addEventListener('gezel:add-folder', handler);
    render(
      <PendingQuestionCard
        question={nightCard({
          intent: {
            ...(base.intent as object),
            windowKey: '2026-08-24',
            tasksCompleted: 0,
            reports: [],
            quiet: { reason: 'no-work' },
            weeklyRecap: { week: '2026-W35', path: 'reports/weekly-recap-2026-W35.md' },
          } as unknown as Question['intent'],
        })}
      />,
    );

    await screen.findByText('The night shift ran, but nothing came of it.');
    expect(screen.getByText("Gezel's week")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add a folder' }));
    expect(handler).toHaveBeenCalled();
    window.removeEventListener('gezel:add-folder', handler);
  });

  // The quota reserve has its own Settings page; the link used to open
  // Settings on General and leave the person to find it.
  it.each(['quota-held', 'api-key-held'])(
    'opens the Night shift settings page from a night %s',
    async (reason) => {
      const base = nightCard();
      const navigations: unknown[] = [];
      const onNavigate = (e: Event) => navigations.push((e as CustomEvent).detail);
      window.addEventListener('gezel:navigate', onNavigate);
      try {
        render(
          <PendingQuestionCard
            question={nightCard({
              intent: {
                ...(base.intent as object),
                windowKey: '2026-08-24',
                tasksCompleted: 0,
                reports: [],
                quiet: { reason },
              } as unknown as Question['intent'],
            })}
          />,
        );

        fireEvent.click(await screen.findByRole('button', { name: 'Night Shift settings' }));

        await waitFor(() =>
          expect(navigations).toContainEqual({ view: 'settings', section: 'nightShift' }),
        );
        expect(peekPendingSettingsSection()).toBe('nightShift');
      } finally {
        window.removeEventListener('gezel:navigate', onNavigate);
        clearPendingSettingsSection();
      }
    },
  );
});

// The fix for a night the computer slept through used to show in dev builds,
// where the login item is unsupported, and after both settings were already
// on — a button that changed nothing and said nothing (2026-10-10).
describe('night-shift review card for a night spent asleep', () => {
  const KEEP_RUNNING = 'Keep Gezel running at night';

  function asleepCard(): Question {
    const base = nightCard();
    return nightCard({
      intent: {
        ...(base.intent as object),
        windowKey: '2026-08-24',
        tasksCompleted: 0,
        reports: [],
        quiet: { reason: 'asleep' },
      } as unknown as Question['intent'],
    });
  }

  function withLoginItem(state: { supported: boolean; enabled: boolean }) {
    const set = vi.fn().mockResolvedValue({ supported: state.supported, enabled: state.supported });
    window.__GEZEL__ = {
      ...window.__GEZEL__,
      token: 'test-token',
      startAtLogin: { get: vi.fn().mockResolvedValue(state), set },
    };
    return set;
  }

  // The offer resolves after the first paint, so absence is only meaningful
  // once those reads have landed.
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  afterEach(() => {
    if (window.__GEZEL__) window.__GEZEL__ = { ...window.__GEZEL__, startAtLogin: undefined };
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock' } as never);
    vi.mocked(api.updateConfig).mockClear();
  });

  it('turns on start at login and keep-awake, then says so', async () => {
    const set = withLoginItem({ supported: true, enabled: false });
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      nightShift: { pauseOnBattery: true },
    } as never);
    render(<PendingQuestionCard question={asleepCard()} />);

    fireEvent.click(await screen.findByRole('button', { name: KEEP_RUNNING }));

    await screen.findByText(
      'Gezel now starts when you sign in and keeps the computer awake while it works.',
    );
    expect(set).toHaveBeenCalledWith(true);
    expect(vi.mocked(api.updateConfig)).toHaveBeenCalledWith({
      nightShift: { pauseOnBattery: true, keepAwakeWhileRunning: true },
    });
    expect(screen.queryByRole('button', { name: KEEP_RUNNING })).toBeNull();
  });

  it('offers nothing where the app cannot start at login', async () => {
    withLoginItem({ supported: false, enabled: false });
    render(<PendingQuestionCard question={asleepCard()} />);

    await screen.findByText(/it wasn't running, or the computer was asleep/);
    await settle();
    expect(screen.queryByRole('button', { name: KEEP_RUNNING })).toBeNull();
  });

  it('offers nothing once both settings are already on', async () => {
    withLoginItem({ supported: true, enabled: true });
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      nightShift: { keepAwakeWhileRunning: true },
    } as never);
    render(<PendingQuestionCard question={asleepCard()} />);

    await screen.findByRole('button', { name: 'Dismiss' });
    await waitFor(() => expect(vi.mocked(api.getConfig)).toHaveBeenCalled());
    await settle();
    expect(screen.queryByRole('button', { name: KEEP_RUNNING })).toBeNull();
  });
});
