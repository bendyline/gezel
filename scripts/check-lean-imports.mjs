#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Importing the `@bendyline/gezel` root builds about 10,800 Zod schema nodes,
// 43 MB of heap in every process that does it. The daemon needs them; a model
// worker, the page-capture child and Electron's main process do not, and paid
// for them anyway because one helper they used lived behind the root barrel
// (docs/footprint.md). This walks the source import graph from each lean root
// and prints the chain to the first module it must not reach.
//
// Only static imports count: a dynamic `import()` loads on first use, which is
// the point. Type-only imports are erased. Under `verbatimModuleSyntax` an
// import whose names are all inline `type` still loads the module, so it
// counts as a value import.

const CORE = 'packages/core';
const CORE_BARRELS = [
  `${CORE}/src/index.ts`,
  `${CORE}/src/browser.ts`,
  `${CORE}/src/schemas/index.ts`,
];

export const LEAN_ROOTS = [
  {
    name: '@bendyline/gezel/base',
    entries: [`${CORE}/src/base.ts`],
    forbiddenPackages: ['zod', '@bendyline/gezk', 'yaml', '@xmldom/xmldom'],
    forbiddenFiles: CORE_BARRELS,
    forbiddenDirs: [`${CORE}/src/schemas/`],
    hint: 'base is for Zod-free leaves; move the helper into its own file or export it from /shell',
  },
  {
    name: '@bendyline/gezel/shell',
    entries: [`${CORE}/src/shell.ts`],
    forbiddenPackages: [],
    forbiddenFiles: [...CORE_BARRELS, `${CORE}/src/schemas/api.ts`],
    forbiddenDirs: [],
    hint: 'shell carries only the schemas Electron main validates; give a needed schema its own file',
  },
  {
    name: 'worker threads and child processes',
    entries: [
      'packages/service/src/index-store/static-index-worker.ts',
      'packages/service/src/memory/image-embed-worker.ts',
      'packages/service/src/providers/audio/kokoro-worker.ts',
      'packages/service/src/scripts/quickjs-worker.ts',
      'packages/service/src/page-capture/capture-worker.ts',
      'packages/service/src/page-act/act-worker.ts',
      'packages/service/src/blocking/blocking-worker.ts',
      'packages/inference/src/memory/embed-worker.ts',
      'packages/inference/src/relevance/relevance-worker.ts',
      'packages/inference/src/knowledge/search-worker.ts',
      'packages/inference/src/providers/llama-cpp/gguf-metadata-worker.ts',
    ],
    forbiddenPackages: [],
    forbiddenFiles: CORE_BARRELS,
    forbiddenDirs: [],
    hint: 'a worker imports `@bendyline/gezel/base` (or a narrow subpath), never the core root',
  },
  {
    // Bundled into main.js, which runs on Electron's browser thread.
    name: "Electron's main process",
    entries: ['packages/app/src/main.ts'],
    forbiddenPackages: [],
    forbiddenFiles: [...CORE_BARRELS, `${CORE}/src/schemas/api.ts`],
    forbiddenDirs: [],
    hint: 'Electron main imports `@bendyline/gezel/base` or `/shell`, never the core root',
  },
  {
    // The CLI, the app SDK and Electron's main process load the client; only
    // the daemon needs every schema. Wire schemas load on first use through
    // `wireSchema` (packages/client/src/lazy-schemas.ts).
    name: '@bendyline/gezel-client',
    entries: ['packages/client/src/index.ts', 'packages/client/src/node.ts'],
    forbiddenPackages: [],
    forbiddenFiles: CORE_BARRELS,
    forbiddenDirs: [],
    hint: 'the client imports `@bendyline/gezel/base`; read wire schemas through `wireSchema(...)`',
  },
];

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts'];

/** Strip comments without touching string contents that look like them. */
function stripComments(source) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      i = end < 0 ? source.length : end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

