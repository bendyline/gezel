import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const builderPath = require.resolve('../scripts/build-installer-security.cjs');
const beforePackPath = require.resolve('../scripts/before-pack.cjs');

interface InstallerSecurity {
  appCopyright(now?: Date): string;
  compileInstallerSecurity(outFile?: string): string;
  findCompiler(env?: Record<string, string | undefined>): string | null;
  versionAttributesSource(version: string, copyright: string): string;
}
type BeforePack = (context: {
  electronPlatformName: string;
  packager?: { info: { appDir: string } };
}) => Promise<void>;

const builder = require(builderPath) as InstallerSecurity;

// before-pack.cjs binds the compiler when it loads, so load a fresh copy
// against a stand-in rather than ever running csc from here.
function beforePackWith(compile: InstallerSecurity['compileInstallerSecurity']): BeforePack {
  const original = builder.compileInstallerSecurity;
  builder.compileInstallerSecurity = compile;
  delete require.cache[beforePackPath];
  try {
    return require(beforePackPath) as BeforePack;
  } finally {
    builder.compileInstallerSecurity = original;
    delete require.cache[beforePackPath];
  }
}

describe('beforePack', () => {
  // The Developer ID, MAS and Linux builds load the same hook: compiling there
  // would fail every non-Windows release, since csc exists only on Windows.
  it('compiles the permission helper for Windows targets only', async () => {
    const calls: unknown[][] = [];
    const beforePack = beforePackWith((...args) => {
      calls.push(args);
      return 'gezel-acl.exe';
    });
    for (const platform of ['darwin', 'mas', 'linux']) {
      await beforePack({ electronPlatformName: platform });
    }
    expect(calls).toEqual([]);

    await beforePack({ electronPlatformName: 'win32' });
    expect(calls).toEqual([[]]);
  });

  it('fails the build when the helper does not compile', async () => {
    const beforePack = beforePackWith(() => {
      throw new Error('[installer-security] csc exited 1');
    });
    await expect(beforePack({ electronPlatformName: 'win32' })).rejects.toThrow('csc exited 1');
  });

  // The maps themselves never ship, so a staged web file's comment would
  // point at nothing. The Electron entry keeps its own for local builds.
  it('strips sourcemap comments from the staged web builds on every platform', async () => {
    const appDir = mkdtempSync(join(tmpdir(), 'gezel-before-pack-'));
    try {
      const comment = '\n//# sourceMappingURL=file.js.map\n';
      const files = {
        ui: join(appDir, 'dist', 'ui', 'assets', 'index-abc.js'),
        office: join(appDir, 'dist', 'office', 'assets', 'pane-abc.js'),
        main: join(appDir, 'dist', 'main.js'),
      };
      for (const file of Object.values(files)) {
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, `export const ready = true;${comment}`);
      }
      const beforePack = beforePackWith(() => 'gezel-acl.exe');
      await beforePack({ electronPlatformName: 'linux', packager: { info: { appDir } } });

      expect(readFileSync(files.ui, 'utf8')).toBe('export const ready = true;\n');
      expect(readFileSync(files.office, 'utf8')).toBe('export const ready = true;\n');
      expect(readFileSync(files.main, 'utf8')).toContain('sourceMappingURL=');
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  });
});

describe('findCompiler', () => {
  it('prefers the 64-bit .NET Framework compiler and falls back to the 32-bit one', () => {
    const windows = mkdtempSync(join(tmpdir(), 'gezel-csc-'));
    try {
      const compiler = (framework: string) =>
        join(windows, 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe');
      expect(builder.findCompiler({ SystemRoot: windows })).toBeNull();

      mkdirSync(join(compiler('Framework'), '..'), { recursive: true });
      writeFileSync(compiler('Framework'), '');
      expect(builder.findCompiler({ SystemRoot: windows })).toBe(compiler('Framework'));
      expect(builder.findCompiler({ windir: windows })).toBe(compiler('Framework'));

      mkdirSync(join(compiler('Framework64'), '..'), { recursive: true });
      writeFileSync(compiler('Framework64'), '');
      expect(builder.findCompiler({ SystemRoot: windows })).toBe(compiler('Framework64'));
    } finally {
      rmSync(windows, { recursive: true, force: true });
    }
  });
});

// v1.27002.121 was built in January 2027 and its Windows file details said 2026.
describe('the copyright line', () => {
  it('carries the year of the build, in the helper and in the app', () => {
    expect(builder.appCopyright(new Date(2027, 0, 2))).toBe('Copyright © 2027 Bendyline LLC');
    // electron-builder writes the same line itself, unless its config names one.
    const config = readFileSync(new URL('../electron-builder.yml', import.meta.url), 'utf8');
    expect(config).not.toMatch(/^copyright:/m);
  });
});

describe('versionAttributesSource', () => {
  it('pads the release version to a Windows file version and keeps it as the product version', () => {
    const source = builder.versionAttributesSource('1.26335.115', 'Copyright © 2026 Bendyline LLC');
    expect(source).toContain('[assembly: AssemblyFileVersion("1.26335.115.0")]');
    expect(source).toContain('[assembly: AssemblyVersion("1.26335.115.0")]');
    expect(source).toContain('[assembly: AssemblyInformationalVersion("1.26335.115")]');
    expect(source).toContain('[assembly: AssemblyCopyright("Copyright © 2026 Bendyline LLC")]');
  });

  // GezelAcl.cs declares these itself; declaring them twice fails csc.
  it('leaves the fixed title, description, company and product to GezelAcl.cs', () => {
    const source = builder.versionAttributesSource('1.3.8', 'Copyright');
    for (const attribute of [
      'AssemblyTitle',
      'AssemblyDescription',
      'AssemblyCompany',
      'AssemblyProduct',
    ]) {
      expect(source).not.toContain(attribute);
    }
  });

  it('escapes the copyright as a C# string', () => {
    expect(builder.versionAttributesSource('1.3.8', 'A "B" \\ C')).toContain(
      '[assembly: AssemblyCopyright("A \\"B\\" \\\\ C")]',
    );
  });

  it('refuses a version Windows cannot hold', () => {
    expect(() => builder.versionAttributesSource('1.70000.1', 'c')).toThrow(/Windows file version/);
    expect(() => builder.versionAttributesSource('dev', 'c')).toThrow(/Windows file version/);
  });
});

it.skipIf(process.platform === 'win32')('refuses to build the Windows helper off Windows', () => {
  expect(() => builder.compileInstallerSecurity(join(tmpdir(), 'gezel-acl.exe'))).toThrow(
    /package Windows targets on Windows/,
  );
});
