/**
 * The models an app can use and add, whichever engine runs them and wherever
 * they come from: one list, and the few things a person does with it.
 *
 * It is a port of its own, beside {@link import('./types.js').AiHost}, so an
 * app that reaches models in its own way can still draw the kit's model list
 * and Add model dialog.
 *
 * Downloads belong to the host. `add` answers once one has started; what
 * becomes of it shows in the list, so closing a dialog, reloading a window or
 * opening a second one changes nothing.
 */

import { isBoundedString, isFiniteInRange, isNonNegativeInteger, isRecord } from './guards.js';
import type { AiModelDocbench, AiModelToolTurns, AiResult } from './types.js';
import { AI_WIRE_LIMITS, parseAiModelDocbench, parseAiModelToolTurns } from './wire.js';

/**
 * `catalog`: Gezel's catalog. `file`: weights the person brought. `server`: a
 * model server they added by address. `cli`: a command line they are signed in
 * to. `account`: a hosted provider Gezel holds the sign-in for. `system`: part
 * of the operating system. `paired`: another computer's Gezel.
 */
export type AiModelSource = 'catalog' | 'file' | 'server' | 'cli' | 'account' | 'system' | 'paired';

/** Where a prompt goes when this model answers it. */
export type AiModelRunsOn = 'this-computer' | 'local-network' | 'cloud';

/**
 * `ready`: can be used now. `unavailable`: is here, and cannot; `problem` says
 * why. `paused`: part of its download is here, and adding it again continues.
 * `offered`: can be added.
 */
export type AiLibraryState = 'ready' | 'unavailable' | 'downloading' | 'paused' | 'offered';

export interface AiLibraryFit {
  readonly tier: 'fits' | 'fits-offload' | 'tight' | 'too-big';
  readonly label: string;
  readonly detail: string;
}

/** One engine's weights for a model. Its `id` can be added like a model's. */
export interface AiLibraryBuild {
  readonly id: string;
  /** Gezel's name for the engine, such as `llama-cpp`. */
  readonly engine: string;
  readonly quantization: string | null;
  readonly downloadBytes: number | null;
  readonly fit: AiLibraryFit | null;
  readonly usable: boolean;
  /** Why it cannot run here. */
  readonly problem: string | null;
}

/** How far a model is from being ready. */
export interface AiModelTransfer {
  /** `engine`: the program that runs it comes first. `checking`: all is here, and being verified. */
  readonly phase: 'engine' | 'downloading' | 'checking';
  readonly bytesDone: number | null;
  readonly bytesTotal: number | null;
  /** 0 to 100, or null while that is not known. */
  readonly percent: number | null;
}

export interface AiLibraryModel {
  readonly id: string;
  readonly label: string;
  readonly state: AiLibraryState;
  /** Why it is unavailable, or what ended its last download. */
  readonly problem: string | null;
  readonly source: AiModelSource;
  /** Null when the host does not say. Then do not assume that it is here. */
  readonly runsOn: AiModelRunsOn | null;
  /** Who gets what it is asked, such as "OpenAI". Null for one on this computer, or when unknown. */
  readonly company: string | null;
  /** What runs it: an engine, or the command line it was added from. */
  readonly engine: string | null;
  readonly quantization: string | null;
  /** The same for each size of download of one model. */
  readonly group: string;
  /** On disk, or to download. */
  readonly sizeBytes: number | null;
  /** The window it runs with here, or else the one it was trained with. */
  readonly contextWindow: number | null;
  readonly license: string | null;
  /** Where its license can be read on Hugging Face. Absent where that is not known. */
  readonly licenseUrl?: string;
  /** Who made it, such as "Alibaba". Absent where that is not known. */
  readonly maker?: string;
  readonly fit: AiLibraryFit | null;
  /** How well it suits this computer, 0 to 100. Null when unrated. */
  readonly score: number | null;
  /** The one to add here, if any. */
  readonly recommended: boolean;
  readonly removable: boolean;
  /** Its files belong to another app, so they are not removed here. */
  readonly shared: boolean;
  /** Set while it downloads or is paused. */
  readonly transfer: AiModelTransfer | null;
  /** Every engine it has weights for. Empty where there is nothing to choose. */
  readonly builds: readonly AiLibraryBuild[];
  readonly docbench?: AiModelDocbench;
  /** Whether it can run tool turns. Absent where that is not known. */
  readonly toolTurns?: AiModelToolTurns;
}

