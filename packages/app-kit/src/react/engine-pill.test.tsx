import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiActivity, AiActivityModel, ReadAiActivity } from '../port/activity.js';
import { EnginePill } from './engine-pill.js';

const GB = 1024 ** 3;

const gemma: AiActivityModel = {
  id: 'llama-cpp:gemma4-e4b-q4',
  name: 'Gemma 4 (E4B, Q4)',
  state: 'working',
  running: 3,
  waiting: 2,
  slots: 4,
  reservedBytes: 6 * GB,
  unloadsAt: null,
};
const busy: AiActivity = {
  models: [gemma],
  memory: {
    kind: 'vram',
    aiBytes: 6 * GB,
    approximate: true,
    otherBytes: 2 * GB,
    totalBytes: 24 * GB,
  },
};
const nothing: AiActivity = { models: [], memory: null };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Let the answer arrive, after some time if asked. */
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

async function show(answer: AiActivity | null) {
  const read = vi.fn<ReadAiActivity>(async () => answer);
  const view = render(<EnginePill read={read} />);
  await settle();
  return { read, view };
}

describe('EnginePill', () => {
  it('shows the share of memory that AI and everything else hold as a bar, and says it in words', async () => {
    const { view } = await show(busy);
    const pill = screen.getByRole('button', {
      name: 'AI: working, using about 6.0 GB of 24 GB, and everything else 2.0 GB',
      expanded: false,
    });
    expect(pill.dataset.active).toBe('true');
    const width = (part: string) =>
      view.container.querySelector<HTMLElement>(`.gk-engine-${part}`)?.style.width;
    expect(width('fill')).toBe('25%');
    expect(Number.parseFloat(width('other') ?? '')).toBeCloseTo(100 / 12);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('leaves everything else off the bar and out of the words where the system does not say', async () => {
    const memory = {
      kind: 'vram',
      aiBytes: 6 * GB,
      approximate: true,
      otherBytes: null,
      totalBytes: 24 * GB,
    } as const;
    const { view } = await show({ models: [gemma], memory });
    expect(
      screen.getByRole('button', { name: 'AI: working, using about 6.0 GB of 24 GB' }),
    ).toBeTruthy();
    expect(view.container.querySelector<HTMLElement>('.gk-engine-other')?.style.width).toBe('0%');
  });

  it('opens to the models, how many requests each works on, and the memory', async () => {
    const { view } = await show(busy);
    fireEvent.click(screen.getByRole('button'));
    const panel = within(screen.getByRole('region', { name: 'AI in this app' }));
    expect(panel.getByText('Graphics memory')).toBeTruthy();
    expect(panel.getByText('about 6.0 GB')).toBeTruthy();
    // Free is what neither AI nor anything else uses.
    expect(panel.getByText('16 GB')).toBeTruthy();
    expect(panel.getByText('Gemma 4 (E4B, Q4)')).toBeTruthy();
    expect(panel.getByText('Working on 3 requests, up to 4 at once, 2 waiting')).toBeTruthy();
    expect(view.container.querySelectorAll('.gk-engine-slots > span')).toHaveLength(4);
    expect(view.container.querySelectorAll('.gk-engine-slots [data-busy]')).toHaveLength(3);
  });

  it('says when an idle model unloads, and calls one without a name by its id', async () => {
    const { name: _, ...unnamed } = gemma;
    const unloadsAt = Date.now() + 4.5 * 60_000;
    const idle = { ...unnamed, state: 'idle', running: 0, waiting: 0, slots: 1 } as const;
    await show({ ...busy, models: [{ ...idle, unloadsAt }] });
    fireEvent.click(screen.getByRole('button', { name: /^AI: ready/ }));
    expect(screen.getByText('llama-cpp:gemma4-e4b-q4')).toBeTruthy();
    expect(screen.getByText('Ready, one at a time, unloads in about 4 min')).toBeTruthy();
  });

  it('says that nothing is loaded instead of drawing empty facts', async () => {
    await show(nothing);
    fireEvent.click(screen.getByRole('button', { name: 'AI: no model in memory' }));
    expect(screen.getByText(/^No model is in memory\./)).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('shows what everything else uses while no model is loaded', async () => {
    const memory = { ...busy.memory, kind: 'vram', aiBytes: 0, approximate: false } as const;
    const { view } = await show({
      models: [],
      memory: { ...memory, otherBytes: 9 * GB, totalBytes: 24 * GB },
    });
    const pill = screen.getByRole('button', {
      name: 'AI: no model in memory, and everything else uses 9.0 GB of 24 GB',
    });
    expect(pill.dataset.active).toBeUndefined();
    const width = (part: string) =>
      view.container.querySelector<HTMLElement>(`.gk-engine-${part}`)?.style.width;
    expect([width('fill'), width('other')]).toEqual(['0%', '37.5%']);
    fireEvent.click(pill);
    const panel = within(screen.getByRole('region', { name: 'AI in this app' }));
    expect(panel.getByText('9.0 GB')).toBeTruthy();
    expect(panel.getByText('15 GB')).toBeTruthy();
    expect(panel.getByText(/^No model is in memory\./)).toBeTruthy();
  });

  it('closes on Escape, with the focus back on the pill, and on a press elsewhere', async () => {
    await show(busy);
    const pill = screen.getByRole('button');
    fireEvent.click(pill);
    fireEvent.pointerDown(screen.getByRole('region'));
    expect(screen.getByRole('region')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('region')).toBeNull();
    expect(document.activeElement).toBe(pill);
    fireEvent.click(pill);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('is not there when the app cannot know', async () => {
    const { view } = await show(null);
    expect(view.container.childElementCount).toBe(0);
  });

  it('says so when reading fails, and recovers', async () => {
    const read = vi.fn<ReadAiActivity>().mockRejectedValueOnce(new Error('gone'));
    read.mockResolvedValue(busy);
    render(<EnginePill read={read} />);
    await settle();
    expect(screen.getByRole('button', { name: /could not be read/ })).toBeTruthy();
    await settle(5_000);
    expect(screen.getByRole('button', { name: /^AI: working/ })).toBeTruthy();
  });

  it('looks more often while a model works or the panel is open', async () => {
    const { read } = await show(nothing);
    await settle(4_900);
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button'));
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    await settle(2_000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('never asks while an answer is due, while hidden, or once it is gone', async () => {
    let answer: (activity: AiActivity) => void = () => {};
    const read = vi.fn<ReadAiActivity>(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const view = render(<EnginePill read={read} />);
    await settle(60_000);
    fireEvent(document, new Event('visibilitychange'));
    expect(read).toHaveBeenCalledTimes(1);

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    answer(nothing);
    await settle(60_000);
    expect(read).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    expect(read).toHaveBeenCalledTimes(2);

    answer(nothing);
    await settle();
    view.unmount();
    await settle(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
