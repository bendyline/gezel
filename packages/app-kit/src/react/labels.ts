/**
 * Every string the components show, with American English defaults.
 *
 * An app replaces any of them through `<AiProvider labels>`; a function label
 * receives what it needs to compose its sentence. The defaults never name a
 * provider product on their own: where a provider must be named, the name
 * comes from the host's status.
 */

import type { AiModelDocbench, AiModelDownloadInfo, AiModelInfo, AiStatus } from '../port/types.js';

export interface AiKitLabels {
  /** How sentences name the app. */
  readonly appName: string;
  readonly legend: string;
  readonly enable: string;
  readonly enableHint: (appName: string) => string;

  // Status
  readonly checkingStatus: string;
  readonly statusOff: string;
  readonly statusUnsupported: (appName: string) => string;
  readonly statusNotInstalled: (appName: string) => string;
  readonly statusRestarting: (appName: string) => string;
  readonly statusStarting: (appName: string) => string;
  readonly statusDetecting: string;
  readonly statusAwaitingApproval: string;
  readonly statusPreparing: string;
  readonly statusPreparingDetail: (message: string, percent: number | null) => string;
  readonly statusNoModel: string;
  readonly statusConnectedTo: (providerName: string, version: string | null) => string;
  readonly verificationCode: (appName: string) => string;

  // Picking a model
  readonly model: string;
  readonly noModelsReady: string;
  readonly noModelsInstalled: string;
  readonly defaultModel: (label: string | null) => string;
  readonly previouslySelected: string;
  readonly onDevice: string;
  readonly modelNotAvailable: string;
  readonly readiness: (availability: NonNullable<AiModelInfo['availability']>) => string;

  // Downloading a model
  readonly addRecommended: (details: readonly string[]) => string;
  readonly pickModel: string;
  readonly addModel: string;
  readonly hideDownloads: string;
  readonly recommendedHint: (model: AiModelDownloadInfo) => string;
  readonly downloadsContinue: string;
  readonly lookingForModels: string;
  readonly noDownloadableModels: string;
  readonly modelToDownload: string;
  readonly recommendedForDevice: string;
  readonly runsOnDevice: string;
  readonly recommended: string;
  readonly match: (score: number) => string;
  readonly downloadModel: string;
  readonly downloading: string;
  readonly downloadProgress: string;
  readonly cancelDownload: string;
  readonly downloadingModel: (label: string) => string;
  readonly downloadFailed: string;

  // Choosing a provider
  readonly useBuiltIn: string;
  readonly connectProvider: (providerName: string) => string;
  readonly retryBuiltIn: string;

  /**
   * A short measured score shown beside a model's name, such as
   * "docbench 81". Null shows none, which is the default.
   */
  readonly measuredScore: (docbench: AiModelDocbench) => string | null;
  /** One sentence on what a measured score covers. Null shows none, which is the default. */
  readonly measuredDetail: (docbench: AiModelDocbench) => string | null;
  /**
   * A caution beside a model whose measured score, rounded, is under `below`.
   * Null shows none, which is the default.
   */
  readonly lowScoreWarning: { readonly below: number; readonly message: string } | null;
}

export const DEFAULT_AI_KIT_LABELS: AiKitLabels = Object.freeze({
  appName: 'This app',
  legend: 'AI assistance',
  enable: 'Use AI features',
  enableHint: (appName: string) =>
    `${appName} can offer AI features that run entirely on this device, with no account needed. Model downloads start only when you choose to add one.`,

  checkingStatus: 'Checking AI connection…',
  statusOff: 'AI features are off.',
  statusUnsupported: (appName: string) =>
    `AI features are not available in this build of ${appName}.`,
  statusNotInstalled: (appName: string) => `${appName} could not start its built-in AI service.`,
  statusRestarting: (appName: string) => `${appName} is restarting its built-in AI service…`,
  statusStarting: (appName: string) => `${appName} is starting its built-in AI service…`,
  statusDetecting: 'Checking available AI services…',
  statusAwaitingApproval: 'Waiting for approval in the connected app…',
  statusPreparing: 'Getting ready…',
  statusPreparingDetail: (message: string, percent: number | null) =>
    `Getting ready: ${message}${percent === null ? '' : ` (${Math.round(percent)}%)`}`,
  statusNoModel: 'Add an on-device model to start using AI.',
  statusConnectedTo: (providerName: string, version: string | null) =>
    `Connected to ${providerName}${version ? ` ${version}` : ''}.`,
  verificationCode: (appName: string) => `Enter this code in the other app to approve ${appName}`,

  model: 'Model',
  noModelsReady: 'No models ready',
  noModelsInstalled: 'No models installed',
  defaultModel: (label: string | null) => (label ? `Default: ${label}` : 'Default'),
  previouslySelected: 'Previously selected model (not available)',
  onDevice: '(on this device)',
  modelNotAvailable: 'This model is not available right now.',
  readiness: (availability: NonNullable<AiModelInfo['availability']>) =>
    availability === 'download-required'
      ? 'download required'
      : availability === 'downloading'
        ? 'downloading'
        : 'not available',

  addRecommended: (details: readonly string[]) => `Add recommended model (${details.join(', ')})`,
  pickModel: 'Pick a model…',
  addModel: 'Add model…',
  hideDownloads: 'Hide model downloads',
  recommendedHint: () => 'Recommended for this device.',
  downloadsContinue: 'Downloads continue when Settings is closed.',
  lookingForModels: 'Looking for models…',
  noDownloadableModels: 'No downloadable models are available for this device.',
  modelToDownload: 'Model to download',
  recommendedForDevice: 'Recommended for this device',
  runsOnDevice: 'Downloads and runs on this device',
  recommended: 'Recommended',
  match: (score: number) => `${score}% match`,
  downloadModel: 'Download model',
  downloading: 'Downloading…',
  downloadProgress: 'Model download progress',
  cancelDownload: 'Cancel download',
  downloadingModel: (label: string) => `Downloading ${label}…`,
  downloadFailed: 'The model download failed.',

  useBuiltIn: 'Use built-in AI',
  connectProvider: (providerName: string) => `Connect to ${providerName}`,
  retryBuiltIn: 'Try built-in AI again',

  measuredScore: () => null,
  measuredDetail: () => null,
  lowScoreWarning: null,
});

