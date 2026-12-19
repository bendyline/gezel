/** The command lines that Gezel can ask for text without handing the model any tool (ADR 0047). */
export const TEXT_CLI_NAMES = ['anthropic-cli', 'codex-cli'] as const;
export type TextCliName = (typeof TEXT_CLI_NAMES)[number];

/** Who gets the questions. Known by name, so that a list of models starts no program. */
export const TEXT_CLI_COMPANIES: Readonly<Record<TextCliName, string>> = {
  'anthropic-cli': 'Anthropic',
  'codex-cli': 'OpenAI',
};

export function isTextCliName(name: string): name is TextCliName {
  return (TEXT_CLI_NAMES as readonly string[]).includes(name);
}

export interface TextCliModel {
  id: string;
  name: string;
  contextWindow?: number;
}

export interface TextCliQuestion {
  model: string;
  instructions: string;
  prompt: string;
  /** JSON Schema that the answer has to follow. */
  schema?: object;
  /** OpenAI's word for how long to think. `none` becomes the least that the model can. */
  effort?: string;
}

export interface TextCliReply {
  text: string;
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number };
}

/** Starts the command line with these arguments, in an empty folder, and waits for its end. */
export type Probe = (
  args: readonly string[],
) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export interface Launch {
  args: string[];
  env?: Record<string, string>;
}

export interface LaunchOptions {
  /** Puts a file beside the empty folder that the command line runs in, and answers with its path. */
  file(name: string, text: string): Promise<string>;
  /** A server on this computer to ask instead of the company's, for the check before first use. */
  testServer?: string;
}

/** Reads the events that a command line prints, one JSON object for each line. */
export interface ReplyReader {
  /** Throws as soon as an event shows that the model has, or used, a tool. */
  read(event: Record<string, unknown>): void;
  /** The answer, once the command line ended. Throws what went wrong when there is none. */
  finish(): TextCliReply;
}

export interface TextCli<Facts = unknown> {
  readonly name: TextCliName;
  readonly title: string;
  /** What to type to start it. */
  readonly command: string;
  /** One sentence each. */
  readonly installHint: string;
  readonly signInHint: string;
  /** Variables it needs for the person's sign-in. All others are dropped, except for a common few. */
  readonly signInVariables: readonly string[];
  /**
   * Windows: where the program itself is, next to the launcher script that a
   * package manager made. Gezel starts no script there, because that takes a shell.
   */
  programsBeside(folder: string): string[];
  /** Tools that only hand over an answer in a fixed shape. */
  readonly answerTools: ReadonlySet<string>;
  isSignedIn(probe: Probe): Promise<boolean>;
  /** Whatever `models` and `launch` need to know of the installed version. */
  inspect(probe: Probe): Promise<Facts>;
  models(facts: Facts): TextCliModel[];
  launch(facts: Facts, question: TextCliQuestion, options: LaunchOptions): Promise<Launch>;
  reader(): ReplyReader;
}

export type TextCliErrorCode =
  | 'missing'
  | 'signed-out'
  /** It cannot be started safely, or it would give the model tools. */
  | 'unsuitable'
  | 'unknown-model'
  | 'failed';

/** Its message is a sentence for the person. */
export class TextCliError extends Error {
  readonly code: TextCliErrorCode;
  constructor(code: TextCliErrorCode, message: string) {
    super(message);
    this.name = 'TextCliError';
    this.code = code;
  }
}

/** The model got a tool although every one was switched off. */
export function unexpectedTool(title: string, tool: string): TextCliError {
  return new TextCliError(
    'unsuitable',
    `${title} gave the model a tool ("${tool.slice(0, 80)}") although Gezel switched all of them off, so it was stopped.`,
  );
}
