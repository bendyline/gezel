/**
 * Pure helpers shared by the chat timeline and its sticky header: row
 * merging, error classification, and the small formatting utilities that
 * would otherwise sit at module scope in an already-large view.
 */

import type {
  ChatTurnErrorDetail,
  ProviderName,
  ReferencedFile,
  TerminalTimelineEntry,
  TimelineMessage,
} from '@bendyline/gezel';
import { isUserCancelledTurnError } from '../error-report.js';

export type OptimisticTimelineMessage = TimelineMessage & { optimistic?: true };

/**
 * Quote a value for use inside a `[attr="…"]` selector. `CSS.escape`
 * isn't available in every environment we render in (jsdom, older
 * webviews), and session ids are opaque strings we don't control.
 */
export function cssAttrValue(value: string): string {
  return value.replace(/["\\]/g, '\\$&');
}

export function mergeTerminalEntries(
  snapshot: TerminalTimelineEntry[] | undefined,
  liveEntries: TerminalTimelineEntry[],
): TerminalTimelineEntry[] {
  const byId = new Map((snapshot ?? []).map((entry) => [entry.messageId, entry]));
  for (const entry of liveEntries) byId.set(entry.messageId, entry);
  return [...byId.values()].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** Structural equality for JSON-shaped values, such as rows as they arrive from the API. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => sameJson(item, b[index]));
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const keys = Object.keys(aRecord);
  if (keys.length !== Object.keys(bRecord).length) return false;
  return keys.every((key) => Object.hasOwn(bRecord, key) && sameJson(aRecord[key], bRecord[key]));
}

/**
 * Merge a newest-page snapshot into the rows already on screen. Older pages
 * remain intact, while a matching durable user row retires its optimistic
 * counterpart. Shared by completion refreshes and the initial
 * snapshot/subscription handoff reconciliation.
 *
 * A row the snapshot repeats unchanged keeps its existing object, and when
 * nothing changed at all the existing array comes back: a refresh after each
 * tool-loop iteration otherwise gave every visible row a new identity and
 * re-rendered every bubble.
 */
export function mergeTimelineMessages(
  existing: TimelineMessage[],
  snapshot: TimelineMessage[],
): TimelineMessage[] {
  const canonicalUsers = snapshot.filter((message) => message.role === 'user');
  const withoutReconciledOptimistic = existing.filter((message) => {
    if (!(message as OptimisticTimelineMessage).optimistic) return true;
    const optimisticAtMs = Date.parse(message.at);
    return !canonicalUsers.some((real) => {
      if (real.sessionId !== message.sessionId || real.content !== message.content) return false;
      const realAtMs = Date.parse(real.at);
      return Number.isFinite(optimisticAtMs) && Number.isFinite(realAtMs)
        ? Math.abs(realAtMs - optimisticAtMs) < 2 * 60_000
        : true;
    });
  });
  const keyOf = (message: TimelineMessage) => `${message.sessionId}:${message.at}:${message.role}`;
  const onScreen = new Map(withoutReconciledOptimistic.map((message) => [keyOf(message), message]));
  const seen = new Set<string>();
  const merged: TimelineMessage[] = [];
  // The snapshot is canonical for rows it contains. Put it first so a
  // refreshed row can clear optional session metadata (notably a dismissed
  // `sessionLastTurnError`) instead of the older in-memory copy winning the
  // duplicate check forever. Existing rows outside the newest page remain.
  for (const message of [...snapshot, ...withoutReconciledOptimistic]) {
    const key = keyOf(message);
    if (seen.has(key)) continue;
    seen.add(key);
    const prior = onScreen.get(key);
    merged.push(prior && prior !== message && sameJson(prior, message) ? prior : message);
  }
  merged.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const unchanged =
    merged.length === existing.length &&
    merged.every((message, index) => message === existing[index]);
  return unchanged ? existing : merged;
}

export function findLastForSession(
  messages: TimelineMessage[],
  sessionId: string,
): TimelineMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.sessionId === sessionId) return messages[i]!;
  }
  return null;
}

export function isModelUnavailableError(message: string): boolean {
  return /model\s+.*\bnot available\b/i.test(message) || /\bunknown model\b/i.test(message);
}

export function isExpectedAvailabilityError(detail?: ChatTurnErrorDetail): boolean {
  return (
    detail?.code === 'capacity-denied' ||
    detail?.code === 'engine-busy' ||
    // Waiting on a first download is not a defect to report.
    detail?.code === 'model-not-ready' ||
    detail?.code === 'engine-not-ready' ||
    // The conversation holds data the person keeps on this computer.
    detail?.code === 'kept-local-data' ||
    // Linux stopped the engine because the computer ran out of memory.
    detail?.panicKind === 'host-out-of-memory' ||
    // Windows lacks the runtime the engines need; the message says what to install.
    detail?.panicKind === 'missing-runtime'
  );
}

/**
 * Retry is contextual, not a reflex attached to every red surface. Prefer the
 * daemon's structured classification; keep a narrow prose fallback for older
 * daemons and MLX failures whose user-facing copy explicitly recommends a
 * retry. Deterministic "do not retry"/unrunnable failures never get the action.
 */