export function formatDownloadSize(bytes: number | null): string | null {
  if (bytes === null) return null;
  const gibibytes = bytes / 1024 ** 3;
  if (gibibytes >= 0.95) return `${gibibytes.toFixed(gibibytes >= 10 ? 0 : 1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

/** The one line that explains a status; empty when the controls below say it. */
export function aiStatusSentence(status: AiStatus | null, labels: AiKitLabels): string {
  if (!status) return labels.checkingStatus;
  switch (status.kind) {
    case 'unavailable':
      switch (status.reason) {
        case 'opt-out':
          return labels.statusOff;
        case 'platform-unsupported':
          return labels.statusUnsupported(labels.appName);
        case 'not-installed':
          return labels.statusNotInstalled(labels.appName);
        case 'not-running':
          return labels.statusRestarting(labels.appName);
        case 'disconnected':
          return labels.statusStarting(labels.appName);
      }
      return '';
    case 'connecting':
      switch (status.step) {
        case 'detecting':
          return labels.statusDetecting;
        case 'awaiting-approval':
          return labels.statusAwaitingApproval;
        case 'preparing-model':
        case 'preparing-workspace':
          return status.progress?.message
            ? labels.statusPreparingDetail(status.progress.message, status.progress.percent)
            : labels.statusPreparing;
      }
      return '';
    case 'ready':
      if (status.provider.mode === 'hosted') return status.model ? '' : labels.statusNoModel;
      return labels.statusConnectedTo(status.provider.name, status.provider.version);
    case 'error':
      return status.error.message;
  }
}

/** "Qwen3 4B (on this device) · docbench 81" */
export function modelOptionLabel(model: AiModelInfo, labels: AiKitLabels): string {
  const label = model.local ? `${model.label} ${labels.onDevice}` : model.label;
  const measured = model.docbench ? labels.measuredScore(model.docbench) : null;
  return measured ? `${label} · ${measured}` : label;
}

/** "Qwen3 4B — 2.5 GB · Recommended · docbench 72", "Gemma — 6.3 GB · 88% match · may run slowly" */
export function downloadOptionLabel(model: AiModelDownloadInfo, labels: AiKitLabels): string {
  const size = formatDownloadSize(model.downloadBytes);
  const rating = model.recommended
    ? ` · ${labels.recommended}`
    : model.score === null
      ? ''
      : ` · ${labels.match(model.score)}`;
  const measured = model.docbench ? labels.measuredScore(model.docbench) : null;
  const slow = model.fit?.tier === 'tight' ? ` · ${model.fit.label}` : '';
  return `${model.label}${size ? ` — ${size}` : ''}${rating}${measured ? ` · ${measured}` : ''}${slow}`;
}

/** "Add recommended model (Qwen3 4B, 2.5 GB)" */
export function recommendedActionLabel(model: AiModelDownloadInfo, labels: AiKitLabels): string {
  const details = [
    model.label,
    formatDownloadSize(model.downloadBytes),
    model.docbench ? labels.measuredScore(model.docbench) : null,
  ].filter((detail): detail is string => detail !== null);
  return labels.addRecommended(details);
}

/** Whether a model's measured score earns the low-score caution. An unmeasured one never does. */
export function hasLowScore(
  model: { readonly docbench?: AiModelDocbench } | null,
  labels: AiKitLabels,
): boolean {
  const warning = labels.lowScoreWarning;
  // Rounded as the pickers show it, so a model shown at the bar carries no caution.
  return (
    warning !== null &&
    model?.docbench !== undefined &&
    Math.round(model.docbench.score) < warning.below
  );
}