export type AiLibraryChange =
  /** A model was added, removed, or ended its download. List them again. */
  | { readonly kind: 'models' }
  | { readonly kind: 'progress'; readonly id: string; readonly transfer: AiModelTransfer };

export interface AiModelCheck {
  readonly status: 'pass' | 'warn' | 'fail';
  readonly title: string;
  readonly detail: string;
}

/** What is known of a model from outside the catalog, before it is added. */
export interface AiModelReview {
  /** Names this review to `add` and `discard`. */
  readonly id: string;
  readonly label: string;
  readonly source: 'huggingface' | 'file';
  readonly author: string | null;
  readonly license: string | null;
  readonly engine: string;
  /** The downloads a repository has. One for files. */
  readonly choices: readonly {
    readonly id: string;
    readonly quantization: string | null;
    readonly bytes: number;
    readonly fit: AiLibraryFit | null;
  }[];
  /** The choice that was looked at. */
  readonly choice: string;
  readonly downloadBytes: number;
  readonly checks: readonly AiModelCheck[];
  /** A check failed, so it cannot be added. */
  readonly blocked: boolean;
  readonly isHere: boolean;
  /** The catalog has the same files, tested. Offer that one. */
  readonly catalogModel: { readonly id: string; readonly label: string } | null;
}

/** Models from outside the catalog. Each is looked at before anything is added. */
export interface ModelImportLibrary {
  /** A Hugging Face link or `owner/name`. Downloads no weights. */
  review(reference: string, choice?: string): Promise<AiResult<AiModelReview>>;
  /** Let the person pick GGUF files. Null when they cancel. Absent where there is no picker. */
  pickFiles?(): Promise<AiResult<AiModelReview | null>>;
  /** Add what was reviewed. One from Hugging Face starts to download. */
  add(reviewId: string): Promise<AiResult<null>>;
  /** Forget a review, and files that were copied in for it. */
  discard(reviewId: string): Promise<AiResult<null>>;
}

/** A command line of an AI company, such as Claude Code, that the person may be signed in to. */
export interface AiCommandLine {
  readonly id: string;
  readonly label: string;
  /** Who gets the questions that its models answer. */
  readonly company: string;
  readonly state: 'ready' | 'missing' | 'signed-out' | 'unsuitable';
  /** Why it cannot be used, and what to do. Null when it can. */
  readonly problem: string | null;
  readonly models: readonly {
    readonly id: string;
    readonly label: string;
    readonly contextWindow: number | null;
    /** It is in the library already. */
    readonly isHere: boolean;
  }[];
}

/**
 * Command lines as a source of models. Those models are not on this computer:
 * an app says so before it sends anything to one.
 */
export interface CommandLineLibrary {
  /** Which the person has. Starts those programs, so call it only from a gesture. */
  look(): Promise<AiResult<readonly AiCommandLine[]>>;
  /** Add one of their models. Asks it a short question first, so this takes some seconds. */
  add(commandLine: string, model: string): Promise<AiResult<null>>;
}

export interface ModelLibrary {
  /** Absent where an app offers only the catalog. */
  readonly imports?: ModelImportLibrary;
  /** Absent where an app uses only models on this computer. */
  readonly commandLines?: CommandLineLibrary;
  list(): Promise<AiResult<readonly AiLibraryModel[]>>;
  /**
   * Start to add a model or one of its builds, or continue where a download
   * stopped. Call it only from a gesture. Answers once it has started.
   */
  add(id: string): Promise<AiResult<null>>;
  /** Stop a download. What it fetched stays. */
  cancel(id: string): Promise<AiResult<null>>;
  /** Delete a model's files, or what a stopped download left. */
  remove(id: string): Promise<AiResult<null>>;
  onChange(listener: (change: AiLibraryChange) => void): () => void;
}

