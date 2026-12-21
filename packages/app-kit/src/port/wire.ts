/**
 * Bounds and parsers for values that cross a process boundary.
 *
 * Every value the Electron bridge receives, in either direction, goes through
 * one of these parsers. Each returns null for anything it does not accept, so
 * a caller decides what a refusal means: a renderer request is refused, a
 * malformed host answer ends the operation with an error.
 *
 * Ported from DocBlocks' `ai-wire-policy.ts`; the limits are the same.
 */

import {
  hasExactKeys,
  hasKeysWithin,
  isBoundedString,
  isFiniteInRange,
  isNonNegativeInteger,
  isRecord,
} from './guards.js';
import type {
  AiConnectionStep,
  AiError,
  AiErrorCode,
  AiModelDocbench,
  AiModelDownloadInfo,
  AiModelFit,
  AiModelInfo,
  AiModelInstallEvent,
  AiModelToolTurns,
  AiPreferences,
  AiPreferencesPatch,
  AiProgress,
  AiStatus,
  AiUnavailableReason,
} from './types.js';

export const AI_WIRE_LIMITS = Object.freeze({
  /** A model id, a request id, a preference key's value when it names something. */
  identifierCharacters: 256,
  /** A model or provider label. */
  labelCharacters: 1_024,
  /** A sentence shown to the person. */
  messageCharacters: 2_000,
  /** A web address shown as a link. */
  linkCharacters: 2_048,
  verificationCodeCharacters: 16,
  progressPhaseCharacters: 64,
  modelEntries: 200,
  /** docbench families per model; the v1 pack has six. */
  docbenchFamilies: 16,
  contextWindowCeiling: 8_000_000,
  downloadBytesCeiling: Number.MAX_SAFE_INTEGER,
  /** Concurrent requests a ready status may report. */
  activeRequests: 64,
  /** Tools a model may say it can take in one turn. */
  maxTools: 1_024,
  /** App-specific preference keys carried beside `enabled` and `model`. */
  extraPreferences: 16,
  /** Messages in one chat request, and every message's content together. */
  messageEntries: 64,
  promptCharacters: 256 * 1024,
  deltaCharacters: 16 * 1024,
  /** A generated document crosses with the transport capacity of any document. */
  completionCharacters: 20 * 1024 * 1024,
  maxTokensCeiling: 32_768,
  temperatureCeiling: 2,
  /** A response schema describes a reply's shape; it is not another prompt. */
  responseSchemaCharacters: 16 * 1024,
  /** A purpose names a budget; it is a word, not prose. */
  purposeCharacters: 32,
  /** Catalogs, and titles per catalog, one request can cite; Gezel sends at most 8 passages. */
  knowledgeSources: 8,
  knowledgeTitles: 8,
  knowledgeTitleCharacters: 256,
  /** A knowledge search; Gezel accepts up to 8,192 characters. */
  knowledgeQueryCharacters: 8_192,
  /** Passage texts sent with a knowledge report; Gezel caps a retrieval at 24,000 characters. */
  knowledgeEvidence: 8,
  knowledgeEvidenceCharacters: 24 * 1024,
  /** The app's own passages one request may carry, and their text; a passage is ~420 tokens. */
  workspacePassages: 6,
  workspacePassageCharacters: 4_000,
  workspacePassagesCharacters: 12_000,
  workspacePassageUriCharacters: 2_048,
  /** Catalogs a knowledge state may list. */
  knowledgeCatalogs: 512,
});

const UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  'opt-out',
  'platform-unsupported',
  'not-installed',
  'not-running',
  'disconnected',
]);
const CONNECTION_STEPS: ReadonlySet<string> = new Set([
  'detecting',
  'awaiting-approval',
  'preparing-model',
  'preparing-workspace',
]);
const PROVIDER_MODES: ReadonlySet<string> = new Set(['installed', 'hosted', 'remote']);
const ERROR_CODES: ReadonlySet<string> = new Set<AiErrorCode>([
  'provider-unavailable',
  'approval-denied',
  'approval-timeout',
  'approval-expired',
  'approval-required',
  'inference-disabled',
  'already-connected',
  'model-unavailable',
  'model-download-failed',
  'runtime-missing',
  'workspace-not-registered',
  'unsupported',
  'invalid-request',
  'budget-exceeded',
  'rate-limited',
  'timeout',
  'cancelled',
  'unknown',
]);
const MODEL_AVAILABILITY: ReadonlySet<string> = new Set([
  'available',
  'unavailable',
  'download-required',
  'downloading',
]);
const MODEL_DOWNLOAD_STATES: ReadonlySet<string> = new Set(['download-required', 'downloading']);
const MODEL_FIT_TIERS: ReadonlySet<string> = new Set(['fits', 'fits-offload', 'tight']);
const PREFERENCE_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;

export { isBoundedString };

export function parseAiError(value: unknown): AiError | null {
  if (!isRecord(value) || !hasKeysWithin(value, ['code', 'message'], ['detail'])) return null;
  if (typeof value.code !== 'string' || !ERROR_CODES.has(value.code)) return null;
  if (!isBoundedString(value.message, AI_WIRE_LIMITS.messageCharacters)) return null;
  if (
    value.detail !== undefined &&
    !isBoundedString(value.detail, AI_WIRE_LIMITS.messageCharacters)
  ) {
    return null;
  }
  return {
    code: value.code as AiErrorCode,
    message: value.message,
    ...(value.detail === undefined ? {} : { detail: value.detail as string }),
  };
}

export function parseAiProgress(value: unknown): AiProgress | null {
  if (!isRecord(value) || !hasExactKeys(value, ['phase', 'message', 'percent'])) return null;
  if (!isBoundedString(value.phase, AI_WIRE_LIMITS.progressPhaseCharacters, 1)) return null;
  if (!isBoundedString(value.message, AI_WIRE_LIMITS.messageCharacters)) return null;
  if (value.percent !== null && !isFiniteInRange(value.percent, 0, 100)) return null;
  return { phase: value.phase, message: value.message, percent: value.percent as number | null };
}

export function parseAiModelDocbench(value: unknown): AiModelDocbench | null {
  if (!isRecord(value) || !hasExactKeys(value, ['score', 'band', 'version', 'families'])) {
    return null;
  }
  if (!isFiniteInRange(value.score, 0, 100)) return null;
  if (!isNonNegativeInteger(value.band, AI_WIRE_LIMITS.modelEntries) || value.band === 0) {
    return null;
  }
  if (!isBoundedString(value.version, AI_WIRE_LIMITS.progressPhaseCharacters, 1)) return null;
  if (!isRecord(value.families)) return null;
  const entries = Object.entries(value.families);
  if (entries.length > AI_WIRE_LIMITS.docbenchFamilies) return null;
  const families: Record<string, number> = {};
  for (const [id, score] of entries) {
    if (!isBoundedString(id, AI_WIRE_LIMITS.progressPhaseCharacters, 1)) return null;
    if (!isFiniteInRange(score, 0, 100)) return null;
    families[id] = score;
  }
  return { score: value.score, band: value.band, version: value.version, families };
}

/** `{ docbench }` when the value carries a valid one; null when it carries an invalid one. */
function docbenchField(value: Record<string, unknown>): { docbench?: AiModelDocbench } | null {
  if (value.docbench === undefined) return {};
  const docbench = parseAiModelDocbench(value.docbench);
  return docbench ? { docbench } : null;
}

