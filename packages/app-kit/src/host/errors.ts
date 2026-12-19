/**
 * Map provider failures onto the port's error vocabulary.
 *
 * An interface never sees a provider's error codes. It sees an
 * {@link AiErrorCode} and a sentence written for the person; the provider's
 * own explanation travels in `detail`, which is for logs. A daemon message is
 * not a message for people, and cutting one down to fit is how a
 * half-sentence ends up in a dialog.
 *
 * The one exception is a failure nothing here recognizes. Its sentence alone
 * says nothing a person could report, so it carries a short, labeled clue
 * (the provider's code when there is one) while `detail` keeps the whole text.
 *
 * Ported from DocBlocks' `ai-errors.ts`. The sentences name the app through
 * {@link ErrorWording.appName}, and an app can replace any of them.
 */

import type { AiError, AiErrorCode } from '../port/types.js';
import { AI_WIRE_LIMITS } from '../port/wire.js';

/** Raised by a host's own checks and budgets, never by the provider. */
export class AiHostError extends Error {
  constructor(
    readonly code: AiErrorCode,
    message: string,
    /** The underlying explanation, for logs. */
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'AiHostError';
  }
}

export interface ErrorWording {
  /** How sentences name the app, as in "Turn on connected apps … to use it with {appName}." */
  readonly appName?: string;
  /** Replace the sentence for an error code. */
  readonly messages?: Partial<Record<AiErrorCode, string>>;
  /** Replace or add the sentence for a provider code, such as `capacity_denied`. */
  readonly providerSentences?: Readonly<Record<string, string>>;
}

function userMessages(appName: string): Record<AiErrorCode, string> {
  return {
    'provider-unavailable': 'AI is unavailable. Check AI settings and try again.',
    'approval-denied': 'The AI connection was declined. Connect again in Settings to use AI.',
    'approval-timeout': 'AI did not receive an answer in time. Try connecting again.',
    'approval-expired': 'The connection request expired. Try connecting again.',
    'approval-required': 'Reconnect your AI app in Settings.',
    'inference-disabled': `Turn on connected apps in your AI app to use it with ${appName}.`,
    'already-connected': `Remove ${appName} from Connected Apps in your AI app, then connect again.`,
    'model-unavailable': 'The selected model is unavailable. Choose a different model.',
    'model-download-failed':
      'AI could not download the model. Check your connection and try again.',
    'runtime-missing': `AI support is not included in this build of ${appName}.`,
    'workspace-not-registered': 'This workspace is unavailable to AI.',
    unsupported: 'Update your AI app and try again.',
    'invalid-request': `${appName} could not send this to the AI because of a problem in ${appName} itself, not your model or settings.`,
    'budget-exceeded': 'Too many AI requests are running. Wait for one to finish, then try again.',
    'rate-limited': 'AI is busy. Try again in a moment.',
    timeout: 'AI stopped responding. Try again in a moment.',
    cancelled: 'The request was cancelled.',
    unknown: 'AI could not complete this request. Try again, or choose another model in Settings.',
  };
}

