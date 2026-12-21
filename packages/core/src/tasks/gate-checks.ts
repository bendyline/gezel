/**
 * The declarative gate checks both hosts evaluate the same way.
 *
 * Every check calls the shared predicates in `checks/`; what was duplicated
 * was the dispatch around them, the artifact-drawer swap, and the prose a
 * failing check shows. The desktop keeps the kinds only it can run (regex,
 * executable syntax, sandboxed execution, judged evidence); a host that
 * cannot run one fails it closed rather than passing a deliverable it
 * could not examine.
 */
import {
  checkFigures,
  cssMinBytes,
  csvShape,
  explainSniff,
  fileCountByExt,
  fileMinBytes,
  jsonPathEquals,
  listedFiles,
  recordSchema,
  runSniff,
  tableShape,
  totalMinBytes,
} from '../checks/index.js';
import type { WorkspaceLike } from '../checks/types.js';
import { type JsonSchemaViolation, validateJsonSchema } from '../json-schema/validate.js';
import { todayIso } from '../prompt-clock.js';
import type { GateCheck } from '../schemas/gate.js';
import { normalizeFolder } from '../task-owned-paths.js';

/**
 * A workspace view plus, optionally, the project's artifacts drawer. A check
 * flagged `artifact: true` reads the drawer; a reader without the drawer
 * accessors fails such a check as "not found", never reading the wrong tree.
 */
export type GateWorkspaceReader = WorkspaceLike & {
  readArtifact?: (file: string) => Promise<string | null>;
  listArtifacts?: () => Promise<string[]>;
  /** Artifact-tree sibling of `WorkspaceLike.readBytes` (image-signature checks). */
  readArtifactBytes?: (file: string) => Promise<Uint8Array | null>;
};

export const SHARED_GATE_CHECK_KINDS = [
  'minBytes',
  'totalMinBytes',
  'fileCount',
  'listedFiles',
  'figures',
  'cssMinBytes',
  'sniff',
  'jsonPathEquals',
  'csvShape',
  'tableShape',
  'recordSchema',
  'jsonSchema',
] as const;

export type SharedGateCheck = Extract<
  GateCheck,
  { kind: (typeof SHARED_GATE_CHECK_KINDS)[number] }
>;

export function isSharedGateCheck(check: GateCheck): check is SharedGateCheck {
  return (SHARED_GATE_CHECK_KINDS as readonly string[]).includes(check.kind);
}

/** The tree a check reads: the artifacts drawer when flagged, else the workspace. */
export function readerForCheck(
  ws: GateWorkspaceReader,
  check: { artifact?: boolean },
): WorkspaceLike {
  if (check.artifact !== true) return ws;
  return {
    read: ws.readArtifact ?? (async () => null),
    list: ws.listArtifacts ?? (async () => []),
    ...(ws.readArtifactBytes ? { readBytes: ws.readArtifactBytes.bind(ws) } : {}),
  };
}

export interface DeclarativeCheckOutcome {
  ok: boolean;
  /** One line: the concrete gap on failure, a brief diagnostic on success. */
  detail: string;
  evidence?: Record<string, unknown>;
}

/** Cap for evidence arrays carried on an outcome. */
const EVIDENCE_LIST_CAP = 10;
const capList = (values: readonly string[]): string[] => values.slice(0, EVIDENCE_LIST_CAP);
function shapeEvidence(r: {
  ok: boolean;
  headers?: string[];
  rowCount?: number;
}): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (r.headers) out.headers = capList(r.headers);
  if (r.rowCount !== undefined) out.rowCount = r.rowCount;
  return Object.keys(out).length > 0 ? out : undefined;
}

