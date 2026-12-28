#!/usr/bin/env node
/**
 * Publish the release to npm: every package in published-packages.mjs whose
 * checkout version is not on the registry yet, each one after the siblings it
 * pins, once multi-semantic-release has versioned, tagged and committed the
 * whole release.
 *
 * WHY THIS IS NOT A semantic-release PUBLISH STEP. It was one until run
 * 49309236229 (2026-12-14) left npm half-published, in three ways:
 *
 *   1. One transient failure ended every publish in flight. Rekor took longer
 *      than sigstore's 5 s client timeout to record script-stdlib's
 *      provenance; the client retried, Rekor answered 409 "an equivalent
 *      entry already exists" about the entry it had just written, and pnpm
 *      cannot take that as success (sigstore hardcodes `fetchOnConflict:
 *      false`). multi-semantic-release exited and killed six concurrent
 *      `pnpm publish` children with it.
 *   2. It published in its own order, not dependency order: `gezel-mcp` and
 *      `gezeld` went out pinned to @bendyline/gezel-mcp and -service 1.3.11,
 *      which never published, so `npx gezel-mcp` stopped installing.
 *   3. semantic-release pushes a package's tag before it publishes, and the
 *      next run computes versions from tags, so no later run went back for
 *      the versions that were tagged but never reached npm.
 *
 * So semantic-release now only versions, changelogs, commits and tags, and
 * this script publishes afterwards, from the committed tree:
 *
 *   - Dependencies before dependents, along every edge a consumer's install
 *     follows (dependencies, optional and peer). When a publish fails,
 *     everything already on npm still installs.
 *   - The commands people run (`entryPoint` in published-packages.mjs) only
 *     once everything they install is live. npm scans a version before anyone
 *     can install it, and the scan's length varies by package, so publishing
 *     in order does not make versions appear in order: gezel-cli@1.0.17 was
 *     live 80 minutes before the service it pins (run 52251531934), and
 *     `npx gezel-cli` had nothing to install.
 *   - Only what npm lacks. A release is finished when every published
 *     package's checkout version is on npm, so running this again (a
 *     re-run of the job, or the next release) finishes a partial one.
 *   - Transient failures are retried, after checking whether the failed
 *     attempt landed anyway. A new attempt signs its provenance with a new
 *     key, so the Rekor conflict above does not repeat.
 *
 * pnpm rewrites each `workspace:*` to the sibling's version on disk, and by
 * now every sibling carries its final version, so the published pins are
 * exactly the versions this release committed.
 *
 * Auth is npm Trusted Publishing (OIDC): there is no NPM_TOKEN. pnpm performs
 * the exchange, which needs `id-token: write` and setup-node's
 * `registry-url: https://registry.npmjs.org` (see publish-npm.yml).
 *
 * Usage:
 *   node scripts/publish-npm-release.mjs            publish what npm lacks
 *   node scripts/publish-npm-release.mjs --dry-run  print the plan only
 *
 * Env:
 *   GEZEL_RELEASE_DRY_RUN=1  same as --dry-run
 *   GITHUB_OUTPUT            receives `published` and `pending`, JSON arrays of names
 *   GITHUB_STEP_SUMMARY      receives the plan and what happened to it
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { coreEntryPath, readCoreBuiltEntry } from './core-built-entry.mjs';
import { spawnPnpm } from './pnpm-cli.mjs';
import { PUBLISHED_PACKAGES, readPublishedManifest } from './published-packages.mjs';
import {
  REGISTRY_AVAILABILITY_TIMEOUT_MS,
  REGISTRY_RETRY_DELAY_MS,
} from './verify-published-npm-release.mjs';
import { readWorkspaceManifests } from './workspace-dependencies.mjs';

const REGISTRY = 'https://registry.npmjs.org';
const CORE_NAME = '@bendyline/gezel';

/** The edges a consumer's install follows; devDependencies never install. */
export const INSTALL_DEPENDENCY_FIELDS = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
];

export const PUBLISH_ARGS = ['publish', '--no-git-checks', '--access', 'public', '--provenance'];
export const PUBLISH_ATTEMPTS = 3;
export const RETRY_DELAYS_MS = [30_000, 90_000];
/** The service tarball is the largest; a healthy publish of it takes a minute or two. */
export const PUBLISH_ATTEMPT_TIMEOUT_MS = 20 * 60_000;
const OUTPUT_TAIL_CHARS = 64 * 1024;
const WAIT_REPORT_INTERVAL_MS = 5 * 60_000;

