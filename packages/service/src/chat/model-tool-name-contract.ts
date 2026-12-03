import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  type CatalogItemManifest,
  type CatalogKind,
  type ProjectTypeManifest,
  projectTypeModelTools,
} from '@bendyline/gezel';
import { BundledSource, gildeDataDir } from '@bendyline/gezel-catalog';
import { TOOL_REGISTRY } from '@bendyline/gezel-mcp';
import { loadBuiltinToolContractsForLint } from '@bendyline/gezel-mcp/lint-contracts';
import fg from 'fast-glob';
import ts from 'typescript';
import { LOCAL_PREVIEW_BROWSER_TOOLS } from '../providers/mcp-wrappers/playwright-arg-validator.js';
import {
  type PromptToolContractFinding,
  formatPromptToolContractFinding,
  lintPromptToolContract,
} from './prompt-tool-contract.js';

export type ModelToolNameCorpusCategory =
  | 'tool-description'
  | 'prompt-source'
  | 'behavior-source'
  | 'craftbook-authoring'
  | 'generated-catalog'
  | 'eval-prompt'
  | 'example';

export interface ModelToolNameCorpusEntry {
  category: ModelToolNameCorpusCategory;
  source: string;
  line: number;
  text: string;
  /** Tools supplied only to this prompt/content item (toolset or project type). */
  declaredTools?: readonly string[];
  /** JSON pointer for structured catalog content. */
  jsonPointer?: string;
  /** Escaped newlines in JSON values are not physical source lines. */
  physicalLineOnly?: boolean;
}

export interface ModelToolNameContractFinding extends PromptToolContractFinding {
  category: ModelToolNameCorpusCategory;
  source: string;
  jsonPointer?: string;
}

export interface ModelToolNameContractReport {
  fileCount: number;
  entryCount: number;
  allowedToolCount: number;
  errors: ModelToolNameContractFinding[];
  /** Non-blocking diagnostics for content owned and released by the gilde repo. */
  catalogFindings: ModelToolNameContractFinding[];
}

interface SourcePatternGroup {
  category: Exclude<ModelToolNameCorpusCategory, 'tool-description' | 'generated-catalog'>;
  patterns: string[];
}

/** Keep corpus identities stable across POSIX and Windows checkouts. */
export function normalizeModelToolCorpusSource(source: string): string {
  return source.replaceAll('\\', '/');
}

function relativeCorpusSource(rootDir: string, path: string): string {
  return normalizeModelToolCorpusSource(relative(rootDir, path));
}

const SOURCE_PATTERN_GROUPS: SourcePatternGroup[] = [
  {
    category: 'prompt-source',
    patterns: [
      'packages/mcp/src/**/*.ts',
      'packages/core/src/skills/to-craftbook.ts',
      'packages/core/src/local-loop/**/*.ts',
      'packages/inference/src/chat/**/*.ts',
      'packages/inference/src/providers/llama-cpp/provider.ts',
      'packages/inference/src/providers/mlx/provider.ts',
      'packages/service/src/chat/**/*.ts',
      'packages/service/src/fs/store.ts',
      'packages/service/src/prompts/**/*.ts',
      'packages/service/src/providers/ollama.ts',
      'packages/service/src/providers/mcp-wrappers/**/*.ts',
    ],
  },
  {
    category: 'behavior-source',
    patterns: [
      'packages/inference/src/model-profile/behaviors/**/*.ts',
      'packages/service/src/model-profile/behaviors/**/*.ts',
    ],
  },
  {
    category: 'craftbook-authoring',
    patterns: [
      'packages/catalog/scripts/**/*.ts',
      'packages/catalog/scripts/**/*.json',
      'packages/catalog/scripts/**/*.md',
      'packages/catalog/src/archetype.ts',
      'packages/catalog/src/gstack-authoring.ts',
      'packages/catalog/src/gstack-import.ts',
      'packages/catalog/src/guardrail-books.ts',
    ],
  },
  {
    category: 'eval-prompt',
    patterns: [
      'evals/src/scenarios/**/*.ts',
      'evals/src/craftbooks/**/*.ts',
      'evals/src/mock/**/*.ts',
    ],
  },
  {
    category: 'example',
    patterns: ['packages/mcp/**/*.md'],
  },
];

