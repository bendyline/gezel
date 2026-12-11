import type {
  ModelServerTestResult,
  ModelServerView,
  ModelServersResponse,
} from '@bendyline/gezel-client';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));

const { ModelServersSettings } = await import('./ModelServersSettings.js');
const { api } = await import('../api.js');

const FLAVORS: ModelServersResponse['flavors'] = [
  { id: 'generic', label: 'Any OpenAI-compatible server' },
  { id: 'llama-cpp', label: 'llama.cpp server' },
  { id: 'lm-studio', label: 'LM Studio' },
  { id: 'vllm', label: 'vLLM' },
];

const FINGERPRINT = Array.from({ length: 32 }, () => 'C6').join(':');

const SELF_SIGNED: ModelServerTestResult = {
  probe: {
    at: '2026-12-06T20:00:00.000Z',
    stages: [
      { id: 'reach', ok: true, detail: 'Reached box.local:3748.' },
      {
        id: 'certificate',
        ok: false,
        detail:
          'The server uses a self-signed certificate. Check its fingerprint and confirm it to continue.',
      },
    ],
  },
  certificate: {
    trusted: false,
    fingerprint256: FINGERPRINT,
    subject: 'Ghost Core',
    validTo: 'Sep 16 14:58:03 2027 GMT',
  },
  needsCertificateConfirmation: true,
  models: [],
};

const PASSED: ModelServerTestResult = {
  probe: {
    at: '2026-12-06T20:01:00.000Z',
    stages: [
      { id: 'reach', ok: true, detail: 'Reached box.local:3748.' },
      { id: 'certificate', ok: true, detail: 'Self-signed certificate you confirmed.' },
      { id: 'api-root', ok: true, detail: 'https://box.local:3748/v1/openai/models answered.' },
      { id: 'key', ok: true, detail: 'The key was accepted.' },
      { id: 'models', ok: true, detail: 'Found 2 models.' },
      { id: 'server-type', ok: true, detail: 'Looks like a llama.cpp server.' },
    ],
    suggestedFlavor: 'llama-cpp',
    modelIds: ['ghost-local/qwen3.8:27b', 'ghost-local/inkling-2:mini'],
  },
  models: [{ id: 'ghost-local/qwen3.8:27b' }, { id: 'ghost-local/inkling-2:mini' }],
};

const SAVED: ModelServerView = {
  id: 'ghost-core',
  name: 'Ghost Core',
  baseUrl: 'https://box.local:3748/v1/openai',
  flavor: 'llama-cpp',
  probe: PASSED.probe,
  hasKey: true,
  restrictsPersonalData: true,
  restrictPersonalDataChosen: false,
  onThisComputer: false,
  allowedBySecurityLevel: true,
  canFindContextSize: true,
};