export async function evaluateDeclarativeCheck(
  c: SharedGateCheck,
  ws: GateWorkspaceReader,
): Promise<DeclarativeCheckOutcome> {
  const reader = readerForCheck(ws, c as { artifact?: boolean });
  switch (c.kind) {
    case 'minBytes': {
      const r = await fileMinBytes(reader, c.file, c.bytes);
      return { ok: r.ok, detail: r.detail };
    }
    case 'totalMinBytes': {
      const r = await totalMinBytes(reader, c.files, c.bytes);
      return { ok: r.ok, detail: r.detail };
    }
    case 'fileCount': {
      const r = await fileCountByExt(reader, c.ext, c.min, c.dir, {
        ...(c.verifyImageBytes ? { verifyImageBytes: true } : {}),
      });
      const matched = (r as { matched?: string[] }).matched;
      return {
        ok: r.ok,
        detail: r.detail,
        ...(matched ? { evidence: { matched: capList(matched) } } : {}),
      };
    }
    case 'listedFiles': {
      const r = await listedFiles(reader, c.file, c.key, c.pathTemplate, c.minBytes);
      return {
        ok: r.ok,
        detail: r.detail,
        ...(r.missing.length > 0 ? { evidence: { missing: capList(r.missing) } } : {}),
      };
    }
    case 'figures': {
      const content = await reader.read(c.file);
      if (content === null) {
        return { ok: false, detail: `${c.file} not found (needed for the figures check)` };
      }
      // Prices need the owner's own numbers, which a gate does not have.
      const findings = checkFigures(content, { today: todayIso() }).findings;
      if (findings.length === 0) {
        return { ok: true, detail: `${c.file}: sums, line totals and dates check out` };
      }
      return {
        ok: false,
        detail: `${c.file} has figures that don't hold up — fix them before advancing: ${findings
          .map((f) => `line ${f.line}: ${f.message}`)
          .join(' ')}`,
        evidence: { findings: capList(findings.map((f) => `line ${f.line}: ${f.message}`)) },
      };
    }
    case 'cssMinBytes': {
      const r = await cssMinBytes(reader, c.bytes, c.file);
      return { ok: r.ok, detail: r.detail };
    }
    case 'sniff': {
      const content = await reader.read(c.file);
      if (content === null)
        return {
          ok: false,
          detail: `${c.file} not found (needed for the ${c.sniff} check)`,
          evidence: { sniff: c.sniff },
        };
      if (runSniff(c.sniff, content))
        return {
          ok: true,
          detail: `${c.file} passes the ${c.sniff} check`,
          evidence: { sniff: c.sniff },
        };
      // Name the actual gap, not the rule.
      return {
        ok: false,
        detail: `${c.file} failed the ${c.sniff} check: ${explainSniff(c.sniff, content)}`,
        evidence: { sniff: c.sniff },
      };
    }
    case 'jsonPathEquals': {
      const r = await jsonPathEquals(reader, c.file, c.path, c.value, c.label);
      const actual = (r as { actual?: unknown }).actual;
      return {
        ok: r.ok,
        detail: r.detail,
        ...(actual !== undefined ? { evidence: { actual } } : {}),
      };
    }
    case 'csvShape': {
      const content = await reader.read(c.file);
      const r = csvShape(content, {
        ...(c.requiredColumns ? { requiredColumns: c.requiredColumns } : {}),
        ...(c.exactColumns ? { exactColumns: c.exactColumns } : {}),
        ...(c.minRows !== undefined ? { minRows: c.minRows } : {}),
        ...(c.consistentColumns !== undefined ? { consistentColumns: c.consistentColumns } : {}),
        ...(c.allowedValues ? { allowedValues: c.allowedValues } : {}),
      });
      return {
        ok: r.ok,
        detail: r.ok ? r.detail : `${c.file}: ${r.detail}`,
        evidence: shapeEvidence(r),
      };
    }
    case 'tableShape': {
      const content = await reader.read(c.file);
      if (content === null)
        return { ok: false, detail: `${c.file} not found (needed for the table-shape check)` };
      const r = tableShape(content, {
        ...(c.requiredColumns ? { requiredColumns: c.requiredColumns } : {}),
        ...(c.minRows !== undefined ? { minRows: c.minRows } : {}),
      });
      return {
        ok: r.ok,
        detail: r.ok ? r.detail : `${c.file}: ${r.detail}`,
        evidence: shapeEvidence(r),
      };
    }
    case 'recordSchema': {
      const content = await reader.read(c.file);
      const r = recordSchema(content, {
        fields: c.fields,
        ...(c.minRows !== undefined ? { minRows: c.minRows } : {}),
        ...(c.uniqueBy ? { uniqueBy: c.uniqueBy } : {}),
        ...(c.format ? { format: c.format } : {}),
        ...(c.allowExtraFields !== undefined ? { allowExtraFields: c.allowExtraFields } : {}),
      });
      const rowCount = (r as { rowCount?: number }).rowCount;
      return {
        ok: r.ok,
        detail: r.ok ? r.detail : `${c.file}: ${r.detail}`,
        ...(rowCount !== undefined ? { evidence: { rowCount } } : {}),
      };
    }
    case 'jsonSchema': {
      const content = await reader.read(c.file);
      if (content === null)
        return { ok: false, detail: `${c.file} not found (needed for the JSON schema check)` };
      let value: unknown;
      try {
        value = JSON.parse(content);
      } catch (error) {
        return {
          ok: false,
          detail: `${c.file} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      const violations = validateJsonSchema(value, c.schema);
      if (violations.length === 0) return { ok: true, detail: `${c.file} matches its JSON schema` };
      return {
        ok: false,
        detail: `${c.file} does not match its JSON schema: ${describeSchemaViolations(violations)}`,
        evidence: { violations: violations.length },
      };
    }
  }
}

/** How many schema violations a failing check names before summarizing. */
export const SCHEMA_VIOLATIONS_SHOWN = 8;

/**
 * Each offending path with what it expected, so a repair can fix them all
 * at once: "/units/0/people/evidence: expected string, got array".
 */
export function describeSchemaViolations(violations: readonly JsonSchemaViolation[]): string {
  const shown = violations
    .slice(0, SCHEMA_VIOLATIONS_SHOWN)
    .map((v) => `${v.path || '/'}: ${v.message}`)
    .join('; ');
  const more = violations.length - SCHEMA_VIOLATIONS_SHOWN;
  return more > 0 ? `${shown}; and ${more} more` : shown;
}

/**
 * Stable identity of a configured check: kind + file + the configuration
 * discriminator, never an observed value, so it hashes the same across
 * attempts. Covers every kind, including the desktop-only ones.
 */
export function gateCheckLabel(c: GateCheck): string {
  switch (c.kind) {
    case 'minBytes':
      return `minBytes ${c.file}`;
    case 'totalMinBytes':
      return `totalMinBytes ${c.files.join('+')}`;
    case 'fileCount':
      return `fileCount ${c.ext.join(',')}${c.dir ? ` ${c.dir}` : ''}`;
    case 'listedFiles':
      return `listedFiles ${c.file} ${c.key}`;
    case 'figures':
      return `figures ${c.file}`;
    case 'cssMinBytes':
      return `cssMinBytes ${c.file ?? 'index.html'}`;
    case 'sniff':
      return `sniff ${c.file} ${c.sniff}`;
    case 'jsonPathEquals':
      return `jsonPathEquals ${c.file} ${c.path}`;
    case 'csvShape':
      return `csvShape ${c.file}`;
    case 'contains':
      return `contains ${c.file} /${c.pattern}/`;
    case 'notContains':
      return `notContains ${c.file} /${c.pattern}/`;
    case 'unsupportedClaims':
      return `unsupportedClaims ${c.file}`;
    case 'jsParses':
      return `jsParses ${c.file ?? 'index.html'}`;
    case 'htmlLint':
      return `htmlLint ${c.file}`;
    case 'esmImports':
      return `esmImports ${c.file}`;
    case 'sourceParses':
      return `sourceParses ${c.file}`;
    case 'molenDocument':
      return `molenDocument ${c.file}${c.as ? ` as=${c.as}` : ''}`;
    case 'tableShape':
      return `tableShape ${c.file}`;
    case 'recordSchema':
      return `recordSchema ${c.file}`;
    case 'jsonSchema':
      return `jsonSchema ${c.file}`;
    case 'nodeRuns':
      return `nodeRuns ${c.file}`;
    case 'citationsResolve':
      return `citationsResolve ${c.file}`;
    case 'claimsGrounded':
      return `claimsGrounded ${c.file}`;
    case 'researchEvidence':
      return `researchEvidence ${c.sourcePath?.trim() || c.tools.join(',')}`;
    case 'imageEvidence':
      return `imageEvidence ${c.file} ${c.imagesKey}`;
    case 'commandEvidence':
      return `commandEvidence ${c.script?.trim() || c.bin?.trim() || '?'} expect=${c.expect}${c.label ? ` ${c.label}` : ''}`;
    case 'corpusCoverage':
      return `corpusCoverage ${c.file} ${c.corpusDir}`;
    case 'artifactReadEvidence':
      return `artifactReadEvidence ${c.paths}`;
    case 'corpusReadEvidence':
      return `corpusReadEvidence ${c.batchesFile} batch=${c.batchNumber}`;
    case 'corpusBatchObservations':
      return `corpusBatchObservations ${c.file} batch=${c.batchNumber}`;
    case 'corpusBatches':
      return `corpusBatches ${c.file} ${c.corpusDir}`;
    case 'markdownHeadingsMatch':
      return `markdownHeadingsMatch ${c.file} ${c.outlineFile}`;
    case 'valueGrounding':
      return `valueGrounding ${c.file}`;
    case 'valuesSubsetOf':
      return `valuesSubsetOf ${c.file}`;
    case 'judge':
      return `judge ${c.file}${c.label ? ` ${c.label}` : ''}`;
    case 'planStructure':
      return `planStructure ${c.file}`;
  }
}

/** Failing checks shown in a gate verdict before the rest are summarized. */
export const MAX_GATE_VERDICT_BULLETS = 6;

/**
 * A rejected gate's message: each failing check as a bullet, capped so a
 * small local model reading it verbatim is not buried under a wall of them.
 */
/** `tasks/<num>`, the folder each task gets in the artifacts drawer by default (ADR 0008). */
const TASK_ARTIFACT_FOLDER = /^tasks\/\d+(?=\/)/;

/**
 * Whether a same-named file can be a misplaced copy of `file`: inside its
 * folder, in a folder above it, or at its path with leading folders added or
 * dropped. A file in a sibling folder is another item's work. The Qualla media
 * review gives every photo its own `<run>/item-N/assess/output.json`, and a
 * step that had saved nothing was told its file "was saved as" three outputs
 * of a different run (2026-12-19).
 */
function isMisplacedCopy(file: string, path: string): boolean {
  const folder = file.slice(0, file.lastIndexOf('/') + 1);
  const pathFolder = path.slice(0, path.lastIndexOf('/') + 1);
  return (
    pathFolder.startsWith(folder) ||
    folder.startsWith(pathFolder) ||
    path.endsWith(`/${file}`) ||
    file.endsWith(`/${path}`)
  );
}

/**
 * Where a rejected gate looked for each file it could not find, and any file
 * of the same name saved somewhere else. "handover.md not found" alone sent a
 * 2B model on the iPhone back to `artifacts/1/handover.md` until its loop
 * guard fired: nothing told it the check reads `handover.md` at the root of
 * the artifacts drawer. Call only for a gate that already failed; it lists
 * the tree it searches.
 *
 * `taskDir` is the artifacts folder of the task being judged. A same-named
 * file in another task's folder is that task's work, never this one's
 * misplaced copy: a nightly Test Coverage Review whose `write_artifact` of
 * `tasks/38/audit.md` the factual-writing check had refused was told it
 * "was saved as `tasks/34/audit.md` instead", naming the previous night's
 * run (squisq/38, 2026-11-09). Without `taskDir` the folder is read from the
 * checked path, and with neither every task folder is someone else's.
 */
export async function locateMissingGateFiles(
  checks: readonly GateCheck[],
  ws: GateWorkspaceReader,
  opts: { taskDir?: string | undefined } = {},
): Promise<string[]> {
  const lines: string[] = [];
  const seen = new Set<string>();
  const listings = new Map<boolean, Promise<string[]>>();
  for (const check of checks) {
    const file = (check as { file?: unknown }).file;
    if (typeof file !== 'string' || !file || file.includes('*')) continue;
    const artifact = (check as { artifact?: boolean }).artifact === true;
    const key = `${artifact}:${file}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const reader = readerForCheck(ws, { artifact });
    if ((await reader.read(file).catch(() => null)) !== null) continue;
    if (!listings.has(artifact))
      listings.set(
        artifact,
        reader.list().catch(() => []),
      );
    const base = file.slice(file.lastIndexOf('/') + 1).toLowerCase();
    const ownTaskFolder = normalizeFolder(opts.taskDir) || TASK_ARTIFACT_FOLDER.exec(file)?.[0];
    const anotherTasks = (path: string) => {
      const folder = TASK_ARTIFACT_FOLDER.exec(path)?.[0];
      return artifact && folder !== undefined && folder !== ownTaskFolder;
    };
    const inOwnTaskFolder = (path: string) =>
      artifact && ownTaskFolder !== undefined && path.startsWith(`${ownTaskFolder}/`);
    const elsewhere = (await listings.get(artifact)!)
      .filter(
        (path) =>
          path !== file &&
          path.slice(path.lastIndexOf('/') + 1).toLowerCase() === base &&
          !anotherTasks(path) &&
          (inOwnTaskFolder(path) || isMisplacedCopy(file, path)),
      )
      .slice(0, 3);
    const where = artifact ? 'the artifacts drawer' : 'the project workspace';
    // The other drawer too: a 2B model on the Galaxy S26 rewrote `handover.md`
    // with write_file into the workspace four times, hearing only that the
    // artifact was misplaced one folder down.
    const otherDrawer = artifact ? 'the project workspace' : 'the artifacts drawer';
    const inOtherDrawer =
      (await readerForCheck(ws, { artifact: !artifact })
        .read(file)
        .catch(() => null)) !== null;
    const misplaced = [
      ...elsewhere.map((path) => `\`${path}\``),
      ...(inOtherDrawer ? [`\`${file}\` in ${otherDrawer}`] : []),
    ];
    lines.push(
      misplaced.length
        ? `The checks read \`${file}\` at exactly that path in ${where}; it was saved as ${misplaced.join(' and ')} instead. Save it at \`${file}\` in ${where}.`
        : `The checks read \`${file}\` at exactly that path in ${where}, and nothing is saved there yet.`,
    );
  }
  return lines;
}

export function formatGateVerdict(failures: readonly string[]): string {
  const bullets = failures
    .slice(0, MAX_GATE_VERDICT_BULLETS)
    .map((f) => `- ${f}`)
    .join('\n');
  const overflow = failures.length - MAX_GATE_VERDICT_BULLETS;
  return overflow > 0 ? `${bullets}\n- … and ${overflow} more failing checks` : bullets;
}