/** Local packages `manifest` asks a consumer's install to bring along. */
export function localInstallDependencies(manifest, localNames) {
  const dependencies = new Set();
  for (const field of INSTALL_DEPENDENCY_FIELDS) {
    for (const name of Object.keys(manifest[field] ?? {})) {
      if (name !== manifest.name && localNames.has(name)) dependencies.add(name);
    }
  }
  return [...dependencies];
}

/**
 * The packages in publishing order: each after every listed sibling it pins
 * for consumers, and otherwise in the order given (build order).
 *
 * @template {{ manifest: { name: string } }} T
 * @param {T[]} packages
 * @returns {T[]}
 */
export function publishOrder(packages) {
  const names = new Set(packages.map(({ manifest }) => manifest.name));
  const remaining = [...packages];
  const placed = new Set();
  const ordered = [];
  while (remaining.length > 0) {
    const index = remaining.findIndex(({ manifest }) =>
      localInstallDependencies(manifest, names).every((name) => placed.has(name)),
    );
    if (index === -1) {
      throw new Error(
        `published packages pin each other in a cycle: ${remaining.map(({ manifest }) => manifest.name).join(', ')}`,
      );
    }
    const [next] = remaining.splice(index, 1);
    ordered.push(next);
    placed.add(next.manifest.name);
  }
  return ordered;
}

/** Every listed package that installing `pkg` brings along, at any depth. */
export function installClosure(pkg, packages) {
  const byName = new Map(packages.map((entry) => [entry.manifest.name, entry]));
  const names = new Set(byName.keys());
  const closure = new Set();
  const visit = ({ manifest }) => {
    for (const name of localInstallDependencies(manifest, names)) {
      if (closure.has(name)) continue;
      closure.add(name);
      visit(byName.get(name));
    }
  };
  visit(pkg);
  return [...closure].map((name) => byName.get(name));
}

/**
 * Refuse a release that could never install: a published package that is
 * private, or that pins a workspace package npm will never receive.
 */
export function assertPublishable(packages, workspaceNames) {
  const published = new Set(packages.map(({ manifest }) => manifest.name));
  const problems = [];
  for (const { dir, manifest } of packages) {
    if (manifest.private) {
      problems.push(`packages/${dir} is listed in published-packages.mjs but is private`);
    }
    for (const name of localInstallDependencies(manifest, workspaceNames)) {
      if (!published.has(name)) {
        problems.push(`${manifest.name} pins ${name}, which is not published to npm`);
      }
    }
  }
  if (problems.length > 0) throw new Error(problems.join('\n'));
}

/**
 * Whether `name@version` is on the registry. A version npm is still scanning
 * can read as absent; publishing it again then fails as already published,
 * which {@link classifyPublishFailure} counts as success.
 */
export async function versionOnNpm({
  name,
  version,
  fetch: fetchImpl = fetch,
  sleep = delay,
  attempts = 3,
}) {
  const url = `${REGISTRY}/${name.replace('/', '%2f')}/${encodeURIComponent(version)}`;
  let problem = 'no answer';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, { headers: { accept: 'application/json' } });
      if (response.status === 200) return true;
      if (response.status === 404) return false;
      problem = `HTTP ${response.status}`;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (attempt < attempts) await sleep(5_000 * attempt);
  }
  throw new Error(`could not ask the registry whether ${name}@${version} exists: ${problem}`);
}

/**
 * Whether an install can resolve `name@version` yet. Reads the abbreviated
 * document npm itself installs from, which lists a version only once npm has
 * finished scanning it.
 */