const SOURCE_IGNORES = [
  '**/*.test.ts',
  '**/*.spec.ts',
  '**/node_modules/**',
  '**/dist/**',
  '**/.import-cache/**',
  '**/.import-state/**',
  '**/gstack-skills/**',
  '**/gstack-personas/**',
  'packages/service/src/chat/model-tool-name-contract.ts',
  'packages/service/src/chat/prompt-tool-contract.ts',
  'packages/service/src/chat/role-tool-filter.ts',
];

/**
 * Extract only runtime string/template bodies from TypeScript. This keeps the
 * corpus focused on text a model can actually see: comments, identifiers,
 * imports, and executable call sites are not prompt prose.
 */
export function extractModelFacingStringCorpus(args: {
  source: string;
  sourceText: string;
  category: ModelToolNameCorpusCategory;
}): ModelToolNameCorpusEntry[] {
  const scriptKind = args.source.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    args.source,
    args.sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const entries: ModelToolNameCorpusEntry[] = [];
  const visit = (node: ts.Node): void => {
    let text: string | undefined;
    if (ts.isStringLiteralLike(node)) {
      text = node.text;
    } else if (ts.isTemplateExpression(node)) {
      text = node.head.text;
      for (const span of node.templateSpans) {
        text += `__GEZEL_MODEL_TEXT_PLACEHOLDER__${span.literal.text}`;
      }
    }
    if (text) {
      entries.push({
        category: args.category,
        source: args.source,
        line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
        text,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return entries;
}

export function lintModelToolNameEntries(args: {
  entries: ReadonlyArray<ModelToolNameCorpusEntry>;
  allowedTools: ReadonlySet<string> | ReadonlyArray<string>;
}): ModelToolNameContractFinding[] {
  const findings: ModelToolNameContractFinding[] = [];
  const seen = new Set<string>();
  for (const entry of args.entries) {
    const entryTools = new Set(args.allowedTools);
    for (const tool of entry.declaredTools ?? []) entryTools.add(tool);
    const report = lintPromptToolContract({
      prompt: entry.text,
      availableTools: entryTools,
      toolDescription: entry.category === 'tool-description',
    });
    for (const finding of report.errors) {
      if (
        finding.rule !== 'legacy-tool-name' &&
        finding.rule !== 'removed-tool-name' &&
        finding.rule !== 'non-model-facing-tool-name' &&
        finding.rule !== 'unknown-tool-name'
      ) {
        continue;
      }
      const resolved = {
        ...finding,
        source: entry.source,
        category: entry.category,
        line: entry.physicalLineOnly ? entry.line : entry.line + finding.line - 1,
        ...(entry.jsonPointer ? { jsonPointer: entry.jsonPointer } : {}),
      };
      const key = `${resolved.source}:${resolved.jsonPointer ?? ''}:${resolved.line}:${resolved.rule}:${resolved.tool ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(resolved);
    }
  }
  return findings.sort(
    (a, b) => a.source.localeCompare(b.source) || a.line - b.line || a.rule.localeCompare(b.rule),
  );
}

function repoRoot(): string {
  return fileURLToPath(new URL('../../../../', import.meta.url));
}

/**
 * The kind's items as this build resolves them, through the catalog loader
 * rather than any one index file, so the audit follows whichever index the
 * resolved gilde ships.
 */
async function catalogManifests(
  dataDir: string,
  kind: CatalogKind,
): Promise<CatalogItemManifest[]> {
  return (await new BundledSource({ dataDir }).list(kind)).map((item) => item.manifest);
}

async function readCatalogToolsets(dataDir: string): Promise<Map<string, readonly string[]>> {
  const toolsets = new Map<string, readonly string[]>();
  for (const manifest of await catalogManifests(dataDir, 'toolset')) {
    if (manifest.kind !== 'toolset') continue;
    toolsets.set(
      manifest.id,
      manifest.tools
        .map((tool) => tool.name)
        .filter((name): name is string => typeof name === 'string' && name.length > 0),
    );
  }
  // This session-scoped integration is installed by the service rather than
  // the gilde npm catalog, but craftbooks declare it by the same toolset id.
  toolsets.set('microsoft-playwright-mcp', [...LOCAL_PREVIEW_BROWSER_TOOLS]);
  return toolsets;
}

interface ProjectTypeToolIndex {
  /** Every tool a project type declares, by the gezel templates it recruits. */
  byGezelTemplate: ReadonlyMap<string, readonly string[]>;
  /** The model-facing tools a craftbook runs with, by the project types that bundle it. */
  byCraftbook: ReadonlyMap<string, readonly string[]>;
}

async function projectTypeToolIndex(dataDir: string): Promise<ProjectTypeToolIndex> {
  const byTemplate = new Map<string, Set<string>>();
  const byCraftbook = new Map<string, Set<string>>();
  const addAll = (map: Map<string, Set<string>>, key: string, tools: readonly string[]) => {
    const declared = map.get(key) ?? new Set<string>();
    for (const tool of tools) declared.add(tool);
    map.set(key, declared);
  };
  for (const { id, version, availableVersions } of await catalogManifests(
    dataDir,
    'project-type',
  )) {
    for (const selectedVersion of availableVersions ?? [version]) {
      const path = resolve(
        dataDir,
        'project-types',
        id.slice(0, 2),
        id,
        'versions',
        selectedVersion,
        'manifest.json',
      );
      const manifest = JSON.parse(await readFile(path, 'utf8')) as Pick<
        ProjectTypeManifest,
        'tools' | 'pages'
      > & {
        gezels?: Array<{ templateId?: string }>;
        craftbooks?: unknown[];
      };
      const toolNames = (tools: ReadonlyArray<{ name?: string }>) =>
        tools.map((tool) => tool.name).filter((name): name is string => Boolean(name));
      const tools = toolNames(manifest.tools ?? []);
      for (const gezel of manifest.gezels ?? []) {
        if (gezel.templateId) addAll(byTemplate, gezel.templateId, tools);
      }
      const modelTools = toolNames(projectTypeModelTools(manifest));
      for (const craftbookId of manifest.craftbooks ?? []) {
        if (typeof craftbookId === 'string') addAll(byCraftbook, craftbookId, modelTools);
      }
    }
  }
  const frozen = (map: Map<string, Set<string>>) =>
    new Map([...map].map(([key, tools]) => [key, [...tools]]));
  return { byGezelTemplate: frozen(byTemplate), byCraftbook: frozen(byCraftbook) };
}

/**
 * Offsets and first lines of each object or array element of a top-level JSON
 * array, or null when the text is not one. String contents are skipped, so
 * brackets inside prose do not count.
 */
function topLevelArrayElementSpans(
  text: string,
): Array<{ start: number; end: number; line: number }> | null {
  const spans: Array<{ start: number; end: number; line: number }> = [];
  let depth = 0;
  let line = 1;
  let inString = false;
  let start = -1;
  let startLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') line++;
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      if (depth === 0 && ch !== '[') return null;
      depth++;
      if (depth === 2) {
        start = i;
        startLine = line;
      }
    } else if (ch === '}' || ch === ']') {
      if (depth === 2) spans.push({ start, end: i + 1, line: startLine });
      depth--;
    }
  }
  return spans;
}

/**
 * A gallery-spec file is a JSON array of craftbook specs. Each spec runs with
 * the model tools of the project types that bundle it (`weekly-menu-plan`
 * calls the meal planner's `grocery_list`), so each is its own corpus entry
 * declaring exactly those tools, rather than one entry for the whole file.
 */
export function craftbookSpecEntries(args: {
  source: string;
  sourceText: string;
  category: ModelToolNameCorpusCategory;
  declaredTools: readonly string[];
  toolsForCraftbook: ReadonlyMap<string, readonly string[]>;
}): ModelToolNameCorpusEntry[] {
  const wholeFile: ModelToolNameCorpusEntry[] = [
    {
      category: args.category,
      source: args.source,
      line: 1,
      text: args.sourceText,
      declaredTools: args.declaredTools,
    },
  ];
  let specs: unknown;
  try {
    specs = JSON.parse(args.sourceText);
  } catch {
    return wholeFile;
  }
  const spans = topLevelArrayElementSpans(args.sourceText);
  if (!Array.isArray(specs) || !spans || spans.length !== specs.length) return wholeFile;
  return spans.map((span, index) => {
    const id = (specs as Array<{ id?: unknown }>)[index]?.id;
    const bundled = typeof id === 'string' ? (args.toolsForCraftbook.get(id) ?? []) : [];
    return {
      category: args.category,
      source: args.source,
      line: span.line,
      text: args.sourceText.slice(span.start, span.end),
      declaredTools: [...new Set([...args.declaredTools, ...bundled])],
    };
  });
}

/**
 * Gezel owns and gates its source prompts. Generated catalog content is owned
 * and released by the separate gilde repository, so keep its findings visible
 * without making every independently versioned catalog update block this repo.
 */
export function partitionModelToolNameFindings(findings: ModelToolNameContractFinding[]): {
  errors: ModelToolNameContractFinding[];
  catalogFindings: ModelToolNameContractFinding[];
} {
  const errors: ModelToolNameContractFinding[] = [];
  const catalogFindings: ModelToolNameContractFinding[] = [];
  for (const finding of findings) {
    if (finding.category === 'generated-catalog') catalogFindings.push(finding);
    else errors.push(finding);
  }
  return { errors, catalogFindings };
}

/**
 * Sources that speak for one catalog toolset only: they run, or prompt, when
 * that toolset is wired, so they declare its exact roster rather than every
 * catalog tool.
 */
const TOOLSET_SCOPED_SOURCES: ReadonlyMap<string, string> = new Map([
  ['packages/service/src/providers/mcp-wrappers/docblocks-save-artifact.ts', 'docblocks'],
  ['evals/src/scenarios/docblocks-theme-roundtrip.ts', 'docblocks'],
]);

async function sourceEntries(
  rootDir: string,
  catalogToolsets: ReadonlyMap<string, readonly string[]>,
  projectTypeTools: ProjectTypeToolIndex,
): Promise<{
  entries: ModelToolNameCorpusEntry[];
  files: Set<string>;
}> {
  const catalogToolNames = Array.from(new Set([...catalogToolsets.values()].flat()));
  const entries: ModelToolNameCorpusEntry[] = [];
  const files = new Set<string>();
  for (const group of SOURCE_PATTERN_GROUPS) {
    // A named file that moved would otherwise just drop out of the corpus and
    // the contract would keep passing; four did when the inference package split.
    for (const pattern of group.patterns) {
      if (!fg.isDynamicPattern(pattern) && !existsSync(resolve(rootDir, pattern))) {
        throw new Error(`model tool-name corpus names a missing file: ${pattern}`);
      }
    }
    const paths = await fg(group.patterns, {
      cwd: rootDir,
      absolute: true,
      onlyFiles: true,
      unique: true,
      ignore: SOURCE_IGNORES,
    });
    for (const path of paths.sort()) {
      const source = relativeCorpusSource(rootDir, path);
      const text = await readFile(path, 'utf8');
      files.add(source);
      const declaredTools = new Set<string>();
      if (
        source === 'packages/service/src/chat/manager.ts' ||
        source === 'packages/service/src/chat/instructions.ts' ||
        source === 'evals/src/scenarios/docblocks-theme-roundtrip.ts'
      ) {
        for (const tool of LOCAL_PREVIEW_BROWSER_TOOLS) declaredTools.add(tool);
      }
      if (
        source === 'packages/service/src/chat/manager.ts' ||
        source === 'packages/service/src/chat/instructions.ts'
      ) {
        for (const tool of catalogToolNames) declaredTools.add(tool);
      }
      const scopedToolset = TOOLSET_SCOPED_SOURCES.get(source);
      if (scopedToolset) {
        for (const tool of catalogToolsets.get(scopedToolset) ?? []) declaredTools.add(tool);
      }
      if (source === 'evals/src/scenarios/tool-routing-browser.ts') {
        for (const tool of LOCAL_PREVIEW_BROWSER_TOOLS) declaredTools.add(tool);
      }
      if (source === 'evals/src/craftbooks/scenario.ts') {
        // This generic adapter executes craftbooks with arbitrary declared
        // catalog toolsets. Generated craftbook entries below are still
        // linted against their own exact declarations.
        for (const tool of catalogToolNames) declaredTools.add(tool);
      }
      if (source === 'evals/src/scenarios/schema-migration.ts') declaredTools.add('migrateUser');
      if (source === 'evals/src/scenarios/wikipedia-research-brief.ts') {
        declaredTools.add('search_wikipedia');
        declaredTools.add('read_wikipedia_sources');
      }
      if (path.endsWith('.ts') || path.endsWith('.tsx')) {
        entries.push(
          ...extractModelFacingStringCorpus({
            source,
            sourceText: text,
            category: group.category,
          }).map((entry) => ({ ...entry, declaredTools: [...declaredTools] })),
        );
      } else if (source.startsWith('packages/catalog/scripts/gallery-specs/')) {
        entries.push(
          ...craftbookSpecEntries({
            source,
            sourceText: text,
            category: group.category,
            declaredTools: [...declaredTools],
            toolsForCraftbook: projectTypeTools.byCraftbook,
          }),
        );
      } else {
        entries.push({
          category: group.category,
          source,
          line: 1,
          text,
          declaredTools: [...declaredTools],
        });
      }
    }
  }
  return { entries, files };
}

async function generatedCatalogEntries(
  rootDir: string,
  dataDir: string,
  toolsets: ReadonlyMap<string, readonly string[]>,
  projectTypeTools: ProjectTypeToolIndex,
): Promise<{
  entries: ModelToolNameCorpusEntry[];
  files: Set<string>;
  declaredTools: Set<string>;
}> {
  const entries: ModelToolNameCorpusEntry[] = [];
  const files = new Set<string>();
  const declaredTools = new Set<string>();
  const roleProjectTools = projectTypeTools.byGezelTemplate;
  const addMarkdown = async (
    path: string,
    declaredTools: readonly string[] = [],
  ): Promise<void> => {
    const source = relativeCorpusSource(rootDir, path);
    entries.push({
      category: 'generated-catalog',
      source,
      line: 1,
      text: await readFile(path, 'utf8'),
      declaredTools,
    });
    files.add(source);
  };
  const addJson = async (
    path: string,
    declaredForEntry: readonly string[] = [],
    optional = false,
  ): Promise<unknown | undefined> => {
    const source = relativeCorpusSource(rootDir, path);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    const value: unknown = JSON.parse(raw);
    entries.push(
      ...extractModelFacingJsonStrings({
        source,
        sourceText: raw,
        value,
        declaredTools: declaredForEntry,
      }),
    );
    files.add(source);
    return value;
  };

  for (const [kind, catalogKind] of [
    ['craftbook-templates', 'craftbook-template'],
    ['gezel-templates', 'gezel-template'],
    ['project-types', 'project-type'],
    ['toolsets', 'toolset'],
  ] as const) {
    for (const manifest of await catalogManifests(dataDir, catalogKind)) {
      const { id, version: currentVersion } = manifest;
      const itemDir = resolve(dataDir, kind, id.slice(0, 2), id);
      const currentDeclaredTools =
        manifest.kind === 'toolset'
          ? manifest.tools.map((tool) => tool.name).filter((name): name is string => Boolean(name))
          : kind === 'gezel-templates'
            ? [...(roleProjectTools.get(id) ?? [])]
            : [];
      await addJson(resolve(itemDir, 'manifest.json'), currentDeclaredTools);
      const versions = manifest.availableVersions?.length
        ? manifest.availableVersions
        : [currentVersion];
      for (const version of versions) {
        const versionDir = resolve(itemDir, 'versions', version);
        if (kind === 'craftbook-templates') {
          const craftbookPath = resolve(versionDir, 'craftbook.json');
          const raw = await readFile(craftbookPath, 'utf8');
          const craftbook = JSON.parse(raw) as {
            toolsets?: Array<{ toolsetId?: string }>;
          };
          const craftbookTools = Array.from(
            new Set([
              ...(craftbook.toolsets ?? []).flatMap((toolset) =>
                toolset.toolsetId ? [...(toolsets.get(toolset.toolsetId) ?? [])] : [],
              ),
              ...(projectTypeTools.byCraftbook.get(id) ?? []),
            ]),
          );
          entries.push(
            ...extractModelFacingJsonStrings({
              source: relativeCorpusSource(rootDir, craftbookPath),
              sourceText: raw,
              value: craftbook,
              declaredTools: craftbookTools,
            }),
          );
          files.add(relativeCorpusSource(rootDir, craftbookPath));
          await addJson(resolve(versionDir, 'test.json'), craftbookTools, true);
        } else if (kind === 'gezel-templates') {
          const roleTools = [...(roleProjectTools.get(id) ?? [])];
          await addJson(resolve(versionDir, 'manifest.json'), roleTools);
          await addMarkdown(resolve(versionDir, 'about.md'), roleTools);
        } else if (kind === 'project-types') {
          const manifestPath = resolve(versionDir, 'manifest.json');
          const raw = await readFile(manifestPath, 'utf8');
          const manifest = JSON.parse(raw) as {
            tools?: Array<{ name?: string }>;
            aboutTemplate?: string;
            missionTemplate?: string;
          };
          const projectTools = (manifest.tools ?? [])
            .map((tool) => tool.name)
            .filter((name): name is string => Boolean(name));
          for (const tool of projectTools) declaredTools.add(tool);
          entries.push(
            ...extractModelFacingJsonStrings({
              source: relativeCorpusSource(rootDir, manifestPath),
              sourceText: raw,
              value: manifest,
              declaredTools: projectTools,
            }),
          );
          files.add(relativeCorpusSource(rootDir, manifestPath));
          for (const referenced of [manifest.aboutTemplate, manifest.missionTemplate]) {
            if (referenced) await addMarkdown(resolve(versionDir, referenced), projectTools);
          }
        } else {
          const manifestPath = resolve(versionDir, 'manifest.json');
          const versionRaw = await readFile(manifestPath, 'utf8');
          const manifest = JSON.parse(versionRaw) as { tools?: Array<{ name?: string }> };
          const versionTools = (manifest?.tools ?? [])
            .map((tool) => tool.name)
            .filter((name): name is string => Boolean(name));
          const source = relativeCorpusSource(rootDir, manifestPath);
          entries.push(
            ...extractModelFacingJsonStrings({
              source,
              sourceText: versionRaw,
              value: manifest,
              declaredTools: versionTools,
            }),
          );
          files.add(source);
          for (const tool of versionTools) declaredTools.add(tool);
        }
      }
    }
  }
  return { entries, files, declaredTools };
}

const MODEL_FACING_JSON_KEYS = new Set([
  'about',
  'description',
  'instructions',
  'missionObjectives',
  'objective',
  'plan',
  'procedure',
  'prompt',
  'systemPrompt',
  'text',
  'userPrompt',
]);
const NON_MODEL_JSON_SUBTREES = new Set([
  'checks',
  'content',
  'files',
  'rubric',
  'scripts',
  'success',
  'workspaceSeed',
]);

function jsonPointerEscape(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function extractModelFacingJsonStrings(args: {
  source: string;
  sourceText: string;
  value: unknown;
  declaredTools?: readonly string[];
}): ModelToolNameCorpusEntry[] {
  const entries: ModelToolNameCorpusEntry[] = [];
  let searchFrom = 0;
  const visit = (value: unknown, pointer: string, key?: string): void => {
    if (key && NON_MODEL_JSON_SUBTREES.has(key)) return;
    if (typeof value === 'string') {
      const encoded = JSON.stringify(value);
      const position = args.sourceText.indexOf(encoded, searchFrom);
      if (position >= 0) searchFrom = position + encoded.length;
      const physicalLine =
        position >= 0 ? args.sourceText.slice(0, position).split('\n').length : 1;
      if (key === 'matcher') {
        const names = value.match(/[A-Za-z][A-Za-z0-9_]*/g) ?? [];
        entries.push({
          category: 'generated-catalog',
          source: args.source,
          line: physicalLine,
          text: names.map((name) => `Call \`${name}()\`.`).join('\n'),
          declaredTools: args.declaredTools,
          jsonPointer: pointer,
          physicalLineOnly: true,
        });
        return;
      }
      if (!key || !MODEL_FACING_JSON_KEYS.has(key)) return;
      entries.push({
        category: 'generated-catalog',
        source: args.source,
        line: physicalLine,
        text: value,
        declaredTools: args.declaredTools,
        jsonPointer: pointer,
        physicalLineOnly: true,
      });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => visit(item, `${pointer}/${index}`, key));
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [childKey, child] of Object.entries(value)) {
      visit(child, `${pointer}/${jsonPointerEscape(childKey)}`, childKey);
    }
  };
  visit(args.value, '');
  return entries;
}

