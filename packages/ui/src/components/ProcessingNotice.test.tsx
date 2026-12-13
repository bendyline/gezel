import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useProcessing } from './ProcessingNotice.js';
import { FirstRunProvider } from './first-run-context.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('checks the current destination before asking and again after consent', async () => {
  // Change the provider without invalidating the config cached for display.
  let provider = 'android-mlkit';
  vi.stubGlobal('fetch', async () => Response.json({ provider }));
  const allowed = vi.fn();
  const denied = vi.fn();
  function RequestButton() {
    const { authorize, notice, dialog } = useProcessing(undefined, false);
    return (
      <>
        {notice}
        <button
          type="button"
          onClick={() => authorize('reply', 'This message').then(allowed, denied)}
        >
          Send
        </button>
        {dialog}
      </>
    );
  }
  render(
    <FirstRunProvider value={false}>
      <RequestButton />
    </FirstRunProvider>,
  );
  await screen.findByText(/On this device/);
  provider = 'openai';
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText('OpenAI')).toBeVisible();

  provider = 'anthropic';
  fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
  await waitFor(() =>
    expect(denied).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('AI settings changed') }),
    ),
  );
  expect(allowed).not.toHaveBeenCalled();
});
