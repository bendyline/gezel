import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

const metainfoFixture = (release) => `<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>com.bendyline.gezel</id>
  <releases>
    ${release}
  </releases>
</component>
`;

async function writeMetainfo(root, release) {
  const path = join(root, 'packages', 'app', 'assets', 'com.bendyline.gezel.metainfo.xml');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, metainfoFixture(release));
  return path;
}

test('calVerDate reads the day a calendar version names', async () => {
  const { calVerDate, calVerPrefix } = await import('./calver.mjs');
  assert.equal(calVerDate('1.26335.115'), '2026-12-01');
  assert.equal(calVerDate('1.26001.1'), '2026-01-01');
  assert.equal(calVerDate('1.28366.4'), '2028-12-31');
  assert.equal(calVerDate('1.26123'), '2026-05-03');
  // The inverse of the prefix a build stamps today.
  const now = new Date(Date.UTC(2026, 6, 4, 23, 59));
  assert.equal(calVerDate(`${calVerPrefix(now)}.9`), '2026-07-04');
  for (const version of ['1.3.8', '1.26366.1', '1.26000.1', '2.26123.1', 'dev']) {
    assert.equal(calVerDate(version), null, version);
  }
});

test('release stamping updates packages, runtime constant, service metadata, and SBOM', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gezel-version-stamp-'));
  try {
    await mkdir(join(root, 'scripts'), { recursive: true });
    await mkdir(join(root, 'packages', 'app'), { recursive: true });
    await mkdir(join(root, 'packages', 'core', 'src'), { recursive: true });
    await mkdir(join(root, 'packages', 'service'), { recursive: true });
    await mkdir(join(root, 'artifacts'), { recursive: true });

    await Promise.all([
      copyFile(join(here, 'stamp-version.mjs'), join(root, 'scripts', 'stamp-version.mjs')),
      // stamp-version imports it for the shared day-of-year math.
      copyFile(join(here, 'calver.mjs'), join(root, 'scripts', 'calver.mjs')),
      copyFile(
        join(here, 'core-version-stamp.mjs'),
        join(root, 'scripts', 'core-version-stamp.mjs'),
      ),
      copyFile(
        join(here, 'verify-release-version.mjs'),
        join(root, 'scripts', 'verify-release-version.mjs'),
      ),
      // verify-release-version reads the built core entry through it.
      copyFile(join(here, 'core-built-entry.mjs'), join(root, 'scripts', 'core-built-entry.mjs')),
    ]);

    for (const path of [
      join(root, 'package.json'),
      join(root, 'packages', 'app', 'package.json'),
      join(root, 'packages', 'core', 'package.json'),
      join(root, 'packages', 'service', 'package.json'),
    ]) {
      await writeFile(
        path,
        `{
  "name": "fixture",
  "version": "0.0.0",
  "keywords": ["gezel", "ai"],
  "files": ["dist", "!dist/**/*.map"]
}
`,
      );
    }
    await writeFile(
      join(root, 'packages', 'core', 'src', 'browser.ts'),
      "export const BEFORE = true;\nexport const GEZEL_VERSION: string = '0.0.0';\nexport const GEZEL_CONTENT_COMPAT: string = '0.0.0';\n",
    );
    const metainfo = await writeMetainfo(root, '<release version="0.0.0" date="2000-01-01" />');

    const version = '1.26123.45';
    await execFileP(process.execPath, [
      join(root, 'scripts', 'stamp-version.mjs'),
      '--version',
      version,
    ]);

    for (const path of [
      join(root, 'package.json'),
      join(root, 'packages', 'app', 'package.json'),
      join(root, 'packages', 'core', 'package.json'),
      join(root, 'packages', 'service', 'package.json'),
    ]) {
      const source = await readFile(path, 'utf8');
      const pkg = JSON.parse(source);
      assert.equal(pkg.version, version);
      assert.equal(
        source,
        `{
  "name": "fixture",
  "version": "${version}",
  "keywords": ["gezel", "ai"],
  "files": ["dist", "!dist/**/*.map"]
}
`,
      );
    }
    const stampedCore = await readFile(join(root, 'packages', 'core', 'src', 'browser.ts'), 'utf8');
    assert.match(stampedCore, /GEZEL_VERSION: string = '1\.26123\.45'/);
    // The Electron scheme is already the calendar line, so both constants take
    // the same value here. Stamped explicitly all the same: an npm release sets
    // them to different things, and a build left on the '0.0.0' sentinel would
    // treat every content floor as a dev build and gate nothing.
    assert.match(stampedCore, /GEZEL_CONTENT_COMPAT: string = '1\.26123\.45'/);
    // AppStream clients show this as the installed version; the date is the
    // day the version names, not the day the job ran.
    assert.equal(
      await readFile(metainfo, 'utf8'),
      metainfoFixture('<release version="1.26123.45" date="2026-05-03" />'),
    );

    const serviceMeta = join(root, 'service-bundle.meta.json');
    const sbom = join(root, 'artifacts', 'gezel.cdx.json');
    await writeFile(serviceMeta, JSON.stringify({ version }));
    await writeFile(
      sbom,
      JSON.stringify({
        metadata: {
          component: {
            version,
            'bom-ref': `pkg:npm/gezel@${version}`,
          },
        },
      }),
    );

    await execFileP(
      process.execPath,
      [
        join(root, 'scripts', 'verify-release-version.mjs'),
        '--version',
        version,
        '--service-meta',
        'service-bundle.meta.json',
        '--sbom',
        'artifacts/gezel.cdx.json',
      ],
      { cwd: root },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('--print computes a release version without mutating the checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gezel-version-print-'));
  try {
    await mkdir(join(root, 'scripts'), { recursive: true });
    await copyFile(join(here, 'stamp-version.mjs'), join(root, 'scripts', 'stamp-version.mjs'));
    await copyFile(join(here, 'calver.mjs'), join(root, 'scripts', 'calver.mjs'));
    await copyFile(
      join(here, 'core-version-stamp.mjs'),
      join(root, 'scripts', 'core-version-stamp.mjs'),
    );
    const { stdout } = await execFileP(process.execPath, [
      join(root, 'scripts', 'stamp-version.mjs'),
      '--inc',
      '7',
      '--print',
    ]);
    assert.match(stdout.trim(), /^1\.\d{5}\.7$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a missing runtime version declaration does not partially stamp package files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gezel-version-atomic-'));
  try {
    await mkdir(join(root, 'scripts'), { recursive: true });
    await mkdir(join(root, 'packages', 'app'), { recursive: true });
    await mkdir(join(root, 'packages', 'core', 'src'), { recursive: true });
    await mkdir(join(root, 'packages', 'service'), { recursive: true });
    await copyFile(join(here, 'stamp-version.mjs'), join(root, 'scripts', 'stamp-version.mjs'));
    await copyFile(join(here, 'calver.mjs'), join(root, 'scripts', 'calver.mjs'));
    await copyFile(
      join(here, 'core-version-stamp.mjs'),
      join(root, 'scripts', 'core-version-stamp.mjs'),
    );

    const paths = [
      join(root, 'package.json'),
      join(root, 'packages', 'app', 'package.json'),
      join(root, 'packages', 'core', 'package.json'),
      join(root, 'packages', 'service', 'package.json'),
    ];
    for (const path of paths) {
      await writeFile(path, `${JSON.stringify({ name: 'fixture', version: '0.0.0' }, null, 2)}\n`);
    }
    await writeFile(
      join(root, 'packages', 'core', 'src', 'browser.ts'),
      'export const WRONG_CONSTANT = true;\n',
    );

    await assert.rejects(
      execFileP(process.execPath, [
        join(root, 'scripts', 'stamp-version.mjs'),
        '--version',
        '1.26123.45',
      ]),
    );
    for (const path of paths) {
      expectVersion(await readFile(path, 'utf8'), '0.0.0');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a missing content-compat declaration does not partially stamp package files', async () => {
  // The same all-or-nothing contract as the version constant. Half-stamping
  // here would ship a release whose floors compare against '0.0.0' — the dev
  // sentinel — silently disabling content gating for everyone on that build.
  const root = await mkdtemp(join(tmpdir(), 'gezel-version-compat-'));
  try {
    await mkdir(join(root, 'scripts'), { recursive: true });
    await mkdir(join(root, 'packages', 'app'), { recursive: true });
    await mkdir(join(root, 'packages', 'core', 'src'), { recursive: true });
    await mkdir(join(root, 'packages', 'service'), { recursive: true });
    await copyFile(join(here, 'stamp-version.mjs'), join(root, 'scripts', 'stamp-version.mjs'));
    await copyFile(join(here, 'calver.mjs'), join(root, 'scripts', 'calver.mjs'));
    await copyFile(
      join(here, 'core-version-stamp.mjs'),
      join(root, 'scripts', 'core-version-stamp.mjs'),
    );

    const paths = [
      join(root, 'package.json'),
      join(root, 'packages', 'app', 'package.json'),
      join(root, 'packages', 'core', 'package.json'),
      join(root, 'packages', 'service', 'package.json'),
    ];
    for (const path of paths) {
      await writeFile(path, `${JSON.stringify({ name: 'fixture', version: '0.0.0' }, null, 2)}\n`);
    }
    await writeFile(
      join(root, 'packages', 'core', 'src', 'browser.ts'),
      "export const GEZEL_VERSION = '0.0.0';\n",
    );

    await assert.rejects(
      execFileP(process.execPath, [
        join(root, 'scripts', 'stamp-version.mjs'),
        '--version',
        '1.26123.45',
      ]),
    );
    for (const path of paths) {
      expectVersion(await readFile(path, 'utf8'), '0.0.0');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a metainfo without one release entry does not partially stamp package files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gezel-version-metainfo-'));
  try {
    await mkdir(join(root, 'scripts'), { recursive: true });
    await mkdir(join(root, 'packages', 'app'), { recursive: true });
    await mkdir(join(root, 'packages', 'core', 'src'), { recursive: true });
    await mkdir(join(root, 'packages', 'service'), { recursive: true });
    await copyFile(join(here, 'stamp-version.mjs'), join(root, 'scripts', 'stamp-version.mjs'));
    await copyFile(join(here, 'calver.mjs'), join(root, 'scripts', 'calver.mjs'));
    await copyFile(
      join(here, 'core-version-stamp.mjs'),
      join(root, 'scripts', 'core-version-stamp.mjs'),
    );

    const paths = [
      join(root, 'package.json'),
      join(root, 'packages', 'app', 'package.json'),
      join(root, 'packages', 'core', 'package.json'),
      join(root, 'packages', 'service', 'package.json'),
    ];
    for (const path of paths) {
      // The stamper matches a formatted `"version": "…",` line, so version
      // must not be the last key.
      await writeFile(
        path,
        `${JSON.stringify({ name: 'fixture', version: '0.0.0', private: true }, null, 2)}\n`,
      );
    }
    const coreSource =
      "export const GEZEL_VERSION: string = '0.0.0';\nexport const GEZEL_CONTENT_COMPAT: string = '0.0.0';\n";
    await writeFile(join(root, 'packages', 'core', 'src', 'browser.ts'), coreSource);

    for (const release of [
      '',
      '<release version="1.0.0" date="2026-01-01" />\n    <release version="0.9.0" date="2025-01-01" />',
    ]) {
      await writeMetainfo(root, release);
      await assert.rejects(
        execFileP(process.execPath, [
          join(root, 'scripts', 'stamp-version.mjs'),
          '--version',
          '1.26123.45',
        ]),
        /exactly one <release/,
      );
      for (const path of paths) {
        expectVersion(await readFile(path, 'utf8'), '0.0.0');
      }
      assert.equal(
        await readFile(join(root, 'packages', 'core', 'src', 'browser.ts'), 'utf8'),
        coreSource,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function expectVersion(source, version) {
  assert.equal(JSON.parse(source).version, version);
}
