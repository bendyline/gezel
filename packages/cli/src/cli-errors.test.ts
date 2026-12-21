import { GezelApiError } from '@bendyline/gezel-client';
import { describe, expect, it } from 'vitest';
import {
  SPEECH_RUNTIME_MISSING,
  formatCliFailure,
  mediaFailureText,
  serviceErrorCode,
  startPortHint,
} from './cli-errors.js';
import { CliError } from './connection.js';

describe('formatCliFailure', () => {
  it('prints a CliError message as-is', () => {
    expect(formatCliFailure(new CliError('Invalid mode: turbo.'))).toBe('Invalid mode: turbo.');
  });

  it('turns a bare 404 into one line naming the request, with no stack', () => {
    const err = new GezelApiError('Gezel API error 404 on GET /api/gezels/nope', 404, {
      error: 'not found',
    });
    const text = formatCliFailure(err, {});
    expect(text).toBe('error: not found (GET /api/gezels/nope)');
    expect(text).not.toContain('node_modules');
  });

  it('prefers the service explanation when it gives one', () => {
    const err = new GezelApiError('Gezel API error 400 on POST /api/projects', 400, {
      error: 'about must be at least 60 characters',
    });
    const text = formatCliFailure(err, {});
    expect(text).toContain('error: about must be at least 60 characters');
    expect(text).toContain('400 to POST /api/projects');
  });

  it('defers to the full error when GEZEL_DEBUG=1', () => {
    const err = new GezelApiError('Gezel API error 500 on GET /api/x', 500);
    expect(formatCliFailure(err, { GEZEL_DEBUG: '1' })).toBeNull();
  });

  it('leaves unexpected errors to the caller', () => {
    expect(formatCliFailure(new TypeError('boom'))).toBeNull();
  });
});

describe('mediaFailureText', () => {
  const failure = (status: number, body: unknown) =>
    new GezelApiError(`Gezel API error ${status} on POST /api/image-gen/generate`, status, body);

  it('names the CLI step for a missing engine or model, not a desktop screen', () => {
    const engine = mediaFailureText(
      failure(409, { error: 'not installed', code: 'image_engine_not_installed' }),
    );
    expect(engine).toContain('gezel native install --engine sd-server');
    expect(engine).toContain('gezel image pull');
    // The older body shape: the code in `error`, the sentence in `hint`.
    expect(
      mediaFailureText(
        failure(409, { error: 'no_local_image_model', hint: 'Download one from Settings.' }),
      ),
    ).toContain('gezel image pull <id>');
    const speech = mediaFailureText(
      failure(409, { error: 'Download Kokoro.', code: 'text_to_speech_not_ready' }),
    );
    expect(speech).toContain('gezel audio pull kokoro-82m-v1.0');
    for (const text of [engine, speech]) expect(text).not.toContain('Settings');
    // Nothing in the CLI downloads a video model, so this one names the web app.
    expect(
      mediaFailureText(failure(409, { error: 'No model.', code: 'no_local_video_model' })),
    ).toContain('gezel start --web --open');
    expect(
      mediaFailureText(failure(409, { error: 'No engine.', code: 'video_engine_not_installed' })),
    ).toContain('gezel native install --engine sd-server');
  });

  it('names the missing speech runtime instead of a pull that cannot work', () => {
    // npm installs leave out kokoro-js, so the catalog offers no voice model.
    const err = failure(409, { error: 'Download Kokoro.', code: 'text_to_speech_not_ready' });
    expect(serviceErrorCode(err)).toBe('text_to_speech_not_ready');
    const text = mediaFailureText(err, { speechRuntimeMissing: true });
    expect(text).toBe(SPEECH_RUNTIME_MISSING);
    expect(text).not.toContain('gezel audio pull');
  });

  it("prints the service's sentence, never the status line", () => {
    expect(
      mediaFailureText(
        failure(409, { error: 'Not enough graphics memory.', code: 'image_capacity' }),
      ),
    ).toBe('Not enough graphics memory.');
    const opaque = mediaFailureText(
      failure(500, { error: 'internal_error', requestId: 'abc-123' }),
    );
    expect(opaque).toContain('request abc-123');
    expect(opaque).not.toContain('Gezel API error');
  });

  it('keeps a transport failure or a local error as it is', () => {
    expect(mediaFailureText(new Error('connect ECONNREFUSED 127.0.0.1:6228'))).toBe(
      'connect ECONNREFUSED 127.0.0.1:6228',
    );
  });
});

describe('a daemon that would not start', () => {
  function startupExit(message: string): Error {
    return Object.assign(new Error(message), { name: 'DaemonExitedDuringStartupError' });
  }
  const taken = startupExit(
    'The Gezel service could not start: port 6228 is already in use by another program. Its log is in /h/logs',
  );

  it('prints its message without a stack trace', () => {
    expect(formatCliFailure(taken, {})).toBe(
      `${taken.message}\nSet GEZEL_DEBUG=1 to see the full error.`,
    );
    expect(formatCliFailure(taken, { GEZEL_DEBUG: '1' })).toBeNull();
  });

  it('tells `gezel start --port` to leave the taken port alone', () => {
    expect(startPortHint(taken, 6228)).toBe(
      `${taken.message}\nLeave out --port to let Gezel choose a free port, or pick another one.`,
    );
    expect(startPortHint(taken, undefined)).toBeNull();
    expect(startPortHint(taken, 6229)).toBeNull();
    expect(
      startPortHint(startupExit('gezeld exited during startup (exit code 1).'), 6228),
    ).toBeNull();
  });
});
