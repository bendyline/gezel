import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountStartup as mount } from './screen.js';
import type { StartupHomeBridge } from './types.js';

// Each mount's React roots are unmounted after its test. A root left behind
// re-renders when the reader's lazy chunk lands, which under coverage can be
// after jsdom is torn down ("window is not defined", 2026-11-11 CI).
const disposers: Array<() => void> = [];
function mountStartup(host: StartupHomeBridge) {
  const dispose = mount(host);
  if (dispose) disposers.push(dispose);
}

function bridge(): StartupHomeBridge {
  return {
    active: true,
    snapshot: null,
    state: {
      tab: 'greeting',
      article: 0,
      scroll: 0,
      draft: '',
      focused: false,
      selectionStart: 0,
      selectionEnd: 0,
    },
    save: vi.fn(() => true),
    finish: vi.fn(() => true),
  };
}
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.documentElement.removeAttribute('data-sidebar-side');
  document.body.replaceChildren();
  delete window.__GEZEL_STARTUP__;
  vi.useRealTimers();
});

it('offers keyboard navigation and carries reading selection and a previously saved draft into the handoff', async () => {
  vi.useFakeTimers();
  const host = bridge();
  host.state.draft = '  A draft\nwith spacing  ';
  mountStartup(host);
  expect(document.querySelector('textarea, .startup-search')).toBeNull();
  document.getElementById('startup-tab-tour')!.click();
  await vi.advanceTimersByTimeAsync(120);
  const accept = vi.fn(async () => {});
  window.__GEZEL_STARTUP__!.connect(accept);
  await vi.runAllTimersAsync();
  expect(accept).toHaveBeenCalledWith(
    expect.objectContaining({
      tab: 'tour',
      article: 0,
      draft: host.state.draft,
      focused: false,
    }),
  );
  expect(host.finish).toHaveBeenCalledWith(host.state.draft);
  expect(document.getElementById('startup-home')).toBeNull();
});

it('hands over the saved reading position while the remounted reader is still loading', async () => {
  vi.useFakeTimers();
  const host = bridge();
  host.state.tab = 'tour';
  host.state.scroll = 240;
  mountStartup(host);
  const accept = vi.fn(async () => {});
  window.__GEZEL_STARTUP__!.connect(accept);
  expect(accept).toHaveBeenCalledWith(expect.objectContaining({ tab: 'tour', scroll: 240 }));
  expect(host.save).toHaveBeenCalledWith(expect.objectContaining({ scroll: 240 }));
  await vi.runAllTimersAsync();
});

it('records where the person scrolled the reader', () => {
  mountStartup(bridge());
  const reading = document.getElementById('startup-reading')!;
  Object.defineProperty(reading, 'scrollTop', { configurable: true, value: 90 });
  reading.dispatchEvent(new Event('scroll'));
  expect(window.__GEZEL_STARTUP__!.state().scroll).toBe(90);
});