export async function versionInstallable({ name, version, fetch: fetchImpl = fetch }) {
  const response = await fetchImpl(`${REGISTRY}/${name.replace('/', '%2f')}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json', 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
  const { versions } = await response.json();
  return Object.hasOwn(versions ?? {}, version);
}

/**
 * Wait until npm serves every one of `packages`. A registry error counts as
 * not yet: the next poll asks again.
 *
 * @param {{
 *   packages: { manifest: { name: string, version: string } }[],
 *   isInstallable: (name: string, version: string) => Promise<boolean>,
 *   deadline: number,
 *   sleep?: (ms: number) => Promise<unknown>,
 *   now?: () => number,
 *   log?: (message: string) => void,
 *   retryDelayMs?: number,
 * }} input
 */
export async function waitUntilInstallable({
  packages,
  isInstallable,
  deadline,
  sleep = delay,
  now = Date.now,
  log = console.log,
  retryDelayMs = REGISTRY_RETRY_DELAY_MS,
}) {
  const startedAt = now();
  let waiting = packages;
  let reported = { count: 0, at: startedAt };
  for (;;) {
    const ready = await Promise.all(
      waiting.map(({ manifest }) =>
        isInstallable(manifest.name, manifest.version).catch(() => false),
      ),
    );
    waiting = waiting.filter((_, index) => !ready[index]);
    if (waiting.length === 0) return;

    const specs = waiting.map(({ manifest }) => `${manifest.name}@${manifest.version}`).join(', ');
    const at = now();
    const waitedMinutes = Math.round((at - startedAt) / 60_000);
    if (at >= deadline) {
      throw new Error(
        `npm accepted ${specs} but had not made it installable after ${waitedMinutes} minutes`,
      );
    }
    if (waiting.length !== reported.count || at - reported.at >= WAIT_REPORT_INTERVAL_MS) {
      log(`publish-npm-release: waiting for npm to release ${specs} (${waitedMinutes} min so far)`);
      reported = { count: waiting.length, at };
    }
    await sleep(Math.min(retryDelayMs, deadline - at));
  }
}

const ALREADY_PUBLISHED = [
  /cannot publish over (?:the )?previously published version/i,
  /\bEPUBLISHCONFLICT\b/,
];
// Auth, permission and validation answers. A retry gets the same answer, so
// say so at once instead of after two backoffs.
const PERMANENT = [
  /\bENONPMTOKEN\b|No npm token specified/i,
  /\bENEEDAUTH\b|\bEOTP\b/,
  /\(status 40[0-4]\b|\bE40[0-4]\b/,
  /\(status 422\b|\bE422\b/,
];

/**
 * What a failed `pnpm publish` means for the release.
 * @returns {'already-published' | 'permanent' | 'transient'}
 */
export function classifyPublishFailure(output) {
  if (ALREADY_PUBLISHED.some((pattern) => pattern.test(output))) return 'already-published';
  if (PERMANENT.some((pattern) => pattern.test(output))) return 'permanent';
  return 'transient';
}

/**
 * Publish one package, retrying what a retry can fix.
 *
 * @param {{
 *   name: string,
 *   version: string,
 *   run: () => Promise<{ status: number | null, output: string }>,
 *   versionExists: () => Promise<boolean>,
 *   sleep?: (ms: number) => Promise<unknown>,
 *   log?: (message: string) => void,
 *   attempts?: number,
 *   retryDelaysMs?: number[],
 * }} input
 * @returns {Promise<'published' | 'already-published'>}
 */
export async function publishPackage({
  name,
  version,
  run,
  versionExists,
  sleep = delay,
  log = console.log,
  attempts = PUBLISH_ATTEMPTS,
  retryDelaysMs = RETRY_DELAYS_MS,
}) {
  const spec = `${name}@${version}`;
  for (let attempt = 1; ; attempt += 1) {
    log(`publish-npm-release: publishing ${spec} (attempt ${attempt} of ${attempts})`);
    const { status, output } = await run();
    if (status === 0) return 'published';

    const failure = classifyPublishFailure(output);
    if (failure === 'already-published') {
      log(`publish-npm-release: ${spec} is already on npm`);
      return 'already-published';
    }
    if (failure === 'permanent') {
      throw new Error(`pnpm publish ${spec} failed (exit ${status}) in a way a retry cannot fix`);
    }
    // The registry may have taken the tarball before the error, the way Rekor
    // took the provenance entry it then reported as a conflict.
    if (await versionExists().catch(() => false)) {
      log(`publish-npm-release: ${spec} reached npm despite the error`);
      return 'published';
    }
    if (attempt >= attempts) {
      throw new Error(`pnpm publish ${spec} failed ${attempts} times (last exit ${status})`);
    }
    const waitMs = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)];
    log(`publish-npm-release: ${spec} failed (exit ${status}); retrying in ${waitMs / 1000}s`);
    await sleep(waitMs);
  }
}

/**
 * Publish what npm lacks, in order, stopping at the first package that will
 * not go out: anything after it may pin it. An entry point first waits, through
 * `waitForInstallable`, for everything it installs.
 *
 * @param {{
 *   packages: { dir: string, manifest: Record<string, any>, entryPoint?: boolean }[],
 *   workspaceNames: Set<string>,
 *   versionExists: (name: string, version: string) => Promise<boolean>,
 *   publishOne: (pkg: { dir: string, manifest: Record<string, any> }) => Promise<string>,
 *   waitForInstallable: (packages: { manifest: Record<string, any> }[]) => Promise<void>,
 *   prepareCore?: (version: string) => void,
 *   dryRun?: boolean,
 *   log?: (message: string) => void,
 * }} input
 */
export async function publishRelease({
  packages,
  workspaceNames,
  versionExists,
  publishOne,
  waitForInstallable,
  prepareCore = () => {},
  dryRun = false,
  log = console.log,
}) {
  assertPublishable(packages, workspaceNames);
  const ordered = publishOrder(packages);
  const present = await Promise.all(
    ordered.map(({ manifest }) => versionExists(manifest.name, manifest.version)),
  );
  const pending = ordered.filter((_, index) => !present[index]);
  const published = [];
  const result = { pending, published, failed: null, notAttempted: [] };

  if (pending.length === 0) {
    log(
      `publish-npm-release: all ${ordered.length} packages are on npm at their checkout versions`,
    );
    return result;
  }
  log(
    `publish-npm-release: ${pending.length} of ${ordered.length} packages are not on npm yet, in publishing order:`,
  );
  for (const { manifest } of pending) log(`  ${manifest.name}@${manifest.version}`);
  if (dryRun) {
    log('publish-npm-release: [dry run] publishing nothing');
    return result;
  }

  for (const [index, pkg] of pending.entries()) {
    try {
      if (pkg.entryPoint) await waitForInstallable(installClosure(pkg, packages));
      if (pkg.manifest.name === CORE_NAME) prepareCore(pkg.manifest.version);
      await publishOne(pkg);
      published.push(pkg);
    } catch (error) {
      result.failed = { pkg, error };
      result.notAttempted = pending.slice(index + 1);
      return result;
    }
  }
  return result;
}

/** One `pnpm publish` attempt, streamed to this process and kept for classifying. */
export function runPnpmPublish({ cwd, env, timeoutMs = PUBLISH_ATTEMPT_TIMEOUT_MS }) {
  return new Promise((settle) => {
    let output = '';
    let timedOut = false;
    let settled = false;
    const finish = (status, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle({ status, output: `${output}${extra}` });
    };
    const keep = (chunk, stream) => {
      stream.write(chunk);
      output = `${output}${chunk}`.slice(-OUTPUT_TAIL_CHARS);
    };

    let child;
    try {
      child = spawnPnpm(PUBLISH_ARGS, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      settle({ status: null, output: `could not start pnpm: ${error.message}` });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
    }, timeoutMs);
    child.stdout.on('data', (chunk) => keep(chunk, process.stdout));
    child.stderr.on('data', (chunk) => keep(chunk, process.stderr));
    child.on('error', (error) => finish(null, `\n${error.message}`));
    child.on('close', (status) =>
      finish(
        status,
        timedOut ? `\npnpm publish did not finish within ${timeoutMs / 60_000} minutes` : '',
      ),
    );
  });
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether core's built entry already reports `version` as GEZEL_VERSION. */
export function coreBuildCarries(repoRoot, version) {
  const built = readCoreBuiltEntry(coreEntryPath(repoRoot));
  return new RegExp(`GEZEL_VERSION\\s*=\\s*["']${escapeRegExp(version)}["']`).test(built);
}

function writeGitHubOutputs(env, result, dryRun) {
  const names = (list) => JSON.stringify(list.map(({ manifest }) => manifest.name));
  if (env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      `published=${names(result.published)}\npending=${names(result.pending)}\n`,
    );
  }
  if (!env.GITHUB_STEP_SUMMARY) return;
  const publishedNames = new Set(result.published.map(({ manifest }) => manifest.name));
  const lines = ['## npm publish', ''];
  if (result.pending.length === 0) {
    lines.push('Every published package was already on npm at its checkout version.');
  } else {
    lines.push('| Package | Version | Outcome |', '| --- | --- | --- |');
    for (const { manifest } of result.pending) {
      let outcome = 'not attempted';
      if (dryRun) outcome = 'would publish';
      else if (publishedNames.has(manifest.name)) outcome = 'published';
      else if (result.failed?.pkg.manifest.name === manifest.name) outcome = 'failed';
      lines.push(`| \`${manifest.name}\` | ${manifest.version} | ${outcome} |`);
    }
  }
  appendFileSync(env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

async function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const env = process.env;
  const dryRun = process.argv.includes('--dry-run') || env.GEZEL_RELEASE_DRY_RUN === '1';
  const packages = PUBLISHED_PACKAGES.map(({ dir, entryPoint }) => ({
    dir,
    entryPoint,
    manifest: readPublishedManifest(repoRoot, dir),
  }));
  const versionExists = (name, version) => versionOnNpm({ name, version });
  // One allowance for every wait in the run, started by the first.
  let waitDeadline;

  const result = await publishRelease({
    packages,
    workspaceNames: readWorkspaceManifests(repoRoot).names,
    versionExists,
    dryRun,
    waitForInstallable(siblings) {
      waitDeadline ??= Date.now() + REGISTRY_AVAILABILITY_TIMEOUT_MS;
      return waitUntilInstallable({
        packages: siblings,
        isInstallable: (name, version) => versionInstallable({ name, version }),
        deadline: waitDeadline,
      });
    },
    prepareCore(version) {
      if (coreBuildCarries(repoRoot, version)) return;
      // Published in a later run than the one that tagged it, so this run's
      // build of core never received the version stamp.
      console.log(`publish-npm-release: stamping ${version} into core's build`);
      const stamped = spawnSync(
        process.execPath,
        [resolve(repoRoot, 'scripts/prepare-package.mjs'), version],
        { cwd: resolve(repoRoot, 'packages/core'), stdio: 'inherit' },
      );
      if (stamped.error || stamped.status !== 0) {
        throw new Error(`could not stamp ${version} into core's build`);
      }
    },
    async publishOne({ dir, manifest }) {
      const cwd = resolve(repoRoot, 'packages', dir);
      // Gezel's own Google sign-in app belongs only in desktop builds: Google
      // forbids publishing its client credentials, and npm is public. A
      // service built with the release secrets set (packages/service/tsup.config.ts)
      // must be rebuilt without them first.
      if (existsSync(resolve(cwd, 'dist', 'builtin-oauth-clients.json'))) {
        throw new Error(
          `${manifest.name} has dist/builtin-oauth-clients.json; rebuild without GEZEL_BUILD_GOOGLE_OAUTH_CLIENT_ID before publishing`,
        );
      }
      return publishPackage({
        name: manifest.name,
        version: manifest.version,
        run: () => runPnpmPublish({ cwd, env: { ...env, GEZEL_CAPACITOR_RELEASE: '1' } }),
        versionExists: () => versionExists(manifest.name, manifest.version),
      });
    },
  });

  writeGitHubOutputs(env, result, dryRun);
  if (!result.failed) {
    if (!dryRun && result.published.length > 0) {
      console.log(`publish-npm-release: published ${result.published.length} package(s)`);
    }
    return;
  }

  const { pkg, error } = result.failed;
  console.error(`\npublish-npm-release: ${error.message}`);
  if (result.published.length > 0) {
    console.error(
      `Published before it: ${result.published.map(({ manifest }) => `${manifest.name}@${manifest.version}`).join(', ')}`,
    );
  }
  console.error(
    [
      `Not published: ${[pkg, ...result.notAttempted].map(({ manifest }) => `${manifest.name}@${manifest.version}`).join(', ')}`,
      'What did go out installs once npm finishes scanning it: nothing was published ahead of a sibling it pins.',
      'Re-run the failed job, or dispatch the workflow again: either publishes only what npm still lacks.',
    ].join('\n'),
  );
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(`publish-npm-release: ${error.stack ?? error}`);
    process.exitCode = 1;
  });
}
