import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api.js';
import { ModelUseSection } from './ModelUseSection.js';

describe('ModelUseSection', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads an unset setting as Full power and shows no lighter-model picker', () => {
    render(
      <ModelUseSection
        config={null}
        provider="anthropic"
        onSaved={() => {}}
        setStatus={() => {}}
      />,
    );
    expect(screen.getByRole('radio', { name: 'Full power' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.queryByText('Lighter model')).toBeNull();
  });

  it('saves the choice to config.modelRouting with a sentence status', async () => {
    const saved = { modelRouting: 'efficiency' } as never;
    const update = vi.spyOn(api, 'updateConfig').mockResolvedValue(saved);
    const onSaved = vi.fn();
    const setStatus = vi.fn();
    render(
      <ModelUseSection
        config={null}
        provider="anthropic"
        onSaved={onSaved}
        setStatus={setStatus}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Efficiency' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(update).toHaveBeenCalledWith({ modelRouting: 'efficiency' });
    expect(setStatus).toHaveBeenLastCalledWith(
      expect.stringMatching(/^Model use is Efficiency\. /),
    );
  });

  it('under Efficiency names the automatic pick for the provider', async () => {
    vi.spyOn(api, 'getEfficientModelPreview').mockResolvedValue({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
    });
    vi.spyOn(api, 'listProviderModels').mockResolvedValue({ provider: 'anthropic', models: [] });
    render(
      <ModelUseSection
        config={{ modelRouting: 'efficiency' } as never}
        provider="anthropic"
        onSaved={() => {}}
        setStatus={() => {}}
      />,
    );
    expect(screen.getByText('Lighter model')).toBeTruthy();
    await waitFor(() => expect(api.getEfficientModelPreview).toHaveBeenCalledWith('anthropic'));
  });

  it('says so when the provider has no lighter model', () => {
    render(
      <ModelUseSection
        config={{ modelRouting: 'efficiency' } as never}
        provider="ollama"
        onSaved={() => {}}
        setStatus={() => {}}
      />,
    );
    expect(screen.getByText(/has no lighter model/)).toBeTruthy();
  });
});
