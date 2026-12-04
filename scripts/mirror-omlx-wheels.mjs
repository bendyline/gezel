#!/usr/bin/env node
/**
 * mirror-omlx-wheels.mjs — keep Gezel's copy of the oMLX wheels.
 *
 * The Mac engine installs oMLX from a wheel pinned by file name and SHA-256
 * (packages/inference/src/providers/mlx/venv.ts). It tries Gezel's copy on the
 * `omlx-v<version>` release of bendyline/gezel first and the publisher's
 * release (jundot/omlx) second, so new installs keep working if the
 * publisher's release disappears. This script makes that copy.
 *
 *   node scripts/mirror-omlx-wheels.mjs             # download and verify only
 *   node scripts/mirror-omlx-wheels.mjs --publish   # also create/upload the release
 *
 * It downloads every pinned wheel from the publisher, checks each against the
 * digest in venv.ts, and with --publish uploads the files unchanged with `gh`
 * (which must be signed in with write access to bendyline/gezel), then
 * downloads them back from the copy and checks them again. The wheels carry
 * oMLX's Apache-2.0 LICENSE inside, so a byte-identical copy meets its terms.
 * Run it again after every oMLX bump.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VENV_PATH = join(repoRoot, 'packages', 'inference', 'src', 'providers', 'mlx', 'venv.ts');
const REPO = 'bendyline/gezel';
const run = promisify(execFile);

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/**
 * The pinned version and wheels, read from venv.ts so the two can never
 * disagree. Returns `{ version, wheels: [{ python, file, sha256 }] }`.
 */
export function parseOmlxPins(source) {
  const version = /export const OMLX_VERSION = '([^']+)'/.exec(source)?.[1];
  if (!version) throw new Error('OMLX_VERSION not found in venv.ts');
  const wheels = [...source.matchAll(/\{ python: '(\d+\.\d+)', sha256: '([0-9a-f]{64})' \}/g)].map(
    ([, python, digest]) => {
      const tag = `cp${python.replace('.', '')}`;
      return {
        python,
        file: `omlx-${version}-${tag}-${tag}-macosx_15_0_universal2.whl`,
        sha256: digest,
      };
    },
  );
  if (wheels.length === 0) throw new Error('no oMLX wheel digests found in venv.ts');
  return { version, wheels };
}

export const upstreamBase = (version) =>
  `https://github.com/jundot/omlx/releases/download/v${version}`;
export const mirrorTag = (version) => `omlx-v${version}`;
export const mirrorBase = (version) =>
  `https://github.com/${REPO}/releases/download/${mirrorTag(version)}`;

async function download(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function releaseExists(tag) {
  try {
    await run('gh', ['release', 'view', tag, '--repo', REPO]);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const publish = process.argv.includes('--publish');
  const { version, wheels } = parseOmlxPins(await readFile(VENV_PATH, 'utf8'));
  const work = await mkdtemp(join(tmpdir(), 'gezel-omlx-wheels-'));
  try {
    const paths = [];
    for (const wheel of wheels) {
      const bytes = await download(`${upstreamBase(version)}/${wheel.file}`);
      const got = sha256(bytes);
      if (got !== wheel.sha256) {
        throw new Error(`${wheel.file}: publisher's file is ${got}, venv.ts pins ${wheel.sha256}`);
      }
      const path = join(work, wheel.file);
      await writeFile(path, bytes);
      paths.push(path);
      console.log(`verified ${wheel.file} (${(bytes.length / 1024 ** 2).toFixed(1)} MB)`);
    }
    if (!publish) {
      console.log(`\nAll ${wheels.length} wheels match. Rerun with --publish to upload them.`);
      return;
    }

    const tag = mirrorTag(version);
    if (await releaseExists(tag)) {
      await run('gh', ['release', 'upload', tag, ...paths, '--clobber', '--repo', REPO]);
      console.log(`uploaded to the existing ${tag} release`);
    } else {
      const notes = [
        `Unmodified copies of the oMLX ${version} wheels (Apache-2.0, https://github.com/jundot/omlx).`,
        "Gezel's Mac engine installs from here first and from the publisher's release second,",
        'checking each file against the SHA-256 pinned in packages/inference/src/providers/mlx/venv.ts.',
        'Each wheel carries the oMLX LICENSE.',
      ].join(' ');
      await run('gh', [
        'release',
        'create',
        tag,
        ...paths,
        '--repo',
        REPO,
        '--title',
        `oMLX ${version} wheels`,
        '--notes',
        notes,
        '--latest=false',
      ]);
      console.log(`created the ${tag} release`);
    }

    for (const wheel of wheels) {
      const got = sha256(await download(`${mirrorBase(version)}/${wheel.file}`));
      if (got !== wheel.sha256) throw new Error(`${wheel.file}: Gezel's copy is ${got}`);
    }
    console.log(`\nGezel's copy serves all ${wheels.length} wheels: ${mirrorBase(version)}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
