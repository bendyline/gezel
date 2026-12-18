import { describe, expect, it } from 'vitest';
import { AiHostError, createErrorTranslator } from './errors.js';

const sdkError = (code: string, message = `provider said ${code}`) =>
  Object.assign(new Error(message), { code });

describe('error translation', () => {
  const errors = createErrorTranslator({ appName: 'Sentinel' });

  it('maps provider codes to the port vocabulary, keeping their text for logs', () => {
    expect(errors.from(sdkError('user_denied'))).toMatchObject({
      code: 'approval-denied',
      detail: 'provider said user_denied',
    });
    expect(errors.from(sdkError('verification_code_handler_required')).code).toBe(
      'approval-required',
    );
    expect(errors.from(sdkError('missing_scope:knowledge')).code).toBe('approval-required');
  });

  it('names the app in its sentences', () => {
    expect(errors.from(sdkError('openai_endpoints_disabled')).message).toBe(
      'Turn on connected apps in your AI app to use it with Sentinel.',
    );
    expect(createErrorTranslator().error('runtime-missing').message).toBe(
      'AI support is not included in this build of this app.',
    );
  });

  it('uses a specific sentence where the provider code says more', () => {
    expect(errors.from(sdkError('capacity_denied'))).toMatchObject({
      code: 'model-unavailable',
      message: expect.stringContaining('enough free memory'),
    });
  });

  it('lets an app replace a sentence', () => {
    const custom = createErrorTranslator({
      messages: { timeout: 'Sentinel stopped hearing from the model.' },
      providerSentences: { tool_loop_not_supported: 'This model cannot audit folders.' },
    });
    expect(custom.error('timeout').message).toBe('Sentinel stopped hearing from the model.');
    expect(custom.from(sdkError('tool_loop_not_supported')).message).toBe(
      'This model cannot audit folders.',
    );
  });

  it('reads a refused connection on the cause as an unreachable provider', () => {
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
    expect(errors.from(refused).code).toBe('provider-unavailable');
  });

  it('gives an unrecognized failure a short clue and keeps the whole text in detail', () => {
    const failure = errors.from(
      sdkError('provider_error', 'llama-server exited with code 3221225477'),
    );
    expect(failure.code).toBe('unknown');
    expect(failure.message).toContain('(Details: llama-server exited with code');
    expect(failure.message.length).toBeLessThan(160);
    expect(failure.detail).toBe('llama-server exited with code 3221225477');
  });

  it('keeps a host error as raised', () => {
    expect(errors.from(new AiHostError('budget-exceeded', 'Too many.', 'why'))).toEqual({
      code: 'budget-exceeded',
      message: 'Too many.',
      detail: 'why',
    });
  });

  it('reads an aborted operation as cancelled', () => {
    expect(errors.from(Object.assign(new Error('aborted'), { name: 'AbortError' })).code).toBe(
      'cancelled',
    );
  });
});