/** Provider codes whose meaning is exact. Anything absent falls back to the HTTP status. */
const PROVIDER_CODES: ReadonlyMap<string, AiErrorCode> = new Map([
  ['daemon_not_running', 'provider-unavailable'],
  ['tls_cert_unreadable', 'provider-unavailable'],
  ['user_denied', 'approval-denied'],
  ['approval_timeout', 'approval-timeout'],
  ['grant_expired', 'approval-expired'],
  // Raised by the SDK before it would register a new grant when no code
  // handler was supplied: exactly the silent-reconnect case.
  ['verification_code_handler_required', 'approval-required'],
  ['unauthorized', 'approval-required'],
  ['forbidden', 'approval-required'],
  ['already_connected', 'already-connected'],
  ['openai_endpoints_disabled', 'inference-disabled'],
  ['verification_not_supported', 'unsupported'],
  ['tools_not_supported_for_provider', 'unsupported'],
  ['model_not_found', 'model-unavailable'],
  ['model_download_required', 'model-unavailable'],
  ['model_not_ready', 'model-unavailable'],
  ['model_unavailable', 'model-unavailable'],
  ['system_model_unavailable', 'model-unavailable'],
  ['model_download_failed', 'model-download-failed'],
  ['unknown_model', 'model-unavailable'],
  ['model_busy', 'rate-limited'],
  ['shared_model', 'invalid-request'],
  ['engine_download_failed', 'model-download-failed'],
  ['service_not_installed', 'runtime-missing'],
  ['service_inference_only_unsupported', 'runtime-missing'],
  ['native_payload_required', 'runtime-missing'],
  ['native_verification_unavailable', 'runtime-missing'],
  ['native_verification_failed', 'runtime-missing'],
  ['unsupported_option', 'unsupported'],
  ['aborted', 'cancelled'],
  ['busy', 'rate-limited'],
  ['gezel_not_found', 'model-unavailable'],
  ['rate_limited', 'rate-limited'],
  ['cancelled', 'cancelled'],
  ['reranker_required', 'model-unavailable'],
  ['reranker_unavailable', 'model-unavailable'],
  ['knowledge_unavailable', 'unsupported'],
  // On-device engine failures. A crash is deliberately not provider-unavailable:
  // that would tear down a connection that still works.
  ['capacity_denied', 'model-unavailable'],
  ['engine_busy', 'rate-limited'],
  ['engine_launch_failed', 'runtime-missing'],
  ['engine_crashed', 'unknown'],
  ['context_length_exceeded', 'budget-exceeded'],
  ['engine_not_ready', 'model-unavailable'],
  ['tool_loop_not_supported', 'unsupported'],
  ['tool_surface_too_large', 'budget-exceeded'],
  ['turn_busy', 'rate-limited'],
  ['stream_ended', 'provider-unavailable'],
]);

/** Provider codes that say more than their category's sentence does. */
const PROVIDER_SENTENCES: Readonly<Record<string, string>> = {
  capacity_denied:
    'This computer does not have enough free memory to run this model. Close other apps, or choose a smaller model in Settings.',
  engine_busy: 'The AI model is busy with another request. Try again in a moment.',
  engine_launch_failed: 'The on-device AI engine could not start on this computer.',
  engine_crashed: 'The AI model stopped unexpectedly. Try again.',
  context_length_exceeded:
    'This is more text than the selected model can read at once. Use less text, or choose a model that can read more.',
  engine_not_ready: 'The on-device AI engine is still getting ready. Try again in a moment.',
  tool_loop_not_supported: 'The selected model cannot use tools. Choose another model in Settings.',
  tool_surface_too_large:
    'The selected model has too little room for this task. Choose a model that can read more.',
  unknown_model: 'This model is not on this computer any more.',
  model_busy: 'This model is answering. Try again when it is done.',
  shared_model: 'This model belongs to Gezel, which other apps use too. Remove it in Gezel itself.',
  turn_busy: 'This chat is still working on your last message.',
  stream_ended: 'The connection to the AI model was lost before it finished.',
  reranker_required:
    'AI could not download the model that finds relevant passages in your catalogs.',
  reranker_unavailable:
    'AI could not download the model that finds relevant passages in your catalogs.',
};

/** Provider codes whose own message is shown. */
const SENTENCES_FOR_PEOPLE: ReadonlySet<string> = new Set([
  'model_import_refused',
  'command_line_refused',
]);

/** Module-resolution failures: the SDK is not present in this build. */
const MISSING_MODULE_CODES: ReadonlySet<string> = new Set([
  'MODULE_NOT_FOUND',
  'ERR_MODULE_NOT_FOUND',
  'ERR_PACKAGE_PATH_NOT_EXPORTED',
]);

/** Network failures that mean "nothing is listening". */
const UNREACHABLE_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** How much of an unrecognized failure the dialog shows: enough to quote, not to read. */
const DIAGNOSTIC_CHARACTERS = 40;

/** Catch-all provider codes, which say less than the message they carry. */
const GENERIC_PROVIDER_CODES: ReadonlySet<string> = new Set(['provider_error', 'internal_error']);

