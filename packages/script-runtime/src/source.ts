import {
  SDK_SYMBOL_HOMES,
  type ScriptDiagnostic,
  ScriptNameSchema,
  type ScriptTemplateId,
  withSdkImportHint,
} from '@bendyline/gezel';
import ts from 'typescript';
import { ScriptMetaError, parseScriptMeta } from './meta.js';

/* ────────────────────────────── Diagnostics ─────────────────────────────── */

/**
 * Save-time validation, three layers:
 *
 *  1. `meta`           — the extractor that the list endpoint and runner
 *                        use; failure means the script is hidden + unrunnable.
 *  2. `typescript`     — syntax errors from the TS parser. Semantic checking
 *                        stays in the editor (Monaco); the service only
 *                        guarantees the file will parse.
 *  3. `runtime-compat` — constructs Node's type-stripping rejects at run
 *                        time (scripts execute via `--experimental-strip-types`,
 *                        see sandbox/runner.ts): enums, namespaces with
 *                        runtime code, constructor parameter properties,
 *                        `import =` / `export =`, a `return` outside a
 *                        function. Monaco's bundled TS doesn't know the
 *                        flag, so the save path is where users find out —
 *                        before the step hook does. The same layer catches
 *                        SDK calls that parse but can never work.
 */
export function computeScriptDiagnostics(
  source: string,
  scriptPath: string,
  name?: string,
): ScriptDiagnostic[] {
  const diagnostics: ScriptDiagnostic[] = [];

  let meta: ReturnType<typeof parseScriptMeta> | null = null;
  try {
    meta = parseScriptMeta(source, scriptPath);
  } catch (err) {
    diagnostics.push({
      severity: 'error',
      source: 'meta',
      message: err instanceof ScriptMetaError ? err.message : String(err),
    });
  }
  if (meta && name && meta.name !== name) {
    diagnostics.push({
      severity: 'warning',
      source: 'meta',
      message: `meta.name is "${meta.name}" but the file is "${name}.ts" — lists and step hooks always use the file name.`,
    });
  }

  const sf = ts.createSourceFile(scriptPath, source, ts.ScriptTarget.ES2022, true);

  const syntax = ts.transpileModule(source, {
    reportDiagnostics: true,
    fileName: scriptPath,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).diagnostics;
  for (const d of syntax ?? []) {
    diagnostics.push({
      severity: d.category === ts.DiagnosticCategory.Warning ? 'warning' : 'error',
      source: 'typescript',
      message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
      ...positionOf(d.file ?? sf, d.start),
    });
  }

  walkErasableSyntax(sf, sf, diagnostics);
  walkTopLevelReturns(sf, diagnostics);
  walkSandboxHostileImports(sf, diagnostics);
  walkGateResultObjectCalls(sf, diagnostics);
  walkMisplacedSdkImports(sf, diagnostics);
  walkMisspelledNames(sf, diagnostics);
  return diagnostics;
}

/**
 * Names a script may use without declaring them. The host's own globals are
 * added at run time; this list covers what a validator in one host (a phone's
 * Worker) lacks of another's (Node).
 */
const KNOWN_GLOBALS = new Set([
  'undefined',
  'NaN',
  'Infinity',
  'arguments',
  'globalThis',
  'console',
  'process',
  'Buffer',
  'require',
  'module',
  'exports',
  '__dirname',
  '__filename',
  'fetch',
  'URL',
  'URLSearchParams',
  'TextEncoder',
  'TextDecoder',
  'structuredClone',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'queueMicrotask',
  'AbortController',
  'AbortSignal',
  'Blob',
  'FormData',
  'Headers',
  'Request',
  'Response',
  'crypto',
  'performance',
  'atob',
  'btoa',
  'Intl',
  'WebAssembly',
]);

/**
 * A name the script never declares, a letter or two from one it does. It
 * parses and saves, then Node throws when the line runs ("ReferenceError:
 * geel is not defined"). A gate ending `geel.output(...)` under an import of
 * `gezel` was saved four times and paused three runs in an hour, its author
 * reading `gezel` in it each time (Muse Glimmer 1.5,
 * craftbook-author-gate-script, 2026-12-18). Only a near miss is reported: a
 * name like no other may be a global this list lacks, and the type checker
 * that would know stays in the editor.
 */
function walkMisspelledNames(sf: ts.SourceFile, out: ScriptDiagnostic[]): void {
  const declared = new Set<string>();
  const references: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      return;
    }
    if (ts.isIdentifier(node)) {
      if (declaresName(node)) declared.add(node.text);
      else if (isValueReference(node)) references.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const globals = new Set([...KNOWN_GLOBALS, ...Object.getOwnPropertyNames(globalThis)]);
  const reported = new Set<string>();
  for (const ref of references) {
    const name = ref.text;
    if (declared.has(name) || globals.has(name) || reported.has(name)) continue;
    const meant = nearestName(name, declared);
    if (!meant) continue;
    reported.add(name);
    out.push({
      severity: 'error',
      source: 'runtime-compat',
      message: `\`${name}\` is never declared in this script, so Node throws when this line runs ("ReferenceError: ${name} is not defined"). Did you mean \`${meant}\`?`,
      ...positionOf(sf, ref.getStart(sf)),
    });
  }
}

function declaresName(node: ts.Identifier): boolean {
  const p = node.parent;
  return (
    (ts.isVariableDeclaration(p) ||
      ts.isParameter(p) ||
      ts.isBindingElement(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isFunctionExpression(p) ||
      ts.isClassDeclaration(p) ||
      ts.isClassExpression(p) ||
      ts.isImportSpecifier(p) ||
      ts.isImportClause(p) ||
      ts.isNamespaceImport(p) ||
      ts.isImportEqualsDeclaration(p) ||
      ts.isEnumDeclaration(p) ||
      ts.isModuleDeclaration(p)) &&
    p.name === node
  );
}

function isValueReference(node: ts.Identifier): boolean {
  const p = node.parent;
  if (ts.isPropertyAccessExpression(p)) return p.expression === node;
  if (ts.isTypeOfExpression(p)) return false;
  if (ts.isShorthandPropertyAssignment(p)) return p.name === node;
  if (ts.isBindingElement(p) || ts.isImportSpecifier(p)) return false;
  if (
    ts.isPropertyAssignment(p) ||
    ts.isMethodDeclaration(p) ||
    ts.isPropertyDeclaration(p) ||
    ts.isGetAccessorDeclaration(p) ||
    ts.isSetAccessorDeclaration(p) ||
    ts.isEnumMember(p) ||
    ts.isPropertySignature(p) ||
    ts.isMethodSignature(p)
  ) {
    return p.name !== node;
  }
  return !(
    ts.isLabeledStatement(p) ||
    ts.isBreakOrContinueStatement(p) ||
    ts.isMetaProperty(p) ||
    ts.isExportSpecifier(p) ||
    ts.isQualifiedName(p)
  );
}

/** The declared name `name` most likely misspells, if one is close enough to be a slip. */
function nearestName(name: string, declared: ReadonlySet<string>): string | undefined {
  if (name.length < 3) return undefined;
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of declared) {
    if (candidate.length < 3) continue;
    const allowed = Math.min(name.length, candidate.length) < 6 ? 1 : 2;
    const d = editDistance(name, candidate, allowed);
    if (d <= allowed && d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return best;
}

/** Optimal string alignment distance (an adjacent swap counts as one edit), cut off past `limit`. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const width = b.length + 1;
  const cells = new Array<number>((a.length + 1) * width).fill(0);
  const at = (i: number, j: number): number => cells[i * width + j] ?? 0;
  for (let i = 0; i <= a.length; i++) cells[i * width] = i;
  for (let j = 0; j <= b.length; j++) cells[j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d = Math.min(d, at(i - 2, j - 2) + 1);
      }
      cells[i * width + j] = d;
    }
  }
  return at(a.length, b.length);
}

const SDK_ENTRY_POINTS = new Set(SDK_SYMBOL_HOMES.map((entry) => entry.from));

/**
 * A value imported from the SDK entry point that does not export it. It parses
 * and saves, then Node refuses the whole module ("does not provide an export
 * named 'defineScript'"), so a gate built on it fails every attempt. A gate
 * importing `{ defineScript, gateResult, gezel }` from `/checks` saved and then
 * could not run (Muse Glimmer 1.5, craftbook-author-gate-script, 2026-12-18).
 * The homes are core's, the same table the gate runner's hint reads.
 */
function walkMisplacedSdkImports(sf: ts.SourceFile, out: ScriptDiagnostic[]): void {
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const from = stmt.moduleSpecifier.text;
    if (!SDK_ENTRY_POINTS.has(from) || stmt.importClause?.isTypeOnly) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      if (el.isTypeOnly) continue;
      const imported = (el.propertyName ?? el.name).text;
      const home = SDK_SYMBOL_HOMES.find((entry) => entry.symbols.includes(imported))?.from;
      if (!home || home === from) continue;
      out.push({
        severity: 'error',
        source: 'runtime-compat',
        message: withSdkImportHint(
          `'${from}' does not export \`${imported}\`, so Node refuses the whole script ("does not provide an export named '${imported}'").`,
        ),
        ...positionOf(sf, el.getStart(sf)),
      });
    }
  }
}

/**
 * The parser accepts a `return` outside any function (the type checker is
 * what reports it, and only the parser runs here). A script is a module,
 * though, and Node refuses the whole file when it loads:
 * `SyntaxError [ERR_INVALID_TYPESCRIPT_SYNTAX]: Return statement is not
 * allowed here`. A gate written that way fails every attempt as an
 * infrastructure error. A class static block allows no `return` either.
 */
function walkTopLevelReturns(sf: ts.SourceFile, out: ScriptDiagnostic[]): void {
  const visit = (node: ts.Node, inFunction: boolean): void => {
    if (ts.isReturnStatement(node) && !inFunction) {
      out.push({
        severity: 'error',
        source: 'runtime-compat',
        message:
          '`return` outside a function is not allowed: a script runs as a module, and Node refuses the whole file ("Return statement is not allowed here"). To stop early, put the rest in an `else` branch, or move the body into an async function and `await` it.',
        ...positionOf(sf, node.getStart(sf)),
      });
    }
    const childInFunction = ts.isFunctionLike(node)
      ? true
      : ts.isClassStaticBlockDeclaration(node)
        ? false
        : inFunction;
    ts.forEachChild(node, (child) => visit(child, childInFunction));
  };
  visit(sf, false);
}

const SDK_MODULE = /^@bendyline\/gezel-sdk(?:\/|$)/;

function hasOkProperty(literal: ts.ObjectLiteralExpression): boolean {
  return literal.properties.some(
    (property) =>
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === 'ok',
  );
}

/**
 * `gateResult(passed, message)` from the SDK, called with an object instead
 * (`gateResult({ pass: false, message })`). It parses, and saving runs no
 * type checker, so it saved; then every run answered "gateResult expects a
 * boolean first argument", which the gate counts as a rejection of the work:
 * each try burns an attempt on a check that cannot pass. An object with an
 * `ok` field is a check result, which `gateResult` takes.
 */
function walkGateResultObjectCalls(sf: ts.SourceFile, out: ScriptDiagnostic[]): void {
  const direct = new Set<string>();
  const namespaces = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    if (!SDK_MODULE.test(stmt.moduleSpecifier.text)) continue;
    const bindings = stmt.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
      continue;
    }
    for (const el of bindings.elements) {
      if ((el.propertyName ?? el.name).text === 'gateResult') direct.add(el.name.text);
    }
  }
  if (direct.size === 0 && namespaces.size === 0) return;
  const callsGateResult = (callee: ts.Expression): boolean =>
    (ts.isIdentifier(callee) && direct.has(callee.text)) ||
    (ts.isPropertyAccessExpression(callee) &&
      callee.name.text === 'gateResult' &&
      ts.isIdentifier(callee.expression) &&
      namespaces.has(callee.expression.text));
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && callsGateResult(node.expression)) {
      const first = node.arguments[0] && unwrapExpression(node.arguments[0]);
      if (first && ts.isObjectLiteralExpression(first) && !hasOkProperty(first)) {
        out.push({
          severity: 'error',
          source: 'runtime-compat',
          message:
            'gateResult takes (passed: boolean, message: string), or check results with a boolean `ok`, not this object: write `gezel.output(gateResult(passed, \'what is missing\'))`. Called with it, it answers "gateResult expects a boolean first argument" and rejects every attempt.',
          ...positionOf(sf, first.getStart(sf)),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

/**
 * Raw-`fs` imports are the "silently wrong" class for gezel scripts:
 * the import itself succeeds (Node builtins can't be permission-blocked),
 * but the script executes in an empty scratch directory — so reads of
 * workspace deliverables ENOENT *always*, and a gate script built on
 * `existsSync`/`readFileSync` rejects forever while the deliverable sits
 * right there in the workspace (wild-caught on the craftbook format A/B:
 * the model's gate imported `fs` and could never see the report it was
 * judging). Erroring at save time with the correct surface named turns
 * an unexplainable infinite gate loop into a one-shot repair.
 * (`path` stays allowed — pure string ops, no I/O.)
 */
const SANDBOX_HOSTILE_IMPORTS = new Set(['fs', 'node:fs', 'fs/promises', 'node:fs/promises']);

function walkSandboxHostileImports(sf: ts.SourceFile, out: ScriptDiagnostic[]): void {
  const visit = (node: ts.Node): void => {
    let specifier: ts.Expression | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      specifier = node.moduleSpecifier;
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      specifier = node.arguments[0];
    }
    if (specifier && ts.isStringLiteralLike(specifier)) {
      if (SANDBOX_HOSTILE_IMPORTS.has(specifier.text)) {
        out.push({
          severity: 'error',
          source: 'runtime-compat',
          message: `import from '${specifier.text}' cannot work here: gezel scripts run in an isolated scratch directory, so raw fs never sees the project workspace (reads ENOENT, writes are denied). Read/write deliverables with the gezel API instead — \`gezel.fs.read(...)\` / \`gezel.fs.write(...)\`, or \`workspaceFromGezel(gezel)\` from '@bendyline/gezel-sdk/checks' for gate checks.`,
          ...positionOf(sf, specifier.getStart(sf)),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

export interface CraftbookScriptValidation {
  name: string;
  diagnostics: ScriptDiagnostic[];
}

/**
 * Save-time validation for a craftbook's inline `scripts` map (name →
 * source). Reuses the exact three-layer pipeline the script editor's save
 * endpoint runs (`computeScriptDiagnostics`), plus one map-specific rule:
 * `meta.name` must EQUAL the map key — the key is the resolution name a
 * step ref uses, so a mismatch means the ref would run a script whose
 * meta says it is something else. That mismatch is an error here (the
 * editor's file-based path keeps it a warning).
 */
export function validateCraftbookScripts(
  scripts: Record<string, string>,
): CraftbookScriptValidation[] {
  const out: CraftbookScriptValidation[] = [];
  for (const [name, source] of Object.entries(scripts)) {
    const file = `${name}.ts`;
    const diagnostics = computeScriptDiagnostics(source, file);
    try {
      const meta = parseScriptMeta(source, file);
      if (meta.name !== name) {
        diagnostics.push({
          severity: 'error',
          source: 'meta',
          message: `meta.name is "${meta.name}" but the scripts map key is "${name}" — they must match (step refs resolve by the map key)`,
        });
      }
    } catch {
      /* already surfaced as a meta diagnostic by computeScriptDiagnostics */
    }
    out.push({ name, diagnostics });
  }
  return out;
}

const QUOTED_LINE_MAX_CHARS = 160;

/**
 * The error-severity subset of {@link validateCraftbookScripts}, formatted for a 4xx payload.
 * A positioned error quotes the line it points at: given only "line 44:1: Unexpected keyword
 * or identifier", a model that had typed `ge zel.output(` rewrote the whole craftbook four
 * times with the same typo, because nothing showed it which text was wrong.
 */
export function craftbookScriptErrors(scripts: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const v of validateCraftbookScripts(scripts)) {
    const lines = (scripts[v.name] ?? '').split(/\r?\n/);
    for (const d of v.diagnostics) {
      if (d.severity !== 'error') continue;
      const at =
        d.line !== undefined
          ? ` (line ${d.line}${d.column !== undefined ? `:${d.column}` : ''})`
          : '';
      problems.push(`script "${v.name}"${at}: ${d.message}${quotedLine(lines, d.line)}`);
    }
  }
  return problems;
}

function quotedLine(lines: readonly string[], line: number | undefined): string {
  if (line === undefined) return '';
  const text = lines[line - 1]?.trim();
  if (!text) return '';
  const shown =
    text.length > QUOTED_LINE_MAX_CHARS ? `${text.slice(0, QUOTED_LINE_MAX_CHARS)}…` : text;
  return ` Line ${line} reads: ${shown}`;
}

/** The expression under any parentheses, `as`, `satisfies`, `!` or `<T>` wrapping. */
function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function positionOf(
  sf: ts.SourceFile,
  start: number | undefined,
): { line?: number; column?: number } {
  if (start === undefined) return {};
  const pos = sf.getLineAndCharacterOfPosition(start);
  return { line: pos.line + 1, column: pos.character + 1 };
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return !!(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === kind));
}

/** Mirrors TS 5.8's `erasableSyntaxOnly` / Node strip-types rejections. */
function walkErasableSyntax(node: ts.Node, sf: ts.SourceFile, out: ScriptDiagnostic[]): void {
  if (ts.isEnumDeclaration(node) && !hasModifier(node, ts.SyntaxKind.DeclareKeyword)) {
    out.push(
      compatError(
        sf,
        node,
        'enums are not supported — use a union of string literals or a plain object instead',
      ),
    );
  } else if (
    ts.isModuleDeclaration(node) &&
    !hasModifier(node, ts.SyntaxKind.DeclareKeyword) &&
    ts.isIdentifier(node.name) &&
    namespaceHasRuntimeCode(node)
  ) {
    out.push(
      compatError(
        sf,
        node,
        'namespaces with runtime code are not supported — use plain top-level declarations',
      ),
    );
  } else if (ts.isImportEqualsDeclaration(node)) {
    out.push(
      compatError(
        sf,
        node,
        '`import x = require(...)` is not supported — use a standard `import` statement',
      ),
    );
  } else if (ts.isExportAssignment(node) && node.isExportEquals) {
    out.push(compatError(sf, node, '`export =` is not supported — use named or default exports'));
  } else if (ts.isConstructorDeclaration(node)) {
    for (const param of node.parameters) {
      if (
        ts
          .getModifiers(param)
          ?.some(
            (m) =>
              m.kind === ts.SyntaxKind.PublicKeyword ||
              m.kind === ts.SyntaxKind.PrivateKeyword ||
              m.kind === ts.SyntaxKind.ProtectedKeyword ||
              m.kind === ts.SyntaxKind.ReadonlyKeyword,
          )
      ) {
        out.push(
          compatError(
            sf,
            param,
            'constructor parameter properties are not supported — declare the field and assign it in the constructor body',
          ),
        );
      }
    }
  }
  ts.forEachChild(node, (child) => walkErasableSyntax(child, sf, out));
}

function namespaceHasRuntimeCode(node: ts.ModuleDeclaration): boolean {
  const body = node.body;
  if (!body || !ts.isModuleBlock(body)) return false;
  return body.statements.some((stmt) => {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) return false;
    if (ts.isModuleDeclaration(stmt)) return namespaceHasRuntimeCode(stmt);
    return true;
  });
}

function compatError(sf: ts.SourceFile, node: ts.Node, message: string): ScriptDiagnostic {
  return {
    severity: 'error',
    source: 'runtime-compat',
    message: `${message} (scripts run with Node type-stripping, which only erases types)`,
    ...positionOf(sf, node.getStart(sf)),
  };
}

/* ─────────────────────────────── Scaffolds ──────────────────────────────── */

/** Escape a value for interpolation inside a single-quoted TS string. */
function q(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, ' ');
}

/**
 * Starter sources for the New-script dialog. Each is a complete,
 * runnable script whose comments teach the SDK — these are most users'
 * first contact with `gezel.*`, so the comments explain the why, not
 * just the call.
 */
export function scaffoldScript(
  name: string,
  description: string | undefined,
  template: ScriptTemplateId = 'blank',
): string {
  const desc = q(
    description && description.trim().length >= 10
      ? description.trim()
      : `Describe what ${name} does for teammates browsing the script list.`,
  );
  switch (template) {
    case 'post-message':
      return `import { defineScript, gezel, type InferredInput } from '@bendyline/gezel-sdk';

export const meta = defineScript({
  name: '${q(name)}',
  description: '${desc}',
  inputs: {
    taskRef: { type: 'string', description: 'Task to post to, as "projectId/num".', required: true },
    message: { type: 'string', description: 'The note to post.', required: true, multiline: true },
  },
  outputs: {
    posted: { type: 'boolean', description: 'Whether the note was written.' },
  },
  // Scripts can only touch what they declare here. This one writes task
  // notes, so it needs the tasks.write capability.
  requires: ['tasks.write'],
});

const input = gezel.input as InferredInput<typeof meta>;

// Notes land on the task's active phase and show up in the task view.
await gezel.task.writeNotes(input.taskRef, input.message);
gezel.log('posted note to', input.taskRef);

// Every script stamps exactly one output. Step hooks can branch on it.
gezel.output({ posted: true });
`;
    case 'fetch-and-summarize':
      return `import { defineScript, gezel, type InferredInput } from '@bendyline/gezel-sdk';

export const meta = defineScript({
  name: '${q(name)}',
  description: '${desc}',
  inputs: {
    url: { type: 'string', description: 'Page to fetch and summarize.', required: true },
  },
  outputs: {
    summary: { type: 'string', description: 'One-paragraph summary of the page.' },
    chars: { type: 'number', description: 'Length of the fetched page in characters.' },
  },
  // fetch_url needs the network; oneShot needs the llm capability.
  requires: ['network', 'llm'],
});

const input = gezel.input as InferredInput<typeof meta>;

// gezel.mcp.call reaches any registered tool — fetch_url returns the
// page as readable text.
const page = await gezel.mcp.call('fetch_url', { url: input.url });
const text = typeof page === 'string' ? page : JSON.stringify(page);

const summary = await gezel.llm.oneShot(
  \`Summarize the following page in one tight paragraph:\\n\\n\${text.slice(0, 12_000)}\`,
);

gezel.output({ summary, chars: text.length });
`;
    case 'check-files':
      return `import { defineScript, gezel, type InferredInput } from '@bendyline/gezel-sdk';

export const meta = defineScript({
  name: '${q(name)}',
  description: '${desc}',
  inputs: {
    path: { type: 'string', description: 'Workspace folder to inspect.', default: '.' },
  },
  outputs: {
    count: { type: 'number', description: 'Number of entries in the folder.' },
    hasReadme: { type: 'boolean', description: 'Whether a README exists.' },
  },
  requires: ['workspace.read'],
});

const input = gezel.input as InferredInput<typeof meta>;

// Paths are relative to the project workspace; reads outside it are
// blocked by the sandbox.
const entries = await gezel.fs.list(input.path ?? '.');
const hasReadme = entries.some((e) => /^readme(\\.|$)/i.test(e.name));
gezel.log(\`\${entries.length} entries, README: \${hasReadme}\`);

// A step hook can auto-advance on this output — e.g. "move on when
// hasReadme is true" — so checks like this can gate a phase.
gezel.output({ count: entries.length, hasReadme });
`;
    case 'call-tool':
      return `import { defineScript, gezel, type InferredInput } from '@bendyline/gezel-sdk';

export const meta = defineScript({
  name: '${q(name)}',
  description: '${desc}',
  inputs: {
    query: { type: 'string', description: 'What to search for.', required: true },
  },
  outputs: {
    found: { type: 'boolean', description: 'Whether the search returned anything.' },
    top: { type: 'string', description: 'First result, as text.', nullable: true },
  },
  requires: ['network'],
});

const input = gezel.input as InferredInput<typeof meta>;

// Any tool a gezel can use, a script can call — web_search, run_git,
// github_pr_view, run_playwright_script, … (see the tool inventory).
const result = await gezel.mcp.call('web_search', { query: input.query });
const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
gezel.log('search returned', text.length, 'chars');

const top = text.split('\\n').find((line) => line.trim().length > 0) ?? null;
gezel.output({ found: top !== null, top });
`;
    case 'ask-ai':
      return `import { defineScript, gezel, type InferredInput } from '@bendyline/gezel-sdk';

export const meta = defineScript({
  name: '${q(name)}',
  description: '${desc}',
  inputs: {
    taskRef: { type: 'string', description: 'Task to look at, as "projectId/num".', required: true },
    question: { type: 'string', description: 'What to ask about the task.', required: true },
  },
  outputs: {
    answer: { type: 'string', description: 'The model\\'s answer.' },
  },
  requires: ['llm', 'tasks.read'],
});

const input = gezel.input as InferredInput<typeof meta>;

const task = await gezel.task.get(input.taskRef);

const answer = await gezel.llm.oneShot(
  \`You are looking at this task:\\n\${JSON.stringify(task, null, 2)}\\n\\nQuestion: \${input.question}\\nAnswer concisely.\`,
);

gezel.output({ answer });
`;
    default:
      return `import { defineScript, gezel, type InferredInput } from '@bendyline/gezel-sdk';

// Every script exports a meta block: it names the script, declares what
// it takes and produces, and lists the capabilities it may use. The
// service enforces the capability list at call time.
export const meta = defineScript({
  name: '${q(name)}',
  description: '${desc}',
  inputs: {
    example: { type: 'string', description: 'Example input — replace or remove.', default: 'hello' },
  },
  outputs: {
    ok: { type: 'boolean', description: 'Whether the script succeeded.' },
  },
  requires: [],
});

// gezel.input is the validated input; this cast gives it the exact type
// inferred from the meta block above.
const input = gezel.input as InferredInput<typeof meta>;

gezel.log('running with', input.example);

// Every script stamps exactly one output before it finishes.
gezel.output({ ok: true });
`;
  }
}
