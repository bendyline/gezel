#!/usr/bin/env node
/**
 * Build the Linux bundle the Harbor adapter (gezel_agent.py) installs into
 * each task container: Node plus an npm install of this checkout's Gezel CLI,
 * as one tar.gz that unpacks to /opt/gezel.
 *
 * WHY A BUNDLE: an npm install of the CLI is about 1 GB of packages with
 * native prebuilds chosen for the platform. Doing it in every trial is slow,
 * needs the network during setup, and lets a registry hiccup fail a trial
 * that has nothing to do with Gezel. The bundle is built once, in a Linux
 * container of the target architecture (so npm picks Linux prebuilds), from
 * tarballs packed from this checkout (so it runs the code you have, not the
 * last npm release).
 *
 * Usage, from the repository root, after `pnpm build`:
 *   node evals/harbor/build-bundle.mjs                 # x64 and arm64
 *   node evals/harbor/build-bundle.mjs --arch x64      # or arm64
 *   node evals/harbor/build-bundle.mjs --skip-pack     # reuse the packed tarballs
 *
 * Both by default: most Terminal-Bench images are amd64, but a multi-arch one
 * runs natively on Apple silicon and the adapter then installs the arm64
 * bundle. Rebuilding only x64 left hf-model-inference on an arm64 bundle a day
 * older, whose CLI refused `--server-type` (2026-12-08). Both are built from
 * one pack.
 *
 * Output: evals/harbor/.cache/gezel-linux-<arch>.tar.gz
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const cache = join(here, '.cache');
const NODE_IMAGE = 'node:24-bookworm-slim';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited ${result.status ?? result.signal}`);
  }
  return result;
}

/** The workspace packages the CLI needs, found through their `@bendyline/*` dependencies. */
function cliClosure() {
  const packagesDir = join(repo, 'packages');
  const byName = new Map();
  for (const dir of readdirSync(packagesDir)) {
    const manifest = join(packagesDir, dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    byName.set(pkg.name, { dir: join(packagesDir, dir), pkg });
  }
  const seen = new Set();
  const queue = ['@bendyline/gezel-cli'];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name) || !byName.has(name)) continue;
    seen.add(name);
    const { pkg } = byName.get(name);
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(pkg[field] ?? {})) {
        if (byName.has(dep) && !seen.has(dep)) queue.push(dep);
      }
    }
  }
  return [...seen].map((name) => byName.get(name));
}

const archArg = arg('--arch') ?? 'all';
if (archArg !== 'all' && archArg !== 'x64' && archArg !== 'arm64') {
  throw new Error(`--arch must be x64, arm64 or all, not ${archArg}`);
}
const arches = archArg === 'all' ? ['x64', 'arm64'] : [archArg];
const tarballs = join(cache, 'bundle-tarballs');

if (!process.argv.includes('--skip-pack')) {
  rmSync(tarballs, { recursive: true, force: true });
  mkdirSync(tarballs, { recursive: true });
  const packages = cliClosure();
  for (const { dir, pkg } of packages) {
    if (!existsSync(join(dir, 'dist')) && pkg.name !== '@bendyline/gezel-script-stdlib') {
      throw new Error(`${pkg.name} has no dist/: run pnpm build first`);
    }
    console.log(`packing ${pkg.name}`);
    run('pnpm', ['pack', '--pack-destination', tarballs], {
      cwd: dir,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }
  console.log(`packed ${packages.length} packages`);
} else if (!existsSync(tarballs)) {
  throw new Error(`${tarballs} is missing: run without --skip-pack`);
}

mkdirSync(join(cache, 'npm'), { recursive: true });
for (const arch of arches) {
  const platform = arch === 'x64' ? 'linux/amd64' : 'linux/arm64';
  const output = join(cache, `gezel-linux-${arch}.tar.gz`);
  const script = [
    'set -eu',
    'mkdir -p /opt/gezel/cli /opt/gezel/node/bin',
    'cd /opt/gezel/cli',
    `printf '{"name":"gezel-bundle","private":true}\\n' > package.json`,
    'npm install --no-audit --no-fund --omit=dev --loglevel=error /tarballs/*.tgz',
    'cp /usr/local/bin/node /opt/gezel/node/bin/node',
    'node /opt/gezel/cli/node_modules/@bendyline/gezel-cli/dist/bin/gezel.js --version',
    // Written beside the bundle and renamed, so a trial installing meanwhile never reads half of one.
    `tar -czf /out/gezel-linux-${arch}.tar.gz.tmp -C /opt/gezel .`,
    `mv /out/gezel-linux-${arch}.tar.gz.tmp /out/gezel-linux-${arch}.tar.gz`,
  ].join('\n');
  console.log(`installing in ${NODE_IMAGE} (${platform})`);
  run('docker', [
    'run',
    '--rm',
    '--platform',
    platform,
    '-v',
    `${tarballs}:/tarballs:ro`,
    '-v',
    `${cache}:/out`,
    '-v',
    `${join(cache, 'npm')}:/root/.npm`,
    NODE_IMAGE,
    'bash',
    '-c',
    script,
  ]);
  const megabytes = (statSync(output).size / 1024 / 1024).toFixed(0);
  console.log(`wrote ${output} (${megabytes} MB)`);
}
