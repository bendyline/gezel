/**
 * What `calculate` and `run_sql` do around the engine that runs them, shared by
 * every host: which files the code may read, and what a query call means. The
 * engines are in `@bendyline/gezel-script-runtime`.
 */
import { binaryDocumentExtension, isBinaryDocumentPath } from '../binary-document.js';
import type { ComputedResult } from './results.js';

/** How a host reads one drawer. Reject with the reason when there is no such file. */
type ReadText = (path: string) => Promise<string>;

export interface CalculationFiles {
  readWorkspace: ReadText;
  readArtifact: ReadText;
  /** A path in this task's own working folder, which lives in the artifacts drawer. */
  isTaskArtifactPath(path: string): boolean;
  toolIsAuthorized(name: string): boolean;
}

/** The two engines, as `compute.ts` and `web-compute.ts` offer them. */
export interface CalculationEngine {
  calculate(
    code: string,
    options: { readFile: ReadText; signal?: AbortSignal },
  ): Promise<ComputedResult>;
  sql(
    request: {
      load: ReadonlyArray<{ path: string; text: string }>;
      run: ReadonlyArray<{ path?: string; text: string }>;
    },
    options: { signal?: AbortSignal },
  ): Promise<Omit<ComputedResult, 'filesRead'>>;
}

const DATABASE_FILE = /\.(?:db|db3|sqlite|sqlite3)$/i;
/** A script whose first statement asks for rows rather than building tables. */
const QUERY_SCRIPT = /^(?:--[^\n]*\n|\/\*[\s\S]*?\*\/|\s)*(?:select|with|values|explain)\b/i;

/**
 * Read a project file for a calculation, with the reach of the session's own
 * read tools and no more: a gezel that cannot open a file cannot add it up
 * either. Workspace first, then the artifacts drawer, except in the task's
 * own folder, which is only ever the drawer.
 */
export function calculationFileReader(files: CalculationFiles): ReadText {
  const has = (name: string) => files.toolIsAuthorized(name);
  return async (path) => {
    if (!path) throw new Error('Name the file to read.');
    if (isBinaryDocumentPath(path)) {
      const how = has('read_doc_as_markdown')
        ? 'Read it with read_doc_as_markdown and work from the text.'
        : 'Work from a .csv or .json copy.';
      throw new Error(
        `${path} is a .${binaryDocumentExtension(path) ?? 'document'} file, which cannot be read as text. ${how}`,
      );
    }
    const readers = [
      ...(has('read_file') || has('read_files') ? [files.readWorkspace] : []),
      ...(has('read_artifact') || has('read_artifacts') ? [files.readArtifact] : []),
    ];
    if (readers.length === 0) {
      throw new Error('You have no tool that reads files here, so a calculation cannot read any.');
    }
    if (files.isTaskArtifactPath(path)) readers.reverse();
    const errors: string[] = [];
    for (const read of readers) {
      let text: string;
      try {
        text = await read(path);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        continue;
      }
      if (text.includes('\u0000')) throw new Error(`${path} is not a text file.`);
      return text;
    }
    const missing = (error: string) => /not found|no such file|ENOENT|404/i.test(error);
    const other = errors.find((error) => !missing(error));
    if (other) throw new Error(`${path} could not be read: ${other}`);
    const listers = ['list_dir', 'list_artifacts'].filter(has);
    throw new Error(
      `There is no file at ${path}.${listers.length > 0 ? ` See what is there with ${listers.join(' or ')}.` : ''}`,
    );
  };
}

/**
 * Answer a `run_sql` call. Rejects with what to change when the call itself
 * cannot run; a statement that fails is a result with `ok: false`.
 */
export async function runSqlCall(
  engine: Pick<CalculationEngine, 'sql'>,
  call: { load?: readonly string[]; file?: string; sql?: string },
  options: { readFile: ReadText; signal?: AbortSignal; maxFileChars?: number },
): Promise<ComputedResult> {
  const { load = [], file } = call;
  const query = call.sql?.trim();
  if (!file && !query && load.length === 0) {
    throw new Error(
      'Say what to run: `sql` with the statements, or `file` with the path of a saved query. List the schema and data files it needs in `load`.',
    );
  }
  const paths = [...new Set([...load, ...(file ? [file] : [])])];
  const database = paths.find((path) => DATABASE_FILE.test(path));
  if (database) {
    throw new Error(
      `${database} is a database file, which run_sql cannot open. Build the database from its schema and data as .sql, .csv or .json files instead.`,
    );
  }
  const texts = new Map<string, string>();
  let chars = 0;
  for (const path of paths) {
    const text = await options.readFile(path);
    chars += text.length;
    if (options.maxFileChars !== undefined && chars > options.maxFileChars) {
      throw new Error(
        `${path} is too large: a query can load ${Math.round(options.maxFileChars / 1_000_000)} million characters in all on this device.`,
      );
    }
    texts.set(path, text);
  }
  // Listed with the schema and data, a query would load and show nothing.
  const last = load[load.length - 1];
  const listed = !file && !query && last && QUERY_SCRIPT.test(texts.get(last)!) ? last : undefined;
  const queryFile = listed ?? file;
  const result = await engine.sql(
    {
      load: (listed ? load.slice(0, -1) : load).map((path) => ({ path, text: texts.get(path)! })),
      run: [
        ...(queryFile ? [{ path: queryFile, text: texts.get(queryFile)! }] : []),
        ...(query ? [{ text: query }] : []),
      ],
    },
    options.signal ? { signal: options.signal } : {},
  );
  return { ...result, filesRead: paths };
}
