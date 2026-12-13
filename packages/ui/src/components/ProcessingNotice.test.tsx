import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useProcessing } from './ProcessingNotice.js';
import { FirstRunProvider } from './first-run-context.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('sends to the chosen cloud provider without asking, and re-reads settings that changed', async () => {
  // Turn external AI off without invalidating the config cached for display.
  let securityPolicy: Record<string, unknown> = {};
  vi.stubGlobal('fetch', async () => Response.json({ provider: 'openai', securityPolicy }));
  const allowed = vi.fn();
  const denied = vi.fn();
  function RequestButton() {
    const { check, notice } = useProcessing(undefined, false);
    return (
      <>
        {notice}
        <button type="button" onClick={() => check().then(allowed, denied)}>
          Send
        </button>
      </>
    );
  }
  render(
    <FirstRunProvider value={false}>
      <RequestButton />
    </FirstRunProvider>,
  );
  expect(await screen.findByText(/OpenAI · Your provider may charge/)).toBeVisible();

  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(allowed).toHaveBeenCalledOnce());
  expect(screen.queryByRole('dialog')).toBeNull();

  securityPolicy = { allowExternalChat: false };
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(denied).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'External AI is off in Settings.' }),
    ),
  );
  expect(allowed).toHaveBeenCalledOnce();
});
