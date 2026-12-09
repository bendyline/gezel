import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CRAFTBOOK_TEST_FILENAME,
  type CraftbookTestSpec,
  craftbookParamDefaults,
  interpolateContext,
  parseCraftbookTestSpec,
  resolveCraftbookParamDefaults,
} from '@bendyline/gezel';
import { gildeDataDir } from '@bendyline/gezel-catalog';

/**
 * Loads every active bundled craftbook's `test.json` sidecar straight from
 * the catalog index. The index is the runtime source of truth: walking the
 * data tree also finds fully-yanked historical books that the product cannot
 * resolve, leaving stale eval specs for catalog entries that no longer exist.
 *
 * Tolerant parse — a spec written by a newer schema
 * author still loads here; the STRICT gate lives in catalog CI
 * (`packages/catalog/src/craftbook-test-specs.test.ts`), which fails the
 * build on any invalid or missing spec, so a warn below should never
 * survive to a landed tree.
 */

export interface LoadedCraftbookTestSpec {
  craftbookId: string;
  version: string;
  spec: CraftbookTestSpec;
  /**
   * True when the book's `craftbook.json` carries a declarative `spawn`
   * block (it is a per-item fanout host). The eval harness runs these as a
   * real craftbook TASK so the runtime drives the steps + the fanout,
   * rather than the freehand direct-worker path. See scenario.ts.
   */
  hasSpawn: boolean;
  /**
   * True when a step's `suggestedRole` is `image-generator`. Such a book can
   * pass on hand-drawn SVGs, so its checks need not name a raster file, but
   * its image step still needs an image engine to do the work as written.
   */
  hasImageStep: boolean;
  /** Local media capabilities required by the recipe at project launch. */
  requiredMediaToolsets?: string[];
  /**
   * True when `craftbook.json` declares a required package command
   * (`commands[]` without `optional`). Its gates then need receipts from
   * `run_package_script` / `run_npx`, which exist only with package scripts on.
   */
  runsPackageCommands: boolean;
  /**
   * Backticked slash-containing tokens from the book's own step prompts —
   * the procedure's boundary examples (e.g. "an earlier `notes/outline.md`").
   * The RUNTIME forgives these as task-supplied metadata when a citation
   * names one (`taskSuppliedCitationPaths`); the grader must forgive the
   * same set or it judges honest work more harshly than production does.
   */
  stepPathTokens: string[];
  /**
   * What the book's `contract` declares as deliverables: each one's path and
   * its text source's, with the test's launch parameters and the book's
   * defaults filled in and runtime tokens such as `{{task.dir}}` left as
   * written. Absent when the book declares no contract.
   */
  contractDeliverablePaths?: string[];
}

/** The recipe sidecar next to each version's `test.json`. */
const CRAFTBOOK_FILENAME = 'craftbook.json';

interface CraftbookIndexFile {
  entries: Array<{
    manifest: {
      id: string;
      version: string;
      toolsets?: { toolsetId: string; optional?: boolean }[];
    };
  }>;
}

/** Best-effort read of a book version's `spawn` presence — never throws. */
function craftbookHasSpawn(versionDir: string): boolean {
  try {
    const raw = readFileSync(join(versionDir, CRAFTBOOK_FILENAME), 'utf8');
    const doc = JSON.parse(raw) as { spawn?: unknown };
    return !!doc && typeof doc === 'object' && doc.spawn != null;
  } catch {
    return false;
  }
}

function craftbookHasImageStep(versionDir: string): boolean {
  try {
    const raw = readFileSync(join(versionDir, CRAFTBOOK_FILENAME), 'utf8');
    const doc = JSON.parse(raw) as { steps?: Array<{ suggestedRole?: unknown }> };
    return (doc.steps ?? []).some((step) => step.suggestedRole === 'image-generator');
  } catch {
    return false;
  }
}

function craftbookRunsPackageCommands(versionDir: string): boolean {
  try {
    const raw = readFileSync(join(versionDir, CRAFTBOOK_FILENAME), 'utf8');
    const doc = JSON.parse(raw) as { commands?: Array<{ optional?: unknown }> };
    return (doc.commands ?? []).some((command) => command.optional !== true);
  } catch {
    return false;
  }
}

/**
 * Best-effort read of the backticked path tokens a book's step prompts hand
 * their assignee — never throws. Mirrors the prompt half of the runtime's
 * `taskSuppliedCitationPaths`; the params half comes from the test spec.
 */
