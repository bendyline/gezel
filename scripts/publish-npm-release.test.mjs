import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertPublishable,
  classifyPublishFailure,
  installClosure,
  localInstallDependencies,
  publishOrder,
  publishPackage,
  publishRelease,
  versionInstallable,
  versionOnNpm,
  waitUntilInstallable,
} from './publish-npm-release.mjs';
import {
  PUBLISHED_PACKAGES,
  PUBLISHED_PACKAGE_DIRS,
  readPublishedManifest,
} from './published-packages.mjs';
import { readWorkspaceManifests } from './workspace-dependencies.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const realPackages = () =>
  PUBLISHED_PACKAGES.map(({ dir, entryPoint }) => ({
    dir,
    entryPoint,
    manifest: readPublishedManifest(repoRoot, dir),
  }));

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

test('the real commands wait for the service, and no library waits', () => {
  const packages = realPackages();
  const entryPoints = packages.filter(({ entryPoint }) => entryPoint);
  assert.deepEqual(names(entryPoints).sort(), [
    '@bendyline/gezel-cli',
    'gezel-cli',
    'gezel-mcp',
    'gezeld',
  ]);
  const closure = (name) =>
    names(
      installClosure(
        packages.find(({ manifest }) => manifest.name === name),
        packages,
      ),
    );
  assert.ok(closure('gezel-cli').includes('@bendyline/gezel-service'), 'through the scoped CLI');
  assert.ok(closure('gezeld').includes('@bendyline/gezel-inference'), 'through the service');
  assert.ok(!closure('gezel-mcp').includes('gezel-mcp'));

  const commands = new Set(names(entryPoints));
  for (const { manifest, entryPoint } of packages) {
    if (entryPoint) continue;
    assert.deepEqual(
      localInstallDependencies(manifest, commands),
      [],
      `${manifest.name} is published before the commands, so it must not pin one`,
    );
  }
});

// Run 52251531934: the commands went live 80 minutes before the service.
test('a command publishes only once everything it installs is live', async () => {
  const events = [];
  const packages = graph().map((entry) => ({
    ...entry,
    entryPoint: /gezel-cli$/.test(entry.manifest.name),
  }));
  await publishRelease({
    packages,
    workspaceNames: graphNames,
    versionExists: async () => false,
    publishOne: async ({ manifest }) => events.push(`publish ${manifest.name}`),
    waitForInstallable: async (siblings) => events.push(`wait ${names(siblings).sort().join(' ')}`),
    log: () => {},
  });
  assert.deepEqual(events, [
    'publish @bendyline/gezel',
    'publish @bendyline/gezel-client',
    'wait @bendyline/gezel @bendyline/gezel-client',
    'publish @bendyline/gezel-cli',
    'wait @bendyline/gezel @bendyline/gezel-cli @bendyline/gezel-client',
    'publish gezel-cli',
  ]);
});

test('a command whose siblings never go live is left for the re-run', async () => {
  const result = await publishRelease({
    packages: graph().map((entry) => ({
      ...entry,
      entryPoint: /gezel-cli$/.test(entry.manifest.name),
    })),
    workspaceNames: graphNames,
    versionExists: async () => false,
    publishOne: async () => {},
    waitForInstallable: async () => {
      throw new Error('still scanning');
    },
    log: () => {},
  });
  assert.deepEqual(names(result.published), ['@bendyline/gezel', '@bendyline/gezel-client']);
  assert.equal(result.failed.pkg.manifest.name, '@bendyline/gezel-cli');
  assert.deepEqual(names(result.notAttempted), ['gezel-cli']);
});

function scanClock(liveAfterMs) {
  let elapsedMs = 0;
  const asked = [];
  const logs = [];
  return {
    asked,
    logs,
    elapsed: () => elapsedMs,
    options: {
      isInstallable: async (name) => {
        asked.push(name);
        const liveAt = liveAfterMs[name];
        if (liveAt instanceof Error) throw liveAt;
        return elapsedMs >= liveAt;
      },
      sleep: async (ms) => {
        elapsedMs += ms;
      },
      now: () => elapsedMs,
      log: (message) => logs.push(message),
    },
  };
}

test('waiting outlasts an 85-minute scan and stops asking about what is live', async () => {
  const clock = scanClock({ quick: 0, slow: 85 * 60_000 });
  await waitUntilInstallable({
    packages: [pkg('quick'), pkg('slow')],
    deadline: 120 * 60_000,
    ...clock.options,
  });
  assert.equal(clock.elapsed(), 85 * 60_000);
  assert.equal(clock.asked.filter((name) => name === 'quick').length, 1);
  assert.ok(clock.logs.length <= 18, 'a long wait reports every few minutes, not every poll');
});

test('waiting ends at the deadline and names what npm still holds', async () => {
  const clock = scanClock({ quick: 0, slow: Number.POSITIVE_INFINITY });
  await assert.rejects(
    waitUntilInstallable({
      packages: [pkg('quick'), pkg('slow')],
      deadline: 120 * 60_000,
      ...clock.options,
    }),
    /npm accepted slow@1\.0\.0 but had not made it installable after 120 minutes/,
  );
  assert.equal(clock.elapsed(), 120 * 60_000);
});

test('registry trouble while waiting is not read as live', async () => {
  const clock = scanClock({ x: new Error('HTTP 503') });
  await assert.rejects(
    waitUntilInstallable({ packages: [pkg('x')], deadline: 60_000, ...clock.options }),
    /x@1\.0\.0/,
  );
});

test('a version is installable once the document npm installs from lists it', async () => {
  const requests = [];
  const ask = (version, status = 200) =>
    versionInstallable({
      name: '@bendyline/gezel-service',
      version,
      fetch: async (url, { headers }) => {
        requests.push([url, headers.accept]);
        return { status, json: async () => ({ versions: { '1.3.13': {} } }) };
      },
    });
  assert.equal(await ask('1.3.13'), true);
  assert.equal(await ask('1.3.14'), false);
  await assert.rejects(ask('1.3.13', 503), /HTTP 503/);
  assert.deepEqual(requests[0], [
    'https://registry.npmjs.org/@bendyline%2fgezel-service',
    'application/vnd.npm.install-v1+json',
  ]);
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
