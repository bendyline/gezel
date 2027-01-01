import { expandStepDeliverables } from './deliverable.js';
import { stepGatePatternProblems } from './gate-pattern-problems.js';
import { parseCraftbookMarkdown, serializeCraftbookMarkdown } from './markdown/craftbook-md.js';
import type {
  Craftbook,
  CraftbookDoc,
  CraftbookDocError,
  CraftbookDocFormat,
  CraftbookTemplateManifest,
} from './schemas/index.js';
import {
  CraftbookDocSchema,
  CraftbookSchema,
  CraftbookSpawnSchema,
  CraftbookTemplateManifestSchema,
  NewCraftbookStepSchema,
  TaskCraftbookSchema,
  TaskCraftbookStepSchema,
  nearestMatch,
  parseTolerant,
  slugifyStepId,
  sniffCraftbookDocFormat,
  stepOnEnterProducesAdvanceFile,
  validateCraftbookFanout,
  validateCraftbookGraph,
  validateCraftbookScriptRefs,
  zodIssuesToDocErrors,
} from './schemas/index.js';

/**
 * ─ Craftbook document codecs ─────────────────────────────────────────
 *
 * Format-agnostic parse/serialize for the single-document craftbook
 * authoring format, plus the doc ↔ runtime-Craftbook conversion. Both
 * encodings (JSON / markdown) funnel through ONE schema validation and
 * ONE repair-grade error pipeline, so `craftbook_write` behaves
 * identically in the format A/B eval's two arms.
 */

export type ParseCraftbookDocResult =
  | { ok: true; doc: CraftbookDoc; ignored?: string[] }
  | { ok: false; errors: CraftbookDocError[] };

export interface ParseCraftbookDocOptions {
  /**
   * Read a book authored for a newer gezel: values this build does not
   * understand are dropped and listed in `ignored` instead of failing the
   * whole book (see `parseTolerant`). For catalog readers only — every
   * authoring path stays strict so a model learns about its mistakes.
   */
  tolerant?: boolean;
  /**
   * Refuse document, step and spawn keys this build does not know (see
   * {@link unknownCraftbookDocKeyErrors}). For the authoring routes only:
   * reads of stored books keep stripping them.
   */
  rejectUnknownKeys?: boolean;
}

