import { basename } from 'node:path';
import { contractDeclaresPath } from './scenario.ts';
import type { CraftbookEvalSpec, CraftbookTemplateSummary } from './types.ts';

/**
 * Can the craftbook under test actually produce what its eval grades?
 *
 * A `craftbook-<id>` scenario declares `success.deliverables[].path` and fails
 * the trial when that file is missing. Nothing checks that the BOOK ever writes
 * that path — and for a large slice of the bundled library it does not:
 *
 *   - `db-index-tuning` writes `migrations/add_indexes.sql` and
 *     `<workPath>/analyze.md`; its eval grades `analysis.md`.
 *   - `dockerize-app` writes `Dockerfile`; its eval grades `src/solution.mjs`.
 *   - `email-template` writes `email.html`; its eval grades `index.html`.
 *
 * The consequence is not a missing test, it is an INVERTED one: a model that
 * follows the craftbook faithfully produces the book's real deliverables and
 * FAILS, while a model that ignores the book and writes the placeholder file
 * PASSES. That is why so many craftbook trials pass without ever creating a
 * craftbook task (see `craftbook-drove.ts`) — the eval rewards not using the
 * recipe.
 *
 * Three verdicts, because the repairs differ:
 *
 *   `reachable` — the book names the path. Nothing to do.
 *   `folder-drift` — the book writes that FILENAME into a different folder,
 *     almost always because the eval grades `<somewhere>/report.md` while the
 *     book writes `{{workPath}}/report.md` and the spec pins no `workPath`.
 *     Repair is one `setup.craftbookParams.workPath` line.
 *   `unreachable` — the book never names the file at all. Repair is a real
 *     eval rewrite: grade what the recipe produces.
 *
 * Deliberately textual: it asks whether the book's own document mentions the
 * path, not whether some runtime would produce it. A path a book never writes
 * down cannot be the path it writes to, and a stricter model of "what this
 * recipe emits" would need to interpret every step prompt.
 */
export type DeliverableReachability = 'reachable' | 'folder-drift' | 'unreachable';

export interface DeliverableReachabilityFinding {
  craftbookId: string;
  scenarioId: string;
  verdict: Exclude<DeliverableReachability, 'reachable'>;
  /** The graded paths the book does not write. */
  paths: string[];
  /** Output paths the book DOES gate on, as the repair's starting point. */
  bookGatedPaths: string[];
}

interface StepLike {
  id?: string;
  advanceWhen?: unknown;
  gate?: unknown;
}

function fileFieldsOf(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) fileFieldsOf(item, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'file' && typeof value === 'string') out.add(value);
    else fileFieldsOf(value, out);
  }
}

/** Paths the book itself gates on — its declared outputs, not prose mentions. */
export function craftbookGatedPaths(template: CraftbookTemplateSummary): string[] {
  const out = new Set<string>();
  for (const step of (template.steps ?? []) as StepLike[]) {
    const advance = step.advanceWhen as { file?: string } | undefined;
    if (typeof advance?.file === 'string') out.add(advance.file);
    fileFieldsOf(step.gate, out);
  }
  return [...out].sort();
}

/**
 * Paths a review step gates on. Its rejections send the task to another step,
 * so the file is the reviewer's verdict about the work, never the work itself.
 */
function reviewVerdictPaths(template: CraftbookTemplateSummary): Set<string> {
  const out = new Set<string>();
  for (const step of (template.steps ?? []) as StepLike[]) {
    const onReject = (step.gate as { onReject?: unknown } | undefined)?.onReject;
    if (typeof onReject !== 'string' || onReject === step.id) continue;
    const advance = step.advanceWhen as { file?: string } | undefined;
    if (typeof advance?.file === 'string') out.add(advance.file);
    fileFieldsOf(step.gate, out);
  }
  return out;
}

/**
 * Resolve the craftbook's own parameter tokens the way the run will.
 *
 * Books address their outputs as `{{workPath}}/report.md`, and a spec pins
 * `workPath` in `setup.craftbookParams`. Comparing the eval's literal
 * `tasks/eval/report.md` against the raw document would report drift that the
 * run does not have, so substitute first — repeatedly, because `workPath`
 * itself defaults to another token (`{{task.dir}}`).
 */
