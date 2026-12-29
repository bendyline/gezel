import type { ConfigResponse } from '@bendyline/gezel-client';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));

const { OpenRouterAudioChoice } = await import('./OpenRouterAudioChoice.js');
const { api } = await import('../api.js');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listOpenRouterAudioModels).mockResolvedValue({
    transcription: [],
    speech: [
      { id: 'other/voice', name: 'Other', voices: ['a'] },
      {
        id: 'hexgrad/kokoro-82m',
        name: 'Kokoro',
        voices: ['af_heart', 'bm_george'],
        recommended: true,
      },
    ],
  });
});

it('is absent for someone who never signed in to OpenRouter', () => {
  const { container } = render(
    <OpenRouterAudioChoice kind="speech" config={{} as ConfigResponse} onSaved={vi.fn()} />,
  );
  expect(container).toBeEmptyDOMElement();
});

it('starts on this computer, and says what leaves once OpenRouter is chosen', async () => {
  const user = userEvent.setup();
  const onSaved = vi.fn();
  vi.mocked(api.updateConfig).mockResolvedValue({ transcriptionEngine: 'openrouter' } as never);
  const { rerender } = render(
    <OpenRouterAudioChoice
      kind="transcription"
      config={{ hasOpenrouterApiKey: true } as ConfigResponse}
      onSaved={onSaved}
    />,
  );
  expect(screen.getByRole('radio', { name: 'On this computer' })).toBeChecked();
  expect(api.listOpenRouterAudioModels).not.toHaveBeenCalled();
  await user.click(screen.getByRole('radio', { name: 'OpenRouter' }));
  expect(api.updateConfig).toHaveBeenCalledWith({ transcriptionEngine: 'openrouter' });
  expect(onSaved).toHaveBeenCalledWith({ transcriptionEngine: 'openrouter' });
  rerender(
    <OpenRouterAudioChoice
      kind="transcription"
      config={{ hasOpenrouterApiKey: true, transcriptionEngine: 'openrouter' } as ConfigResponse}
      onSaved={onSaved}
    />,
  );
  expect(
    screen.getByText(/go to OpenRouter and the company running the model/),
  ).toBeInTheDocument();
  expect(screen.getByText(/kept on this computer still uses the engine below/)).toBeInTheDocument();
});

it('lets the person pick a voice of the model in use', async () => {
  const user = userEvent.setup();
  vi.mocked(api.updateConfig).mockResolvedValue({} as never);
  render(
    <OpenRouterAudioChoice
      kind="speech"
      config={{ hasOpenrouterApiKey: true, speechEngine: 'openrouter' } as ConfigResponse}
      onSaved={vi.fn()}
    />,
  );
  await user.click(await screen.findByRole('button', { name: 'Voice: af_heart' }));
  await user.click(screen.getByRole('option', { name: 'bm_george' }));
  expect(api.updateConfig).toHaveBeenCalledWith({ openrouter: { speechVoice: 'bm_george' } });
});