export function parseCraftbookDoc(
  text: string,
  format?: CraftbookDocFormat,
  opts?: ParseCraftbookDocOptions,
): ParseCraftbookDocResult {
  const fmt = format ?? sniffCraftbookDocFormat(text);
  let raw: unknown;
  if (fmt === 'json') {
    try {
      raw = JSON.parse(text);
    } catch (err) {
      return {
        ok: false,
        errors: [
          {
            where: 'document',
            message: `the document is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
            fix: 'check for a truncated document, a trailing comma, or unescaped newlines/quotes inside string values (script sources must escape newlines as \\n)',
          },
        ],
      };
    }
  } else {
    const md = parseCraftbookMarkdown(text);
    if (!md.ok) return { ok: false, errors: md.errors };
    raw = md.doc;
  }
  return parseCraftbookDocValue(raw, opts);
}

/**
 * {@link parseCraftbookDoc} for a document that is already a value — the
 * catalog's file-bundle index carries `craftbook.json` as parsed JSON.
 */
export function parseCraftbookDocValue(
  raw: unknown,
  opts?: ParseCraftbookDocOptions,
): ParseCraftbookDocResult {
  if (opts?.tolerant) {
    const tolerant = parseTolerant(CraftbookDocSchema, raw);
    if (!tolerant.ok) return { ok: false, errors: zodIssuesToDocErrors(tolerant.issues, raw) };
    const inlined = inlineScriptBodyErrors(raw);
    if (inlined.length > 0) return { ok: false, errors: inlined };
    return tolerant.ignored.length > 0
      ? { ok: true, doc: tolerant.data, ignored: tolerant.ignored }
      : { ok: true, doc: tolerant.data };
  }
  const parsed = CraftbookDocSchema.safeParse(raw);
  const unknownKeys = opts?.rejectUnknownKeys ? unknownCraftbookDocKeyErrors(raw) : [];
  if (!parsed.success) {
    return {
      ok: false,
      errors: [...zodIssuesToDocErrors(parsed.error.issues, raw), ...unknownKeys],
    };
  }
  if (unknownKeys.length > 0) return { ok: false, errors: unknownKeys };
  // Runs on the RAW document, not `parsed.data`: the offending key is
  // exactly the one Zod has already stripped by this point.
  const inlined = inlineScriptBodyErrors(raw);
  if (inlined.length > 0) return { ok: false, errors: inlined };
  return { ok: true, doc: parsed.data };
}

interface CraftbookDocKeySets {
  document: string[];
  step: string[];
  spawn: string[];
  spawnStep: string[];
}

let docKeySets: CraftbookDocKeySets | undefined;

/**
 * Legal keys per level. Each level also admits what the runtime stamps on a
 * stored book or a task's copy (`createdAt`, a step's `gateAttempts`, …):
 * `craftbook_read` of a task hands some of those back, and a round trip must
 * still save. Those stay dropped, as before.
 */
function craftbookDocKeySets(): CraftbookDocKeySets {
  docKeySets ??= {
    document: union(CraftbookDocSchema.shape, CraftbookSchema.shape, TaskCraftbookSchema.shape),
    step: union(NewCraftbookStepSchema.shape, TaskCraftbookStepSchema.shape),
    spawn: Object.keys(CraftbookSpawnSchema.shape),
    spawnStep: Object.keys(TaskCraftbookStepSchema.shape),
  };
  return docKeySets;
}

function union(...shapes: object[]): string[] {
  return [...new Set(shapes.flatMap((shape) => Object.keys(shape)))];
}

// Spawn-shaped misspellings count too: `spawnsSteps` is too far from `spawn`
// for `nearestMatch`, so the fix said "remove it", and the author deleted its
// fan-out and saved a book that loops inside one step (Qwen 3.8 27B, 2026-12-29).
const FAN_OUT_KEY = /^(?:fan[-_ ]?outs?|spawns?(?:[-_ ]?\w+)?)$/i;

/**
 * Keys nothing in this build reads, at the document, step, spawn and spawn
 * step levels. The schemas strip unknown keys, so an authored key Gezel does
 * not know vanished while the write reported success: a model wrote
 * `"fanout": {…}` on the book and its steps for the real `spawn` /
 * `spawnFanout`, and the saved book had no fan-out at all (2026-12-08).
 */
export function unknownCraftbookDocKeyErrors(raw: unknown): CraftbookDocError[] {
  if (!isRecord(raw)) return [];
  const keys = craftbookDocKeySets();
  const errors: CraftbookDocError[] = [];
  const check = (
    value: unknown,
    legal: string[],
    where: string,
    level: 'document' | 'step' | 'spawn' | 'spawnStep',
  ): void => {
    if (!isRecord(value)) return;
    const unknown = Object.keys(value).filter((key) => !legal.includes(key));
    if (unknown.length === 0) return;
    errors.push({
      where,
      message: `unknown field(s): ${unknown.join(', ')}.`,
      fix: unknown.map((key) => unknownKeyFix(key, legal, level)).join('; '),
    });
  };
  const stepLabel = (step: unknown, prefix: string, index: number): string => {
    const rec = isRecord(step) ? step : {};
    const label =
      typeof rec.id === 'string' ? rec.id : typeof rec.name === 'string' ? rec.name : undefined;
    return `${prefix}[${index}]${label ? ` (id "${label}")` : ''}`;
  };
  check(raw, keys.document, 'document', 'document');
  if (Array.isArray(raw.steps)) {
    raw.steps.forEach((step, index) => {
      check(step, keys.step, stepLabel(step, 'steps', index), 'step');
    });
  }
  if (isRecord(raw.spawn)) {
    check(raw.spawn, keys.spawn, 'spawn', 'spawn');
    const spawnSteps = raw.spawn.steps;
    if (Array.isArray(spawnSteps)) {
      spawnSteps.forEach((step, index) => {
        check(step, keys.spawnStep, stepLabel(step, 'spawn.steps', index), 'spawnStep');
      });
    }
  }
  return errors;
}

function unknownKeyFix(
  key: string,
  legal: string[],
  level: 'document' | 'step' | 'spawn' | 'spawnStep',
): string {
  if (FAN_OUT_KEY.test(key)) {
    return level === 'document'
      ? `"${key}" is not a field: a book fans out through a top-level \`spawn\` block ({ "overFile": "<items.json>", "steps": [ …per-item steps… ] }) plus \`"spawnFanout": true\` on the step that fans out`
      : `"${key}" is not a field: set \`"spawnFanout": true\` on the step that fans out, and describe the per-item work in the book's top-level \`spawn\` block ({ "overFile": "<items.json>", "steps": [ … ] })`;
  }
  if (key === 'deliverable' && level === 'spawnStep') {
    return "`deliverable` expands only on the book's own steps: give a spawn step its `advanceWhen` and `gate` directly";
  }
  const near = nearestMatch(key, legal);
  return near
    ? `"${key}": did you mean "${near}"?`
    : `remove "${key}", or check its spelling against the craftbook schema`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Keys an author reaches for when they try to write a script BODY onto the
 * script REFERENCE instead of into the book's top-level `scripts` map.
 * Only a string value counts — `hooks[].script` is itself a ref object and
 * must not be mistaken for a body.
 */
const INLINE_SCRIPT_BODY_KEYS = ['source', 'code', 'body', 'script', 'contents'] as const;

/**
 * A script ref names a script; it never carries one. `GateScriptRefSchema`
 * and `ScriptRefSchema` are plain `z.object`s, so an inline body is stripped
 * silently and the ref degrades to the default `project` scope naming a file
 * nobody installed.
 *
 * Wild-caught on the inaugural `craftbook-author-gate-script` run: the model
 * wrote its 2.2 KB gate check as `gate.scripts: [{ name, source }]`, was told
 * "Created craftbook \"Inventory Health Check\" — 1 of 3 steps are gated",
 * and every `advance_task_step` afterwards came back
 * `[gate_infrastructure_error] Gate script "verifyInventoryReport" could not
 * run: ENOENT ... /projects/inventory-health-check/scripts/verifyInventoryReport.ts`
 * — a path the model has no way to create. The gate could only ever fail.
 * A dropped field is worse than a rejected one: the write reports success.
 */
function inlineScriptBodyErrors(raw: unknown): CraftbookDocError[] {
  if (!raw || typeof raw !== 'object') return [];
  const errors: CraftbookDocError[] = [];
  const check = (where: string, ref: unknown): void => {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return;
    const rec = ref as Record<string, unknown>;
    const key = INLINE_SCRIPT_BODY_KEYS.find((k) => typeof rec[k] === 'string');
    if (!key) return;
    const name = typeof rec.name === 'string' && rec.name ? rec.name : 'the script';
    errors.push({
      where,
      message: `script reference "${name}" carries its body inline as \`${key}\` — a reference only NAMES a script, so the body is dropped and the gate resolves to a project file that does not exist.`,
      fix: `put the body in the document's top-level \`scripts\` map (\`"scripts": { ${JSON.stringify(name)}: "<the source>" }\`) and leave only \`{ "name": ${JSON.stringify(name)}, "scope": "craftbook" }\` here.`,
    });
  };
  const eachRef = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : value == null ? [] : [value];
  const walkSteps = (steps: unknown, prefix: string): void => {
    if (!Array.isArray(steps)) return;
    for (const step of steps) {
      if (!step || typeof step !== 'object') continue;
      const s = step as Record<string, unknown>;
      const id = typeof s.id === 'string' ? s.id : '?';
      for (const moment of ['onEnter', 'onExit'] as const) {
        for (const ref of eachRef(s[moment])) check(`${prefix} (id "${id}") → ${moment}`, ref);
      }
      const gate = s.gate;
      if (gate && typeof gate === 'object') {
        for (const ref of eachRef((gate as Record<string, unknown>).scripts)) {
          check(`${prefix} (id "${id}") → gate.scripts`, ref);
        }
      }
    }
  };
  const doc = raw as Record<string, unknown>;
  walkSteps(doc.steps, 'steps');
  const spawn = doc.spawn;
  if (spawn && typeof spawn === 'object') {
    walkSteps((spawn as Record<string, unknown>).steps, 'spawn.steps');
  }
  if (Array.isArray(doc.hooks)) {
    doc.hooks.forEach((hook, index) => {
      if (!hook || typeof hook !== 'object') return;
      check(`hooks[${index}]`, (hook as Record<string, unknown>).script);
    });
  }
  return errors;
}

export function serializeCraftbookDoc(doc: CraftbookDoc, format: CraftbookDocFormat): string {
  if (format === 'json') return `${JSON.stringify(doc, null, 2)}\n`;
  return serializeCraftbookMarkdown(doc);
}

export interface CraftbookFromDocOptions {
  /** Forced id (update-in-place routes). Wins over `doc.id` / the minted slug. */
  id?: string;
  /** Timestamp for createdAt/updatedAt. Preserved `createdAt` may be supplied separately. */
  now: string;
  createdAt?: string;
}

export type CraftbookFromDocResult =
  | { ok: true; craftbook: Craftbook }
  | { ok: false; errors: CraftbookDocError[] };

/**
 * Cross-field authoring checks that JSON Schema cannot express. These run at
 * craftbook write/conversion time rather than persisted-task parse time, so a
 * newly discovered contract bug does not make historical task snapshots
 * unreadable.
 */
export function craftbookStepContractErrors(doc: CraftbookDoc): CraftbookDocError[] {
  const errors: CraftbookDocError[] = [];
  const inspect = (steps: CraftbookDoc['steps'], prefix: string): void => {
    steps.forEach((step, index) => {
      const label = step.id ? `${prefix}[${index}] (id "${step.id}")` : `${prefix}[${index}]`;
      if (stepOnEnterProducesAdvanceFile(step)) {
        const surface = step.advanceWhen?.artifact ? 'artifact' : 'workspace';
        if (step.toolPolicy?.outputMedium === surface) {
          errors.push({
            where: `${label} → toolPolicy.outputMedium`,
            message: `the step's onEnter hook produces advanceWhen.file, so that ${surface} file is runtime-owned input/evidence, not the model's output.`,
            fix: `set outputMedium to the model-owned result (${surface === 'artifact' ? 'for example task-note' : 'for example task-note or artifact'}), or to none when the step only asks the model to advance; never tell the model to rewrite the hook output.`,
          });
        }
      }
      for (const [inputIndex, input] of (step.consumes ?? []).entries()) {
        if (input.artifact && /^\.?\/?artifacts\//i.test(input.file)) {
          errors.push({
            where: `${label} → consumes[${inputIndex}].file`,
            message:
              'artifact input paths are relative to the artifact root and must not include an `artifacts/` prefix.',
            fix: `change ${JSON.stringify(input.file)} to ${JSON.stringify(input.file.replace(/^\.?\/?artifacts\/+/, ''))}.`,
          });
        }
      }
      if (step.runWhen) {
        const known = steps.map((s) => s.id ?? slugifyStepId(s.name));
        if (!known.includes(step.runWhen.answerOf)) {
          errors.push({
            where: `${label} → runWhen.answerOf`,
            message: `"${step.runWhen.answerOf}" is not a step id.`,
            fix: `name the step that asks the owner (with ask_user_question): ${known.join(', ')}.`,
          });
        }
        if (!step.runWhen.choiceAnyOf && !step.runWhen.writeInMatches) {
          errors.push({
            where: `${label} → runWhen`,
            message: 'runWhen names no answer that runs the step, so it would always be skipped.',
            fix: 'add choiceAnyOf (the choice labels that call for this step) and/or writeInMatches.',
          });
        }
        if (step.runWhen.writeInMatches) {
          try {
            new RegExp(step.runWhen.writeInMatches, 'i');
          } catch (err) {
            errors.push({
              where: `${label} → runWhen.writeInMatches`,
              message: `not a valid regular expression (${err instanceof Error ? err.message : String(err)}).`,
              fix: 'escape special characters, for example `\\b(linkedin|x)\\b`.',
            });
          }
        }
      }
      const prompt = step.prompt ?? '';
      if (/\bread_file\s*\(\s*\{[^}]*["']?path["']?\s*:\s*["']artifacts\//is.test(prompt)) {
        errors.push({
          where: `${label} → prompt`,
          message: '`read_file` is called with an artifact-prefixed path.',
          fix: 'use `read_artifact` and pass the path relative to the artifact root.',
        });
      }
      if (/\bread_artifact\s*\(\s*\{[^}]*["']?path["']?\s*:\s*["']artifacts\//is.test(prompt)) {
        errors.push({
          where: `${label} → prompt`,
          message:
            '`read_artifact` examples must use artifact-root-relative paths without an `artifacts/` prefix.',
          fix: 'remove the leading `artifacts/` from the example path.',
        });
      }
    });
  };
  inspect(doc.steps, 'steps');
  if (doc.spawn) inspect(doc.spawn.steps, 'spawn.steps');
  return errors;
}

const OWNER_APPROVAL_STEP_RE =
  /\b(?:owner|client|customer)[-_\s]+(?:review|approval|sign[-_\s]?off)\b|\bfinal[-_\s]+(?:approval|sign[-_\s]?off)\b/i;

/**
 * Whether a step's name or id reads as the owner's own approval: "Owner
 * Review", "Client sign-off", "Final approval". A plain "Review", "Approve"
 * or "Sign off" does not count: reviewer gezels approve pull requests and
 * sign off on deploys in the catalog, and the catalog compiles through here.
 */
export function looksLikeOwnerApprovalStep(step: { id?: string; name?: string }): boolean {
  return OWNER_APPROVAL_STEP_RE.test(step.name ?? '') || OWNER_APPROVAL_STEP_RE.test(step.id ?? '');
}

/**
 * Hand an approval step to the owner unless the author named an assignee.
 * A Meester-authored book gave "Owner Review" to a gezel role, and a model
 * approved its own crew's work, missing deliverable and all. Every authoring
 * path runs this: the document compiler here and the JSON step routes.
 */
export function assignOwnerApprovalSteps<
  T extends { id?: string; name?: string; assignee?: unknown; suggestedGezelId?: string },
>(steps: T[]): T[] {
  return steps.map((step) => {
    if (step.assignee || !looksLikeOwnerApprovalStep(step)) return step;
    const { suggestedGezelId: _dropped, ...rest } = step;
    return { ...rest, assignee: { kind: 'user' as const } } as T;
  });
}

/**
 * Turn a schema-valid doc into the runtime `Craftbook`: expand each
 * step's `deliverable` sugar into its enforced gate, default the entry
 * step, and run the shared graph + script-ref validators. Errors come
 * back repair-grade — this result's formatted text is what the model
 * sees when `craftbook_write` refuses a save.
 */
export function craftbookFromDoc(
  doc: CraftbookDoc,
  opts: CraftbookFromDocOptions,
): CraftbookFromDocResult {
  const steps = expandStepDeliverables(assignOwnerApprovalSteps(doc.steps));
  const stepIds = steps.map((s) => s.id);
  const entryStepId = doc.entryStepId ?? steps[0]!.id;

  const errors: CraftbookDocError[] = [];
  errors.push(...craftbookStepContractErrors(doc));
  if (!stepIds.includes(entryStepId)) {
    const near = nearestMatch(entryStepId, stepIds);
    errors.push({
      where: 'entryStepId',
      message: `"${entryStepId}" is not a step id.`,
      fix: `valid step ids: ${stepIds.join(', ')}${near ? ` — did you mean "${near}"?` : ''}`,
    });
  }

  const candidate: Craftbook = {
    id: opts.id ?? doc.id ?? slugifyStepId(doc.name),
    name: doc.name,
    ...(doc.description ? { description: doc.description } : {}),
    ...(doc.version ? { version: doc.version } : {}),
    ...(doc.basedOn ? { basedOn: doc.basedOn } : {}),
    ...(doc.plan ? { plan: doc.plan } : {}),
    ...(doc.defaultAssignee ? { defaultAssignee: doc.defaultAssignee } : {}),
    steps,
    entryStepId,
    ...(doc.triggers ? { triggers: doc.triggers } : {}),
    ...(doc.samples ? { samples: doc.samples } : {}),
    ...(doc.command ? { command: doc.command } : {}),
    ...(doc.requirements ? { requirements: doc.requirements } : {}),
    ...(doc.recommends ? { recommends: doc.recommends } : {}),
    ...(doc.runModes ? { runModes: doc.runModes } : {}),
    ...(doc.toolsets ? { toolsets: doc.toolsets } : {}),
    ...(doc.connectors ? { connectors: doc.connectors } : {}),
    ...(doc.commands ? { commands: doc.commands } : {}),
    ...(doc.models ? { models: doc.models } : {}),
    ...(doc.services ? { services: doc.services } : {}),
    ...(doc.paramSchema ? { paramSchema: doc.paramSchema } : {}),
    ...(doc.cliWorkflow ? { cliWorkflow: doc.cliWorkflow } : {}),
    ...(doc.hooks ? { hooks: doc.hooks } : {}),
    ...(doc.scripts ? { scripts: doc.scripts } : {}),
    // Declarative fanout, and the three whole-book flags beside it. Every
    // one of these is declared on CraftbookDocSchema with its own doc
    // comment, so a model that writes them gets a 201 — and, until this
    // line existed, a craftbook with the field silently gone. That made
    // craftbook_read -> edit -> craftbook_write destructive on the three
    // bundled spawn hosts, against the round-trip invariant docFromCraftbook
    // documents. A dropped field is worse than a rejected one: the write
    // reports success.
    ...(doc.spawn ? { spawn: doc.spawn } : {}),
    ...(doc.diffpackCapable !== undefined ? { diffpackCapable: doc.diffpackCapable } : {}),
    ...(doc.capabilityFloor ? { capabilityFloor: doc.capabilityFloor } : {}),
    ...(doc.modelNeed ? { modelNeed: doc.modelNeed } : {}),
    ...(doc.contract ? { contract: doc.contract } : {}),
    createdAt: opts.createdAt ?? doc.releasedAt ?? opts.now,
    updatedAt: opts.now,
  };

  for (const problem of validateCraftbookFanout(candidate)) {
    errors.push({
      where: candidate.spawn ? 'spawn' : 'steps',
      message: `${problem}.`,
      fix: candidate.spawn
        ? 'set spawnFanout: true on the step that should fan out over the list'
        : 'add a spawn block: { overFile, entryStepId, steps } describing the per-item work',
    });
  }
  for (const problem of validateCraftbookGraph(candidate)) {
    errors.push(augmentGraphProblem(problem, stepIds));
  }
  for (const problem of validateCraftbookScriptRefs(candidate)) {
    errors.push({ where: 'steps', message: problem });
  }
  for (const error of validateSpawnTemplate(candidate)) {
    errors.push(error);
  }
  for (const error of validateHookScriptRefs(doc)) {
    errors.push(error);
  }
  for (const error of validateGatePatterns(candidate)) {
    errors.push(error);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, craftbook: candidate };
}

/**
 * A gate pattern JavaScript cannot compile fails on every attempt, and once a
 * task starts its checks cannot change, so the run can never pass. Refuse it
 * at save time, with the same compiler the gate uses.
 */
function validateGatePatterns(cb: Craftbook): CraftbookDocError[] {
  const errors: CraftbookDocError[] = [];
  const walk = (steps: Craftbook['steps'], where: string) => {
    for (const step of steps) {
      if (!step.gate) continue;
      for (const message of stepGatePatternProblems(step.gate)) {
        errors.push({
          where: `${where} "${step.id}" gate`,
          message,
          fix: 'write the pattern in JavaScript syntax: flags go in `flags` (for example "i"), not inline as (?i)',
        });
      }
    }
  };
  walk(cb.steps, 'step');
  if (cb.spawn) walk(cb.spawn.steps, 'spawn step');
  return errors;
}

/**
 * Problem classes from {@link validateCraftbookGraph} that are enforced on a
 * `spawn.steps` child template. Deliberately a SUBSET: the terminal-step
 * rules ("terminal but also has advanceWhen"/"next/branches") are inert
 * rather than wedging, and seven bundled book versions — every
 * `pull-request-review` line plus `nightly-fix-sweep` — carry a terminal
 * shard step with `advanceWhen`. Enforcing those here would reject shipped
 * content to no benefit.
 *
 * What IS enforced is the class that silently wedges a shard: an edge that
 * names no step. `completeStepInternal` trusts `completedStep.next`, so a
 * dangling one writes the child with an `activeStepId` matching no step —
 * no handoff fires, no gate runs, no auto-advance is possible, and
 * `maybeDriveStuckStep` returns at its `if (!step)` guard. The shard is
 * permanently, silently stuck and the host's collect barrier never lifts.
 */
const SPAWN_GRAPH_PROBLEMS = [/ missing from steps$/, /^duplicate step id/, /^entryStepId /];

/**
 * A craftbook's `spawn.steps` is a full step graph the runtime snapshots onto
 * every shard, but `refineCraftbook` only ever walked `cb.steps` — so the
 * dangling edges, duplicate ids and bogus `spawn.entryStepId` that are hard
 * errors in the parent book saved cleanly inside the spawn block. Same
 * field-list-loss shape as the dropped `spawn`/`commands` mappers, one level
 * down.
 */
function validateSpawnTemplate(cb: Craftbook): CraftbookDocError[] {
  const spawn = cb.spawn;
  if (!spawn || spawn.steps.length === 0) return [];
  const errors: CraftbookDocError[] = [];
  const stepIds = spawn.steps.map((s) => s.id);
  const graph = {
    steps: spawn.steps,
    entryStepId: spawn.entryStepId ?? spawn.steps[0]!.id,
  };
  for (const problem of validateCraftbookGraph(graph)) {
    if (!SPAWN_GRAPH_PROBLEMS.some((re) => re.test(problem))) continue;
    const quoted = [...problem.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    const near = nearestMatch(quoted.at(-1) ?? '', stepIds);
    errors.push({
      where: 'spawn.steps',
      message: `the spawn (per-item) template ${problem}.`,
      fix: `valid spawn step ids: ${stepIds.join(', ')}${near ? ` — did you mean "${near}"?` : ''}`,
    });
  }
  for (const problem of validateCraftbookScriptRefs({
    steps: spawn.steps,
    ...(cb.scripts ? { scripts: cb.scripts } : {}),
  })) {
    errors.push({ where: 'spawn.steps', message: `the spawn (per-item) template: ${problem}.` });
  }
  return errors;
}

/**
 * Hook scripts follow the same inline-first contract as step scripts: a
 * `scope: 'craftbook'` ref must name a key in the doc's `scripts` map.
 * (Step refs are covered by `validateCraftbookScriptRefs`; hooks live
 * outside the step graph, so they get their own pass.)
 */
function validateHookScriptRefs(doc: CraftbookDoc): CraftbookDocError[] {
  const errors: CraftbookDocError[] = [];
  const scriptNames = Object.keys(doc.scripts ?? {});
  (doc.hooks ?? []).forEach((hook, index) => {
    const ref = hook.script;
    if (!ref || (ref.scope ?? 'project') !== 'craftbook') return;
    if (scriptNames.includes(ref.name)) return;
    const near = nearestMatch(ref.name, scriptNames);
    errors.push({
      where: `hooks[${index}]${hook.label ? ` ("${hook.label}")` : ''}`,
      message: `script "${ref.name}" (scope craftbook) is not in this document's scripts.`,
      fix:
        scriptNames.length > 0
          ? `inline scripts: ${scriptNames.join(', ')}${near ? ` — did you mean "${near}"?` : ''}`
          : 'add the script to the `scripts` map or change its scope',
    });
  });
  return errors;
}

/**
 * Down-map a runtime `Craftbook` to the round-trippable doc. Guaranteed
 * by construction to be accepted back by `craftbookFromDoc` unchanged —
 * that invariant is what makes `craftbook_read` → edit → `craftbook_write`
 * a safe loop for a model.
 *
 * "By construction" was aspirational until `craftbook-doc.roundtrip.test.ts`
 * pinned it: this function and `craftbookFromDoc` must between them carry
 * every field `CraftbookDocSchema` declares. They did not carry `spawn`,
 * `commands`, `diffpackCapable` or `capabilityFloor`, so reading and
 * re-writing any of the three bundled fanout hosts destroyed the fanout and
 * returned 201. **Adding a field to CraftbookDocSchema means adding it to
 * both mappers**, and the test fails until you do.
 */
export function docFromCraftbook(book: Craftbook): CraftbookDoc {
  return {
    id: book.id,
    name: book.name,
    ...(book.description ? { description: book.description } : {}),
    ...(book.basedOn ? { basedOn: book.basedOn } : {}),
    ...(book.plan ? { plan: book.plan } : {}),
    ...(book.defaultAssignee ? { defaultAssignee: book.defaultAssignee } : {}),
    entryStepId: book.entryStepId,
    ...(book.triggers ? { triggers: book.triggers } : {}),
    ...(book.samples ? { samples: book.samples } : {}),
    ...(book.command ? { command: book.command } : {}),
    ...(book.requirements ? { requirements: book.requirements } : {}),
    ...(book.recommends ? { recommends: book.recommends } : {}),
    ...(book.runModes ? { runModes: book.runModes } : {}),
    ...(book.toolsets ? { toolsets: book.toolsets } : {}),
    ...(book.connectors ? { connectors: book.connectors } : {}),
    ...(book.commands ? { commands: book.commands } : {}),
    ...(book.models ? { models: book.models } : {}),
    ...(book.services ? { services: book.services } : {}),
    ...(book.paramSchema ? { paramSchema: book.paramSchema } : {}),
    ...(book.cliWorkflow ? { cliWorkflow: book.cliWorkflow } : {}),
    ...(book.hooks ? { hooks: book.hooks } : {}),
    ...(book.spawn ? { spawn: book.spawn } : {}),
    ...(book.diffpackCapable !== undefined ? { diffpackCapable: book.diffpackCapable } : {}),
    ...(book.capabilityFloor ? { capabilityFloor: book.capabilityFloor } : {}),
    ...(book.modelNeed ? { modelNeed: book.modelNeed } : {}),
    ...(book.contract ? { contract: book.contract } : {}),
    steps: book.steps,
    ...(book.scripts ? { scripts: book.scripts } : {}),
    ...(book.version ? { version: book.version } : {}),
  };
}

/**
 * The shared graph validator's messages are precise but terse; augment
 * the dangling-edge class with the valid-id list + nearest match so the
 * retry needs no second round trip. (Wrapper, not an edit at the source
 * — the validator's strings are load-bearing for existing consumers.)
 */
function augmentGraphProblem(problem: string, stepIds: string[]): CraftbookDocError {
  const artifactInput =
    /^step "([^"]+)" consumes artifact "([^"]+)" but its prompt does not explicitly call `read_artifact`$/.exec(
      problem,
    );
  if (artifactInput) {
    return {
      where: `steps (id "${artifactInput[1]}") → prompt`,
      message: `${problem}.`,
      fix: `start the procedure with \`read_artifact({ path: ${JSON.stringify(artifactInput[2])} })\`; artifact paths are not workspace paths`,
    };
  }
  const missing = /"([^"]+)" missing from steps/.exec(problem);
  if (missing) {
    const near = nearestMatch(missing[1]!, stepIds);
    return {
      where: 'steps',
      message: `${problem}.`,
      fix: `valid step ids: ${stepIds.join(', ')}${near ? ` — did you mean "${near}"?` : ''}`,
    };
  }
  if (/is terminal but also has advanceWhen\.goto/.test(problem)) {
    return {
      where: 'steps',
      message: `${problem}.`,
      fix: 'remove `advanceWhen.goto` so the observed deliverable completes this terminal step through its completion gate. Remove `terminal: true` if the step should route onward.',
    };
  }
  if (/is terminal but also has next\/branches/.test(problem)) {
    return {
      where: 'steps',
      message: `${problem}.`,
      fix: 'remove `next`/`branches` from the terminal step, or remove `terminal: true` if it should route onward.',
    };
  }
  return { where: 'steps', message: `${problem}.` };
}

/**
 * Present a runtime craftbook that lives with a project (a project-local copy,
 * or a book a project type carries) in the catalog-summary shape the launcher
 * rail renders. Null when the book cannot satisfy the template-manifest schema
 * (e.g. an id outside the catalog id grammar); such books stay invocable by
 * id, they just do not join the rail.
 */
export function craftbookTemplateManifestFromRuntime(
  book: Craftbook,
): CraftbookTemplateManifest | null {
  const parsed = CraftbookTemplateManifestSchema.safeParse({
    schemaVersion: 1,
    kind: 'craftbook-template',
    id: book.id,
    name: book.name,
    description: book.description ?? '',
    tags: [],
    maintainer: { name: 'project' },
    version: book.version ?? '1.0.0',
    releasedAt: book.updatedAt,
    about: book.description ?? book.name,
    steps: book.steps,
    entryStepId: book.entryStepId,
    ...(book.basedOn ? { basedOn: book.basedOn } : {}),
    ...(book.plan ? { plan: book.plan } : {}),
    ...(book.defaultAssignee ? { defaultAssignee: book.defaultAssignee } : {}),
    ...(book.triggers ? { triggers: book.triggers } : {}),
    ...(book.hooks ? { hooks: book.hooks } : {}),
    ...(book.samples ? { samples: book.samples } : {}),
    ...(book.scripts ? { scripts: book.scripts } : {}),
    ...(book.paramSchema ? { paramSchema: book.paramSchema } : {}),
    ...(book.command ? { command: book.command } : {}),
    ...(book.requirements ? { requirements: book.requirements } : {}),
    ...(book.recommends ? { recommends: book.recommends } : {}),
    ...(book.runModes ? { runModes: book.runModes } : {}),
    ...(book.toolsets ? { toolsets: book.toolsets } : {}),
    ...(book.connectors ? { connectors: book.connectors } : {}),
    ...(book.models ? { models: book.models } : {}),
    ...(book.services ? { services: book.services } : {}),
  });
  return parsed.success ? parsed.data : null;
}
