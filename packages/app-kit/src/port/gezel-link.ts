/**
 * What `<GezelLinkSetting>` shows: whether an app uses the Gezel that the
 * person has on this computer, beside the engines the app has itself.
 *
 * The shapes are those that `createGezelLink()` in the app SDK reports, so its
 * state can be passed on as it stands.
 */
import { isBoundedString, isRecord } from './guards.js';
import { AI_WIRE_LIMITS } from './wire.js';

export type AiGezelLinkAway =
  | 'not-installed'
  | 'not-running'
  | 'incompatible'
  /** Gezel runs, and has to allow this app first, or again. */
  | 'needs-approval'
  | 'declined'
  | 'no-answer'
  /** Gezel lists this app, which has lost its permission. */
  | 'already-connected'
  /** Gezel's settings let no app use its models. */
  | 'switched-off'
  | 'failed';

export type AiGezelLinkState =
  | { readonly status: 'off' }
  /** The person types `verificationCode` into Gezel. */
  | { readonly status: 'connecting'; readonly verificationCode?: string | undefined }
  | { readonly status: 'connected'; readonly version?: string | undefined }
  | {
      readonly status: 'away';
      readonly reason: AiGezelLinkAway;
      readonly message?: string | undefined;
    };

const REASONS: ReadonlySet<unknown> = new Set<AiGezelLinkAway>([
  'not-installed',
  'not-running',
  'incompatible',
  'needs-approval',
  'declined',
  'no-answer',
  'already-connected',
  'switched-off',
  'failed',
]);

/** For a state that crossed a process boundary. Null when it is not one. */
export function parseAiGezelLinkState(value: unknown): AiGezelLinkState | null {
  if (!isRecord(value)) return null;
  const { status, reason } = value;
  const text = (key: string, limit: number) => {
    const found = value[key];
    return found === undefined || isBoundedString(found, limit) ? { [key]: found } : null;
  };
  if (status === 'off') return { status };
  if (status === 'connecting') {
    const code = text('verificationCode', AI_WIRE_LIMITS.verificationCodeCharacters);
    return code && { status, ...code };
  }
  if (status === 'connected') {
    const version = text('version', AI_WIRE_LIMITS.labelCharacters);
    return version && { status, ...version };
  }
  if (status !== 'away' || !REASONS.has(reason)) return null;
  const message = text('message', AI_WIRE_LIMITS.messageCharacters);
  return message && { status, reason: reason as AiGezelLinkAway, ...message };
}
