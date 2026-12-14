import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FirstRunProvider } from './first-run-context.js';
import { useTaskStartCheck } from './task-start.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('starts on the chosen cloud provider without asking, and re-reads settings that changed', async () => {
  // Turn external AI off without invalidating the config cached for display.
  let securityPolicy: Record<string, unknown> = {};
  vi.stubGlobal('fetch', async () => Response.json({ provider: 'openai', securityPolicy }));
  const allowed = vi.fn();
  const denied = vi.fn();
  function StartButton() {
    const { check } = useTaskStartCheck(undefined, false);
    return (
      <button type="button" onClick={() => check().then(allowed, denied)}>
        Start
      </button>
    );
  }
  render(
    <FirstRunProvider value={false}>
      <StartButton />
    </FirstRunProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() => expect(allowed).toHaveBeenCalledOnce());
  expect(screen.queryByRole('dialog')).toBeNull();

  securityPolicy = { allowExternalChat: false };
  fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  await waitFor(() =>
    expect(denied).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'External AI is off in Settings.' }),
    ),
  );
  expect(allowed).toHaveBeenCalledOnce();
});

it('names the setting that rules task work out', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({ provider: 'llama-cpp', aiEngagementMode: 'off' }),
  );
  function Blocked() {
    const { blocked } = useTaskStartCheck();
    return <output>{blocked ?? 'clear'}</output>;
  }
  render(
    <FirstRunProvider value={false}>
      <Blocked />
    </FirstRunProvider>,
  );
  expect(await screen.findByText('Allow task work in Settings')).toBeInTheDocument();
});