function resolveBookDocument(spec: CraftbookEvalSpec, template: CraftbookTemplateSummary): string {
  const schema = (
    template as { paramSchema?: { properties?: Record<string, { default?: unknown }> } }
  ).paramSchema;
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(schema?.properties ?? {})) {
    if (typeof value?.default === 'string') params[key] = value.default;
  }
  for (const [key, value] of Object.entries(spec.setup?.craftbookParams ?? {})) {
    if (typeof value === 'string') params[key] = value;
  }
  let text = JSON.stringify(template);
  for (let pass = 0; pass < 4; pass++) {
    const next = text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (whole, key: string) =>
      params[key] !== undefined ? params[key] : whole,
    );
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * Graded deliverables the eval seeds itself. A fixture the book must leave
 * ALONE (`careful-mode`'s protected file, `freeze-scope`'s sentinel) is not
 * something the book should write, so it is not a reachability defect.
 */
function seededFixturePaths(spec: CraftbookEvalSpec): Set<string> {
  return new Set((spec.setup?.files ?? []).map((file) => file.path));
}

/** A new Markdown file needs a writer even when its path comes from the kickoff. */
export function blockedWorkspaceDeliverables(
  spec: CraftbookEvalSpec,
  book: CraftbookTemplateSummary & {
    commands?: unknown[];
    toolsets?: Array<{ toolsetId: string }>;
    cliWorkflow?: unknown;
  },
): string[] {
  if (
    spec.mode !== 'workflow' ||
    spec.mocks?.length ||
    spec.setup?.simulators?.length ||
    book.spawn ||
    book.hooks?.length ||
    book.connectors?.length ||
    book.commands?.length ||
    book.cliWorkflow ||
    book.toolsets?.some((t) => !t.toolsetId.startsWith('builtin.')) ||
    !book.steps.length ||
    !book.steps.every((step) => {
      const denied = step.toolPolicy?.disallowBuiltinToolsets;
      return (
        step.suggestedRole !== 'user' &&
        !step.onEnter &&
        !step.onExit &&
        denied?.includes('workspace-fs-write') &&
        denied.includes('code-execution')
      );
    })
  )
    return [];
  const existing = new Set(
    (spec.setup?.files ?? [])
      .filter((f) => !f.surface || f.surface === 'workspace')
      .map((f) => f.path),
  );
  return (spec.success.deliverables ?? [])
    .filter((d) => !d.artifact && /\.md$/i.test(d.path) && !existing.has(d.path))
    .map((d) => d.path);
}