it('keeps the reader and draft usable if saving to the live app fails', async () => {
  const host = bridge();
  host.state.draft = 'Do not lose this';
  mountStartup(host);
  window.__GEZEL_STARTUP__!.connect(async () => {
    throw new Error('offline');
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(document.getElementById('startup-home')!.inert).toBe(false);
  expect(window.__GEZEL_STARTUP__!.state().draft).toBe('Do not lose this');
  expect(host.finish).not.toHaveBeenCalled();
});

it('opens on the greeting, which has something to read before Gezel is ready', () => {
  const host = bridge();
  mountStartup(host);
  expect(document.getElementById('startup-tab-greeting')).toHaveAttribute('aria-selected', 'true');
  const panel = document.querySelector<HTMLElement>('.home-workshop-panel')!;
  expect(panel.hidden).toBe(false);
  expect(panel).toHaveTextContent('Tip of the day');
  expect(document.getElementById('startup-chat')!.inert).toBe(true);
  expect(host.save).not.toHaveBeenCalled();
});

describe('the Chat tab', () => {
  const chat = () => document.getElementById('startup-chat')!;
  const panel = () => document.querySelector<HTMLElement>('.home-workshop-panel')!;

  it('shows a placeholder conversation above the composer', () => {
    mountStartup(bridge());
    document.getElementById('startup-tab-chat')!.click();
    expect(document.getElementById('startup-tab-chat')).toHaveAttribute('aria-selected', 'true');
    expect(chat().inert).toBe(false);
    expect(panel().hidden).toBe(true);
    expect(chat().querySelectorAll('.startup-bubble .startup-placeholder-line').length).toBe(13);
    expect(chat().querySelectorAll('.startup-bubble-user')).toHaveLength(3);
    // The lines are decoration; "Opening Gezel" is what is said.
    expect(chat().querySelector('.startup-messages')).toHaveAttribute('aria-hidden', 'true');
    expect(chat().querySelector('.startup-composer output')).toHaveTextContent('Opening Gezel');
  });

  it('gives way to another tab, and comes back', () => {
    const host = bridge();
    mountStartup(host);
    document.getElementById('startup-tab-chat')!.click();
    expect(chat().inert).toBe(false);
    expect(panel().hidden).toBe(true);
    expect(host.save).toHaveBeenLastCalledWith(expect.objectContaining({ tab: 'chat' }));

    document.getElementById('startup-tab-greeting')!.click();
    expect(chat().inert).toBe(true);
    expect(panel().hidden).toBe(false);
    expect(window.__GEZEL_STARTUP__!.state().tab).toBe('greeting');
  });

  it('hands over as the conversation, with no copy to hold in place', async () => {
    vi.useFakeTimers();
    mountStartup(bridge());
    document.getElementById('startup-tab-chat')!.click();
    expect(window.__GEZEL_STARTUP__!.reading()).toBeEmptyDOMElement();
    const accept = vi.fn(async () => {});
    window.__GEZEL_STARTUP__!.connect(accept);
    await vi.runAllTimersAsync();
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ tab: 'chat' }));
  });
});