/** An `https` page on Hugging Face, which is all that a library may link to. */
export function isHuggingFacePage(value: unknown): value is string {
  if (!isBoundedString(value, AI_WIRE_LIMITS.linkCharacters, 1) || !URL.canParse(value))
    return false;
  const url = new URL(value);
  return (
    url.protocol === 'https:' &&
    url.hostname === 'huggingface.co' &&
    url.port === '' &&
    url.username === '' &&
    url.password === ''
  );
}

const SOURCES = ['catalog', 'file', 'server', 'cli', 'account', 'system', 'paired'] as const;
const RUNS_ON = ['this-computer', 'local-network', 'cloud'] as const;
const STATES = ['ready', 'unavailable', 'downloading', 'paused', 'offered'] as const;
const TIERS = ['fits', 'fits-offload', 'tight', 'too-big'] as const;
const PHASES = ['engine', 'downloading', 'checking'] as const;
/** Engines a model can have weights for. */
const MAX_BUILDS = 16;
const MAX_CHOICES = 100;
const MAX_CHECKS = 50;
const MAX_COMMAND_LINES = 32;
const MAX_COMMAND_LINE_MODELS = 200;
const COMMAND_LINE_STATES = ['ready', 'missing', 'signed-out', 'unsuitable'] as const;

/** Thrown inside the parsers below, and never past them. */
class Malformed extends Error {}

const refuse = (): never => {
  throw new Malformed();
};
const text = (value: unknown, limit: number): string =>
  isBoundedString(value, limit, 1) ? value : refuse();
const label = (value: unknown) => text(value, AI_WIRE_LIMITS.labelCharacters);
const identifier = (value: unknown) => text(value, AI_WIRE_LIMITS.identifierCharacters);
const sentence = (value: unknown) => text(value, AI_WIRE_LIMITS.messageCharacters);
const flag = (value: unknown): boolean => (typeof value === 'boolean' ? value : refuse());
const count = (ceiling: number) => (value: unknown) =>
  isNonNegativeInteger(value, ceiling) ? value : refuse();
const size = count(AI_WIRE_LIMITS.downloadBytesCeiling);
const nullOr = <T>(value: unknown, read: (value: unknown) => T): T | null =>
  value === null ? null : read(value);
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): T =>
    values.find((known) => known === value) ?? refuse();

function fit(value: unknown): AiLibraryFit {
  if (!isRecord(value)) return refuse();
  const { detail } = value;
  return {
    tier: oneOf(TIERS)(value.tier),
    label: label(value.label),
    detail: isBoundedString(detail, AI_WIRE_LIMITS.messageCharacters) ? detail : refuse(),
  };
}

function transfer(value: unknown): AiModelTransfer {
  if (!isRecord(value)) return refuse();
  return {
    phase: oneOf(PHASES)(value.phase),
    bytesDone: nullOr(value.bytesDone, size),
    bytesTotal: nullOr(value.bytesTotal, size),
    percent: nullOr(value.percent, (percent) =>
      isFiniteInRange(percent, 0, 100) ? percent : refuse(),
    ),
  };
}

function build(value: unknown): AiLibraryBuild {
  if (!isRecord(value)) return refuse();
  return {
    id: identifier(value.id),
    engine: identifier(value.engine),
    quantization: nullOr(value.quantization, identifier),
    downloadBytes: nullOr(value.downloadBytes, size),
    fit: nullOr(value.fit, fit),
    usable: flag(value.usable),
    problem: nullOr(value.problem, sentence),
  };
}

