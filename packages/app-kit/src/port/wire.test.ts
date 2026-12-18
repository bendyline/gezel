import { describe, expect, it } from 'vitest';
import type { AiModelInfo, AiStatus } from './types.js';
import {
  AI_WIRE_LIMITS,
  parseAiError,
  parseAiModelDownloadInfo,
  parseAiModelInfo,
  parseAiModelInfoList,
  parseAiModelInstallEvent,
  parseAiPreferences,
  parseAiPreferencesPatch,
  parseAiProgress,
  parseAiStatus,
} from './wire.js';

const model: AiModelInfo = {
  id: 'llama-cpp:qwen3-4b',
  label: 'Qwen3 4B',
  local: true,
  contextWindow: 32_768,
  isDefault: true,
};

describe('wire parsers', () => {
  it('round-trips every status kind', () => {
    const statuses: AiStatus[] = [
      { kind: 'unavailable', reason: 'opt-out' },
      {
        kind: 'connecting',
        step: 'awaiting-approval',
        verificationCode: 'ABCD-1234',
        progress: null,
      },
      {
        kind: 'connecting',
        step: 'preparing-model',
        verificationCode: null,
        progress: { phase: 'engine', message: 'Getting the engine', percent: 40 },
      },
      {
        kind: 'ready',
        provider: { name: 'Gezel', version: '1.26.1', mode: 'hosted' },
        model,
        activeRequests: 0,
      },
      {
        kind: 'error',
        error: { code: 'timeout', message: 'AI stopped responding.' },
        retryable: true,
      },
    ];
    for (const status of statuses) expect(parseAiStatus(structuredClone(status))).toEqual(status);
  });

  it('refuses a status with an unknown kind, an extra key, or a long code', () => {
    expect(parseAiStatus({ kind: 'busy' })).toBeNull();
    expect(parseAiStatus({ kind: 'unavailable', reason: 'opt-out', extra: 1 })).toBeNull();
    expect(
      parseAiStatus({
        kind: 'connecting',
        step: 'awaiting-approval',
        verificationCode: 'X'.repeat(AI_WIRE_LIMITS.verificationCodeCharacters + 1),
        progress: null,
      }),
    ).toBeNull();
  });

  it('refuses an error code it does not know, and text with a NUL', () => {
    expect(parseAiError({ code: 'exploded', message: 'x' })).toBeNull();
    expect(parseAiError({ code: 'unknown', message: 'a\0b' })).toBeNull();
    expect(parseAiError({ code: 'unknown', message: 'ok', detail: 'why' })).toEqual({
      code: 'unknown',
      message: 'ok',
      detail: 'why',
    });
  });

  it('keeps progress within 0–100', () => {
    expect(parseAiProgress({ phase: 'x', message: '', percent: 101 })).toBeNull();
    expect(parseAiProgress({ phase: 'x', message: '', percent: null })).toEqual({
      phase: 'x',
      message: '',
      percent: null,
    });
  });

  it('accepts only a ready model as the default', () => {
    expect(parseAiModelInfo(model)).toEqual(model);
    expect(parseAiModelInfo({ ...model, availability: 'unavailable' })).toBeNull();
    expect(
      parseAiModelInfo({
        ...model,
        isDefault: false,
        availability: 'unavailable',
        unavailableReason: 'Turn on Apple Intelligence.',
      }),
    ).not.toBeNull();
  });

  it('refuses a model list past its bound', () => {
    const many = Array.from({ length: AI_WIRE_LIMITS.modelEntries + 1 }, (_, index) => ({
      ...model,
      id: `m${index}`,
      isDefault: false,
    }));
    expect(parseAiModelInfoList(many)).toBeNull();
  });

  it('reads a downloadable model with and without a fit', () => {
    const download = {
      id: 'llama-cpp:gemma',
      label: 'Gemma',
      contextWindow: null,
      downloadBytes: 1_000,
      state: 'download-required',
      fit: { tier: 'tight', label: 'may run slowly', detail: 'It needs most of the memory.' },
      score: 80,
      recommended: false,
    };
    expect(parseAiModelDownloadInfo(download)).toEqual(download);
    expect(
      parseAiModelDownloadInfo({ ...download, fit: { tier: 'too-big', label: 'x', detail: '' } }),
    ).toBeNull();
    expect(parseAiModelDownloadInfo({ ...download, downloadBytes: 0 })).toBeNull();
  });

  it('reads each install event', () => {
    expect(parseAiModelInstallEvent({ kind: 'done', model })).toEqual({ kind: 'done', model });
    expect(parseAiModelInstallEvent({ kind: 'done', model: { id: '' } })).toBeNull();
    expect(parseAiModelInstallEvent({ kind: 'paused' })).toBeNull();
  });

  it('carries app-specific preferences beside enabled and model', () => {
    expect(parseAiPreferences({ enabled: true, model: null, reviewMode: 'explicit' })).toEqual({
      enabled: true,
      model: null,
      reviewMode: 'explicit',
    });
    expect(parseAiPreferencesPatch({ reviewMode: 'off' })).toEqual({ reviewMode: 'off' });
    expect(parseAiPreferencesPatch({})).toEqual({});
  });

  it('refuses preferences it cannot bound', () => {
    expect(parseAiPreferences({ enabled: 'yes', model: null })).toBeNull();
    expect(parseAiPreferences({ enabled: true, model: '' })).toBeNull();
    expect(parseAiPreferencesPatch({ nested: { deep: true } })).toBeNull();
    expect(parseAiPreferencesPatch({ 'not a key': true })).toBeNull();
    const many = Object.fromEntries(
      Array.from({ length: AI_WIRE_LIMITS.extraPreferences + 1 }, (_, index) => [`k${index}`, 1]),
    );
    expect(parseAiPreferencesPatch(many)).toBeNull();
  });
});
