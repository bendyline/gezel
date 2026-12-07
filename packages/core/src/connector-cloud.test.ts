import { describe, expect, it } from 'vitest';
import {
  connectionKeepsLocal,
  connectorAsksBeforeCloud,
  modelRunsOnThisComputer,
} from './connector-cloud.js';
import type { ModelServer } from './schemas/model-servers.js';

describe('which connections stay on this computer', () => {
  it('asks for every Google account type, and nothing else', () => {
    for (const type of ['calendar-google', 'files-google-drive', 'mail-gmail']) {
      expect(connectorAsksBeforeCloud(type)).toBe(true);
    }
    for (const type of ['calendar-microsoft', 'mail-imap', 'youtube-videos', 'github-issues']) {
      expect(connectorAsksBeforeCloud(type)).toBe(false);
    }
  });

  it('keeps a Google connection local until the person allows cloud models', () => {
    expect(connectionKeepsLocal({ type: 'calendar-google' })).toBe(true);
    expect(connectionKeepsLocal({ type: 'calendar-google', allowCloudModels: false })).toBe(true);
    expect(connectionKeepsLocal({ type: 'calendar-google', allowCloudModels: true })).toBe(false);
    expect(connectionKeepsLocal({ type: 'rss-feed' })).toBe(false);
  });
});

describe('modelRunsOnThisComputer', () => {
  it('passes on-device engines and refuses cloud and paired ones', () => {
    for (const provider of ['llama-cpp', 'mlx', 'ds4', 'apple-foundation-models'] as const) {
      expect(modelRunsOnThisComputer(provider)).toBe(true);
    }
    for (const provider of ['copilot', 'openai', 'anthropic', 'anthropic-cli', 'remote'] as const) {
      expect(modelRunsOnThisComputer(provider)).toBe(false);
    }
    expect(modelRunsOnThisComputer(undefined)).toBe(false);
  });

  it('sees through Ollama to a hosted model or another machine', () => {
    expect(modelRunsOnThisComputer('ollama', 'llama3.2:3b')).toBe(true);
    expect(modelRunsOnThisComputer('ollama', 'gpt-oss:120b-cloud')).toBe(false);
    expect(modelRunsOnThisComputer('ollama', 'kimi-k2:cloud')).toBe(false);
    const at = (ollamaBaseUrl: string) =>
      modelRunsOnThisComputer('ollama', 'llama3.2:3b', { ollamaBaseUrl });
    expect(at('http://localhost:11434')).toBe(true);
    expect(at('127.0.0.1:11434')).toBe(true);
    expect(at('http://[::1]:11434')).toBe(true);
    expect(at('http://192.168.1.20:11434')).toBe(false);
    expect(at('https://ollama.com')).toBe(false);
    expect(at('http://127.0.0.1.example.com')).toBe(false);
  });
});

describe('model servers and data kept on this computer', () => {
  const servers: ModelServer[] = [
    { id: 'lab', name: 'Lab', baseUrl: 'http://192.168.1.20:1234/v1', flavor: 'generic' },
    { id: 'here', name: 'Here', baseUrl: 'http://127.0.0.1:1234/v1', flavor: 'generic' },
    {
      id: 'mine',
      name: 'Mine',
      baseUrl: 'https://box.local:3748/v1',
      flavor: 'llama-cpp',
      restrictPersonalData: false,
    },
    {
      id: 'shared',
      name: 'Shared',
      baseUrl: 'http://localhost:1234/v1',
      flavor: 'generic',
      restrictPersonalData: true,
    },
  ];
  const sees = (model: string | undefined, list: ModelServer[] = servers) =>
    modelRunsOnThisComputer('openai-compatible', model, { modelServers: list });

  it('follows the address until the person chooses', () => {
    expect(sees('lab/qwen3')).toBe(false);
    expect(sees('here/qwen3')).toBe(true);
  });

  it('follows the person’s choice either way', () => {
    expect(sees('mine/ghost-local/qwen3.8:27b')).toBe(true);
    expect(sees('shared/qwen3')).toBe(false);
  });

  it('keeps data from a server it cannot find', () => {
    expect(sees('gone/qwen3')).toBe(false);
    expect(sees(undefined)).toBe(false);
    expect(sees('here/qwen3', [])).toBe(false);
    expect(modelRunsOnThisComputer('openai-compatible', 'here/qwen3')).toBe(false);
  });

  it('leaves every other provider’s answer as it was', () => {
    expect(modelRunsOnThisComputer('llama-cpp')).toBe(true);
    expect(modelRunsOnThisComputer('ollama', 'qwen3:8b')).toBe(true);
    expect(
      modelRunsOnThisComputer('ollama', 'qwen3:8b', { ollamaBaseUrl: 'http://192.168.1.20:11434' }),
    ).toBe(false);
    expect(modelRunsOnThisComputer('openai')).toBe(false);
    expect(modelRunsOnThisComputer('remote')).toBe(false);
    expect(modelRunsOnThisComputer(undefined)).toBe(false);
  });
});