function model(value: unknown): AiLibraryModel {
  if (!isRecord(value)) return refuse();
  const { builds, docbench, toolTurns, licenseUrl, maker } = value;
  if (!Array.isArray(builds) || builds.length > MAX_BUILDS) return refuse();
  return {
    id: identifier(value.id),
    label: label(value.label),
    state: oneOf(STATES)(value.state),
    problem: nullOr(value.problem, sentence),
    source: oneOf(SOURCES)(value.source),
    runsOn: nullOr(value.runsOn, oneOf(RUNS_ON)),
    company: nullOr(value.company, label),
    engine: nullOr(value.engine, identifier),
    quantization: nullOr(value.quantization, identifier),
    group: label(value.group),
    sizeBytes: nullOr(value.sizeBytes, size),
    contextWindow: nullOr(value.contextWindow, count(AI_WIRE_LIMITS.contextWindowCeiling)),
    license: nullOr(value.license, label),
    ...(licenseUrl === undefined
      ? {}
      : { licenseUrl: isHuggingFacePage(licenseUrl) ? licenseUrl : refuse() }),
    ...(maker === undefined ? {} : { maker: label(maker) }),
    fit: nullOr(value.fit, fit),
    score: nullOr(value.score, count(100)),
    recommended: flag(value.recommended),
    removable: flag(value.removable),
    shared: flag(value.shared),
    transfer: nullOr(value.transfer, transfer),
    builds: builds.map(build),
    ...(docbench === undefined ? {} : { docbench: parseAiModelDocbench(docbench) ?? refuse() }),
    ...(toolTurns === undefined ? {} : { toolTurns: parseAiModelToolTurns(toolTurns) ?? refuse() }),
  };
}

function attempt<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (error instanceof Malformed) return null;
    throw error;
  }
}

/** Null for anything that is not a list of models. Fields it does not know are left out. */
export function parseAiLibraryModels(value: unknown): AiLibraryModel[] | null {
  if (!Array.isArray(value) || value.length > AI_WIRE_LIMITS.modelEntries) return null;
  return attempt(() => value.map(model));
}

/** Null for anything that is not a review. */
export function parseAiModelReview(value: unknown): AiModelReview | null {
  return attempt(() => {
    if (!isRecord(value)) return refuse();
    const { choices, checks, catalogModel } = value;
    if (!Array.isArray(choices) || choices.length > MAX_CHOICES) return refuse();
    if (!Array.isArray(checks) || checks.length > MAX_CHECKS) return refuse();
    return {
      id: identifier(value.id),
      label: label(value.label),
      source: oneOf(['huggingface', 'file'])(value.source),
      author: nullOr(value.author, label),
      license: nullOr(value.license, label),
      engine: identifier(value.engine),
      choices: choices.map((choice) => {
        if (!isRecord(choice)) return refuse();
        return {
          id: label(choice.id),
          quantization: nullOr(choice.quantization, identifier),
          bytes: size(choice.bytes),
          fit: nullOr(choice.fit, fit),
        };
      }),
      choice: label(value.choice),
      downloadBytes: size(value.downloadBytes),
      checks: checks.map((check) => {
        if (!isRecord(check)) return refuse();
        return {
          status: oneOf(['pass', 'warn', 'fail'])(check.status),
          title: label(check.title),
          detail: sentence(check.detail),
        };
      }),
      blocked: flag(value.blocked),
      isHere: flag(value.isHere),
      catalogModel: nullOr(catalogModel, (model) =>
        isRecord(model) ? { id: identifier(model.id), label: label(model.label) } : refuse(),
      ),
    };
  });
}

/** Null for anything that is not a list of command lines. */
export function parseAiCommandLines(value: unknown): AiCommandLine[] | null {
  if (!Array.isArray(value) || value.length > MAX_COMMAND_LINES) return null;
  return attempt(() =>
    value.map((line) => {
      if (!isRecord(line)) return refuse();
      const { models } = line;
      if (!Array.isArray(models) || models.length > MAX_COMMAND_LINE_MODELS) return refuse();
      return {
        id: identifier(line.id),
        label: label(line.label),
        company: label(line.company),
        state: oneOf(COMMAND_LINE_STATES)(line.state),
        problem: nullOr(line.problem, sentence),
        models: models.map((model) => {
          if (!isRecord(model)) return refuse();
          return {
            id: identifier(model.id),
            label: label(model.label),
            contextWindow: nullOr(model.contextWindow, count(AI_WIRE_LIMITS.contextWindowCeiling)),
            isHere: flag(model.isHere),
          };
        }),
      };
    }),
  );
}

export function parseAiLibraryChange(value: unknown): AiLibraryChange | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'models') return { kind: 'models' };
  if (value.kind !== 'progress') return null;
  return attempt(() => ({
    kind: 'progress' as const,
    id: identifier(value.id),
    transfer: transfer(value.transfer),
  }));
}