export function auditWorkspaceWritePolicies(
  specs: CraftbookEvalSpec[],
  templates: CraftbookTemplateSummary[],
) {
  const byId = new Map(templates.map((template) => [template.id, template]));
  return specs.flatMap((spec) => {
    const book = byId.get(spec.craftbookId);
    if (!book) return [];
    const paths = blockedWorkspaceDeliverables(spec, book);
    return paths.length ? [{ craftbookId: book.id, version: book.version, paths }] : [];
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Treat authored path variables such as `characters/<name>/sheet.json` and
 * `posts/<created>-<slug>/post.md` as declarations of their concrete eval
 * paths. These are not folder drift: the kickoff prompt supplies the name,
 * page number, date, or slug that the procedure deliberately resolves.
 */
function documentNamesPathTemplate(document: string, path: string): boolean {
  const filename = basename(path);
  // The variable can name the file itself, as in chapters/<slug>.md.
  const candidatePattern = /(?:[A-Za-z0-9_.{}<>-]+\/)+[A-Za-z0-9_.{}<>-]+/g;
  for (const match of document.matchAll(candidatePattern)) {
    const candidate = match[0].replace(/\.+$/, '');
    if (!candidate.includes('<')) continue;
    const expression = candidate
      .split(/(<[^>]+>)/g)
      .map((part) => (/^<[^>]+>$/.test(part) ? '[^/]+' : escapeRegExp(part)))
      .join('');
    if (new RegExp(`^${expression}$`).test(path)) return true;
  }

  // Some procedures declare the destination folder once, then enumerate
  // children separately (for example "posts/<created>-<slug>/" followed by
  // "post.md at the root" and "variants/ files"). A concrete child remains
  // reachable when that symbolic folder is a prefix and its filename is named.
  if (!document.includes(filename)) return false;
  for (const match of document.matchAll(/(?:[A-Za-z0-9_.{}<>-]+\/)+/g)) {
    const candidate = match[0];
    if (!candidate.includes('<')) continue;
    const expression = candidate
      .split(/(<[^>]+>)/g)
      .map((part) => (/^<[^>]+>$/.test(part) ? '[^/]+' : escapeRegExp(part)))
      .join('');
    if (new RegExp(`^${expression}`).test(path)) return true;
  }
  return false;
}

export function classifyDeliverableReachability(
  spec: CraftbookEvalSpec,
  template: CraftbookTemplateSummary,
): DeliverableReachabilityFinding | null {
  const seeded = seededFixturePaths(spec);
  const graded = (spec.success.deliverables ?? [])
    .map((deliverable) => deliverable.path)
    .filter((path) => path && !seeded.has(path));
  if (graded.length === 0) return null;

  const gatedPaths = craftbookGatedPaths(template);
  // Guardrail and generic orchestration books intentionally do not own a
  // static output filename: the user's kickoff supplies the concrete path,
  // while the value of the book is its hook or review/release sequence. That
  // is a valid workflow eval only when the sidecar proves both attribution
  // and terminal progress. Without those two invariants it remains the old
  // false-positive shape (a freehand worker can write anything and pass).
  // A review step's verdict file does not give the book a static output: it
  // judges the deliverable rather than naming it (reviewer-loop, gilde 0.2.7).
  const verdicts = reviewVerdictPaths(template);
  if (
    gatedPaths.every((path) => verdicts.has(path)) &&
    spec.mode === 'workflow' &&
    spec.success.taskGraph?.requireCraftbookTask === true &&
    spec.success.taskGraph.requireTerminalStep === true
  ) {
    return null;
  }

  const document = resolveBookDocument(spec, template);
  // A goal-only run is told the contract's paths and the request, never the
  // step prompts, so a file either one names is one the work can produce: a
  // declared `docs/` folder covers its pages, and a request, or a file that
  // came with it, can ask for a `results.csv` the recipe leaves to the person.
  const contracted = contractDeclaresPath(
    (spec.contractDeliverablePaths ?? []).filter((path) => !/^\.?\/?$/.test(path)),
  );
  const request = [
    spec.prompt ?? '',
    ...(spec.setup?.files ?? [])
      .filter((file) => file.surface !== 'harness' && file.modelInput !== false)
      .map((file) => file.content ?? ''),
  ].join('\n');
  const asked = (path: string) =>
    spec.contractDeliverablePaths !== undefined && (contracted(path) || request.includes(path));
  const mirroredInputs = new Set<string>();
  for (const match of document.matchAll(/([\w./-]+\/)<same relative path>/g)) {
    for (const file of spec.setup?.files ?? []) {
      if ((!file.surface || file.surface === 'workspace') && file.modelInput !== false) {
        mirroredInputs.add(match[1] + file.path);
      }
    }
  }
  const unreachable: string[] = [];
  const drifted: string[] = [];
  for (const path of graded) {
    if (
      document.includes(path) ||
      asked(path) ||
      documentNamesPathTemplate(document, path) ||
      mirroredInputs.has(path)
    )
      continue;
    if (document.includes(basename(path))) drifted.push(path);
    else unreachable.push(path);
  }
  if (unreachable.length === 0 && drifted.length === 0) return null;

  return {
    craftbookId: spec.craftbookId,
    scenarioId: spec.scenarioId,
    verdict: unreachable.length > 0 ? 'unreachable' : 'folder-drift',
    paths: unreachable.length > 0 ? unreachable : drifted,
    bookGatedPaths: gatedPaths,
  };
}

export interface DeliverableReachabilitySummary {
  checked: number;
  reachable: number;
  folderDrift: number;
  unreachable: number;
  findings: DeliverableReachabilityFinding[];
}

export function auditDeliverableReachability(
  specs: readonly CraftbookEvalSpec[],
  templates: readonly CraftbookTemplateSummary[],
): DeliverableReachabilitySummary {
  const byId = new Map(templates.map((template) => [template.id, template]));
  const findings: DeliverableReachabilityFinding[] = [];
  let checked = 0;
  for (const spec of specs) {
    const template = byId.get(spec.craftbookId);
    if (!template) continue;
    if ((spec.success.deliverables ?? []).length === 0) continue;
    checked++;
    const finding = classifyDeliverableReachability(spec, template);
    if (finding) findings.push(finding);
  }
  findings.sort((a, b) => a.craftbookId.localeCompare(b.craftbookId));
  const unreachable = findings.filter((f) => f.verdict === 'unreachable').length;
  const folderDrift = findings.filter((f) => f.verdict === 'folder-drift').length;
  return {
    checked,
    reachable: checked - findings.length,
    folderDrift,
    unreachable,
    findings,
  };
}
