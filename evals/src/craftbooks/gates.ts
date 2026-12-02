import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { promisify } from 'node:util';
import type { GateCheck, StepSniff } from '@bendyline/gezel';
import { verifyBinaryDocumentBytes } from '@bendyline/gezel';
import { type GateEvalDeps, evaluateGate } from '@bendyline/gezel-service';
import {
  type WorkspaceLike,
  compileGatePattern,
  containsPattern,
  cssMinBytes,
  csvShape,
  dataTableSniff,
  esmImports,
  extractInlineScripts,
  fileCountByExt,
  fileMinBytes,
  htmlAsMarkdown,
  htmlCompleteSniff,
  htmlGameSniff,
  jsonPathEquals,
  jsonValid,
  notContainsPattern,
  parseCsv,
  parseMarkdownTable,
  totalMinBytes,
  unsupportedClaims,
  validateScriptSyntax,
} from '@bendyline/gezel/checks';
import { load as parseYaml } from 'js-yaml';
import ts from 'typescript';
import { checkNarratedSources } from './narrated-sources.ts';
import type { CraftbookEvalGateCheck, PrometheusAlertsGateCheck } from './types.ts';

const execFileAsync = promisify(execFile);

/**
 * Structurally mirrors the service's `GateWorkspaceReader`: the base
 * `read`/`list` hit the shipped workspace; the optional artifact
 * accessors back any check carrying `artifact: true` (the runtime
 * evaluator swaps readers — without them such checks fail closed).
 */
export type CraftbookEvalWorkspace = WorkspaceLike & {
  readArtifact?: (file: string) => Promise<string | null>;
  listArtifacts?: () => Promise<string[]>;
  readArtifactBytes?: (file: string) => Promise<Uint8Array | null>;
  transcribeWav?: (bytes: Uint8Array, hash: string) => Promise<string>;
};

export interface CraftbookEvalGateResult {
  pass: boolean;
  failures: string[];
}

/**
 * Check kinds that exist only in `test.json` (`CraftbookTestCheckSchema`)
 * and never in core's `GateCheckSchema`.
 */
const EVAL_ONLY_CHECK_KINDS = new Set([
  'prometheusAlerts',
  'nodeScriptPasses',
  'binaryDocument',
  'markdownChecklist',
  'jsonRowsMatch',
  'csvRowsMatch',
  'narratedSources',
  'htmlBodyText',
  'markdownTableCell',
]);

export function isEvalOnlyCheck(check: { kind: string }): boolean {
  return EVAL_ONLY_CHECK_KINDS.has(check.kind);
}

async function delegateToRuntimeEvaluator(
  check: GateCheck,
  ws: CraftbookEvalWorkspace,
  deps?: GateEvalDeps,
): Promise<string | null> {
  const result = await evaluateGate([check], ws, deps);
  if (result.pass) return null;
  return result.failures[0] ?? `gate check ${check.kind} failed`;
}

export async function evaluateCraftbookGateChecks(
  checks: readonly CraftbookEvalGateCheck[],
  ws: CraftbookEvalWorkspace,
  deps?: GateEvalDeps,
): Promise<CraftbookEvalGateResult> {
  const failures: string[] = [];
  for (const check of checks) {
    const failure = await evaluateOne(check, ws, deps);
    if (failure) failures.push(failure);
  }
  return { pass: failures.length === 0, failures };
}

