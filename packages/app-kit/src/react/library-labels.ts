import type { AiLibraryModel, AiModelRunsOn, AiModelTransfer } from '../port/library.js';
import type { AiModelDocbench } from '../port/types.js';
import { formatDownloadSize } from './labels.js';

/** Every string of the model list and the Add model dialog. */
export interface ModelLibraryLabels {
  readonly listName: string;
  readonly looking: string;
  readonly empty: string;
  readonly addModel: string;
  readonly addRecommended: (name: string, size: string | null) => string;
  readonly recommendedHint: string;

  readonly use: string;
  readonly useNamed: (name: string) => string;
  readonly inUse: string;
  readonly stopUsing: string;
  readonly remove: string;
  readonly removeNamed: (name: string) => string;
  readonly removeQuestion: (size: string | null) => string;
  readonly keep: string;
  readonly cancel: string;
  readonly cancelNamed: (name: string) => string;
  readonly resume: string;
  readonly resumeNamed: (name: string) => string;
  readonly progressNamed: (name: string) => string;
  readonly progress: (transfer: AiModelTransfer) => string;
  readonly paused: (transfer: AiModelTransfer | null) => string;
  readonly unavailable: string;
  readonly shared: string;
  readonly system: string;
  /** Says where a model runs that is not on this computer. Null where it goes without saying. */
  readonly runsOn: (runsOn: AiModelRunsOn | null) => string | null;

  readonly dialogTitle: string;
  readonly dialogIntro: string;
  readonly search: string;
  readonly noMatch: (query: string) => string;
  readonly noneOffered: string;
  readonly done: string;
  readonly download: string;
  readonly downloadNamed: (name: string) => string;
  readonly downloaded: string;
  readonly recommended: string;

  // Advanced mode only
  readonly anyEngine: string;
  readonly engineFilter: string;
  readonly engine: (engine: string) => string;
  readonly version: (name: string) => string;
  readonly contextWindow: (tokens: number) => string;
  /** Who made a model, such as "Alibaba". */
  readonly madeBy: (maker: string) => string;
  /** The link to a license that is not named. */
  readonly license: string;
  /** What the link to a model's license on Hugging Face says to a screen reader. */
  readonly licenseNamed: (license: string, name: string) => string;
  readonly tooBig: string;
  readonly measured: (docbench: AiModelDocbench) => string | null;

  // Models from outside the catalog
  readonly sources: string;
  readonly catalogTab: string;
  readonly huggingFaceTab: string;
  readonly fileTab: string;
  readonly huggingFaceIntro: string;
  readonly huggingFaceReference: string;
  readonly huggingFaceExample: string;
  readonly look: string;
  readonly lookingAt: string;
  readonly fileIntro: string;
  readonly chooseFiles: string;
  readonly copying: string;
  readonly addFile: string;
  readonly downloadSize: (size: string | null) => string;
  readonly checksPassed: (passed: number, all: number) => string;
  readonly inCatalog: (name: string) => string;
  readonly added: (name: string) => string;

  // Command lines
  readonly commandLineTab: string;
  readonly commandLineIntro: string;
  readonly lookingForCommandLines: string;
  readonly lookAgain: string;
  readonly commandLineModel: (commandLine: string) => string;
  /** What adding one means, with the name of the company behind it. */
  readonly commandLineSends: (company: string) => string;
  readonly add: string;
  readonly addNamed: (name: string, commandLine: string) => string;
  readonly asking: (name: string) => string;
  readonly inList: string;
}

const ENGINES: Readonly<Record<string, string>> = {
  'llama-cpp': 'llama.cpp',
  mlx: 'MLX',
  ds4: 'DS4',
  'apple-foundation-models': 'Apple Intelligence',
  'anthropic-cli': 'Claude Code',
  'codex-cli': 'Codex',
};

function amount({ bytesDone, bytesTotal, percent }: AiModelTransfer): string {
  const done = formatDownloadSize(bytesDone);
  const total = formatDownloadSize(bytesTotal);
  const bytes = done && total ? `${done} of ${total}` : (total ?? '');
  return [bytes, percent === null ? '' : `${Math.floor(percent)}%`].filter(Boolean).join(', ');
}

