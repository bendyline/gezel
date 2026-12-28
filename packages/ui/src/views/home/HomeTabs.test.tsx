import type { MeesterStatusReport } from '@bendyline/gezel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { type HomeTab, HomeTabs } from './HomeTabs.js';
import { type StartupHandover, startupHandover } from './StartupReadingOverlay.js';
import { freshStatusReport, greetingForHour } from './utils.js';

const poppetjes = vi.hoisted(() => ({ show: false }));
vi.mock('../../components/useShowPoppetjes.js', () => ({
  useShowPoppetjes: () => poppetjes.show,
}));
vi.mock('./StatusReportPanel.js', () => ({
  StatusReportPanel: ({ report }: { report: MeesterStatusReport }) => (
    <div data-testid="status-report-panel">{report.report}</div>
  ),
}));
vi.mock('./IntroHandboekArticle.js', () => ({
  IntroHandboekArticle: () => (
    <div data-testid="home-intro-article">
      <button type="button">Open in Help →</button>
      <div role="radiogroup" aria-label="View as">
        <label>
          <input type="radio" name="intro-mode" checked readOnly />
          Read
        </label>
        <label>
          <input type="radio" name="intro-mode" readOnly />
          Watch
        </label>
      </div>
    </div>
  ),
}));

/** The greeting tab is named for the time of day the test happens to run. */
const GREETING = /^Good (morning|afternoon|evening)$/;

const REPORT: MeesterStatusReport = {
  headline: 'Your space war game is done! Click to play it!',
  cta: { label: 'Open the project', target: { kind: 'project', projectId: 'space-war' } },
  report: '## Space war\nAll levels ship.',
  generatedAt: new Date().toISOString(),
  trigger: 'auto',
  actions: [],
};

function startupCopy(): HTMLElement {
  const node = document.createElement('section');
  node.textContent = 'Startup copy';
  return node;
}

function StartupHarness({ node, handover }: { node: HTMLElement; handover: StartupHandover }) {
  const [reading, setReading] = useState(true);
  return (
    <HomeTabs
      chips={[{ dot: 'var(--sage)', label: '3 ready for you' }]}
      meesterName="Wren"
      meesterPoppetje={null}
      meesterIcon={null}
      meesterIconOverride={false}
      chat={<div data-testid="chat" />}
      tab="greeting"
      onTabChange={() => {}}
      startupReading={reading ? { tab: 'greeting', node, handover } : undefined}
      onLeaveStartupReading={() => setReading(false)}
    />
  );
}

const liveGreeting = () => screen.getByRole('tabpanel', { name: GREETING, hidden: true });

function renderTabs(overrides: Partial<Parameters<typeof HomeTabs>[0]> = {}) {
  return render(
    <HomeTabs
      chips={[]}
      meesterName="Wren"
      meesterPoppetje={null}
      meesterIcon={null}
      meesterIconOverride={false}
      chat={<div data-testid="chat">the conversation</div>}
      tab="greeting"
      onTabChange={() => {}}
      {...overrides}
    />,
  );
}