/**
 * Scan every owned model-facing corpus plus the exact pinned generated gilde
 * content. The final rendered-prompt matrix remains the authority for
 * per-session availability; this fast pass enforces registry spelling and
 * rejects tool-shaped names that no live built-in or installed catalog
 * toolset declares.
 */
export async function buildModelToolNameContract(args?: {
  rootDir?: string;
  dataDir?: string;
}): Promise<ModelToolNameContractReport> {
  const rootDir = args?.rootDir ?? repoRoot();
  const dataDir = args?.dataDir ?? gildeDataDir();
  const toolContracts = await loadBuiltinToolContractsForLint();
  const catalogToolsets = await readCatalogToolsets(dataDir);
  const allowedTools = new Set<string>(
    Object.values(TOOL_REGISTRY)
      .filter((entry) => entry.modelFacing)
      .map((entry) => entry.canonicalName),
  );
  const entries: ModelToolNameCorpusEntry[] = toolContracts.map((tool) => ({
    category: 'tool-description',
    source: `mcp-tool-description:${tool.name}`,
    line: 1,
    text: tool.description ?? '',
    declaredTools: [...LOCAL_PREVIEW_BROWSER_TOOLS],
  }));
  const files = new Set<string>();
  const projectTypeTools = await projectTypeToolIndex(dataDir);
  const source = await sourceEntries(rootDir, catalogToolsets, projectTypeTools);
  entries.push(...source.entries);
  for (const file of source.files) files.add(file);
  const generated = await generatedCatalogEntries(
    rootDir,
    dataDir,
    catalogToolsets,
    projectTypeTools,
  );
  entries.push(...generated.entries);
  for (const file of generated.files) files.add(file);

  const declaredToolUniverse = new Set<string>();
  for (const entry of entries) {
    for (const tool of entry.declaredTools ?? []) declaredToolUniverse.add(tool);
  }

  const partitioned = partitionModelToolNameFindings(
    lintModelToolNameEntries({ entries, allowedTools }),
  );

  return {
    fileCount: files.size,
    entryCount: entries.length,
    allowedToolCount: new Set([...allowedTools, ...declaredToolUniverse]).size,
    errors: partitioned.errors,
    catalogFindings: partitioned.catalogFindings,
  };
}

export function formatModelToolNameFinding(finding: ModelToolNameContractFinding): string {
  const pointer = finding.jsonPointer ? ` ${finding.jsonPointer}` : '';
  return `${finding.source}:${finding.line}${pointer} [${finding.category}] ${formatPromptToolContractFinding(finding)}`;
}

async function main(): Promise<void> {
  const report = await buildModelToolNameContract();
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `Model tool-name contract: ${report.fileCount} files, ${report.entryCount} model-facing strings, ${report.allowedToolCount} declared tool names\n  gilde catalog diagnostics: ${report.catalogFindings.length} non-blocking occurrence(s); separately owned catalog content does not gate Gezel\n`,
    );
    for (const finding of report.errors.slice(0, 200)) {
      process.stdout.write(`ERROR ${formatModelToolNameFinding(finding)}\n`);
    }
    if (report.errors.length > 200) {
      process.stdout.write(`... ${report.errors.length - 200} additional errors omitted\n`);
    }
    process.stdout.write(`${report.errors.length} error(s)\n`);
  }
  process.exitCode = report.errors.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
