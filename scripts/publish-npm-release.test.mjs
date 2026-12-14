import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertPublishable,
  classifyPublishFailure,
  localInstallDependencies,
  publishOrder,
  publishPackage,
  publishRelease,
  versionOnNpm,
} from './publish-npm-release.mjs';
import { PUBLISHED_PACKAGE_DIRS, readPublishedManifest } from './published-packages.mjs';
import { readWorkspaceManifests } from './workspace-dependencies.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const realPackages = () =>
  PUBLISHED_PACKAGE_DIRS.map((dir) => ({ dir, manifest: readPublishedManifest(repoRoot, dir) }));

const pkg = (name, fields = {}) => ({
  dir: name.replace(/^@[^/]+\//, ''),
  manifest: { name, version: '1.0.0', ...fields },
});
const names = (list) => list.map(({ manifest }) => manifest.name);
const noSleep = async () => {};

// Run 49309236229: the provenance conflict that stopped the 2026-12-14 release.
const REKOR_CONFLICT = [
  '📦 @bendyline/gezel-script-stdlib@1.1.26 → https://registry.npmjs.org/',
  '[TLOG_CREATE_ENTRY_ERROR] error creating tlog entry - (409) an equivalent entry already exists in the transparency log with UUID 3f28651b',
].join('\n');
const ALREADY_THERE =
  'ERR_PNPM_FAILED_TO_PUBLISH Failed to publish package @bendyline/gezel@1.3.11 (status 403 Forbidden): You cannot publish over the previously published versions: 1.3.11.';

test('every real package publishes after each sibling its consumers install', () => {
  const ordered = publishOrder(realPackages());
  const position = new Map(names(ordered).map((name, index) => [name, index]));
  const local = new Set(position.keys());
  assert.equal(ordered.length, PUBLISHED_PACKAGE_DIRS.length);
  for (const { manifest } of ordered) {
    for (const dependency of localInstallDependencies(manifest, local)) {
      assert.ok(
        position.get(dependency) < position.get(manifest.name),
        `${manifest.name} would publish before ${dependency}, which it pins`,
      );
    }
  }
  // The incident: the unscoped short names went out before what they wrap.
  for (const [alias, target] of [
    ['gezel-mcp', '@bendyline/gezel-mcp'],
    ['gezeld', '@bendyline/gezel-service'],
    ['gezel-cli', '@bendyline/gezel-cli'],
  ]) {
    assert.ok(position.get(target) < position.get(alias), `${alias} must follow ${target}`);
  }
  // A peer pin counts: app-sdk's exact peer on the service must resolve.
  assert.ok(position.get('@bendyline/gezel-service') < position.get('@bendyline/gezel-app-sdk'));
});

test('the real published set is publishable', () => {
  assert.doesNotThrow(() =>
    assertPublishable(realPackages(), readWorkspaceManifests(repoRoot).names),
  );
});

test('publishing order keeps the given order where no pin decides it', () => {
  const ordered = publishOrder([
    pkg('b', { dependencies: { c: 'workspace:*' } }),
    pkg('a'),
    pkg('c'),
    pkg('d', { devDependencies: { b: 'workspace:*' } }),
  ]);
  assert.deepEqual(names(ordered), ['a', 'c', 'b', 'd']);
});

test('a pin cycle is refused rather than published in some order', () => {
  assert.throws(
    () =>
      publishOrder([
        pkg('a', { peerDependencies: { b: 'workspace:*' } }),
        pkg('b', { dependencies: { a: 'workspace:*' } }),
      ]),
    /cycle: a, b/,
  );
});

test('a published package may not pin a workspace package npm never receives', () => {
  assert.throws(
    () =>
      assertPublishable([pkg('a', { dependencies: { ui: 'workspace:*' } })], new Set(['a', 'ui'])),
    /a pins ui, which is not published/,
  );
  assert.throws(
    () => assertPublishable([pkg('a', { private: true })], new Set(['a'])),
    /is private/,
  );
});

test('failures are sorted into done, retryable and hopeless', () => {
  assert.equal(classifyPublishFailure(REKOR_CONFLICT), 'transient');
  assert.equal(classifyPublishFailure(ALREADY_THERE), 'already-published');
  assert.equal(classifyPublishFailure('npm error code EPUBLISHCONFLICT'), 'already-published');
  assert.equal(classifyPublishFailure('ENONPMTOKEN No npm token specified.'), 'permanent');
  assert.equal(
    classifyPublishFailure('Failed to publish package x@1.0.0 (status 404 Not Found)'),
    'permanent',
  );
  assert.equal(
    classifyPublishFailure('Failed to publish package x@1.0.0 (status 503 Service Unavailable)'),
    'transient',
  );
  assert.equal(
    classifyPublishFailure('pnpm publish did not finish within 20 minutes'),
    'transient',
  );
});

function scriptedPublish(outcomes) {
  const runs = [];
  return {
    runs,
    run: async () => {
      runs.push(runs.length + 1);
      return outcomes[runs.length - 1];
    },
  };
}

test('a transient failure is retried with a fresh attempt', async () => {
  const { runs, run } = scriptedPublish([
    { status: 1, output: REKOR_CONFLICT },
    { status: 0, output: '' },
  ]);
  const waits = [];
  const outcome = await publishPackage({
    name: '@bendyline/gezel-script-stdlib',
    version: '1.1.26',
    run,
    versionExists: async () => false,
    sleep: async (ms) => waits.push(ms),
    log: () => {},
    retryDelaysMs: [7, 11],
  });
  assert.equal(outcome, 'published');
  assert.equal(runs.length, 2);
  assert.deepEqual(waits, [7]);
});

test('an attempt that reached npm despite its error is not repeated', async () => {
  const { runs, run } = scriptedPublish([{ status: 1, output: 'socket hang up' }]);
  const outcome = await publishPackage({
    name: 'x',
    version: '1.0.0',
    run,
    versionExists: async () => true,
    sleep: noSleep,
    log: () => {},
  });
  assert.equal(outcome, 'published');
  assert.equal(runs.length, 1);
});

test('a version npm already holds counts as published', async () => {
  const { run } = scriptedPublish([{ status: 1, output: ALREADY_THERE }]);
  const outcome = await publishPackage({
    name: '@bendyline/gezel',
    version: '1.3.11',
    run,
    versionExists: async () => false,
    sleep: noSleep,
    log: () => {},
  });
  assert.equal(outcome, 'already-published');
});

test('a hopeless failure is not retried', async () => {
  const { runs, run } = scriptedPublish([{ status: 1, output: 'ENONPMTOKEN' }]);
  await assert.rejects(
    publishPackage({
      name: 'x',
      version: '1.0.0',
      run,
      versionExists: async () => false,
      sleep: noSleep,
      log: () => {},
    }),
    /a retry cannot fix/,
  );
  assert.equal(runs.length, 1);
});

test('retries stop after the last attempt', async () => {
  const { runs, run } = scriptedPublish(Array(3).fill({ status: 1, output: REKOR_CONFLICT }));
  await assert.rejects(
    publishPackage({
      name: 'x',
      version: '1.0.0',
      run,
      versionExists: async () => false,
      sleep: noSleep,
      log: () => {},
    }),
    /failed 3 times/,
  );
  assert.equal(runs.length, 3);
});

function fakeRegistry(statuses) {
  const urls = [];
  return {
    urls,
    fetch: async (url) => {
      urls.push(url);
      const status = statuses.shift();
      if (status instanceof Error) throw status;
      return { status };
    },
  };
}

test('the registry is asked about the exact version, scope encoded', async () => {
  const registry = fakeRegistry([200, 404]);
  assert.equal(
    await versionOnNpm({ name: '@bendyline/gezel-cli', version: '1.3.11', fetch: registry.fetch }),
    true,
  );
  assert.equal(
    await versionOnNpm({ name: 'gezel-mcp', version: '1.0.14', fetch: registry.fetch }),
    false,
  );
  assert.deepEqual(registry.urls, [
    'https://registry.npmjs.org/@bendyline%2fgezel-cli/1.3.11',
    'https://registry.npmjs.org/gezel-mcp/1.0.14',
  ]);
});

test('registry trouble is retried, then reported rather than read as absent', async () => {
  const recovered = fakeRegistry([503, new Error('ECONNRESET'), 404]);
  assert.equal(
    await versionOnNpm({ name: 'x', version: '1.0.0', fetch: recovered.fetch, sleep: noSleep }),
    false,
  );
  const down = fakeRegistry([503, 503, 503]);
  await assert.rejects(
    versionOnNpm({ name: 'x', version: '1.0.0', fetch: down.fetch, sleep: noSleep }),
    /could not ask the registry whether x@1\.0\.0 exists: HTTP 503/,
  );
});

// core <- client <- cli, and the unscoped alias over cli.
const graph = () => [
  pkg('@bendyline/gezel'),
  pkg('gezel-cli', { dependencies: { '@bendyline/gezel-cli': 'workspace:*' } }),
  pkg('@bendyline/gezel-cli', { dependencies: { '@bendyline/gezel-client': 'workspace:*' } }),
  pkg('@bendyline/gezel-client', { dependencies: { '@bendyline/gezel': 'workspace:*' } }),
];
const graphNames = new Set(names(graph()));

test('only what npm lacks is published, dependencies first', async () => {
  const published = [];
  const stamped = [];
  const result = await publishRelease({
    packages: graph(),
    workspaceNames: graphNames,
    versionExists: async (name) => name === '@bendyline/gezel-client',
    publishOne: async ({ manifest }) => published.push(manifest.name),
    prepareCore: (version) => stamped.push(version),
    log: () => {},
  });
  assert.deepEqual(published, ['@bendyline/gezel', '@bendyline/gezel-cli', 'gezel-cli']);
  assert.deepEqual(names(result.published), published);
  assert.deepEqual(stamped, ['1.0.0']);
  assert.equal(result.failed, null);
});

test('core keeps its build when npm already has it', async () => {
  const stamped = [];
  await publishRelease({
    packages: graph(),
    workspaceNames: graphNames,
    versionExists: async (name) => name === '@bendyline/gezel',
    publishOne: async () => {},
    prepareCore: (version) => stamped.push(version),
    log: () => {},
  });
  assert.deepEqual(stamped, []);
});

test('a failure stops everything after it, and says what is left', async () => {
  const published = [];
  const result = await publishRelease({
    packages: graph(),
    workspaceNames: graphNames,
    versionExists: async () => false,
    publishOne: async ({ manifest }) => {
      if (manifest.name === '@bendyline/gezel-client') throw new Error('registry down');
      published.push(manifest.name);
    },
    log: () => {},
  });
  assert.deepEqual(published, ['@bendyline/gezel']);
  assert.equal(result.failed.pkg.manifest.name, '@bendyline/gezel-client');
  assert.equal(result.failed.error.message, 'registry down');
  assert.deepEqual(names(result.notAttempted), ['@bendyline/gezel-cli', 'gezel-cli']);
});

test('a dry run plans without stamping or publishing', async () => {
  const result = await publishRelease({
    packages: graph(),
    workspaceNames: graphNames,
    versionExists: async () => false,
    publishOne: async () => assert.fail('a dry run published'),
    prepareCore: () => assert.fail('a dry run rebuilt core'),
    dryRun: true,
    log: () => {},
  });
  assert.deepEqual(names(result.pending), [
    '@bendyline/gezel',
    '@bendyline/gezel-client',
    '@bendyline/gezel-cli',
    'gezel-cli',
  ]);
  assert.deepEqual(result.published, []);
});
