import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AiGezelLinkState, parseAiGezelLinkState } from '../port/gezel-link.js';
import { GezelLinkSetting } from './gezel-link.js';

afterEach(cleanup);

function show(state: AiGezelLinkState, over = {}) {
  const handlers = { onChange: vi.fn(), onTryAgain: vi.fn(), onLearnMore: vi.fn() };
  render(<GezelLinkSetting appName="Qualla" enabled state={state} {...handlers} {...over} />);
  return handlers;
}

describe('GezelLinkSetting', () => {
  it('is a checkbox with a link to more about it, and says nothing about Gezel while it is off', () => {
    const { onChange, onLearnMore } = show({ status: 'off' }, { enabled: false });
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Connect to Gezel' }));
    expect(onChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'What this means' }));
    expect(onLearnMore).toHaveBeenCalled();
  });

  it('leaves the link out where there is nothing to open', () => {
    show({ status: 'connected' }, { onLearnMore: undefined });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the code to type into Gezel, and can give up meanwhile', () => {
    const { onChange } = show({ status: 'connecting', verificationCode: '4821' });
    expect(screen.getByRole('status').textContent).toBe(
      'To allow Qualla, type this code into Gezel: 4821',
    );
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('says what it is connected to', () => {
    show({ status: 'connected', version: '1.2.13' });
    expect(screen.getByRole('status').textContent).toBe('Connected to Gezel 1.2.13.');
  });

  it('stays on while Gezel is away, and says who runs models then', () => {
    const { onTryAgain } = show({ status: 'away', reason: 'not-running' });
    expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    expect(screen.getByRole('status').textContent).toBe(
      'Gezel is closed. Until you open it, Qualla runs models on this computer by itself.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }));
    expect(onTryAgain).toHaveBeenCalled();
  });

  it('says that trying again asks the person in Gezel', () => {
    show({ status: 'away', reason: 'declined' });
    expect(screen.getByRole('button', { name: 'Ask Gezel again' })).toBeTruthy();
  });

  it('takes the words of the app', () => {
    show({ status: 'connected' }, { labels: { connect: 'Use my Gezel', connected: () => 'Yes.' } });
    expect(screen.getByRole('checkbox', { name: 'Use my Gezel' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Yes.');
  });
});

describe('parseAiGezelLinkState', () => {
  it.each<AiGezelLinkState>([
    { status: 'off' },
    { status: 'connecting' },
    { status: 'connecting', verificationCode: '4821' },
    { status: 'connected', version: '1.2.13' },
    { status: 'away', reason: 'not-running' },
    { status: 'away', reason: 'failed', message: 'the disk is full' },
  ])('accepts %j', (state) => {
    expect(parseAiGezelLinkState(state)).toEqual(state);
  });

  it.each([
    null,
    'off',
    { status: 'open' },
    { status: 'away' },
    { status: 'away', reason: 'bored' },
    { status: 'connecting', verificationCode: 4821 },
    { status: 'connecting', verificationCode: '1'.repeat(17) },
    { status: 'away', reason: 'failed', message: 'x'.repeat(2_001) },
  ])('refuses %j', (value) => {
    expect(parseAiGezelLinkState(value)).toBeNull();
  });

  it('drops what it does not know', () => {
    expect(parseAiGezelLinkState({ status: 'off', token: 'secret' })).toEqual({ status: 'off' });
  });
});