describe('HomeTabs', () => {
  it('falls back to the time-of-day greeting without a status report', () => {
    renderTabs();
    const expected = `${greetingForHour(new Date().getHours())}.`;
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(expected);
    expect(screen.getByText('Tip of the day')).toBeVisible();
    expect(screen.queryByTestId('status-report-panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Status report' })).toBeNull();
  });

  it('shows the meester headline and dispatches the CTA navigation on click', () => {
    const openTab = vi.fn();
    window.addEventListener('gezel:open-tab', openTab);
    try {
      renderTabs({ statusReport: REPORT });
      const cta = screen.getByRole('button', {
        name: 'Your space war game is done! Click to play it!',
      });
      fireEvent.click(cta);
      expect(openTab).toHaveBeenCalledTimes(1);
      const detail = (openTab.mock.calls[0]?.[0] as CustomEvent).detail;
      expect(detail).toMatchObject({ kind: 'project', id: 'space-war', activate: true });
    } finally {
      window.removeEventListener('gezel:open-tab', openTab);
    }
  });

  it('names the greeting tab for the time of day', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 9, 10, 18, 0));
      renderTabs();
      expect(screen.getByRole('tab', { name: 'Good evening' })).toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: 'Good morning' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the status report in the greeting tab instead of the tip when available', () => {
    renderTabs({ statusReport: REPORT });
    expect(screen.getByRole('tabpanel', { name: GREETING })).toHaveTextContent('All levels ship.');
    expect(screen.queryByText('Tip of the day')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Status report' })).not.toBeInTheDocument();
  });

  // Appended in the thread, the folder question scrolled the first result
  // off the screen (2026-11-09). It is asked here instead, in place of the tip.
  it('asks the folder question in the greeting tab, in place of the tip', () => {
    renderTabs({ invite: <section data-testid="folder-invite">Which folders?</section> });
    const panel = screen.getByRole('tabpanel', { name: GREETING });
    expect(panel).toContainElement(screen.getByTestId('folder-invite'));
    expect(screen.queryByText('Tip of the day')).not.toBeInTheDocument();
  });

  it('leads with the greeting, and lists every tab in order beside it', () => {
    renderTabs({
      tab: 'chat',
      nightReview: {
        windowKey: '2026-10-09',
        windowStart: '2026-10-09T22:00:00.000Z',
        windowEnd: '2026-10-10T06:00:00.000Z',
        tasksCompleted: [],
        reports: [],
        diffpacks: [],
      },
      recentWork: <div>recent files</div>,
      makeSomething: <div>starter cards</div>,
    });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      greetingForHour(new Date().getHours()),
      'Chat with Wren',
      'Night shift',
      'Recent work',
      'Create',
      'Help',
    ]);
    const chat = screen.getByRole('tabpanel', { name: 'Chat with Wren' });
    expect(chat).toContainElement(screen.getByTestId('chat'));
    expect(chat).not.toHaveAttribute('inert');
    expect(screen.queryByText('Tip of the day')).not.toBeInTheDocument();
    expect(screen.queryByText('starter cards')).not.toBeInTheDocument();
  });

  // "Chat with your meester" would change to a name a moment later.
  it.each(['your meester', 'Meester', ''])('names no one while the meester is "%s"', (name) => {
    renderTabs({ meesterName: name });
    expect(screen.getAllByRole('tab')[1]).toHaveTextContent(/^Chat$/);
  });

  it('keeps the conversation mounted, and out of reach, behind another tab', async () => {
    const mounted = vi.fn();
    function Conversation() {
      useEffect(() => {
        mounted();
      }, []);
      return <textarea aria-label="Draft" />;
    }
    function Stateful() {
      const [tab, setTab] = useState<HomeTab>('chat');
      return (
        <HomeTabs
          chips={[]}
          meesterName="Wren"
          meesterPoppetje={null}
          meesterIcon={null}
          meesterIconOverride={false}
          chat={<Conversation />}
          tab={tab}
          onTabChange={setTab}
        />
      );
    }
    const user = userEvent.setup();
    render(<Stateful />);
    await user.type(screen.getByLabelText('Draft'), 'half a thought');

    const help = screen.getByRole('tab', { name: 'Help' });
    await user.click(help);
    expect(screen.getByTestId('home-intro-article')).toBeInTheDocument();
    expect(screen.getByLabelText('Draft').closest('[inert]')).not.toBeNull();
    // A tab is a tab: choosing the open one again changes nothing.
    await user.click(help);
    expect(help).toHaveAttribute('aria-selected', 'true');

    await user.click(screen.getByRole('tab', { name: 'Chat with Wren' }));
    expect(screen.queryByTestId('home-intro-article')).toBeNull();
    expect(screen.getByLabelText('Draft').closest('[inert]')).toBeNull();
    expect(screen.getByLabelText('Draft')).toHaveValue('half a thought');
    expect(mounted).toHaveBeenCalledTimes(1);
  });

  it('keeps the waiting chip in the tab row on every tab', () => {
    const chips = [{ label: '1 waiting on you', dot: 'var(--ochre)', onClick: vi.fn() }];
    for (const tab of ['chat', 'greeting', 'tour'] as const) {
      const { unmount } = renderTabs({ tab, chips });
      expect(screen.getAllByRole('button', { name: '1 waiting on you' })).toHaveLength(1);
      unmount();
    }
  });

  it('opens each tab at its top, wherever the last one was scrolled', () => {
    const tabs = (tab: HomeTab) => (
      <HomeTabs
        chips={[]}
        meesterName="Wren"
        meesterPoppetje={null}
        meesterIcon={null}
        meesterIconOverride={false}
        chat={<div />}
        makeSomething={<div />}
        tab={tab}
        onTabChange={() => {}}
      />
    );
    const { rerender } = render(tabs('make'));
    screen.getByRole('tabpanel', { name: 'Create' }).scrollTop = 240;
    rerender(tabs('greeting'));
    expect(screen.getByRole('tabpanel', { name: GREETING }).scrollTop).toBe(0);
  });

  it('moves between tabs by keyboard', async () => {
    const onTabChange = vi.fn();
    renderTabs({ makeSomething: <div>starter cards</div>, onTabChange });
    screen.getByRole('tab', { name: GREETING }).focus();
    await userEvent.setup().keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Chat with Wren' })).toHaveFocus();
    expect(onTabChange).toHaveBeenCalledWith('chat');
  });

  it('falls back to the greeting when the open tab goes away', () => {
    renderTabs({ tab: 'night' });
    expect(screen.getByRole('tabpanel', { name: GREETING })).toBeVisible();
  });

  it('is only the conversation while the meester welcomes someone new', () => {
    renderTabs({ showTabs: false, tab: 'greeting', lead: <div>recent results</div> });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByText('recent results')).toBeVisible();
    const chat = screen.getByRole('region', { name: 'Meester chat' });
    expect(chat).toContainElement(screen.getByTestId('chat'));
    expect(chat).not.toHaveAttribute('inert');
  });

  it('shows the Handboek article with read and watch choices in the tour', () => {
    renderTabs({ tab: 'tour' });
    expect(screen.getByTestId('home-intro-article')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open in Help/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Read' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Watch' })).not.toBeChecked();
    expect(screen.queryByText('What a meester is')).not.toBeInTheDocument();
    expect(screen.queryByText(/off-disk/i)).not.toBeInTheDocument();
  });

  it('swaps the startup copy for the live panel at once when nothing changed', () => {
    const node = startupCopy();
    const { rerender } = render(<StartupHarness node={node} handover="wait" />);
    expect(node.isConnected).toBe(true);
    expect(liveGreeting()).toHaveAttribute('inert');

    rerender(<StartupHarness node={node} handover="same" />);
    // The copy is not React's: reusing its host for another element left it
    // on screen beside the live panel.
    expect(node.isConnected).toBe(false);
    expect(document.querySelector('.startup-reading-overlay-leaving')).toBeNull();
    expect(liveGreeting()).not.toHaveAttribute('inert');
    expect(document.querySelector('.home-workshop-chips')).toHaveTextContent(/^3 ready for you$/);
  });

  it('fades to the live panel when it has news', async () => {
    const node = startupCopy();
    render(<StartupHarness node={node} handover="changed" />);
    expect(document.querySelector('.startup-reading-overlay-leaving')).not.toBeNull();
    await waitFor(() => expect(node.isConnected).toBe(false));
  });

  it('waits for the person to finish a press in the copy', () => {
    const node = startupCopy();
    const { rerender } = render(<StartupHarness node={node} handover="wait" />);
    fireEvent.pointerDown(node);
    rerender(<StartupHarness node={node} handover="same" />);
    expect(node.isConnected).toBe(true);
    fireEvent.pointerUp(window);
    expect(node.isConnected).toBe(false);
  });

  it('gives the Help reader the full panel instead of the meester figure', () => {
    poppetjes.show = true;
    try {
      const { unmount } = renderTabs();
      expect(screen.getByText('Meester')).toBeInTheDocument();
      expect(document.querySelector('.home-workshop-greeting-cols-fill')).toBeNull();
      unmount();

      renderTabs({ tab: 'tour' });
      expect(screen.queryByText('Meester')).not.toBeInTheDocument();
      expect(document.querySelector('.home-workshop-greeting-cols-fill')).not.toBeNull();
    } finally {
      poppetjes.show = false;
    }
  });
});