export function parseAiModelToolTurns(value: unknown): AiModelToolTurns | null {
  if (!isRecord(value)) return null;
  if (!hasExactKeys(value, ['supported', 'maxTools', 'transcript', 'reliability'])) return null;
  if (typeof value.supported !== 'boolean') return null;
  if (!isNonNegativeInteger(value.maxTools, AI_WIRE_LIMITS.maxTools)) return null;
  if (value.transcript !== 'wire' && value.transcript !== 'text') return null;
  if (
    value.reliability !== 'verified' &&
    value.reliability !== 'failed' &&
    value.reliability !== 'unverified'
  ) {
    return null;
  }
  return {
    supported: value.supported,
    maxTools: value.maxTools,
    transcript: value.transcript,
    reliability: value.reliability,
  };
}

export function parseAiModelInfo(value: unknown): AiModelInfo | null {
  if (!isRecord(value)) return null;
  if (
    !hasKeysWithin(
      value,
      ['id', 'label', 'local', 'contextWindow', 'isDefault'],
      [
        'availability',
        'unavailableReason',
        'docbench',
        'system',
        'toolTurns',
        'launchContextWindow',
      ],
    )
  ) {
    return null;
  }
  const docbench = docbenchField(value);
  if (!docbench) return null;
  const toolTurns =
    value.toolTurns === undefined ? undefined : parseAiModelToolTurns(value.toolTurns);
  if (toolTurns === null) return null;
  if (
    value.launchContextWindow !== undefined &&
    (!isNonNegativeInteger(value.launchContextWindow, AI_WIRE_LIMITS.contextWindowCeiling) ||
      value.launchContextWindow === 0)
  ) {
    return null;
  }
  if (!isBoundedString(value.id, AI_WIRE_LIMITS.identifierCharacters, 1)) return null;
  if (!isBoundedString(value.label, AI_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (typeof value.local !== 'boolean' || typeof value.isDefault !== 'boolean') return null;
  if (value.system !== undefined && typeof value.system !== 'boolean') return null;
  if (
    value.availability !== undefined &&
    (typeof value.availability !== 'string' || !MODEL_AVAILABILITY.has(value.availability))
  ) {
    return null;
  }
  if (
    value.unavailableReason !== undefined &&
    (!isBoundedString(value.unavailableReason, AI_WIRE_LIMITS.messageCharacters, 1) ||
      value.availability === undefined ||
      value.availability === 'available')
  ) {
    return null;
  }
  // Only a ready model can be the default.
  if (value.isDefault && value.availability !== undefined && value.availability !== 'available') {
    return null;
  }
  if (
    value.contextWindow !== null &&
    !isNonNegativeInteger(value.contextWindow, AI_WIRE_LIMITS.contextWindowCeiling)
  ) {
    return null;
  }
  return {
    id: value.id,
    label: value.label,
    local: value.local,
    contextWindow: value.contextWindow as number | null,
    isDefault: value.isDefault,
    ...(value.availability === undefined
      ? {}
      : { availability: value.availability as NonNullable<AiModelInfo['availability']> }),
    ...(value.unavailableReason === undefined
      ? {}
      : { unavailableReason: value.unavailableReason as string }),
    ...docbench,
    ...(value.system === undefined ? {} : { system: value.system }),
    ...(toolTurns === undefined ? {} : { toolTurns }),
    ...(value.launchContextWindow === undefined
      ? {}
      : { launchContextWindow: value.launchContextWindow as number }),
  };
}

export function parseAiModelInfoList(value: unknown): AiModelInfo[] | null {
  if (!Array.isArray(value) || value.length > AI_WIRE_LIMITS.modelEntries) return null;
  const models: AiModelInfo[] = [];
  for (const entry of value) {
    const model = parseAiModelInfo(entry);
    if (!model) return null;
    models.push(model);
  }
  return models;
}

function parseAiModelFit(value: unknown): AiModelFit | null {
  if (!isRecord(value) || !hasExactKeys(value, ['tier', 'label', 'detail'])) return null;
  if (typeof value.tier !== 'string' || !MODEL_FIT_TIERS.has(value.tier)) return null;
  if (!isBoundedString(value.label, AI_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (!isBoundedString(value.detail, AI_WIRE_LIMITS.messageCharacters)) return null;
  return { tier: value.tier as AiModelFit['tier'], label: value.label, detail: value.detail };
}

export function parseAiModelDownloadInfo(value: unknown): AiModelDownloadInfo | null {
  if (!isRecord(value)) return null;
  if (
    !hasKeysWithin(
      value,
      ['id', 'label', 'contextWindow', 'downloadBytes', 'state', 'fit', 'score', 'recommended'],
      ['docbench'],
    )
  ) {
    return null;
  }
  const docbench = docbenchField(value);
  if (!docbench) return null;
  const fit = value.fit === null ? null : parseAiModelFit(value.fit);
  if (value.fit !== null && !fit) return null;
  if (value.score !== null && !isNonNegativeInteger(value.score, 100)) return null;
  if (typeof value.recommended !== 'boolean') return null;
  if (!isBoundedString(value.id, AI_WIRE_LIMITS.identifierCharacters, 1)) return null;
  if (!isBoundedString(value.label, AI_WIRE_LIMITS.labelCharacters, 1)) return null;
  if (
    value.contextWindow !== null &&
    !isNonNegativeInteger(value.contextWindow, AI_WIRE_LIMITS.contextWindowCeiling)
  ) {
    return null;
  }
  if (
    value.downloadBytes !== null &&
    (!isNonNegativeInteger(value.downloadBytes, AI_WIRE_LIMITS.downloadBytesCeiling) ||
      value.downloadBytes === 0)
  ) {
    return null;
  }
  if (typeof value.state !== 'string' || !MODEL_DOWNLOAD_STATES.has(value.state)) return null;
  return {
    id: value.id,
    label: value.label,
    contextWindow: value.contextWindow as number | null,
    downloadBytes: value.downloadBytes as number | null,
    state: value.state as AiModelDownloadInfo['state'],
    fit,
    score: value.score as number | null,
    recommended: value.recommended,
    ...docbench,
  };
}

export function parseAiModelDownloadInfoList(value: unknown): AiModelDownloadInfo[] | null {
  if (!Array.isArray(value) || value.length > AI_WIRE_LIMITS.modelEntries) return null;
  const models: AiModelDownloadInfo[] = [];
  for (const entry of value) {
    const model = parseAiModelDownloadInfo(entry);
    if (!model) return null;
    models.push(model);
  }
  return models;
}

export function parseAiModelInstallEvent(value: unknown): AiModelInstallEvent | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'progress') {
    if (!hasExactKeys(value, ['kind', 'progress'])) return null;
    const progress = parseAiProgress(value.progress);
    return progress ? { kind: 'progress', progress } : null;
  }
  if (value.kind === 'done') {
    if (!hasExactKeys(value, ['kind', 'model'])) return null;
    const model = parseAiModelInfo(value.model);
    return model ? { kind: 'done', model } : null;
  }
  if (value.kind === 'error') {
    if (!hasExactKeys(value, ['kind', 'error'])) return null;
    const error = parseAiError(value.error);
    return error ? { kind: 'error', error } : null;
  }
  return null;
}

export function parseAiStatus(value: unknown): AiStatus | null {
  if (!isRecord(value)) return null;

  if (value.kind === 'unavailable') {
    if (!hasExactKeys(value, ['kind', 'reason'])) return null;
    if (typeof value.reason !== 'string' || !UNAVAILABLE_REASONS.has(value.reason)) return null;
    return { kind: 'unavailable', reason: value.reason as AiUnavailableReason };
  }

  if (value.kind === 'connecting') {
    if (!hasExactKeys(value, ['kind', 'step', 'verificationCode', 'progress'])) return null;
    if (typeof value.step !== 'string' || !CONNECTION_STEPS.has(value.step)) return null;
    if (
      value.verificationCode !== null &&
      !isBoundedString(value.verificationCode, AI_WIRE_LIMITS.verificationCodeCharacters, 1)
    ) {
      return null;
    }
    let progress: AiProgress | null = null;
    if (value.progress !== null) {
      progress = parseAiProgress(value.progress);
      if (!progress) return null;
    }
    return {
      kind: 'connecting',
      step: value.step as AiConnectionStep,
      verificationCode: value.verificationCode as string | null,
      progress,
    };
  }

  if (value.kind === 'ready') {
    if (!hasExactKeys(value, ['kind', 'provider', 'model', 'activeRequests'])) return null;
    const provider = value.provider;
    if (!isRecord(provider) || !hasExactKeys(provider, ['name', 'version', 'mode'])) return null;
    if (!isBoundedString(provider.name, AI_WIRE_LIMITS.labelCharacters, 1)) return null;
    if (
      provider.version !== null &&
      !isBoundedString(provider.version, AI_WIRE_LIMITS.labelCharacters)
    ) {
      return null;
    }
    if (typeof provider.mode !== 'string' || !PROVIDER_MODES.has(provider.mode)) return null;
    if (!isNonNegativeInteger(value.activeRequests, AI_WIRE_LIMITS.activeRequests)) return null;
    let model: AiModelInfo | null = null;
    if (value.model !== null) {
      model = parseAiModelInfo(value.model);
      if (!model) return null;
    }
    return {
      kind: 'ready',
      provider: {
        name: provider.name,
        version: provider.version as string | null,
        mode: provider.mode as 'installed' | 'hosted' | 'remote',
      },
      model,
      activeRequests: value.activeRequests,
    };
  }

  if (value.kind === 'error') {
    if (!hasExactKeys(value, ['kind', 'error', 'retryable'])) return null;
    if (typeof value.retryable !== 'boolean') return null;
    const error = parseAiError(value.error);
    return error ? { kind: 'error', error, retryable: value.retryable } : null;
  }

  return null;
}

type PreferenceValue = string | number | boolean | null;

function isPreferenceValue(value: unknown): value is PreferenceValue {
  return (
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    isBoundedString(value, AI_WIRE_LIMITS.identifierCharacters)
  );
}

/** App-specific keys beside `enabled` and `model`; null when any is unacceptable. */
function extraPreferences(value: Record<string, unknown>): Record<string, PreferenceValue> | null {
  const extras: Record<string, PreferenceValue> = {};
  let count = 0;
  for (const [key, field] of Object.entries(value)) {
    if (key === 'enabled' || key === 'model') continue;
    count += 1;
    if (count > AI_WIRE_LIMITS.extraPreferences) return null;
    if (!PREFERENCE_KEY.test(key) || !isPreferenceValue(field)) return null;
    extras[key] = field;
  }
  return extras;
}

function isModelPreference(value: unknown): value is string | null {
  return value === null || isBoundedString(value, AI_WIRE_LIMITS.identifierCharacters, 1);
}

/** Preferences, keeping app-specific keys that are short primitive values. */
export function parseAiPreferences(value: unknown): AiPreferences | null {
  if (!isRecord(value)) return null;
  if (typeof value.enabled !== 'boolean' || !isModelPreference(value.model)) return null;
  const extras = extraPreferences(value);
  if (!extras) return null;
  return { ...extras, enabled: value.enabled, model: value.model };
}

/** A partial update. An empty patch is valid and changes nothing. */
export function parseAiPreferencesPatch(value: unknown): AiPreferencesPatch | null {
  if (!isRecord(value)) return null;
  const patch: { enabled?: boolean; model?: string | null } = {};
  if (Object.hasOwn(value, 'enabled')) {
    if (typeof value.enabled !== 'boolean') return null;
    patch.enabled = value.enabled;
  }
  if (Object.hasOwn(value, 'model')) {
    if (!isModelPreference(value.model)) return null;
    patch.model = value.model;
  }
  const extras = extraPreferences(value);
  if (!extras) return null;
  return { ...extras, ...patch };
}
