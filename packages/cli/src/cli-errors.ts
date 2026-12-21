/**
 * `gezel start --port N` that failed because the port is taken: the reason,
 * where the log is, and what to do instead. Null for any other failure.
 * 6228 is Gezel's documented port, and the desktop app's machine service
 * holds it, so it is the natural value to try (2026-12-13 npm ship audit).
 */
export function startPortHint(err: unknown, port: number | undefined): string | null {
  if (port === undefined || !(err instanceof Error)) return null;
  if (err.name !== 'DaemonExitedDuringStartupError') return null;
  if (!err.message.includes(`port ${port} is already in use`)) return null;
  return `${err.message}\nLeave out --port to let Gezel choose a free port, or pick another one.`;
}

/** The client's errors for a daemon that would not start, answer or be adopted. */
const DAEMON_LIFECYCLE_ERRORS: ReadonlySet<string> = new Set([
  'DaemonExitedDuringStartupError',
  'SpawnedDaemonExitedError',
  'DaemonNotRunningError',
  'DaemonInAnotherNamespaceError',
  'LiveDaemonUnhealthyError',
]);

/**
 * One-line text for failures a person caused or can act on. `GezelApiError`
 * used to fall through to `console.error(err)`, so `gezel agent show <typo>`
 * printed a stack trace through node_modules and commander internals.
 * Returns null for anything else, which the caller still prints in full:
 * an unexpected exception is a bug report and its stack is the useful part.
 */
export function formatCliFailure(
  err: unknown,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!(err instanceof Error)) return null;
  // Name checks, not instanceof: lazily-loaded command chunks bundle their
  // own copies of these classes.
  if (err.name === 'CliError') return err.message;
  // A daemon that would not start or answer: the message says why and where
  // its log is. A stack through node_modules read as a crash (2026-12-13).
  if (DAEMON_LIFECYCLE_ERRORS.has(err.name) && env.GEZEL_DEBUG !== '1') {
    return `${err.message}\nSet GEZEL_DEBUG=1 to see the full error.`;
  }
  if (err.name !== 'GezelApiError' || env.GEZEL_DEBUG === '1') return null;

  const { status, details } = err as Error & { status?: number; details?: unknown };
  const request = /\bon ([A-Z]+ \S+)/.exec(err.message)?.[1];
  const serviceText = detailText(details);
  if (status === 404) {
    const what = serviceText && serviceText.toLowerCase() !== 'not found' ? serviceText : undefined;
    return `error: not found${what ? `: ${what}` : request ? ` (${request})` : ''}`;
  }
  const lines = [`error: ${serviceText ?? err.message}`];
  if (serviceText && request) lines.push(`(Gezel service answered ${status ?? '?'} to ${request})`);
  lines.push('Set GEZEL_DEBUG=1 to see the full error.');
  return lines.join('\n');
}

/**
 * The CLI's next step for an expected media state the service names by code.
 * The service's own sentence points at the desktop app's Settings, which a
 * terminal user may not have.
 */
const MEDIA_NEXT_STEPS: Readonly<Record<string, string>> = {
  image_engine_not_installed:
    "this computer's image engine is not installed yet. Install it with `gezel native install --engine sd-server`, then download a model with `gezel image pull <id>`, for example `gezel image pull krea-2-turbo-q4`.",
  no_local_image_model:
    'no image model is downloaded yet. Download one with `gezel image pull <id>`, for example `gezel image pull krea-2-turbo-q4`.',
  // There is no `gezel video` group, so the step is the web app's.
  no_local_video_model:
    'no video model is downloaded yet. Run `gezel start --web --open` and download one under Settings → Video generation, then try again.',
  video_engine_not_installed:
    "this computer's video engine is not installed yet. Install it with `gezel native install --engine sd-server`, then try again.",
  text_to_speech_not_ready:
    'no voice model is downloaded yet. Download one with `gezel audio pull kokoro-82m-v1.0`.',
};

/**
 * Speech on an npm install: the Kokoro runtime is an optional peer of the
 * service, and a global install cannot apply the override that keeps it on the
 * service's Transformers.js, so no voice model is offered at all.
 */
export const SPEECH_RUNTIME_MISSING =
  'speech needs the Kokoro runtime, which an npm install of Gezel leaves out. The Gezel desktop app includes it; for a project install, the @bendyline/gezel-service README lists the two packages and the overrides it needs.';

/** `no_local_image_model`, `internal_error`: a machine code, not a sentence. */
const SERVICE_ERROR_CODE = /^[a-z0-9_.:-]+$/;

function serviceErrorBody(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error) || err.name !== 'GezelApiError') return {};
  const details = (err as Error & { details?: unknown }).details;
  return details && typeof details === 'object' ? (details as Record<string, unknown>) : {};
}

/** The machine code a service error carries: `code`, or an `error` that is one. */
export function serviceErrorCode(err: unknown): string | undefined {
  const body = serviceErrorBody(err);
  if (typeof body.code === 'string') return body.code;
  return typeof body.error === 'string' && SERVICE_ERROR_CODE.test(body.error)
    ? body.error
    : undefined;
}

/**
 * What `create-image`, `create-video` and `create-audio` print after
 * "… failed:". A `GezelApiError`'s own message is only the status line
 * ("Gezel API error 500 on POST /api/image-gen/generate"), which is all a fresh
 * npm install showed (2026-12-05 ship audit); the reason is in the body.
 * `speechRuntimeMissing` is the caller's finding that the service offers no
 * voice model to download, so `gezel audio pull` would not help.
 */
export function mediaFailureText(
  err: unknown,
  options: { speechRuntimeMissing?: boolean } = {},
): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name !== 'GezelApiError') return err.message;
  const body = serviceErrorBody(err);
  const code = serviceErrorCode(err);
  if (code === 'text_to_speech_not_ready' && options.speechRuntimeMissing) {
    return SPEECH_RUNTIME_MISSING;
  }
  const nextStep = code ? MEDIA_NEXT_STEPS[code] : undefined;
  if (nextStep) return nextStep;
  for (const key of ['hint', 'message', 'error'] as const) {
    const value = body[key];
    if (typeof value === 'string' && value.trim() && !SERVICE_ERROR_CODE.test(value.trim())) {
      return value.trim();
    }
  }
  if (code === 'internal_error') {
    const request = typeof body.requestId === 'string' ? ` (request ${body.requestId})` : '';
    return `Gezel hit an unexpected error${request}. The service log in your Gezel home's logs folder has the details.`;
  }
  return err.message;
}

/** A service 404, recognized by name so it survives chunk-duplicated classes. */
export function isNotFound(err: unknown): boolean {
  return (
    err instanceof Error &&
    err.name === 'GezelApiError' &&
    (err as Error & { status?: number }).status === 404
  );
}

function detailText(details: unknown): string | undefined {
  if (typeof details === 'string' && details.trim()) return details.trim();
  if (details && typeof details === 'object') {
    for (const key of ['message', 'error'] as const) {
      const value = (details as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return undefined;
}