export function isRetryableFailedTurn(message: string, detail?: ChatTurnErrorDetail): boolean {
  if (isUserCancelledTurnError(message) || isModelUnavailableError(message)) return false;
  if (/\bdo not retry\b|\bcannot run on this machine\b/i.test(message)) return false;
  if (detail?.code === 'engine-busy' || detail?.code === 'capacity-denied') return true;
  if (detail?.code === 'native-engine-crash') return true;
  if (detail?.code === 'engine-not-ready') return true;
  // A download under way will finish; with nothing downloading, Retry would
  // only fail the same way and the setup key is the answer.
  if (detail?.code === 'model-not-ready') return !/no model is installed/i.test(message);
  return /\bretry the turn\b|\bsend (?:the )?message again\b|\bretry \(the cache is warm now\)|\btry a shorter prompt, retry\b/i.test(
    message,
  );
}

const NO_FILES: readonly ReferencedFile[] = [];

/**
 * The message's referenced files, widening the legacy artifact-only field
 * for any surface still sending it. `listTimeline` backfills the current
 * shape on read, so this fallback is for live SSE rows written by an older
 * daemon — a stable empty array otherwise, to keep the bubble's memos warm.
 */
/**
 * Where a turn that failed before it began is already told, so its salvage
 * record need not tell it again. A first message said the engine was
 * downloading three times over: a placeholder bubble, an amber warning, and
 * the live slot's red "Turn stopped" card with Retry.
 *
 * - `'live'`: the session's live slot is showing the failure; the record
 *   adds nothing, so it is not drawn until the slot retires.
 * - `'card'`: the session's "Last turn failed" card is showing it; the
 *   record keeps only its placeholder line.
 * - `null`: nowhere else; the record is where the reason stays readable.
 */
export function turnFailureShownElsewhere(
  message: Pick<
    TimelineMessage,
    'synthetic' | 'content' | 'warnings' | 'sessionLastTurnError' | 'projectId'
  >,
  opts: { liveError?: string; cardAcknowledged: boolean },
): 'live' | 'card' | null {
  if (message.synthetic !== 'turn-aborted') return null;
  const warnings = message.warnings ?? [];
  const same = (a: string, b: string) => a.slice(0, 500) === b.slice(0, 500);
  if (opts.liveError !== undefined) {
    const liveError = opts.liveError;
    return !message.content.trim() && warnings.every((w) => same(w, liveError)) ? 'live' : null;
  }
  const card = message.sessionLastTurnError;
  if (!card || opts.cardAcknowledged) return null;
  return warnings.every((w) => same(w, card)) ? 'card' : null;
}

export function referencedFilesOf(message: TimelineMessage): readonly ReferencedFile[] {
  if (message.referencedFiles?.length) return message.referencedFiles;
  if (!message.referencedArtifacts?.length) return NO_FILES;
  return message.referencedArtifacts.map((path) => ({ kind: 'artifact' as const, path }));
}

export function formatProviderLabel(p: ProviderName): string {
  switch (p) {
    case 'copilot':
      return 'Copilot';
    case 'openai':
      return 'OpenAI';
    case 'anthropic':
      return 'Claude';
    case 'anthropic-cli':
      return 'Claude CLI';
    case 'codex-cli':
      return 'Codex CLI';
    case 'ollama':
      return 'Ollama';
    case 'apple-foundation-models':
      return 'Apple Intelligence';
    case 'android-mlkit':
      return 'Android system AI';
    case 'llama-cpp':
      return 'On-device';
    case 'mlx':
      return 'MLX';
    case 'ds4':
      return 'DwarfStar';
    case 'remote':
      return 'Remote';
    case 'openai-compatible':
      return 'Model server';
    case 'openrouter':
      return 'OpenRouter';
  }
}

/** The row id of the newest task wrap-up in a timeline, or null. */
export function latestWrapUpKey(
  messages: readonly Pick<TimelineMessage, 'sessionId' | 'at' | 'role' | 'synthetic'>[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.synthetic === 'task-wrapup') return `msg:${m.sessionId}:${m.at}:${m.role}`;
  }
  return null;
}

/** The timestamp of the newest message in a page, or '' for an empty one. */
export function newestMessageAt(messages: readonly Pick<TimelineMessage, 'at'>[]): string {
  let newest = '';
  for (const m of messages) if (m.at > newest) newest = m.at;
  return newest;
}

/**
 * Whether a task wrap-up was already in the thread when it first loaded.
 * `loadedThroughAt` is the newest message that load returned (null until it
 * answers). A wrap-up after it landed while the person was watching, and one
 * on an older page was there all along.
 */
export function hadWrapUpAtLoad(
  messages: readonly Pick<TimelineMessage, 'at' | 'synthetic'>[],
  loadedThroughAt: string | null,
): boolean {
  if (!loadedThroughAt) return false;
  return messages.some((m) => m.synthetic === 'task-wrapup' && m.at <= loadedThroughAt);
}

/** Opens a referenced file in `projectId`'s drawer, or nothing when the timeline cannot. */
export function projectFileOpener(
  projectId: string,
  onArtifact: ((path: string, projectId?: string) => void) | undefined,
  onWorkspace: ((path: string, projectId?: string) => void) | undefined,
): ((file: ReferencedFile) => void) | undefined {
  if (!onArtifact && !onWorkspace) return undefined;
  return (file) => {
    if (file.kind === 'workspace') onWorkspace?.(file.path, projectId);
    else onArtifact?.(file.path, projectId);
  };
}