const STATIC_IMPORT = /(?:^|[\n;])\s*(import|export)\s+([^;'"`]*?)\s*from\s*['"]([^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT = /(?:^|[\n;])\s*import\s*['"]([^'"]+)['"]/g;

/**
 * The specifiers a module loads when it is evaluated: every static import or
 * re-export except `import type` / `export type`.
 */
export function valueImports(source) {
  const text = stripComments(source);
  const specifiers = [];
  for (const match of text.matchAll(STATIC_IMPORT)) {
    const clause = match[2].trim();
    if (/^type\s/.test(clause)) continue;
    specifiers.push(match[3]);
  }
  for (const match of text.matchAll(SIDE_EFFECT_IMPORT)) specifiers.push(match[1]);
  return specifiers;
}

function resolveSourceFile(base) {
  if (SOURCE_EXTENSIONS.some((ext) => base.endsWith(ext)) && existsSync(base)) return base;
  const withoutJs = base.replace(/\.(m?js|jsx)$/, '');
  for (const ext of SOURCE_EXTENSIONS) {
    if (existsSync(`${withoutJs}${ext}`)) return `${withoutJs}${ext}`;
  }
  for (const ext of SOURCE_EXTENSIONS) {
    const index = join(withoutJs, `index${ext}`);
    if (existsSync(index)) return index;
  }
  return null;
}

/** Workspace packages the walk follows into source, by package name. */
const WORKSPACE_PACKAGES = {
  '@bendyline/gezel': 'packages/core',
  '@bendyline/gezel-client': 'packages/client',
  '@bendyline/gezel-inference': 'packages/inference',
  '@bendyline/gezel-knowledge': 'packages/knowledge',
  '@bendyline/gezel-script-runtime': 'packages/script-runtime',
  '@bendyline/gezel-sdk': 'packages/sdk',
};

const exportsCache = new Map();
function packageExports(dir) {
  if (!exportsCache.has(dir)) {
    const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
    exportsCache.set(dir, manifest.exports ?? { '.': manifest.module ?? manifest.main });
  }
  return exportsCache.get(dir);
}

function exportTarget(entry) {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return null;
  return exportTarget(entry.node) ?? exportTarget(entry.import) ?? exportTarget(entry.default);
}

/** The source file behind a workspace package's export, mapping `dist/x.js` to `src/x.ts`. */
function workspaceSource(dir, subpath) {
  const map = packageExports(dir);
  let target = exportTarget(map[subpath]);
  if (!target) {
    for (const [pattern, entry] of Object.entries(map)) {
      if (!pattern.endsWith('*') || !subpath.startsWith(pattern.slice(0, -1))) continue;
      const rest = subpath.slice(pattern.length - 1);
      target = exportTarget(entry)?.replace('*', rest) ?? null;
      break;
    }
  }
  if (!target) return null;
  return resolveSourceFile(join(root, dir, target.replace(/^\.\/dist\//, './src/')));
}

/**
 * Where a specifier leads: a workspace source file to keep walking, a
 * package name to check and stop at, or null for a builtin.
 */
export function resolveSpecifier(specifier, fromFile) {
  if (specifier.startsWith('.')) {
    const file = resolveSourceFile(resolve(dirname(fromFile), specifier));
    return file ? { file } : null;
  }
  if (specifier.startsWith('node:')) return null;
  const name = specifier.startsWith('@')
    ? specifier.split('/').slice(0, 2).join('/')
    : specifier.split('/')[0];
  const dir = WORKSPACE_PACKAGES[name];
  if (dir) {
    const subpath = specifier === name ? '.' : `./${specifier.slice(name.length + 1)}`;
    const file = workspaceSource(dir, subpath);
    return file ? { file } : { pkg: specifier };
  }
  return { pkg: name };
}

function toRepoPath(file) {
  return relative(root, file).split('\\').join('/');
}

/**
 * Every module in each entry's closure that imports a forbidden module
 * directly, deduplicated across entries. A worklist, for `--all`.
 */
export function listOffendingImports(rule) {
  const offenders = new Map();
  const seen = new Set();
  const queue = rule.entries.map((entry) => join(root, entry)).filter((file) => existsSync(file));
  for (const file of queue) seen.add(file);
  while (queue.length > 0) {
    const file = queue.shift();
    for (const specifier of valueImports(readFileSync(file, 'utf8'))) {
      const target = resolveSpecifier(specifier, file);
      if (!target) continue;
      const forbidden = target.pkg
        ? rule.forbiddenPackages.includes(target.pkg)
        : rule.forbiddenFiles.includes(toRepoPath(target.file)) ||
          rule.forbiddenDirs.some((dir) => toRepoPath(target.file).startsWith(dir));
      if (forbidden) {
        const key = toRepoPath(file);
        offenders.set(key, [...(offenders.get(key) ?? []), specifier]);
        continue;
      }
      if (target.file && !seen.has(target.file)) {
        seen.add(target.file);
        queue.push(target.file);
      }
    }
  }
  return offenders;
}

/** Walk from each entry; return the first chain to a forbidden module, per entry. */
export function findViolations(rule) {
  const violations = [];
  for (const entry of rule.entries) {
    const start = join(root, entry);
    if (!existsSync(start)) {
      violations.push({ entry, chain: [entry], reason: 'entry file does not exist' });
      continue;
    }
    const parent = new Map([[start, null]]);
    const queue = [start];
    let found = null;
    while (queue.length > 0 && !found) {
      const file = queue.shift();
      const source = readFileSync(file, 'utf8');
      for (const specifier of valueImports(source)) {
        const target = resolveSpecifier(specifier, file);
        if (!target) continue;
        if (target.pkg) {
          if (rule.forbiddenPackages.includes(target.pkg)) {
            found = { file, reason: `imports ${target.pkg}` };
            break;
          }
          continue;
        }
        const repoPath = toRepoPath(target.file);
        const forbidden =
          rule.forbiddenFiles.includes(repoPath) ||
          rule.forbiddenDirs.some((dir) => repoPath.startsWith(dir));
        if (parent.has(target.file)) continue;
        parent.set(target.file, file);
        if (forbidden) {
          found = { file: target.file, reason: `reaches ${repoPath}` };
          break;
        }
        queue.push(target.file);
      }
    }
    if (!found) continue;
    const chain = [];
    for (let at = found.file; at; at = parent.get(at)) chain.unshift(toRepoPath(at));
    violations.push({ entry, chain, reason: found.reason });
  }
  return violations;
}

function main() {
  if (process.argv.includes('--all')) {
    for (const rule of LEAN_ROOTS) {
      console.log(`${rule.name}:`);
      for (const [file, specifiers] of listOffendingImports(rule)) {
        console.log(`  ${file}: ${[...new Set(specifiers)].join(', ')}`);
      }
    }
    return;
  }
  let failed = false;
  for (const rule of LEAN_ROOTS) {
    for (const violation of findViolations(rule)) {
      failed = true;
      console.error(`${rule.name}: ${violation.entry} ${violation.reason}`);
      for (const step of violation.chain) console.error(`    ${step}`);
      console.error(`  ${rule.hint}`);
    }
  }
  if (failed) process.exit(1);
  console.log('lean imports: every lean root stays clear of the schema graph');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