export const DEFAULT_MODEL_LIBRARY_LABELS: ModelLibraryLabels = Object.freeze({
  listName: 'Models',
  looking: 'Looking for models…',
  empty: 'No models yet.',
  addModel: 'Add model…',
  addRecommended: (name: string, size: string | null) =>
    `Add recommended model (${[name, size].filter(Boolean).join(', ')})`,
  recommendedHint: 'It suits this computer best. The download goes on when you close this.',

  use: 'Use',
  useNamed: (name: string) => `Use ${name}`,
  inUse: 'In use',
  stopUsing: 'Stop using',
  remove: 'Remove',
  removeNamed: (name: string) => `Remove ${name}`,
  removeQuestion: (size: string | null) => (size ? `Remove, and free ${size}` : 'Remove it'),
  keep: 'Keep',
  cancel: 'Cancel',
  cancelNamed: (name: string) => `Cancel the download of ${name}`,
  resume: 'Resume',
  resumeNamed: (name: string) => `Resume the download of ${name}`,
  progressNamed: (name: string) => `Download of ${name}`,
  progress: (transfer: AiModelTransfer) =>
    transfer.phase === 'engine'
      ? `Getting its engine ready${transfer.percent === null ? '' : `, ${Math.floor(transfer.percent)}%`}`
      : transfer.phase === 'checking'
        ? 'Checking the download'
        : amount(transfer) || 'Starting',
  paused: (transfer: AiModelTransfer | null) =>
    ['Download paused', transfer ? amount(transfer) : ''].filter(Boolean).join(', '),
  unavailable: 'Not available right now',
  shared: 'Shared with Gezel',
  system: 'Part of this computer',
  runsOn: (runsOn: AiModelRunsOn | null) =>
    runsOn === 'cloud'
      ? 'Runs in the cloud'
      : runsOn === 'local-network'
        ? 'Runs on your network'
        : runsOn === null
          ? 'May run outside this computer'
          : null,

  dialogTitle: 'Add a model',
  dialogIntro: 'Models run on this computer. Larger ones do better, and take longer.',
  search: 'Search',
  noMatch: (query: string) => `No model matches “${query}”.`,
  noneOffered: 'There are no models to add for this computer.',
  done: 'Done',
  download: 'Download',
  downloadNamed: (name: string) => `Download ${name}`,
  downloaded: 'Downloaded',
  recommended: 'Recommended for this computer',

  anyEngine: 'Any engine',
  engineFilter: 'Engine',
  engine: (engine: string) => ENGINES[engine] ?? engine,
  version: (name: string) => `Version of ${name}`,
  contextWindow: (tokens: number) => `reads ${Math.round(tokens / 1024).toLocaleString()}K tokens`,
  madeBy: (maker: string) => `Made by ${maker}`,
  license: 'License',
  licenseNamed: (license: string, name: string) =>
    `${license}, the license of ${name}, on Hugging Face`,
  tooBig: 'too big for this computer',
  measured: () => null,

  sources: 'Where from',
  catalogTab: 'Catalog',
  huggingFaceTab: 'Hugging Face',
  fileTab: 'File',
  huggingFaceIntro:
    'Models in the catalog were tried before they got there. Others are only checked: whether they can run here, not how good they are.',
  huggingFaceReference: 'Link or name',
  huggingFaceExample: 'owner/model-GGUF',
  look: 'Look',
  lookingAt: 'Looking at it. Nothing is downloaded yet.',
  fileIntro:
    'Take a model from GGUF files on this computer. They are copied, so the originals can go. Choose every part of a model that is split.',
  chooseFiles: 'Choose files…',
  copying: 'Copying and checking. A large file takes some minutes.',
  addFile: 'Add this model',
  downloadSize: (size: string | null) => (size ? `Download ${size}` : 'Download'),
  checksPassed: (passed: number, all: number) =>
    passed === all ? `Passed all ${all} checks` : `Passed ${passed} of ${all} checks`,
  inCatalog: (name: string) =>
    `The catalog has these same files as ${name}, with settings that fit.`,
  added: (name: string) => `${name} is in your list of models now.`,

  commandLineTab: 'Command lines',
  commandLineIntro:
    'If you are signed in to Claude Code or Codex on this computer, their models can answer too. They do not run on this computer.',
  lookingForCommandLines: 'Looking for them, and checking that they get no tools.',
  lookAgain: 'Look again',
  commandLineModel: (commandLine: string) => `Model of ${commandLine}`,
  commandLineSends: (company: string) =>
    `What you ask its models goes to ${company} and counts towards your plan there. Adding one asks it a short question.`,
  add: 'Add',
  addNamed: (name: string, commandLine: string) => `Add ${name} from ${commandLine}`,
  asking: (name: string) => `Asking ${name} a short question.`,
  inList: 'in your list',
});

/** A model's size, as the list and the dialog show it. */
export const sizeOf = ({ sizeBytes }: Pick<AiLibraryModel, 'sizeBytes'>) =>
  sizeBytes ? formatDownloadSize(sizeBytes) : null;
