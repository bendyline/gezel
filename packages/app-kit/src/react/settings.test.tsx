import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiModelDownloadInfo, AiModelInfo } from '../port/types.js';
import { createFakeAiHost } from '../testing/fake-host.js';
import { AiSettings } from './components.js';
import { AiProvider } from './context.js';
import type { AiKitLabels } from './labels.js';

afterEach(cleanup);

const writer: AiModelInfo = {
  id: 'gezel:writer',
  label: 'Writer',
  local: false,
  contextWindow: null,
  isDefault: true,
};
const qwen: AiModelInfo = {
  id: 'llama-cpp:qwen3-4b',
  label: 'Qwen3 4B',
  local: true,
  contextWindow: 32_768,
  isDefault: false,
};
const gemma: AiModelDownloadInfo = {
  id: 'llama-cpp:gemma',
  label: 'Gemma 12B',
  contextWindow: 32_768,
  downloadBytes: 7_000_000_000,
  state: 'download-required',
  fit: { tier: 'fits', label: 'fits', detail: 'Fits in memory.' },
  score: 100,
  recommended: true,
  docbench: { score: 64, band: 3, version: '0.2.2', families: { review: 50 } },
};

function renderSettings(
  host: ReturnType<typeof createFakeAiHost>,
  labels: Partial<AiKitLabels> = { appName: 'Sentinel' },
) {
  return render(
    <AiProvider host={host} labels={labels}>
      <AiSettings>{(settings) => <p>Extra section for {settings.status?.kind}</p>}</AiSettings>
    </AiProvider>,
  );
}

describe('<AiSettings>', () => {
  it('shows only the switch while AI is off', async () => {
    renderSettings(createFakeAiHost());
    const toggle = await screen.findByRole('checkbox', { name: 'Use AI features' });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/Sentinel can offer AI features/)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText(/Extra section/)).toBeNull();
  });

  it('turns AI on, then offers the model picker and the app’s own sections', async () => {
    const host = createFakeAiHost({ models: [writer, qwen] });
    renderSettings(host);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Use AI features' }));
    const picker = await screen.findByRole('combobox', { name: 'Model' });
    expect(screen.getByRole('option', { name: 'Default: Writer' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Qwen3 4B (on this device)' })).toBeTruthy();
    expect(screen.getByText('Extra section for ready')).toBeTruthy();
    fireEvent.change(picker, { target: { value: qwen.id } });
    await waitFor(async () => expect((await host.getPreferences()).model).toBe(qwen.id));
  });

  it('shows the verification code while the person’s Gezel asks for approval', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      providerInstalled: true,
      models: [writer],
    });
    renderSettings(host);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect to Gezel' }));
    await act(async () => {
      host.setStatus({
        kind: 'connecting',
        step: 'awaiting-approval',
        verificationCode: 'QRST-5678',
        progress: null,
      });
    });
    expect(screen.getByText('QRST-5678')).toBeTruthy();
    expect(screen.getByText(/approve Sentinel/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(
      'Waiting for approval in the connected app…',
    );
  });

  it('offers the recommended model to someone with none, and uses it once downloaded', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      models: [],
      availableModels: [gemma],
      installs: 'manual',
    });
    renderSettings(host);
    const add = await screen.findByRole('button', {
      name: 'Add recommended model (Gemma 12B, 6.5 GB)',
    });
    fireEvent.click(add);
    const cancel = await screen.findByRole('button', { name: 'Cancel download' });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await act(async () => {
      host.progressInstall(gemma.id, {
        phase: 'downloading',
        message: 'Downloading Gemma',
        percent: 42,
      });
    });
    expect(screen.getByText('Downloading Gemma (42%)')).toBeTruthy();
    await act(async () => host.finishInstall(gemma.id));
    await waitFor(async () => expect((await host.getPreferences()).model).toBe(gemma.id));
    expect(screen.queryByRole('button', { name: 'Cancel download' })).toBeNull();
  });

  it('shows a measured score and its caution only when the app asks', async () => {
    const host = createFakeAiHost({
      preferences: { enabled: true },
      models: [],
      availableModels: [gemma],
    });
    renderSettings(host, {
      appName: 'DocBlocks',
      measuredScore: (docbench) => `docbench ${Math.round(docbench.score)}`,
      lowScoreWarning: { below: 70, message: 'This model has a lower-end DocBench score.' },
    });
    expect(
      await screen.findByRole('button', {
        name: 'Add recommended model (Gemma 12B, 6.5 GB, docbench 64)',
      }),
    ).toBeTruthy();
    expect(screen.getByText('This model has a lower-end DocBench score.')).toBeTruthy();
  });

  it('opens the full catalog and downloads the chosen model', async () => {
    const other: AiModelDownloadInfo = {
      ...gemma,
      id: 'llama-cpp:phi',
      label: 'Phi',
      recommended: false,
      score: 80,
    };
    const host = createFakeAiHost({
      preferences: { enabled: true },
      models: [writer],
      availableModels: [gemma, other],
    });
    renderSettings(host);
    fireEvent.click(await screen.findByRole('button', { name: 'Add model…' }));
    const catalog = await screen.findByRole('combobox', { name: 'Model to download' });
    fireEvent.change(catalog, { target: { value: other.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Download model' }));
    await waitFor(async () => expect((await host.getPreferences()).model).toBe(other.id));
  });

  it('offers the way back to built-in AI while the person’s Gezel serves', async () => {
    const host = createFakeAiHost({ preferences: { enabled: true }, models: [writer] });
    renderSettings(host);
    await act(async () => {
      await host.connect();
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Use built-in AI' }));
    await waitFor(() => expect(host.calls).toContain('disconnect'));
  });

  it('offers a retry after an error the host can recover from', async () => {
    const host = createFakeAiHost({ preferences: { enabled: true } });
    renderSettings(host);
    await screen.findByRole('checkbox');
    await act(async () => {
      host.setStatus({
        kind: 'error',
        error: { code: 'runtime-missing', message: 'The engine is missing.' },
        retryable: true,
      });
    });
    expect(screen.getByRole('status').textContent).toBe('The engine is missing.');
    fireEvent.click(screen.getByRole('button', { name: 'Try built-in AI again' }));
    await waitFor(() =>
      expect(host.calls.filter((call) => call === 'setPreferences')).toHaveLength(1),
    );
  });
});
