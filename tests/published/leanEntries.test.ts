/**
 * `@bendyline/gezel/base` is what worker threads, child processes and
 * Electron's main process import instead of the root, which builds the whole
 * Zod schema graph (43 MB of heap per process; docs/footprint.md). Tree
 * shaking is not enough to keep it lean: the entry shares chunks with every
 * other entry, so one schema module slipping into a shared chunk would load it
 * here too. These tests import the built file the way a worker does.
 *
 * `scripts/check-lean-imports.mjs` guards the same promise in source and
 * prints the chain that broke it; this guards the published build.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadPublishedPackages } from './_packages';

const packages = loadPublishedPackages();
const core = packages.find((pkg) => pkg.name === '@bendyline/gezel')!;
const client = packages.find((pkg) => pkg.name === '@bendyline/gezel-client')!;

/** About 1.5x the 58.8 KB the entry loaded when it was introduced (2026-12-07). */
const BASE_CORE_BYTES_CAP = 90_000;

function runProbe(lines: string[]) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', lines.join('\n')], {
    cwd: core.path,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
}

describe('@bendyline/gezel/base', () => {
  it('is exported and loads without Zod, gezk, yaml or xmldom', () => {
    expect(core.pkg.exports?.['./base']).toBeTruthy();
    const entryUrl = pathToFileURL(resolve(core.dist, 'base.js')).href;
    const result = runProbe([
      "import { registerHooks } from 'node:module';",
      "const heavy = new Set(['zod', '@bendyline/gezk', 'yaml', '@xmldom/xmldom']);",
      'const seen = [];',
      'registerHooks({',
      '  resolve(specifier, context, nextResolve) {',
      "    const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];",
      '    if (heavy.has(name)) seen.push(specifier);',
      '    return nextResolve(specifier, context);',
      '  },',
      '});',
      `const mod = await import(${JSON.stringify(entryUrl)});`,
      "for (const name of ['createLogger', 'nowIso', 'parseTaskRef', 'awakeNow']) {",
      "  if (typeof mod[name] !== 'function') throw new Error('missing ' + name);",
      '}',
      "if (seen.length > 0) throw new Error('loaded: ' + [...new Set(seen)].join(', '));",
    ]);
    expect(
      result.status,
      [result.error?.stack, result.stderr, result.stdout].filter(Boolean).join('\n'),
    ).toBe(0);
  });

  it('loads a small slice of core', () => {
    const entryUrl = pathToFileURL(resolve(core.dist, 'base.js')).href;
    const result = runProbe([
      "import { registerHooks } from 'node:module';",
      "import { statSync } from 'node:fs';",
      "import { fileURLToPath } from 'node:url';",
      `const distUrl = ${JSON.stringify(pathToFileURL(core.dist).href)};`,
      'let bytes = 0;',
      'registerHooks({',
      '  load(url, context, nextLoad) {',
      '    if (url.startsWith(distUrl)) bytes += statSync(fileURLToPath(url)).size;',
      '    return nextLoad(url, context);',
      '  },',
      '});',
      `await import(${JSON.stringify(entryUrl)});`,
      'console.log(bytes);',
    ]);
    expect(result.status, result.stderr).toBe(0);
    const bytes = Number(result.stdout.trim().split('\n').at(-1));
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(BASE_CORE_BYTES_CAP);
  });

  it('shares its modules with the root, so a value has one identity', () => {
    const result = runProbe([
      `const base = await import(${JSON.stringify(pathToFileURL(resolve(core.dist, 'base.js')).href)});`,
      `const rootModule = await import(${JSON.stringify(pathToFileURL(resolve(core.dist, 'index.js')).href)});`,
      "for (const name of ['createLogger', 'awakeNow', 'parseTaskRef', 'PERSON_FACING_HISTORY_KINDS']) {",
      "  if (base[name] !== rootModule[name]) throw new Error(name + ' differs between base and root');",
      '}',
    ]);
    expect(
      result.status,
      [result.error?.stack, result.stderr, result.stdout].filter(Boolean).join('\n'),
    ).toBe(0);
  });
});

describe('@bendyline/gezel-client', () => {
  // The CLI, the app SDK and Electron's main process import the client. Its
  // wire schemas load on the first stream that needs them (lazy-schemas.ts).
  for (const entry of ['index.js', 'node.js']) {
    it(`imports ${entry} without the core root or the schema barrel`, () => {
      const entryUrl = pathToFileURL(resolve(client.dist, entry)).href;
      const coreDist = pathToFileURL(core.dist).href;
      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          [
            "import { registerHooks } from 'node:module';",
            `const barrels = new Set(['${coreDist}/index.js', '${coreDist}/schemas/index.js']);`,
            "const heavy = new Set(['@bendyline/gezel', '@bendyline/gezel/schemas']);",
            'const seen = [];',
            'registerHooks({',
            '  resolve(specifier, context, nextResolve) {',
            '    const resolved = nextResolve(specifier, context);',
            '    if (heavy.has(specifier) || barrels.has(resolved.url)) seen.push(specifier);',
            '    return resolved;',
            '  },',
            '});',
            `await import(${JSON.stringify(entryUrl)});`,
            "if (seen.length > 0) throw new Error('loaded at import: ' + [...new Set(seen)].join(', '));",
          ].join('\n'),
        ],
        { cwd: client.path, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      );
      expect(
        result.status,
        [result.error?.stack, result.stderr, result.stdout].filter(Boolean).join('\n'),
      ).toBe(0);
    });
  }
});