describe('startupHandover', () => {
  const saved = { headline: REPORT.headline, content: REPORT.report, at: REPORT.generatedAt };
  const verdict = (overrides: Partial<Parameters<typeof startupHandover>[0]>) =>
    startupHandover({
      tab: 'greeting',
      savedStatus: null,
      liveStatus: null,
      statusSettled: true,
      inviting: false,
      nightSettled: true,
      ...overrides,
    });

  it('waits for the live data the tab shows', () => {
    expect(verdict({ statusSettled: false })).toBe('wait');
    expect(verdict({ tab: 'night', nightSettled: false })).toBe('wait');
  });

  it('swaps silently when the greeting would read the same', () => {
    expect(verdict({})).toBe('same');
    expect(verdict({ savedStatus: saved, liveStatus: REPORT })).toBe('same');
    expect(verdict({ tab: 'tour' })).toBe('same');
  });

  it('fades when the live panel has news', () => {
    expect(verdict({ liveStatus: REPORT })).toBe('changed');
    expect(verdict({ savedStatus: saved })).toBe('changed');
    expect(verdict({ savedStatus: saved, liveStatus: { ...REPORT, headline: 'Newer' } })).toBe(
      'changed',
    );
    expect(verdict({ tab: 'night' })).toBe('changed');
  });

  it('fades to a greeting that has a question the copy never showed', () => {
    expect(verdict({ savedStatus: saved, liveStatus: REPORT, inviting: true })).toBe('changed');
    expect(verdict({ inviting: true, statusSettled: false })).toBe('wait');
  });
});

describe('freshStatusReport', () => {
  it('passes a fresh report through and decays a stale one', () => {
    const now = Date.parse('2026-07-18T12:00:00Z');
    const at = (hoursAgo: number) => new Date(now - hoursAgo * 60 * 60_000).toISOString();
    expect(freshStatusReport({ ...REPORT, generatedAt: at(2) }, now)?.headline).toBe(
      REPORT.headline,
    );
    expect(freshStatusReport({ ...REPORT, generatedAt: at(37) }, now)).toBeNull();
    expect(freshStatusReport(null, now)).toBeNull();
    expect(freshStatusReport({ ...REPORT, generatedAt: 'not-a-date' }, now)).toBeNull();
  });
});