function craftbookStepPathTokens(versionDir: string): string[] {
  try {
    const raw = readFileSync(join(versionDir, CRAFTBOOK_FILENAME), 'utf8');
    const doc = JSON.parse(raw) as { steps?: Array<{ prompt?: string }> };
    const out = new Set<string>();
    for (const step of doc.steps ?? []) {
      for (const m of (step.prompt ?? '').matchAll(/`([^`\s]*\/[^`\s]+)`/g)) {
        if (m[1]) out.add(m[1]);
      }
    }
    return [...out];
  } catch {
    return [];
  }
}

/**
 * Best-effort read of a book version's contract deliverables — never throws.
 * The test's own params win over the book's defaults, as they do at launch;
 * the task does not exist yet, so its runtime tokens stay unresolved.
 */
function craftbookContractDeliverablePaths(
  versionDir: string,
  params: Record<string, string>,
): string[] | undefined {
  try {
    const raw = readFileSync(join(versionDir, CRAFTBOOK_FILENAME), 'utf8');
    const doc = JSON.parse(raw) as {
      paramSchema?: Parameters<typeof craftbookParamDefaults>[0];
      contract?: { deliverables?: Array<{ path?: unknown; textSource?: { path?: unknown } }> };
    };
    if (!doc.contract) return undefined;
    const context = {
      ...resolveCraftbookParamDefaults(craftbookParamDefaults(doc.paramSchema), params, {}),
      ...params,
    };
    return (doc.contract.deliverables ?? [])
      .flatMap((deliverable) => [deliverable.path, deliverable.textSource?.path])
      .filter((path): path is string => typeof path === 'string')
      .map((path) => interpolateContext(path, context));
  } catch {
    return undefined;
  }
}

const TEMPLATES_ROOT = join(gildeDataDir(), 'craftbook-templates');
const CATALOG_INDEX_PATH = join(TEMPLATES_ROOT, 'index.json');

let cache: LoadedCraftbookTestSpec[] | null = null;

/** One book version's `test.json`, so a trial is read against the sidecar it ran with. */
export function loadCraftbookTestSpecAtVersionSync(
  id: string,
  version: string,
): CraftbookTestSpec | null {
  try {
    const raw = readFileSync(
      join(TEMPLATES_ROOT, id.slice(0, 2), id, 'versions', version, CRAFTBOOK_TEST_FILENAME),
      'utf8',
    );
    const parsed = parseCraftbookTestSpec(JSON.parse(raw), { mode: 'tolerant' });
    return parsed.ok ? parsed.spec : null;
  } catch {
    return null;
  }
}

export function loadCraftbookTestSpecsSync(): LoadedCraftbookTestSpec[] {
  if (cache) return cache;
  const loaded: LoadedCraftbookTestSpec[] = [];
  let index: CraftbookIndexFile;
  try {
    index = JSON.parse(readFileSync(CATALOG_INDEX_PATH, 'utf8')) as CraftbookIndexFile;
  } catch (err) {
    console.warn(
      `[craftbook-test-specs] cannot read catalog index: ${err instanceof Error ? err.message : String(err)}`,
    );
    cache = loaded;
    return loaded;
  }
  for (const { manifest } of index.entries) {
    const { id, version } = manifest;
    const versionDir = join(TEMPLATES_ROOT, id.slice(0, 2), id, 'versions', version);
    let raw: string;
    try {
      raw = readFileSync(join(versionDir, CRAFTBOOK_TEST_FILENAME), 'utf8');
    } catch {
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      console.warn(`[craftbook-test-specs] ${id}@${version}: test.json is not valid JSON`);
      continue;
    }
    const parsed = parseCraftbookTestSpec(json, { mode: 'tolerant' });
    if (!parsed.ok) {
      console.warn(`[craftbook-test-specs] ${id}@${version}: ${parsed.errors[0]}`);
      continue;
    }
    const contractDeliverablePaths = craftbookContractDeliverablePaths(
      versionDir,
      parsed.spec.setup.craftbookParams ?? {},
    );
    loaded.push({
      craftbookId: id,
      version,
      spec: parsed.spec,
      ...(contractDeliverablePaths ? { contractDeliverablePaths } : {}),
      hasSpawn: craftbookHasSpawn(versionDir),
      hasImageStep: craftbookHasImageStep(versionDir),
      requiredMediaToolsets: (manifest.toolsets ?? [])
        .filter(
          (need) => !need.optional && ['builtin.images', 'builtin.audio'].includes(need.toolsetId),
        )
        .map((need) => need.toolsetId),
      runsPackageCommands: craftbookRunsPackageCommands(versionDir),
      stepPathTokens: craftbookStepPathTokens(versionDir),
    });
  }
  loaded.sort((a, b) => a.craftbookId.localeCompare(b.craftbookId));
  cache = loaded;
  return loaded;
}