describe('ModelServersSettings', () => {
  beforeEach(() => {
    vi.mocked(api.listModelServers!).mockReset();
    vi.mocked(api.testModelServerDraft!).mockReset();
    vi.mocked(api.addModelServer!).mockReset();
    vi.mocked(api.updateModelServer!).mockReset();
  });

  it('adds a self-signed server only after its certificate is trusted', async () => {
    vi.mocked(api.listModelServers!).mockResolvedValue({ servers: [], flavors: FLAVORS });
    vi.mocked(api.testModelServerDraft!)
      .mockResolvedValueOnce(SELF_SIGNED)
      .mockResolvedValueOnce(PASSED);
    vi.mocked(api.addModelServer!).mockResolvedValue(SAVED);
    render(<ModelServersSettings />);

    await screen.findByText(/No model servers yet/);
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ghost Core' } });
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'https://box.local:3748/v1/openai' },
    });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));

    await screen.findByText(FINGERPRINT);
    expect(api.testModelServerDraft).toHaveBeenLastCalledWith({
      baseUrl: 'https://box.local:3748/v1/openai',
      flavor: 'generic',
      name: 'Ghost Core',
      apiKey: 'sk-test',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trust this certificate' }));
    await screen.findByText(/Found 2 models/);
    expect(api.testModelServerDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmCertificate: FINGERPRINT }),
    );

    fireEvent.click(
      screen.getByRole('button', { name: 'Set the server type to llama.cpp server' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.addModelServer).toHaveBeenCalledWith({
        name: 'Ghost Core',
        baseUrl: 'https://box.local:3748/v1/openai',
        flavor: 'llama-cpp',
        apiKey: 'sk-test',
        confirmCertificate: FINGERPRINT,
      }),
    );
  });

  it('says what the restriction switch keeps back, and lets the person turn it off', async () => {
    vi.mocked(api.listModelServers!).mockResolvedValue({ servers: [SAVED], flavors: FLAVORS });
    vi.mocked(api.updateModelServer!).mockResolvedValue({ ...SAVED, restrictsPersonalData: false });
    render(<ModelServersSettings />);

    const restrict = await screen.findByRole('checkbox', {
      name: 'Restrict personal or cloud data from being sent to this server',
    });
    expect(restrict).toBeChecked();
    expect(screen.getByText(/treats this server like a cloud AI/)).toBeInTheDocument();
    expect(screen.getByText(/2 models found/)).toBeInTheDocument();

    fireEvent.click(restrict);
    await waitFor(() =>
      expect(api.updateModelServer).toHaveBeenCalledWith('ghost-core', {
        restrictPersonalData: false,
      }),
    );
  });

  it('shows which models take images and lets the person change it', async () => {
    vi.mocked(api.listModelServers!).mockResolvedValue({
      servers: [
        { ...SAVED, probe: { ...PASSED.probe, imageModelIds: ['ghost-local/qwen3.8:27b'] } },
      ],
      flavors: FLAVORS,
    });
    vi.mocked(api.updateModelServer!).mockResolvedValue(SAVED);
    render(<ModelServersSettings />);

    const sees = await screen.findByRole('checkbox', {
      name: 'Send ghost-local/qwen3.8:27b images',
    });
    expect(sees).toBeChecked();
    const blind = screen.getByRole('checkbox', { name: 'Send ghost-local/inkling-2:mini images' });
    expect(blind).not.toBeChecked();
    expect(screen.getByText(/takes images, the server says it does/)).toBeInTheDocument();

    fireEvent.click(blind);
    await waitFor(() =>
      expect(api.updateModelServer).toHaveBeenCalledWith('ghost-core', {
        models: { 'ghost-local/inkling-2:mini': { images: true } },
      }),
    );
    // Turning one off that the server reports is the person's choice too.
    fireEvent.click(sees);
    await waitFor(() =>
      expect(api.updateModelServer).toHaveBeenCalledWith('ghost-core', {
        models: { 'ghost-local/qwen3.8:27b': { images: false } },
      }),
    );
  });

  it('says which settings each model runs with, and when it has none', async () => {
    vi.mocked(api.listModelServers!).mockResolvedValue({
      servers: [
        {
          ...SAVED,
          modelSettingsFrom: {
            'ghost-local/qwen3.8:27b': { catalogId: 'qwen3.8-27b-q4', name: 'Qwen 3.8 27B' },
            'ghost-local/inkling-2:mini': null,
          },
        },
      ],
      flavors: FLAVORS,
    });
    render(<ModelServersSettings />);
    await screen.findByText("Uses Gezel's settings for Qwen 3.8 27B.");
    expect(
      screen.getByText(/Gezel has no settings for this model, so the server's defaults decide/),
    ).toBeInTheDocument();
  });

  it('says when the security level keeps a server from being used', async () => {
    vi.mocked(api.listModelServers!).mockResolvedValue({
      servers: [{ ...SAVED, allowedBySecurityLevel: false }],
      flavors: FLAVORS,
    });
    render(<ModelServersSettings />);
    await screen.findByText(/security level keeps chats on this computer/);
  });

  it('runs a short reply and finds a model’s context size when asked', async () => {
    vi.mocked(api.listModelServers!).mockResolvedValue({ servers: [SAVED], flavors: FLAVORS });
    vi.mocked(api.testModelServerTurn!).mockResolvedValue({
      stage: {
        id: 'turn',
        ok: true,
        detail: 'First token after 2.1 s. It called the tool through tool calling.',
      },
      firstTokenSeconds: 2.1,
    });
    vi.mocked(api.findModelServerContextSize!).mockResolvedValue({
      stage: {
        id: 'context-size',
        ok: true,
        detail: 'The server holds 131,072 tokens for this model.',
      },
      contextWindow: 131_072,
    });
    render(<ModelServersSettings />);

    const shortReplies = await screen.findAllByRole('button', { name: 'Try a short reply' });
    fireEvent.click(shortReplies[1]!);
    await screen.findByText(/called the tool through tool calling/);
    expect(api.testModelServerTurn).toHaveBeenCalledWith(
      'ghost-core',
      'ghost-local/inkling-2:mini',
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Find context size' })[1]!);
    await screen.findByText(/131,072 tokens/);
    expect(api.findModelServerContextSize).toHaveBeenCalledWith(
      'ghost-core',
      'ghost-local/inkling-2:mini',
    );
    // Found windows are saved, so the list is read again.
    await waitFor(() => expect(api.listModelServers).toHaveBeenCalledTimes(2));
  });

  it('does not offer finding the context size where the server may trim the prompt', async () => {
    vi.mocked(api.listModelServers!).mockResolvedValue({
      servers: [{ ...SAVED, canFindContextSize: false }],
      flavors: FLAVORS,
    });
    render(<ModelServersSettings />);
    await screen.findAllByRole('button', { name: 'Try a short reply' });
    expect(screen.queryByRole('button', { name: 'Find context size' })).toBeNull();
  });
});