// The start screen showed a brand, a status pill and one Home row, then the
// live bar and rail arrived with six more keys and rows (2026-11-09 review).
describe('the frame it draws', () => {
  it('holds the places of the live title bar and navigation', () => {
    mountStartup(bridge());
    const header = document.querySelector('.startup-header')!;
    expect(header.querySelectorAll('.app-history-key')).toHaveLength(3);
    for (const key of header.querySelectorAll<HTMLButtonElement>('.app-history-key')) {
      expect(key.disabled).toBe(true);
    }
    expect(header.querySelector('.app-header-brand')).toBeNull();
    expect(header.querySelector<HTMLInputElement>('.titlebar-search-input')?.disabled).toBe(true);
    const rail = document.querySelector('.startup-sidebar')!;
    expect(
      [...rail.querySelectorAll('.app-sidebar-item-label')].map((label) => label.textContent),
    ).toEqual(['Home', 'Projects', 'Documents', 'Crew', 'More', 'Knowledge', 'Settings']);
    expect(rail.querySelector('.startup-navigation-rest')?.hasAttribute('inert')).toBe(true);
    expect(document.querySelector('.startup-loading-line')).toHaveTextContent('Opening Gezel');
    expect(document.querySelector('.startup-composer')).not.toBeNull();
  });

  // The frame uses the live app's rules, which read the side off the root:
  // no attribute is the left, `right` the right.
  it('draws the rail on the side the snapshot names', () => {
    const side = () => document.documentElement.getAttribute('data-sidebar-side');
    const saved = (sidebar: 'left' | 'right') => {
      document.body.replaceChildren();
      const host = bridge();
      host.snapshot = {
        version: 1,
        savedAt: '2026-11-11T08:00:00Z',
        meester: { id: 'vanya', name: 'Vanya' },
        theme: 'system',
        sidebar,
        status: null,
        lastMessage: null,
        night: null,
      };
      mountStartup(host);
    };
    saved('right');
    expect(side()).toBe('right');
    // Over a side the page already painted, such as theme-init.js's.
    saved('left');
    expect(side()).toBeNull();
    // With no snapshot the painted side stands.
    document.documentElement.setAttribute('data-sidebar-side', 'right');
    document.body.replaceChildren();
    mountStartup(bridge());
    expect(side()).toBe('right');
  });

  it('shows the live tabs, with Night shift only when there is a night to read about', () => {
    vi.useFakeTimers({ now: new Date('2026-11-10T08:00:00Z') });
    mountStartup(bridge());
    const tabs = () =>
      [...document.querySelectorAll('.home-workshop-tab')].map((tab) => tab.textContent);
    expect(tabs()).toEqual([
      expect.stringMatching(/^Good /),
      'Chat',
      'Recent work',
      'Create',
      'Help',
    ]);
    const saved = (windowEnd: string, completed: number) => {
      document.body.replaceChildren();
      const host = bridge();
      host.snapshot = {
        version: 1,
        savedAt: '2026-11-10T08:00:00Z',
        meester: { id: 'vanya', name: 'Vanya' },
        theme: 'system',
        sidebar: 'right',
        status: null,
        lastMessage: null,
        night: { windowEnd, completed, reports: [] },
      };
      mountStartup(host);
    };
    // Live Home offers neither, so a tab here would vanish at the handover and
    // move every tab after it.
    saved('2026-11-09T06:00:00Z', 2);
    expect(tabs()).not.toContain('Night shift');
    saved('2026-11-10T06:00:00Z', 0);
    expect(tabs()).not.toContain('Night shift');

    saved('2026-11-10T06:00:00Z', 2);
    expect(tabs()).toEqual([
      expect.stringMatching(/^Good /),
      'Chat with Vanya',
      'Night shift',
      'Recent work',
      'Create',
      'Help',
    ]);
    // The Chat tab names the Meester, so the row beside it does not.
    expect(document.querySelector('.app-sidebar-home')).toHaveTextContent(/^Home$/);
  });

  it('draws the welcome for a home nobody has used yet, with no tabs', () => {
    const host = bridge();
    host.snapshot = {
      version: 1,
      savedAt: '2026-11-10T08:00:00Z',
      meester: { id: 'vanya', name: 'Vanya' },
      welcome: true,
      theme: 'system',
      sidebar: 'right',
      status: null,
      lastMessage: null,
      night: null,
    };
    mountStartup(host);
    expect(document.getElementById('startup-home')?.dataset.shape).toBe('welcome');
    expect(document.querySelector<HTMLElement>('.home-workshop-tabbar')?.hidden).toBe(true);
    // The welcome is a conversation, whatever tab a launch starts on.
    expect(document.getElementById('startup-chat')!.inert).toBe(false);
    document.querySelector<HTMLElement>('.app-sidebar-home')!.click();
    expect(window.__GEZEL_STARTUP__!.state().tab).toBe('chat');
    expect(document.querySelector('.startup-welcome .meester-welcome-title')).toHaveTextContent(
      "I'm Vanya — I run things here.",
    );
    expect(document.querySelectorAll('.startup-placeholder-cards > span')).toHaveLength(4);
  });

  it('draws the first launch before there is a Meester: an empty plank and one key', () => {
    const host = bridge();
    host.snapshot = {
      version: 1,
      savedAt: '2026-11-10T08:00:00Z',
      meester: null,
      welcome: true,
      theme: 'system',
      sidebar: 'left',
      status: null,
      lastMessage: null,
      night: null,
    };
    mountStartup(host);
    expect(document.querySelector('.startup-messages')).toBeNull();
    expect(document.querySelector('.app-sidebar-home')).toHaveTextContent('Get started');
    expect(document.querySelector('.meester-welcome-title')).toHaveTextContent(/^Good \w+\.$/);
    expect(document.querySelector('.meester-welcome-figure .home-workshop-shelf')).not.toBeNull();
    expect(document.querySelector('.startup-placeholder-key')).not.toBeNull();
    expect(document.querySelector('.startup-placeholder-cards')).toBeNull();
  });

  it('says plain Chat while the Meester has no name of their own', () => {
    const host = bridge();
    host.snapshot = {
      version: 1,
      savedAt: '2026-11-10T08:00:00Z',
      meester: { id: 'vanya', name: 'meester' },
      theme: 'system',
      sidebar: 'left',
      status: null,
      lastMessage: null,
      night: null,
    };
    mountStartup(host);
    expect(document.getElementById('startup-tab-chat')).toHaveTextContent(/^Chat$/);
  });
});