async function evaluateOne(
  check: CraftbookEvalGateCheck,
  ws: CraftbookEvalWorkspace,
  deps?: GateEvalDeps,
): Promise<string | null> {
  // Artifact-drawer checks delegate straight to the runtime evaluator,
  // which owns the workspace↔artifact reader swap — the local fast paths
  // below all read the workspace and would judge the wrong tree.
  //
  // Eval-only kinds are exempt: the runtime evaluator has never heard of
  // them, so delegating would judge an unknown check rather than the file.
  // Each one handles both surfaces itself.
  if ((check as { artifact?: boolean }).artifact === true && !isEvalOnlyCheck(check)) {
    return delegateToRuntimeEvaluator(check as GateCheck, ws, deps);
  }
  switch (check.kind) {
    case 'narratedSources':
      return checkNarratedSources(check, ws);
    case 'markdownTableCell': {
      const source = check.artifact
        ? await ws.readArtifact?.(check.file)
        : await ws.read(check.file);
      if (source == null) return `${check.file} not found`;
      const html = /\.html?$/i.test(check.file);
      const text = html ? htmlAsMarkdown(source) : source;
      const row = compileGatePattern(check.rowPattern, 'i');
      const column = compileGatePattern(check.columnPattern, 'i');
      const value = compileGatePattern(check.valuePattern, 'i');
      if (!row.ok || !column.ok || !value.ok) return `Invalid table pattern for ${check.label}`;
      const values: string[] = [];
      for (const block of text.match(/^[^\n]*\|[^\n]*(?:\n[^\n]*\|[^\n]*)*/gm) ?? []) {
        // Rendered HTML rows have cell boundaries but no Markdown delimiter.
        const table = parseMarkdownTable(
          html
            ? block.replace(
                /^([^\n]+)/,
                (header) => header + '\n' + header.replace(/[^|]+/g, '---'),
              )
            : block,
        );
        if (!table) continue;
        for (const [rowName, columnName] of [
          [row.re, column.re],
          [column.re, row.re],
        ] as const) {
          for (const [index, heading] of table.headers.entries()) {
            if (index === 0 || !columnName.test(heading)) continue;
            for (const cells of table.rows) {
              if (rowName.test(cells[0] ?? '')) values.push(cells[index] ?? '');
            }
          }
        }
      }
      if (!values.length && check.textAlternative) {
        const alternate = compileGatePattern(check.textAlternative, 'im');
        if (!alternate.ok) return `Invalid alternative pattern for ${check.label}`;
        if (alternate.re.test(text)) return null;
      }
      if (!values.length || !values.every((cell) => value.re.test(cell))) {
        return `${check.file} fails the table check: ${check.label}`;
      }
      return null;
    }
    case 'htmlBodyText': {
      const html = check.artifact ? await ws.readArtifact?.(check.file) : await ws.read(check.file);
      if (html == null) return `${check.file} not found`;
      const pattern = compileGatePattern(check.pattern, check.flags);
      if (!pattern.ok) return `${check.label}: ${pattern.error}`;
      const found = pattern.re.test(htmlAsMarkdown(html));
      if (check.forbid ? found : !found)
        return `${check.file} fails the body text check: ${check.label}`;
      return null;
    }
    case 'csvRowsMatch': {
      const text = check.artifact ? await ws.readArtifact?.(check.file) : await ws.read(check.file);
      if (text == null) return `${check.file} not found`;
      if (
        new Set(check.columns).size !== check.columns.length ||
        check.rows.some((row) => row.length !== check.columns.length)
      )
        return `Invalid csvRowsMatch fixture for ${check.file}: use distinct columns and one cell per column.`;
      const shape = csvShape(text, { exactColumns: check.columns });
      if (!shape.ok) return `${check.file}: ${shape.detail}`;
      const [headers, ...rows] = parseCsv(text);
      if (JSON.stringify(headers) !== JSON.stringify(check.columns))
        return `${check.file}: copy the column names exactly as requested.`;
      const remaining = new Map<string, number>();
      for (const row of check.rows) {
        const key = JSON.stringify(row);
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      for (const row of rows) {
        const key = JSON.stringify(row);
        const count = remaining.get(key);
        if (!count) return `${check.file}: unexpected or repeated CSV row ${key}.`;
        if (count === 1) remaining.delete(key);
        else remaining.set(key, count - 1);
      }
      if (remaining.size)
        return `${check.file}: missing expected CSV row ${remaining.keys().next().value}.`;
      return null;
    }
    case 'jsonRowsMatch': {
      const text = check.artifact ? await ws.readArtifact?.(check.file) : await ws.read(check.file);
      if (text == null) return `${check.file} not found`;
      let rows: unknown;
      try {
        const document = JSON.parse(text);
        rows = check.rowsProperty ? document?.[check.rowsProperty] : document;
      } catch {
        return `${check.file} is not valid JSON`;
      }
      if (!Array.isArray(rows)) {
        const location = check.rowsProperty ? `${check.file}.${check.rowsProperty}` : check.file;
        return `${location} needs an array of records`;
      }
      const missing = new Map<string, (typeof check.rows)[number]>();
      for (const expected of check.rows) {
        const id = expected[check.key];
        if (typeof id !== 'string' || !id || missing.has(id))
          return `Invalid jsonRowsMatch fixture for ${check.file}: expected distinct string ${check.key} values`;
        missing.set(id, expected);
      }
      for (const row of rows) {
        const id = row?.[check.key];
        const expected = missing.get(id);
        if (!expected)
          return `${check.file}: unexpected or repeated ${check.key} ${JSON.stringify(id)}`;
        for (const [field, value] of Object.entries(expected)) {
          if (row[field] !== value)
            return `${check.file}: ${id}.${field} should be ${JSON.stringify(value)}, received ${JSON.stringify(row[field])}`;
        }
        missing.delete(id);
      }
      return missing.size
        ? `${check.file}: missing records ${[...missing.keys()].join(', ')}`
        : null;
    }
    case 'markdownChecklist': {
      const content = check.artifact
        ? await ws.readArtifact?.(check.file)
        : await ws.read(check.file);
      if (content == null) return `${check.file} not found`;
      const normalize = (label: string) =>
        label.trim().replace(/[*_]/g, '').replace(/\s+/g, ' ').toLowerCase();
      const remaining = check.items.map(normalize);
      const unexpected: string[] = [];
      for (const line of content.split(/\r?\n/)) {
        const match = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+(.+?)\s*$/.exec(line);
        if (!match) continue;
        const label = normalize(match[1]!);
        const index = remaining.indexOf(label);
        if (index === -1) unexpected.push(label);
        else remaining.splice(index, 1);
      }
      return remaining.length || unexpected.length
        ? `${check.file} checklist mismatch. Missing: ${remaining.join(', ') || 'none'}. Extra or repeated: ${unexpected.join(', ') || 'none'}.`
        : null;
    }
    case 'minBytes': {
      const result = await fileMinBytes(ws, check.file, check.bytes);
      return result.ok ? null : result.detail;
    }
    case 'totalMinBytes': {
      const result = await totalMinBytes(ws, check.files, check.bytes);
      return result.ok ? null : result.detail;
    }
    case 'fileCount': {
      const result = await fileCountByExt(ws, check.ext, check.min, check.dir, {
        ...(check.verifyImageBytes ? { verifyImageBytes: true } : {}),
      });
      return result.ok ? null : result.detail;
    }
    case 'cssMinBytes': {
      const result = await cssMinBytes(ws, check.bytes, check.file);
      return result.ok ? null : result.detail;
    }
    case 'sniff': {
      const content = await ws.read(check.file);
      if (content === null) return `${check.file} not found`;
      const result = runCoreSniff(check.sniff, content);
      return result.ok ? null : result.detail;
    }
    case 'jsonPathEquals': {
      const result = await jsonPathEquals(ws, check.file, check.path, check.value, check.label);
      return result.ok ? null : result.detail;
    }
    case 'csvShape': {
      const content = await ws.read(check.file);
      const result = csvShape(content, {
        ...(check.requiredColumns ? { requiredColumns: check.requiredColumns } : {}),
        ...(check.exactColumns ? { exactColumns: check.exactColumns } : {}),
        ...(check.minRows !== undefined ? { minRows: check.minRows } : {}),
        ...(check.consistentColumns !== undefined
          ? { consistentColumns: check.consistentColumns }
          : {}),
        ...(check.allowedValues ? { allowedValues: check.allowedValues } : {}),
      });
      return result.ok ? null : `${check.file}: ${result.detail}`;
    }
    case 'contains': {
      const result = await containsPattern(ws, check.file, check.pattern, check.flags, check.label);
      return result.ok ? null : result.detail;
    }
    case 'notContains': {
      const result = await notContainsPattern(
        ws,
        check.file,
        check.pattern,
        check.flags,
        check.label,
      );
      return result.ok ? null : result.detail;
    }
    case 'unsupportedClaims': {
      const result = await unsupportedClaims(
        ws,
        check.file,
        check.sourceFiles,
        check.patterns,
        check.flags !== undefined ? { flags: check.flags } : {},
      );
      return result.ok ? null : result.detail;
    }
    case 'prometheusAlerts':
      return evaluatePrometheusAlerts(check, ws);
    case 'nodeRuns':
      // The runtime's `nodeRuns` needs an injected sandbox executor and
      // fail-closes without one — which made every sidecar carrying it
      // latently red in the harness (wild-caught: root-cause-investigation
      // and bug-fix-tdd both ship one). Here the harness IS allowed to
      // execute: reuse the nodeScriptPasses materialize-and-run path, with
      // exit 0 as the only contract (no required output).
      return evaluateNodeScriptPasses(
        {
          kind: 'nodeScriptPasses',
          script: check.file,
          ...(check.timeoutMs ? { timeoutMs: check.timeoutMs } : {}),
        },
        ws,
        // Exit code is the whole contract: a node:test file run directly
        // prints TAP diagnostics ("# fail 0") that the output heuristic
        // would misread as failure text on a green run.
        { skipOutputHeuristic: true },
      );
    case 'nodeScriptPasses':
      return evaluateNodeScriptPasses(check, ws);
    case 'binaryDocument':
      return evaluateBinaryDocument(check, ws);
    case 'jsParses': {
      const file = check.file ?? 'index.html';
      const content = await ws.read(file);
      if (content === null) return `${file} not found`;
      const parsed = validateScriptSyntax(extractInlineScripts(content));
      if (parsed.totalBytes === 0) return null;
      return parsed.allParse
        ? null
        : `${file}: inline JavaScript does not parse (${parsed.firstError ?? 'syntax error'})`;
    }
    case 'esmImports': {
      const content = await ws.read(check.file);
      if (content === null) return `${check.file} not found`;
      const result = esmImports(content, check.file);
      return result.ok ? null : result.detail;
    }
    case 'sourceParses': {
      const content = await ws.read(check.file);
      if (content === null) return `${check.file} not found (needed for the source-parse check)`;
      if (/\.html?$/i.test(check.file)) {
        const parsed = validateScriptSyntax(extractInlineScripts(content));
        if (parsed.totalBytes === 0 || parsed.allParse) return null;
        return `${check.file}: inline JavaScript does not parse (${parsed.firstError ?? 'syntax error'}).`;
      }
      const output = ts.transpileModule(content, {
        reportDiagnostics: true,
        fileName: check.file,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      });
      const firstError = (output.diagnostics ?? []).find(
        (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
      );
      if (!firstError) return null;
      let position = '';
      if (firstError.file && firstError.start !== undefined) {
        const line = firstError.file.getLineAndCharacterOfPosition(firstError.start);
        position = ` at line ${line.line + 1}:${line.character + 1}`;
      }
      const message = ts.flattenDiagnosticMessageText(firstError.messageText, ' ');
      return `${check.file} does not parse: ${message}${position} - the file will not load until this is fixed (commonly a truncated file or an unbalanced brace).`;
    }
    case 'commandEvidence':
      // Advisory in the GRADER: run receipts live in the eval daemon's
      // history, which this after-the-fact check pass cannot see, and
      // there is no live user to approve first-use commands in a harness
      // run anyway. Execution claims are graded by the eval's own
      // executable oracles (`nodeScriptPasses` on a seeded test/oracle),
      // which prove red/green directly. Inside the eval's real task run
      // the RUNTIME still enforces this check with real receipts.
      return null;
    default:
      // Every remaining core gate-check kind (recordSchema, tableShape,
      // valuesSubsetOf, valueGrounding, citationsResolve, judge, …)
      // delegates to the RUNTIME evaluator — one implementation, one
      // verdict prose, zero drift between what a craftbook gate enforces
      // in production and what its eval sidecar grades. No deps injected:
      // `judge` fail-opens (advisory, matching eval policy) and `nodeRuns`
      // fail-closes with an explanatory rejection. Wild-caught
      // (craftbook-receipt-intake trial: "unsupported gate check kind:
      // recordSchema" burned four repair rounds on a schema-valid check
      // this switch simply never learned).
      return delegateToRuntimeEvaluator(check as GateCheck, ws, deps);
  }
}

async function evaluateNodeScriptPasses(
  check: Extract<CraftbookEvalGateCheck, { kind: 'nodeScriptPasses' }>,
  ws: CraftbookEvalWorkspace,
  opts: { skipOutputHeuristic?: boolean } = {},
): Promise<string | null> {
  const script = normalizeWorkspacePath(check.script);
  if (!script) return `nodeScriptPasses script path is unsafe: ${check.script}`;
  const scriptContent = await ws.read(script);
  if (scriptContent === null) return `${script} not found`;

  const root = await mkdtemp(join(tmpdir(), 'gezel-craftbook-node-'));
  const redact = sandboxRedactor(root);
  try {
    for (const filePath of await ws.list()) {
      const normalized = normalizeWorkspacePath(filePath);
      if (!normalized || normalized.startsWith('.gezel/')) continue;
      const content = await ws.read(normalized);
      if (content === null) continue;
      const outPath = join(root, normalized);
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, content);
    }

    try {
      const output = await execFileAsync(process.execPath, [script], {
        cwd: root,
        timeout: check.timeoutMs ?? 10_000,
        maxBuffer: 1024 * 1024,
      });
      const failureOutput = opts.skipOutputHeuristic
        ? null
        : nodeExecSuccessFailureDetail(output.stdout, output.stderr);
      if (failureOutput) {
        return redact(
          `${script} reported failure output despite exit 0: ${failureOutput}\nRepair hint: Let assertion failures throw out of the test process, or set process.exitCode = 1 when a test case fails. Do not catch assertion errors only to print them and continue.`,
        );
      }
      const missingOutput = missingRequiredNodeOutput(check, output.stdout, output.stderr);
      if (missingOutput) {
        return redact(
          `${script} ${missingOutput}\nRepair hint: Make sure \`${script}\` executes the tests when run with \`node ${script}\`; do not only define or export test functions. Add explicit console output after each required assertion group passes, for example \`console.log("Pagination test passed")\`, \`console.log("Auth failure test passed")\`, and similar labels. Do not only leave these names in comments or assertion messages that print only on failure.`,
        );
      }
      return null;
    } catch (err) {
      const timeoutMs = check.timeoutMs ?? 10_000;
      // A timeout kill (SIGTERM from execFileAsync's `timeout`) is NOT a
      // logic/assertion failure — surfacing it as one false-fails a
      // correct-but-slow server (Theme E / E3 calibration). The dominant
      // real cause is a server that never closed, so the process hangs
      // until killed; name that specifically (Law 3) instead of a generic
      // "did not pass".
      if (isNodeExecTimeout(err)) {
        return `${script} was killed after ${timeoutMs}ms without exiting. This is a timeout, not an assertion failure — do NOT rewrite your test logic. Two usual causes, both fixable: (1) a server that never closes — after the tests finish (in a \`finally\`), call \`server.close()\` so the process exits; (2) hanging on server lifecycle — resolve the assigned port inside \`server.listen(0, () => ...)\` with \`server.address().port\` and do not wait for a \`listening\` event after \`listen()\` already fired. If your logic is already correct and the host is simply slow, this passes on retry.`;
      }
      const detail = redact(nodeExecErrorDetail(err));
      const hint = nodeExecRepairHint(detail);
      return `${script} did not pass when run with node: ${detail}${hint ? `\nRepair hint: ${hint}` : ''}`;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function normalizeWorkspacePath(path: string): string | null {
  const normalized = normalize(path).replace(/\\/g, '/');
  if (isAbsolute(path) || normalized === '..' || normalized.startsWith('../')) return null;
  return normalized === '.' ? null : normalized;
}

/**
 * True when a node-script execution error is a timeout kill (the
 * `timeout` option fires SIGTERM). `killed` is the reliable signal;
 * `signal === 'SIGTERM'` is the fallback for wrappers that drop `killed`.
 */
function isNodeExecTimeout(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { killed?: boolean; signal?: string };
  return record.killed === true || record.signal === 'SIGTERM';
}

/**
 * Blind the throwaway sandbox root so the SAME logical failure always
 * renders the same string.
 *
 * The oracle runs against a fresh `mkdtemp` copy of the workspace on every
 * poll, and node stamps that root into every stack frame. The repair
 * ladders in `sniff-feedback.ts` key their "has the model tried again?"
 * counters off the failure text, and a root that changes every five
 * seconds made a frozen failure look like a fresh revision each poll:
 * the per-signature ladder reset to attempt 1 forever while the score-
 * plateau ladder booked one "completed repair" per poll. Wild-caught on
 * qwen3.8-27b x codemod-sweep, where attempts 3, 4 and 5 landed 5.1s
 * apart while the target gezel had been mid-turn for four minutes and
 * stayed mid-turn for fourteen more; the trial was terminated
 * `repair-exhausted (score plateau): 6 completed repairs` and booked as a
 * MODEL failure for a counter the model never touched.
 */
function sandboxRedactor(root: string): (text: string) => string {
  const marker = basename(root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Matches however a stack frame spells the root: the raw path, the
  // /private-prefixed realpath macOS reports, and the file:// URL form.
  const pattern = new RegExp(`(?:file://)?(?:[A-Za-z]:)?[^\\s'"\`]*${marker}`, 'g');
  return (text) => text.replace(pattern, '<sandbox>');
}

function nodeExecErrorDetail(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err);
  const record = err as {
    message?: string;
    code?: string | number;
    signal?: string;
    stdout?: string | Buffer;
    stderr?: string | Buffer;
  };
  const message = record.message?.trim() ?? '';
  // `execFile`'s rejection message is already `Command failed: <cmd>\n<stderr>`.
  // Appending the captured streams again printed the whole assertion + stack
  // twice, and `formatNudge` then renders the detail once as a missing signal
  // and once as the specific failure — four copies of one 1.3 KB trace in a
  // single repair message, with the 2000-char cap slicing the last one
  // mid-token (`operator: 'deepS`). Keep whichever stream the message does
  // not already carry.
  const streams = [bufferishToString(record.stderr), bufferishToString(record.stdout)]
    .map((part) => part?.trim() ?? '')
    .filter((part) => part.length > 0 && !message.includes(part));
  const parts = [
    record.code !== undefined ? `exit=${record.code}` : null,
    record.signal ? `signal=${record.signal}` : null,
    message || null,
    ...streams,
  ].filter((part): part is string => !!part && part.length > 0);
  const joined = parts.join('\n').slice(0, 2000);
  return joined || 'unknown node execution failure';
}

function nodeExecSuccessFailureDetail(
  stdout: string | Buffer | undefined,
  stderr: string | Buffer | undefined,
): string | null {
  const output = [bufferishToString(stderr), bufferishToString(stdout)]
    .filter((part): part is string => !!part && part.trim().length > 0)
    .join('\n')
    .trim();
  if (!output) return null;
  if (!/\b(AssertionError|ERR_ASSERTION|Failed:|FAILED|FAIL)\b/i.test(output)) return null;
  return output.slice(0, 2000);
}

function missingRequiredNodeOutput(
  check: Extract<CraftbookEvalGateCheck, { kind: 'nodeScriptPasses' }>,
  stdout: string | Buffer | undefined,
  stderr: string | Buffer | undefined,
): string | null {
  if (!check.requiredOutput || check.requiredOutput.length === 0) return null;
  const output = [bufferishToString(stdout), bufferishToString(stderr)]
    .filter((part): part is string => !!part && part.trim().length > 0)
    .join('\n');
  for (const requirement of check.requiredOutput) {
    const pattern = new RegExp(requirement.pattern, requirement.flags);
    if (!pattern.test(output)) {
      return `output is missing required content${requirement.label ? `: ${requirement.label}` : ` /${requirement.pattern}/`}`;
    }
  }
  return null;
}

function bufferishToString(value: string | Buffer | undefined): string | null {
  if (value === undefined) return null;
  return Buffer.isBuffer(value) ? value.toString('utf8') : value;
}

function nodeExecRepairHint(detail: string): string | null {
  if (/ECONNREFUSED\s+127\.0\.0\.1:80/.test(detail) && /listening.*:0/i.test(detail)) {
    return 'When a server listens on port 0, read the assigned port with `server.address().port` after `listen()` resolves and build test request URLs with that actual port, not port 0 or an empty/default port.';
  }
  if (/ERR_MODULE_NOT_FOUND/.test(detail) && /node-fetch/.test(detail)) {
    return 'Do not import `node-fetch` in generated contract tests. Node 18+ provides global `fetch`; remove the dependency import and call `fetch()` directly so the offline eval can run without package installs.';
  }
  if (/ERR_MODULE_NOT_FOUND/.test(detail) && /server\.mjs/.test(detail)) {
    return 'Ensure the generated server file exists at `server.mjs` and import it from tests with `import { createBookstoreServer } from "./server.mjs"` after writing both files.';
  }
  if (/ERR_MODULE_NOT_FOUND/.test(detail) && /\/server['"\s]/.test(detail)) {
    return 'The contract test is importing `./server` without the `.mjs` extension. Change it to `import { createBookstoreServer } from "./server.mjs"` and make sure `server.mjs` exists.';
  }
  if (/ReferenceError:\s+createBookstoreServer is not defined/.test(detail)) {
    return 'The contract test calls `createBookstoreServer` without importing that binding. Add a top-level named ESM import: `import { createBookstoreServer } from "./server.mjs";` and remove any dynamic/string-only references that do not create the binding.';
  }
  const missingReference = detail.match(/ReferenceError:\s+([A-Za-z_$][\w$]*) is not defined/);
  if (missingReference) {
    if (/^(?:port|baseUrl|url)$/.test(missingReference[1] ?? '')) {
      return contractTestWholeFileRewriteHint(
        `The contract test references \`${missingReference[1]}\` outside the scope where it was created`,
      );
    }
    return `The generated code references \`${missingReference[1]}\` outside its scope. Define it once in module scope before the functions that use it, or pass it explicitly into those functions; do not patch with placeholder comments or delete the state/token declaration.`;
  }
  if (/ERR_SERVER_ALREADY_LISTEN|Listen method has been called more than once/i.test(detail)) {
    return contractTestWholeFileRewriteHint(
      'The contract test starts the same HTTP server more than once',
    );
  }
  if (/Identifier 'createBookstoreServer' has already been declared/.test(detail)) {
    return '`server.mjs` appears to import itself and then export the same `createBookstoreServer` name. Remove the self-import from `server.mjs`; define and export `createBookstoreServer` exactly once.';
  }
  const duplicateIdentifier = detail.match(
    /SyntaxError:\s+Identifier ['"]([^'"]+)['"] has already been declared/,
  );
  if (duplicateIdentifier) {
    const identifier = duplicateIdentifier[1] ?? '';
    if (
      /contract-test\.mjs/i.test(detail) ||
      /^(?:assert|createBookstoreServer|server|port|baseUrl|url|response|postMutationListResponse)$/i.test(
        identifier,
      )
    ) {
      return [
        `The script declares \`${identifier}\` more than once in the same scope.`,
        contractTestWholeFileRewriteHint(
          'Earlier patches likely inserted duplicate contract-test sections',
        ),
      ].join(' ');
    }
    return `The script declares \`${duplicateIdentifier[1]}\` more than once in the same scope. Re-read the file and remove every duplicated declaration or repeated surrounding block. If earlier patches inserted duplicate test sections, replace the file once with one clean complete version instead of adding another block.`;
  }
  if (/ERR_INVALID_URL/.test(detail) && /input:\s*['"]\/books/.test(detail)) {
    return 'In a Node `http.createServer` request handler, `req.url` is relative. Parse it with a base URL such as `new URL(req.url, `http://${req.headers.host ?? "localhost"}`)` instead of `new URL(req.url)`.';
  }
  if (/\/api\/v1\/books|Endpoint \/api\/v1/i.test(detail)) {
    return 'The eval API uses exact bare paths only: `/books`, `/books/{id}`, and `POST /books`. Remove every `/api/v1` prefix from OpenAPI, server routes, and contract-test request URLs.';
  }
  if (
    /Failed to parse URL from http:\/\/localhost:undefined\/books|localhost:undefined/i.test(detail)
  ) {
    return 'The contract test is building request URLs before it has the assigned port. Start the server with `await new Promise(resolve => server.listen(0, () => resolve(server.address().port)))`, then build `baseUrl` from that resolved port before any fetch calls.';
  }
  if (/\bECONNRESET\b|socket hang up/i.test(detail)) {
    return 'The test opened an HTTP connection that the server closed before a response. In Node 18+, use the built-in global `fetch()` directly in contract tests; do not define a custom fetch wrapper around `node:http`. If you use `http.request`, write the request body and call `req.end()`.';
  }
  if (/TypeError:\s+fetch failed|fetch failed/i.test(detail)) {
    if (/Running Contract Tests on http:\/\/localhost:\d+/i.test(detail)) {
      return 'The server has an assigned listen(0) port, but the request helper is still probably building URLs without that port. Pass the resolved `baseUrl` into the helper and call `new URL(path, baseUrl)` or `${baseUrl}${path}`; do not use `new URL(path, "http://localhost")` or any plain localhost URL that drops `server.address().port`.';
    }
    return 'The contract test built a request URL for a server that is not reachable. Start one `createBookstoreServer()` instance, resolve `baseUrl` inside `server.listen(0, () => ...)` from `server.address().port`, pass that `baseUrl` into request helpers, and only close the server in `finally` after all fetch calls finish.';
  }
  if (/Pagination should indicate more items are available|hasMore/i.test(detail)) {
    return 'Do not assert `hasMore: true` on an unpaginated `GET /books` response. In `contract-test.mjs`, request `/books?limit=2` before asserting the response includes two items and `pagination.hasMore === true`.';
  }
  if (
    /GET \/books\/bk-1 should return the correct book ID|undefined\s*- ['"]bk-1['"]/i.test(detail)
  ) {
    return 'The seeded book lookup is mismatched. Store seeded books under the same hyphenated IDs exposed by the API (`bk-1`, `bk-2`, `bk-3`) or look them up with `book.id === bookId`; `GET /books/{id}` must return the book object itself, not an error envelope.';
  }
  if (
    /POST \/books should return 201 on success|Created book title mismatch|(?:400|401|403) !== 201/i.test(
      detail,
    )
  ) {
    return 'The create-book request is not reaching the server with both JSON body and bearer auth. If `contract-test.mjs` wraps `fetch`, merge all request options into the fetch call, including `method`, `headers`, and `body`; do not pass headers or body to a helper signature that ignores them.';
  }
  if (/Should be 401 Unauthorized|expected 401|200 !== 401|200 !== 403/i.test(detail)) {
    return 'The unauthorized POST test is probably being sent as a GET because the request helper ignores fetch options. Update the helper to accept `options = {}` and call `globalThis.fetch(url, options)` so `method: "POST"`, headers, and body reach the server; then assert missing or wrong bearer tokens return 401.';
  }
  if (/signal=SIGTERM/.test(detail)) {
    return 'The node script timed out. Ensure all server/timer promises can resolve and close servers in `finally`. For `server.listen(0)`, resolve the assigned port inside the listen callback with `server.address().port`; do not wait for a `listening` event after `listen()` has already fired.';
  }
  if (
    /SyntaxError:\s+Unexpected reserved word/.test(detail) &&
    /await import\(['"]node:http['"]\)/i.test(detail)
  ) {
    return 'In `server.mjs`, do not use `await import("node:http")` inside `createBookstoreServer()` or another synchronous function. The HTTP import ban applies to `contract-test.mjs` only; use a normal top-level `import http from "node:http";` or `import { createServer } from "node:http";` in `server.mjs`, and keep `createBookstoreServer()` synchronous.';
  }
  if (/SyntaxError:\s+Unexpected reserved word/.test(detail) && /\bawait\b/.test(detail)) {
    return 'The contract test is using `await` inside a non-async function or callback. Mark the containing helper `async` (for example `async function makeRequest(...)`) or move the await into an async test function, then await calls to that helper.';
  }
  if (
    /API call failed:\s*(?:400|401|403|404)/i.test(detail) &&
    /BOOK_NOT_FOUND|VALIDATION_ERROR|Unauthorized|Contract Test FAILED/i.test(detail)
  ) {
    return 'The contract helper is throwing for expected non-2xx responses before the negative tests can assert them. Change the helper to return both `response.status` and the parsed JSON body for every HTTP status; only throw for network errors or invalid JSON. Then assert 404/BOOK_NOT_FOUND, 401 auth failure, and 400/VALIDATION_ERROR explicitly in the test body.';
  }
  if (/ERR_HTTP_HEADERS_SENT|Cannot write headers after they are sent/i.test(detail)) {
    return 'The server sends more than one response for a single request. In `server.mjs`, every branch that calls `sendResponse`, `sendJson`, `res.writeHead`, or `res.end` for an error or success must immediately `return`; do not fall through from an auth/validation/not-found error into the create-success handler. Prefer an `if/else if/else` route chain with one final response per request.';
  }
  if (
    /Test FAILED|CONTRACT TEST SUITE ABORTED/.test(detail) &&
    !/AssertionError|ReferenceError|TypeError|SyntaxError|not defined|Expected values/i.test(detail)
  ) {
    return 'The test runner is catching a failure but not printing the caught error. In every catch block, log `error.stack ?? error` and then rethrow or set `process.exitCode = 1`; do not replace assertion details with only a generic failure banner.';
  }
  if (/List Books with Pagination/i.test(detail) && /4 !== 3|3 !== 4/.test(detail)) {
    return 'The contract test is asserting the seeded book total after a POST create has already mutated the in-memory store. Run pagination/list assertions before create-success, reset server state between tests, or assert the new dynamic total after creation.';
  }
  return null;
}

function contractTestWholeFileRewriteHint(reason: string): string {
  return [
    `${reason}.`,
    'Rewrite `contract-test.mjs` once with one clean complete file instead of appending another patch block; replace the file once with one clean complete version.',
    'Use one top-level async flow: import `createBookstoreServer` from `./server.mjs`, create exactly one server, start it exactly once with `server.listen(0, () => resolve(server.address().port))`, then define one `baseUrl` from that resolved port.',
    'Use one async request helper that calls `globalThis.fetch(url, options)` and returns `{ status, body }` for every HTTP status.',
    'Run pagination, not-found, auth failure, validation failure, and create-success assertions in that single flow, then close the server in `finally` with the native `server.close()` method.',
    'Also remove every duplicated declaration. Do not keep duplicated imports, duplicate `url`/`baseUrl` declarations, multiple `listen()` calls, or old test blocks below the rewritten version.',
  ].join(' ');
}

interface PrometheusRule {
  alert?: unknown;
  expr?: unknown;
  for?: unknown;
  labels?: unknown;
  annotations?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function yamlPath(path: Array<string | number>): string {
  return path
    .map((part) =>
      typeof part === 'number' ? `[${part}]` : part.includes('.') ? `["${part}"]` : part,
    )
    .join('.');
}

/**
 * Verify a binary office/media deliverable really is the container its
 * extension claims.
 *
 * Fails CLOSED when the surface can't serve bytes: reading a ZIP through
 * the text `read()` is lossy, so "we couldn't check" must never render as
 * "it passed" — that is the exact shape of the hole this check exists to
 * close (a byte floor alone accepted the Markdown source renamed to
 * `.pptx`, while every DocBlocks tool had genuinely been called).
 */
async function evaluateBinaryDocument(
  check: Extract<CraftbookEvalGateCheck, { kind: 'binaryDocument' }>,
  ws: CraftbookEvalWorkspace,
): Promise<string | null> {
  const surface = check.artifact ? 'artifacts drawer' : 'workspace';
  const reader = check.artifact ? ws.readArtifactBytes : ws.readBytes;
  if (!reader) {
    return `${check.file}: the ${surface} cannot serve raw bytes, so the binary container could not be verified`;
  }
  const bytes = await reader.call(ws, check.file);
  if (bytes === null) return `${check.file} not found in the ${surface}`;

  const minBytes = check.minBytes ?? 1000;
  if (bytes.length < minBytes) {
    return `${check.file} is ${bytes.length} bytes; a real converted document is at least ${minBytes}`;
  }
  const verdict = verifyBinaryDocumentBytes(check.file, bytes);
  return verdict.ok ? null : verdict.detail;
}

async function evaluatePrometheusAlerts(
  check: PrometheusAlertsGateCheck,
  ws: CraftbookEvalWorkspace,
): Promise<string | null> {
  const content = check.artifact ? await ws.readArtifact?.(check.file) : await ws.read(check.file);
  if (content == null) return `${check.file} not found`;

  let parsed: unknown;
  try {
    parsed = parseYaml(content);
  } catch (err) {
    return `${check.file} is not valid YAML: ${(err as Error).message}`;
  }
  if (!isRecord(parsed)) return `${check.file} YAML root must be an object`;
  if (!Array.isArray(parsed.groups) || parsed.groups.length === 0) {
    return `${check.file} must define a non-empty groups array`;
  }

  const rules: Array<{ rule: PrometheusRule; groupIndex: number; ruleIndex: number }> = [];
  const alertNames = new Set<string>();
  const duplicateNames = new Set<string>();

  parsed.groups.forEach((group, groupIndex) => {
    if (!isRecord(group)) {
      rules.push({ rule: {}, groupIndex, ruleIndex: -1 });
      return;
    }
    const groupRules = group.rules;
    if (!Array.isArray(groupRules)) {
      rules.push({ rule: {}, groupIndex, ruleIndex: -1 });
      return;
    }
    groupRules.forEach((rule, ruleIndex) => {
      if (isRecord(rule)) {
        const alertName = asNonEmptyString(rule.alert);
        if (alertName) {
          if (alertNames.has(alertName)) duplicateNames.add(alertName);
          alertNames.add(alertName);
        }
        rules.push({ rule, groupIndex, ruleIndex });
      } else {
        rules.push({ rule: {}, groupIndex, ruleIndex });
      }
    });
  });

  if (rules.some(({ ruleIndex }) => ruleIndex < 0)) {
    return `${check.file} every group must be an object with a rules array`;
  }
  if (rules.length === 0) return `${check.file} must contain at least one alert rule`;
  if (check.minRules !== undefined && rules.length < check.minRules) {
    return `${check.file} has ${rules.length} alert rule(s), need at least ${check.minRules}`;
  }
  if (duplicateNames.size > 0) {
    return `${check.file} has duplicate alert name(s): ${Array.from(duplicateNames).join(', ')}`;
  }

  const allowedSeverities = check.allowedSeverities ?? ['page', 'ticket', 'info'];
  const services = new Set<string>();
  const runbookUrls = new Set<string>();
  let pageAlerts = 0;

  for (const { rule, groupIndex, ruleIndex } of rules) {
    const path = yamlPath(['groups', groupIndex, 'rules', ruleIndex]);
    const alertName = asNonEmptyString(rule.alert);
    if (!alertName) return `${check.file} ${path}.alert must be a non-empty string`;
    if (!asNonEmptyString(rule.expr))
      return `${check.file} ${path}.expr must be a non-empty string`;
    const forDuration = asNonEmptyString(rule.for);
    if (!forDuration || /^0+[smhdwy]?$/.test(forDuration)) {
      return `${check.file} ${path}.for must be a non-zero duration`;
    }
    if (!isRecord(rule.labels)) return `${check.file} ${path}.labels must be an object`;
    if (!isRecord(rule.annotations)) return `${check.file} ${path}.annotations must be an object`;

    const severity = asNonEmptyString(rule.labels.severity);
    if (!severity) return `${check.file} ${path}.labels.severity must be present`;
    if (!allowedSeverities.includes(severity)) {
      return `${check.file} ${path}.labels.severity "${severity}" is not one of ${allowedSeverities.join(', ')}`;
    }
    if (severity === 'page') pageAlerts += 1;

    const team = asNonEmptyString(rule.labels.team);
    if (!team) return `${check.file} ${path}.labels.team must be present`;
    const service = asNonEmptyString(rule.labels.service);
    if (!service) return `${check.file} ${path}.labels.service must be present`;
    services.add(service);

    if (!asNonEmptyString(rule.annotations.summary)) {
      return `${check.file} ${path}.annotations.summary must be present`;
    }
    if (!asNonEmptyString(rule.annotations.description)) {
      return `${check.file} ${path}.annotations.description must be present`;
    }

    const runbookUrl = asNonEmptyString(rule.annotations.runbook_url);
    if (severity === 'page' && !runbookUrl) {
      return `${check.file} ${path}.annotations.runbook_url is required for page alerts`;
    }
    if (runbookUrl) runbookUrls.add(runbookUrl);
  }

  if (check.maxPageAlerts !== undefined && pageAlerts > check.maxPageAlerts) {
    return `${check.file} has ${pageAlerts} page alert(s), max allowed is ${check.maxPageAlerts}`;
  }

  for (const required of check.requiredServices ?? []) {
    if (!services.has(required)) {
      return `${check.file} is missing service label "${required}"`;
    }
  }
  for (const required of check.requiredRunbookUrls ?? []) {
    if (!runbookUrls.has(required)) {
      return `${check.file} is missing runbook_url "${required}"`;
    }
  }

  return null;
}

function runCoreSniff(sniff: StepSniff, content: string): { ok: boolean; detail: string } {
  switch (sniff) {
    case 'html-complete': {
      const result = htmlCompleteSniff(content);
      return result
        ? { ok: true, detail: '' }
        : { ok: false, detail: 'HTML is incomplete or truncated' };
    }
    case 'html-game': {
      const result = htmlGameSniff(content);
      return result
        ? { ok: true, detail: '' }
        : { ok: false, detail: 'HTML does not look like a complete interactive game' };
    }
    case 'nonempty':
      return content.trim().length > 0
        ? { ok: true, detail: '' }
        : { ok: false, detail: 'file is empty' };
    case 'json-valid': {
      const result = jsonValid(content);
      return result.ok
        ? { ok: true, detail: '' }
        : { ok: false, detail: result.error ?? 'invalid JSON' };
    }
    case 'data-table':
      return dataTableSniff(content)
        ? { ok: true, detail: '' }
        : { ok: false, detail: 'file is not a non-empty data table' };
    default:
      return { ok: false, detail: `unsupported sniff: ${String(sniff)}` };
  }
}