function bounded(text: string): string {
  const clean = text.replaceAll('\0', '');
  const limit = AI_WIRE_LIMITS.messageCharacters;
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

function readString(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' ? field : undefined;
}

function readNumber(value: unknown, key: string): number | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'number' ? field : undefined;
}

function causeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null
    ? (error as { cause?: unknown }).cause
    : undefined;
}

function codeFor(error: unknown): AiErrorCode {
  if (error instanceof AiHostError) return error.code;
  if (readString(error, 'name') === 'AbortError') return 'cancelled';

  const code = readString(error, 'code');
  if (code) {
    const mapped = PROVIDER_CODES.get(code);
    if (mapped) return mapped;
    if (code.startsWith('missing_scope:')) return 'approval-required';
    if (MISSING_MODULE_CODES.has(code)) return 'runtime-missing';
    if (UNREACHABLE_CODES.has(code)) return 'provider-unavailable';
  }

  // undici reports a refused connection as `TypeError: fetch failed` with the
  // socket error on `cause`.
  const causeCode = readString(causeOf(error), 'code');
  if (causeCode && UNREACHABLE_CODES.has(causeCode)) return 'provider-unavailable';

  const status = readNumber(error, 'status');
  if (status === 401 || status === 403) return 'approval-required';
  if (status === 404) return 'model-unavailable';
  if (status === 429) return 'rate-limited';
  if (status === 503) return 'provider-unavailable';
  return 'unknown';
}

/**
 * A short clue for a failure `codeFor` could not classify: the provider's (or
 * the socket's) code first, since that is exact, then as much of its message
 * as fits. When the code is a catch-all, the message is the clue.
 */
function diagnosticFor(error: unknown): string | null {
  const status = readNumber(error, 'status');
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const text = raw.replaceAll('\0', '').replace(/\s+/gu, ' ').trim();
  let label = readString(error, 'code') ?? readString(causeOf(error), 'code');
  if (label === undefined && status !== undefined) label = `HTTP ${status}`;
  if (label && text && GENERIC_PROVIDER_CODES.has(label)) label = undefined;
  const clue = label && !text.startsWith(label) ? [label, text].filter(Boolean).join(': ') : text;
  if (!clue) return null;
  return clue.length <= DIAGNOSTIC_CHARACTERS
    ? clue
    : `${clue.slice(0, DIAGNOSTIC_CHARACTERS - 1).trimEnd()}…`;
}

/** Builds errors in one app's words. */
export interface ErrorTranslator {
  /** An error with the code's sentence, or `message` when given. */
  error(code: AiErrorCode, message?: string, detail?: string): AiError;
  /** Translate anything thrown by the provider, the SDK, or the host. */
  from(error: unknown): AiError;
}

export function createErrorTranslator(wording: ErrorWording = {}): ErrorTranslator {
  const messages = { ...userMessages(wording.appName ?? 'this app'), ...wording.messages };
  const sentences: Readonly<Record<string, string>> = {
    ...PROVIDER_SENTENCES,
    ...wording.providerSentences,
  };
  const error = (code: AiErrorCode, message = messages[code], detail?: string): AiError => ({
    code,
    message: bounded(message),
    ...(detail ? { detail: bounded(detail) } : {}),
  });
  return {
    error,
    from(thrown) {
      const code = codeFor(thrown);
      if (thrown instanceof AiHostError) return error(code, thrown.message, thrown.detail);
      const detail = thrown instanceof Error ? thrown.message : undefined;
      const providerCode = readString(thrown, 'code') ?? '';
      const sentence = Object.hasOwn(sentences, providerCode) ? sentences[providerCode] : undefined;
      if (sentence) return error(code, sentence, detail);
      // Gezel wrote these for people, and they say what to do.
      if (SENTENCES_FOR_PEOPLE.has(providerCode) && detail) return error('invalid-request', detail);
      if (code === 'unknown') {
        const clue = diagnosticFor(thrown);
        return error(code, clue ? `${messages.unknown} (Details: ${clue})` : undefined, detail);
      }
      return error(code, undefined, detail);
    },
  };
}
