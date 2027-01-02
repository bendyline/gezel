import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  RELEASE_VALIDATION_PHASES,
  VALIDATION_PHASE_NAMES,
  validationPhaseSteps,
} from './validate-workspace.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/** Each top-level job of a workflow, keyed by job id, as its raw YAML text. */
function workflowJobs(source) {
  const body = source.slice(source.indexOf('\njobs:\n') + '\njobs:\n'.length);
  const headers = [...body.matchAll(/^ {2}([\w-]+):\n/gm)];
  return Object.fromEntries(
    headers.map((header, index) => [
      header[1],
      body.slice(header.index, headers[index + 1]?.index ?? body.length),
    ]),
  );
}

test('Electron release configuration pins the audited packaging contracts', async () => {
  const [
    builder,
    workflow,
    tsup,
    main,
    stamp,
    corePackage,
    lockfile,
    frontmatter,
    metainfo,
    installerVerifier,
    appPackage,
    rootPackage,
    nativeWorkflow,
    fixAsar,
    builderPatch,
  ] = await Promise.all([
    readFile(join(root, 'packages', 'app', 'electron-builder.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'release-electron.yml'), 'utf8'),
    readFile(join(root, 'packages', 'app', 'tsup.config.ts'), 'utf8'),
    readFile(join(root, 'packages', 'app', 'src', 'main.ts'), 'utf8'),
    readFile(join(root, 'scripts', 'stamp-version.mjs'), 'utf8'),
    readFile(join(root, 'packages', 'core', 'package.json'), 'utf8'),
    readFile(join(root, 'pnpm-lock.yaml'), 'utf8'),
    readFile(join(root, 'packages', 'core', 'src', 'markdown', 'frontmatter.ts'), 'utf8'),
    readFile(join(root, 'packages', 'app', 'assets', 'com.bendyline.gezel.metainfo.xml'), 'utf8'),
    readFile(join(root, 'scripts', 'verify-installer-licenses.mjs'), 'utf8'),
    readFile(join(root, 'packages', 'app', 'package.json'), 'utf8'),
    readFile(join(root, 'package.json'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'build-native.yml'), 'utf8'),
    readFile(join(root, 'packages', 'app', 'scripts', 'fix-asar.cjs'), 'utf8'),
    readFile(join(root, 'patches', 'app-builder-lib@26.15.3.patch'), 'utf8'),
  ]);

  assert.match(tsup, /noExternal:/);
  assert.match(tsup, /@bendyline\\\/gezel-client/);
  assert.match(tsup, /dist\/main\.js still contains a runtime import/);
  assert.match(tsup, /__gezelCreateRequire/);
  assert.doesNotMatch(corePackage, /gray-matter/);
  assert.doesNotMatch(lockfile, /gray-matter/);
  assert.match(corePackage, /"yaml": "\^2\.9\.0"/);
  assert.doesNotMatch(frontmatter, /node:fs|from ['"]fs/);

  assert.match(main, /GEZEL_PACKAGED_SMOKE/);
  assert.match(main, /apiClient\.health\(\)/);
  assert.match(main, /webContents\.executeJavaScript/);
  assert.match(main, /bundled Node runtime did not pass integrity verification and install/);
  assert.match(main, /bundled pnpm runtime did not pass integrity verification and install/);
  assert.equal(
    workflow.match(/- name: Smoke-test (?:installed Windows|packaged (?:macOS|Linux)) app/g)
      ?.length,
    3,
    'every packaged desktop platform must execute its final installed app',
  );
  const windowsInstallerSmokeStart = workflow.indexOf(
    '- name: Smoke-test packaged Windows installer',
  );
  const windowsSmokeStart = workflow.indexOf('- name: Smoke-test installed Windows app');
  const windowsSmokeEnd = workflow.indexOf('- name: Verify Windows signatures', windowsSmokeStart);
  assert.notEqual(
    windowsInstallerSmokeStart,
    -1,
    'Windows release must execute the signed NSIS artifact',
  );
  assert.ok(
    windowsInstallerSmokeStart < windowsSmokeStart,
    'the installed app smoke must run after the NSIS installer smoke',
  );
  const windowsInstallerSmoke = workflow.slice(windowsInstallerSmokeStart, windowsSmokeStart);
  assert.match(windowsInstallerSmoke, /Start-Process .* -ArgumentList '\/S' -Wait -PassThru/);
  assert.match(windowsInstallerSmoke, /MachineServiceInstalled/);
  assert.match(windowsInstallerSmoke, /Get-Service -Name GezelService/);
  assert.match(windowsInstallerSmoke, /serviceRole -ne 'machine-engine'/);
  const windowsSmoke = workflow.slice(windowsSmokeStart, windowsSmokeEnd);
  assert.match(windowsSmoke, /WaitForExit\(900000\)/);
  assert.match(windowsSmoke, /RedirectStandardOutput/);
  assert.match(windowsSmoke, /RedirectStandardError/);
  assert.match(windowsSmoke, /Get-Content -LiteralPath \$path -Tail 400/);
  assert.match(windowsSmoke, /timed out after 900 seconds/);
  assert.match(windowsSmoke, /name: Preserve Windows packaged-smoke diagnostics/);
  assert.match(windowsSmoke, /if: failure\(\)/);
  assert.match(windowsSmoke, /service-bundle\.tar\.gz/);
  assert.match(windowsSmoke, /service\/node_modules\/entities/);
  assert.match(windowsSmoke, /service\/node_modules\/parse5/);
  const windowsUninstallStart = workflow.indexOf('- name: Uninstall Windows installer smoke');
  assert.notEqual(
    windowsUninstallStart,
    -1,
    'Windows release must uninstall its signed NSIS artifact',
  );
  const windowsUninstallSmoke = workflow.slice(
    windowsUninstallStart,
    workflow.indexOf('\n  # ── macOS', windowsUninstallStart),
  );
  assert.match(windowsUninstallSmoke, /AddSeconds\(30\)/);
  assert.match(windowsUninstallSmoke, /Get-Service -Name GezelService/);
  assert.match(windowsUninstallSmoke, /\$remainingService\.Dispose\(\)/);
  assert.match(windowsUninstallSmoke, /Start-Sleep -Milliseconds 500/);
  assert.match(windowsUninstallSmoke, /sc\.exe queryex GezelService/);
  const macosSmokeStart = workflow.indexOf('- name: Smoke-test packaged macOS app');
  const macosSmokeEnd = workflow.indexOf(
    '- name: Smoke-test macOS PKG install and recovery',
    macosSmokeStart,
  );
  const macosSmoke = workflow.slice(macosSmokeStart, macosSmokeEnd);
  assert.match(macosSmoke, /deadline=\$\(\(SECONDS \+ 360\)\)/);
  assert.match(macosSmoke, /timed out after 360 seconds/);
  const linuxSmokeStart = workflow.indexOf('- name: Smoke-test packaged Linux app');
  const linuxSmokeEnd = workflow.indexOf(
    '- name: Verify Linux installer legal payloads',
    linuxSmokeStart,
  );
  const linuxSmoke = workflow.slice(linuxSmokeStart, linuxSmokeEnd);
  assert.match(linuxSmoke, /180s/);
  assert.match(linuxSmoke, /sudo apt-get install -y/);
  assert.match(linuxSmoke, /executable=\/opt\/Gezel\/gezel/);
  assert.doesNotMatch(
    linuxSmoke,
    /--no-sandbox/,
    'the Linux release smoke must exercise Chromium sandbox startup',
  );

  assert.match(builder, /minimumSystemVersion: '15\.0'/);
  assert.match(
    builder,
    /^\s+- '!dist\/\*\.map'$/m,
    'Electron-process source maps must not ship in installers',
  );
  assert.doesNotMatch(
    fixAsar,
    /main\.js\.map/,
    'the afterPack workaround must not restore an excluded source map',
  );
  assert.match(builder, /- target: pkg[\s\S]*?- target: zip/);
  const pkgSectionStart = builder.indexOf('\npkg:');
  const pkgSectionEnd = builder.indexOf('\n# ── Linux', pkgSectionStart);
  assert.notEqual(pkgSectionStart, -1, 'electron-builder must define macOS PKG options');
  assert.notEqual(pkgSectionEnd, -1, 'macOS PKG options must remain a distinct config section');
  const pkgSection = builder.slice(pkgSectionStart, pkgSectionEnd);
  assert.match(
    pkgSection,
    /^\s{2}isRelocatable: false$/m,
    'the system-service PKG must always install Gezel.app at /Applications',
  );
  assert.match(builderPatch, /packageInfo\.BundleInstallScriptTimeout = 1800/);
  assert.match(builderPatch, /packageInfo\[propertyName\] = componentName/);
  assert.match(builderPatch, /args\.push\("--scripts", componentScriptsDir\)/);
  assert.match(builderPatch, /const componentName = `component-\$\{scriptName\}`/);
  const builderPatchSha = createHash('sha256').update(builderPatch).digest('hex');
  assert.match(
    lockfile,
    new RegExp(`app-builder-lib@26\\.15\\.3: ${builderPatchSha}`),
    'the lockfile must carry the current electron-builder patch hash',
  );
  assert.match(workflow, /node scripts\/verify-macos-pkg-contract\.mjs "\$pkg"/);
  assert.match(workflow, /latest-mac\.yml/);
  assert.match(workflow, /packages\/app\/dist\/installers\/\*\.zip\.blockmap/);
  assert.equal(
    workflow.match(
      /\$extensions = node packages\/app\/scripts\/third-party-binaries\.cjs --extensions \| ConvertFrom-Json/g,
    )?.length,
    2,
    'both Windows signature gates must consume the shared loadable-extension policy',
  );
  assert.match(workflow, /\$extensions -contains \$_.Extension\.ToLowerInvariant\(\)/);

  assert.equal(
    builder.match(
      /assets\/com\.bendyline\.gezel\.metainfo\.xml=\/usr\/share\/metainfo\/com\.bendyline\.gezel\.metainfo\.xml/g,
    )?.length,
    2,
    'both deb and rpm packages must install Gezel AppStream metadata',
  );
  assert.match(metainfo, /<id>\s*com\.bendyline\.gezel\s*<\/id>/);
  assert.match(metainfo, /<metadata_license>\s*MIT\s*<\/metadata_license>/);
  assert.match(metainfo, /<project_license>\s*MIT\s*<\/project_license>/);
  assert.match(
    metainfo,
    /<launchable\s+type="desktop-id">\s*com\.bendyline\.gezel\.desktop\s*<\/launchable>/,
  );
  assert.match(installerVerifier, /verifyLinuxAppStreamMetadata/);
  assert.match(installerVerifier, /declares the MIT project license in AppStream metadata/);
  assert.match(
    workflow,
    /appstreamcli validate packages\/app\/assets\/com\.bendyline\.gezel\.metainfo\.xml/,
  );

  // Deb compression: `compression: zst` and `--deb-compression-level 0` are
  // only correct together, and neither is self-evidently load-bearing to a
  // reader tidying the config. fpm hands zstd its level through ZSTD_CLEVEL
  // with a leading dash, which zstd reads as a NEGATIVE level, so dropping the
  // `0` silently ships fast-mode output (~1084 MiB rather than ~886 MiB on the
  // arm64 payload) with nothing in the build to say so. Raising it above 0 is
  // worse still: `9` becomes level -9.
  assert.match(builder, /^ {2}compression: zst$/m);
  assert.match(builder, /- --deb-compression-level\n {4}- '0'/);
  assert.doesNotMatch(builder, /- --deb-compression-level\n {4}- '[1-9]'/);
  // The config assertions above cannot see what fpm actually produced, so the
  // release must also check the artifact itself.
  assert.match(workflow, /node scripts\/verify-deb-compression\.mjs/);

  // GitHub refuses release assets of 2 GiB or more. Every build job checks its
  // own installers before the slow verification steps, and the release job
  // checks the full set before attesting or uploading anything.
  const jobs = workflowJobs(workflow);
  for (const job of ['build-windows', 'build-macos', 'build-linux', 'release']) {
    assert.match(jobs[job], /node scripts\/check-release-asset-sizes\.mjs /, job);
  }
  assert.match(jobs.release, /check-release-asset-sizes\.mjs release-assets\/\*/);

  // The release action uploads everything at once and never retries, which cost
  // v1.26362.118 its Windows x64 installer. It may only create the draft.
  const draftStep = jobs.release.indexOf('- name: Create GitHub Release');
  const uploadStep = jobs.release.indexOf('- name: Upload and verify the release assets');
  assert.ok(draftStep > 0 && uploadStep > draftStep, 'assets upload after the draft exists');
  const draft = jobs.release.slice(draftStep, uploadStep);
  assert.match(draft, /^\s+draft: true$/m);
  // Left to itself, GitHub compares with the newest release, often a native one.
  assert.match(draft, /^\s+previous_tag: \$\{\{ steps\.previous\.outputs\.tag \}\}$/m);
  assert.match(
    jobs.release.slice(0, draftStep),
    /id: previous\n[\s\S]*latest-app-release\.mjs --repo "\$GITHUB_REPOSITORY" --print-tag/,
  );
  assert.doesNotMatch(draft, /^\s+files:/m, 'the action must not upload the assets itself');
  assert.match(
    jobs.release.slice(uploadStep),
    /node scripts\/upload-release-assets\.mjs --release-id "\$RELEASE_ID" release-assets$/m,
  );

  // Distributed package metadata shares this wording; README copy can evolve independently.
  const productTagline = 'Your team of AI craftsmen';
  const productDescription =
    'Build a crew of named AI companions with distinct roles and tools, then put them to work on your projects. Gezel stores their conversations, memory, and work on your computer as ordinary files.';
  assert.ok(builder.includes(`synopsis: ${productTagline}`));
  assert.ok(builder.includes(`description: ${productDescription}`));
  assert.ok(metainfo.includes(`<summary>${productTagline}</summary>`));
  assert.equal(JSON.parse(rootPackage).description, productDescription);
  // packages/app is the deliberate exception: electron-builder stamps its
  // description into the NSIS installer's FileDescription, which Windows shows
  // as the UAC "Program name". Marketing copy there titles the elevation prompt
  // with a paragraph, so that field tracks productName instead — asserted by
  // scripts/windows-branding-contract.test.mjs.
  assert.notEqual(
    JSON.parse(appPackage).description,
    productDescription,
    'packages/app description is the Windows UAC program name, not marketing copy',
  );
  const rpmSection = builder.slice(builder.indexOf('\nrpm:'), builder.length);
  assert.match(rpmSection, /^\s{4}- gtk3$/m);
  assert.doesNotMatch(rpmSection, /^\s+- libgtk-3-0$/m);
  assert.match(workflow, /rpm -qpR/);

  assert.match(stamp, /packages\/core\/src\/browser\.ts/);
  assert.equal(
    workflow.match(/node scripts\/verify-release-version\.mjs/g)?.length,
    4,
    'quality plus every platform build must verify release-version propagation',
  );

  assert.match(workflow, /mkdir -p release-assets/);
  assert.match(workflow, /release asset basename collision/);
  assert.doesNotMatch(workflow, /artifacts\/flat/);
  assert.doesNotMatch(workflow, /find artifacts .* -exec ln/);

  const nativeReleaseStart = nativeWorkflow.indexOf('- name: Create draft Release');
  assert.notEqual(nativeReleaseStart, -1, 'native workflow must create a distinct release');
  const nativeRelease = nativeWorkflow.slice(nativeReleaseStart);
  assert.match(
    nativeRelease,
    /^\s+prerelease: true$/m,
    'native-v* releases must not replace the Electron app at /releases/latest',
  );
  assert.match(
    nativeRelease,
    /^\s+make_latest: false$/m,
    'prerelease alone is editable at publish time; make_latest is the flag the API consults',
  );
  assert.match(
    nativeRelease,
    /^\s+preserve_order: true$/m,
    'large native release assets must upload sequentially to avoid GitHub asset temp-dir failures',
  );

  // Native archives remain prereleases for honest public classification, while
  // app discovery no longer depends on GitHub's repository-wide latest pointer.
  assert.match(
    workflow,
    /Native release \$\{NATIVE_TAG\} is not marked as a prerelease/,
    'preflight must reject a native archive mislabeled as a stable release',
  );
  assert.doesNotMatch(
    workflow,
    /releases\/latest currently resolves to/,
    'release preflight must not depend on the repository-wide latest pointer',
  );
  assert.match(
    workflow,
    /check-latest-release-namespace\.mjs/,
    'the release must hand the operator a post-publish update-discovery check',
  );
});

test('dependency security floors fix B3 and preserve the intended vulnerability gates', async () => {
  const [workspace, lockfile, quality, release, publish, scheduled, consumerCheck, consumerAudit] =
    await Promise.all([
      readFile(join(root, 'pnpm-workspace.yaml'), 'utf8'),
      readFile(join(root, 'pnpm-lock.yaml'), 'utf8'),
      readFile(join(root, '.github', 'workflows', 'quality.yml'), 'utf8'),
      readFile(join(root, '.github', 'workflows', 'release-electron.yml'), 'utf8'),
      readFile(join(root, '.github', 'workflows', 'publish-npm.yml'), 'utf8'),
      readFile(join(root, '.github', 'workflows', 'supply-chain-audit.yml'), 'utf8'),
      readFile(join(root, 'scripts', 'check-package-consumers.mjs'), 'utf8'),
      readFile(join(root, 'scripts', 'npm-consumer-audit.mjs'), 'utf8'),
    ]);

  for (const [name, source] of [
    ['quality', quality],
    ['Electron release', release],
    ['npm publish', publish],
    ['scheduled supply-chain', scheduled],
  ]) {
    assert.match(
      source,
      /pnpm audit:vulnerabilities --audit-level=critical/,
      `${name} workflow must reject critical production advisories`,
    );
    assert.doesNotMatch(
      source,
      /pnpm audit:vulnerabilities --audit-level=(?:low|moderate|high)/,
      `${name} workflow must report but not fail on sub-critical advisories`,
    );
  }
  assert.match(
    consumerCheck,
    /\['audit', '--omit=dev', '--json'\]/,
    'npm consumer checks must inspect the complete production audit report',
  );
  assert.match(
    consumerCheck,
    /blockingAdvisories\(auditReport, readAuditAllowlist\(\)\)/,
    'npm consumer checks must apply the allowlist gate',
  );
  // Same bar as the workspace gates above: high advisories are printed, not
  // failed (13 node-tar highs with no fix in the pinned major, 2026-12-02).
  assert.match(
    consumerAudit,
    /const BLOCKING = new Set\(\['critical'\]\)/,
    'the clean npm consumer graph must block on critical advisories only',
  );
  assert.match(
    consumerCheck,
    /npm_config_cache: npmCache/,
    'npm consumer checks must not depend on the developer or runner global cache',
  );

  for (const dependencyFloor of [
    /"dompurify@>=3 <4": "3\.4\.17"/,
    /"js-yaml@<4": "3\.15\.2"/,
    /"js-yaml@>=4 <5": "4\.3\.2"/,
    /"mermaid@>=11 <12": "11\.17\.2"/,
  ]) {
    assert.match(workspace, dependencyFloor);
  }

  for (const patchedResolution of [
    /dompurify@3\.4\.17:/,
    /js-yaml@3\.15\.2:/,
    /js-yaml@4\.3\.2:/,
    /mermaid@11\.17\.2:/,
  ]) {
    assert.match(lockfile, patchedResolution);
  }
  assert.doesNotMatch(
    lockfile,
    /(?:dompurify@3\.4\.1[2-6]|js-yaml@(?:3\.15\.[01]|4\.3\.[01])|mermaid@11\.16\.0):/,
    'the lockfile must not reintroduce a B3-vulnerable resolution',
  );
});

test('PR and release gates share serialized unit and CLI TUI stability contracts', async () => {
  const [rootPackageSource, quality, publish] = await Promise.all([
    readFile(join(root, 'package.json'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'quality.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'publish-npm.yml'), 'utf8'),
  ]);
  const scripts = JSON.parse(rootPackageSource).scripts;
  const validateSteps = scripts['validate:unlocked'].split(' && ');

  assert.ok(validateSteps.includes('pnpm test:ci'), 'validate must use the serialized CI suite');
  assert.equal(
    scripts.all,
    'node scripts/validate-workspace.mjs --coverage',
    'pnpm all must append executable coverage threshold checks to local validation',
  );
  assert.ok(
    !validateSteps.includes('pnpm test:coverage'),
    'release validation must not restore the serial coverage rerun',
  );
  assert.ok(
    !validateSteps.includes('pnpm test'),
    'validate must not restore release-only parallel package contention',
  );
  assert.equal(
    scripts['test:stability'],
    'node scripts/run-with-dependency-lease.mjs test:stability:unleased',
  );
  assert.equal(
    scripts['test:stability:tui'],
    'node scripts/run-with-dependency-lease.mjs test:stability:tui:unleased',
  );
  assert.equal(
    scripts['test:stability:tui:unleased'],
    'pnpm --filter @bendyline/gezel-cli exec vitest run src/tui/App.test.tsx',
  );
  assert.equal(
    scripts['test:stability:pass'],
    'node scripts/run-with-dependency-lease.mjs test:stability:pass:unleased',
  );
  assert.match(
    scripts['test:stability:pass:unleased'],
    /pnpm test:stability:tui/,
    'every stability pass must exercise the CLI interaction suite',
  );
  assert.equal(
    scripts['test:stability:unleased'].match(/pnpm test:stability:pass:unleased/g)?.length,
    2,
    'local validation must still run stability passes 2 and 3',
  );
  // The PR gate runs what the release gate runs, split across runners: every
  // other package once in `unit`, and three passes over the UI and service
  // suites in `suites`, one lane per runner. run-test-lane.test.mjs checks
  // that the lanes together run exactly what `test:ci` runs.
  const { LANES } = await import('./run-test-lane.mjs');
  const unitStart = quality.indexOf('  unit:');
  const unit = quality.slice(unitStart, quality.indexOf('\n  coverage:', unitStart));
  assert.match(unit, /run: pnpm test:lane packages\n/);
  const suitesStart = quality.indexOf('  suites:');
  const suites = quality.slice(suitesStart, quality.indexOf('\n  packaged-bundle:', suitesStart));
  assert.match(
    suites,
    /pass: \[1, 2, 3\]/,
    'CI must run all three passes, each on its own runners',
  );
  const lanes = (/lane: \[([^\]]+)\]/.exec(suites)?.[1] ?? '')
    .split(',')
    .map((lane) => lane.trim())
    .sort();
  assert.deepEqual(
    lanes,
    Object.keys(LANES)
      .filter((lane) => lane !== 'packages')
      .sort(),
    'every pass must run every UI and service lane',
  );
  assert.match(suites, /run: pnpm test:lane \$\{\{ matrix\.lane \}\}\n/);
  assert.equal(
    quality.match(/uses: \.\/\.github\/actions\/setup-test-embedder/g)?.length,
    3,
    'each Linux job that runs the service suite must verify the shared embedding cache first',
  );
  const coverageStart = quality.indexOf('  coverage:');
  const coverageEnd = quality.indexOf('\n  model-tool-contracts:', coverageStart);
  assert.match(
    quality.slice(coverageStart, coverageEnd),
    /continue-on-error: true/,
    'the reporting-only coverage rerun must not contradict its non-gating contract',
  );
  assert.match(publish, /run: xvfb-run -a pnpm validate/);
});

test('npm release builds every workspace package the test-embedder prewarm imports', async () => {
  const [publish, prewarm] = await Promise.all([
    readFile(join(root, '.github', 'workflows', 'publish-npm.yml'), 'utf8'),
    readFile(
      join(root, 'packages', 'service', 'src', 'test-support', 'prewarm-test-embedder.ts'),
      'utf8',
    ),
  ]);
  const imported = [...prewarm.matchAll(/(?:from |import\()'(@bendyline\/[^/']+)/g)].map(
    (match) => match[1],
  );
  assert.ok(imported.length > 0, 'the prewarm must load the embedder from a workspace package');
  const prewarmJobs = Object.entries(workflowJobs(publish)).filter(([, job]) =>
    job.includes('uses: ./.github/actions/setup-test-embedder'),
  );
  assert.ok(prewarmJobs.length > 0, 'the release must verify the shared embedding cache');
  for (const [id, job] of prewarmJobs) {
    const build = job.match(/name: Build the test embedder's dependencies\n\s+run: (.+)/)?.[1];
    assert.ok(build, `release job ${id} must build the prewarm closure, not the whole workspace`);
    assert.ok(
      job.indexOf(build) < job.indexOf('uses: ./.github/actions/setup-test-embedder'),
      `release job ${id} must build the prewarm closure before the embedder is verified`,
    );
    for (const pkg of imported) {
      assert.ok(
        build.includes(`--filter "${pkg}..."`),
        `the prewarm resolves ${pkg} through its built dist/, so release job ${id} must build it`,
      );
    }
  }
});

test('npm release runs every phase of the canonical gate before it publishes', async () => {
  const [rootPackageSource, publish] = await Promise.all([
    readFile(join(root, 'package.json'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'publish-npm.yml'), 'utf8'),
  ]);
  const scripts = JSON.parse(rootPackageSource).scripts;
  const chain = scripts['validate:unlocked'];
  const jobs = workflowJobs(publish);

  const phaseJobs = new Map();
  for (const phase of VALIDATION_PHASE_NAMES) {
    const runners = Object.entries(jobs).filter(([, job]) =>
      job.includes(`run: xvfb-run -a pnpm validate --phase=${phase}\n`),
    );
    assert.equal(runners.length, 1, `exactly one release job must run the ${phase} phase`);
    phaseJobs.set(phase, runners[0][0]);
  }
  assert.doesNotMatch(
    publish,
    /run: xvfb-run -a pnpm validate\n/,
    'the release runs the gate as phases; a whole-gate run is the serial job that outgrew its cap',
  );

  const needs = jobs.release
    .match(/needs: \[([^\]]*)\]/)?.[1]
    .split(',')
    .map((id) => id.trim());
  assert.ok(needs, 'the publish job must list the jobs it waits for');
  assert.deepEqual(
    [...new Set(phaseJobs.values())].sort(),
    [...needs].sort(),
    'the publish job must wait for every phase of the gate, and only for them',
  );

  // `test:stability` runs its pass twice; one pass per runner must add up to the same.
  const stabilityJob = jobs[phaseJobs.get('stability')];
  assert.deepEqual(RELEASE_VALIDATION_PHASES.stability.runs, ['pnpm test:stability:pass']);
  assert.equal(
    scripts['test:stability:unleased'],
    'pnpm test:stability:pass:unleased && pnpm test:stability:pass:unleased',
  );
  assert.match(stabilityJob, /matrix:\n\s+pass: \[2, 3\]/);
  assert.match(stabilityJob, /fail-fast: false/);

  // Every step of the chain runs in exactly one phase.
  const covered = [
    ...validationPhaseSteps(chain, 'main'),
    ...Object.values(RELEASE_VALIDATION_PHASES).flatMap(({ takes }) => takes),
  ];
  assert.deepEqual([...covered].sort(), chain.split(' && ').sort());
});

test('PR CI runs the full browser and Electron suites the release gates on', async () => {
  const [quality, release] = await Promise.all([
    readFile(join(root, '.github', 'workflows', 'quality.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'release-electron.yml'), 'utf8'),
  ]);

  const webStart = quality.indexOf('  web-e2e:');
  const webEnd = quality.indexOf('\n  desktop-smoke:', webStart);
  assert.notEqual(webStart, -1, 'quality must retain a browser E2E job');
  assert.notEqual(webEnd, -1, 'the browser E2E job must remain a distinct job');
  const web = quality.slice(webStart, webEnd);
  assert.match(
    web,
    /run: pnpm test:e2e:web:run/,
    'PR CI must run every browser spec the release runs, not a subset',
  );
  assert.match(web, /if: failure\(\)[\s\S]*packages\/app\/test-results\//);

  const desktop = quality.slice(webEnd);
  assert.match(
    desktop,
    /run: xvfb-run -a pnpm test:e2e:run\s*\n/,
    'PR CI must run every Electron spec the release runs, not just the desktop smoke subset',
  );
  assert.doesNotMatch(desktop, /continue-on-error: true/);
  assert.match(desktop, /if: failure\(\)[\s\S]*packages\/app\/test-results\//);

  for (const [job, suite, full, repeat] of [
    [web, 'browser', 'run: pnpm test:e2e:web:run', 'run: pnpm test:e2e:web:smoke'],
    [
      desktop,
      'electron',
      'run: xvfb-run -a pnpm test:e2e:run',
      'run: xvfb-run -a pnpm test:e2e:desktop:smoke',
    ],
  ]) {
    const upload = job.indexOf('uses: ./.github/actions/publish-screenshots');
    assert.ok(
      job.indexOf(full) < upload && upload < job.indexOf(repeat),
      `publish the full ${suite} gallery before the smoke rerun clears it`,
    );
    assert.match(job, new RegExp(`suite: ${suite}\\b`));
  }
  assert.match(web, /GEZEL_PORTRAIT_SHOTS:/);
  assert.match(web, /GEZEL_RESPONSIVE_SHOTS:/);

  const releaseE2eStart = release.indexOf('\n  e2e:');
  const releaseE2eEnd = release.indexOf('\n  build-windows:', releaseE2eStart);
  assert.notEqual(releaseE2eStart, -1, 'the release must keep its E2E suites in their own job');
  const releaseE2e = release.slice(releaseE2eStart, releaseE2eEnd);
  assert.match(releaseE2e, /run: pnpm build/, 'the E2E suites run against a built tree');
  assert.match(releaseE2e, /run: pnpm test:e2e:web:run/);
  const electronIndex = releaseE2e.indexOf('run: xvfb-run -a pnpm test:e2e:run');
  const diagnosticsIndex = releaseE2e.indexOf('name: release-e2e-diagnostics', electronIndex);
  assert.ok(electronIndex >= 0, 'the release must run the full Electron suite');
  assert.ok(
    diagnosticsIndex > electronIndex,
    'a failed release E2E run must upload its traces and screenshots',
  );
  assert.match(
    releaseE2e.slice(electronIndex, diagnosticsIndex + 400),
    /if: failure\(\)[\s\S]*packages\/app\/test-results\//,
  );

  // No installer is built or signed unless both suites passed.
  for (const job of ['build-windows', 'build-macos', 'build-linux', 'release']) {
    const needs = release.slice(release.indexOf(`\n  ${job}:`)).match(/\n {4}needs: \[([^\]]*)\]/);
    assert.ok(needs, `${job} must declare its needs`);
    const deps = needs[1].split(',').map((dep) => dep.trim());
    assert.ok(
      deps.includes('quality') && deps.includes('e2e'),
      `${job} must wait for quality and e2e`,
    );
  }
});

test('PR artifact checks compile the same release-stamped source shape as Electron release', async () => {
  const quality = await readFile(join(root, '.github', 'workflows', 'quality.yml'), 'utf8');
  const packagedStart = quality.indexOf('  packaged-bundle:');
  const packagedEnd = quality.indexOf('\n  supply-chain:', packagedStart);

  assert.notEqual(packagedStart, -1, 'quality must retain a packaged-artifact job');
  assert.notEqual(packagedEnd, -1, 'the packaged-artifact job must remain a distinct job');

  const packaged = quality.slice(packagedStart, packagedEnd);
  const stampIndex = packaged.indexOf('node scripts/stamp-version.mjs --inc 0');
  const buildIndex = packaged.indexOf('run: pnpm build', stampIndex);
  const typecheckIndex = packaged.indexOf('run: pnpm typecheck', buildIndex);

  assert.ok(stampIndex >= 0, 'PR artifact checks must stamp a representative release version');
  assert.ok(buildIndex > stampIndex, 'the release-stamped tree must be built after stamping');
  assert.ok(
    typecheckIndex > buildIndex,
    'the release-stamped tree must be typechecked after build',
  );
  assert.match(packaged, /run: pnpm audit:sbom/);
  assert.match(packaged, /node scripts\/verify-release-version\.mjs/);
  assert.match(packaged, /--service-meta packages\/app\/dist\/service-bundle\.meta\.json/);
  assert.match(packaged, /--sbom artifacts\/gezel\.cdx\.json/);
  assert.match(
    packaged,
    /appstreamcli validate packages\/app\/assets\/com\.bendyline\.gezel\.metainfo\.xml/,
  );
});

test('npm release-only source checks are shared by local validation and PR CI', async () => {
  const [rootPackageSource, quality, publish] = await Promise.all([
    readFile(join(root, 'package.json'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'quality.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'publish-npm.yml'), 'utf8'),
  ]);
  const scripts = JSON.parse(rootPackageSource).scripts;
  const validateSteps = scripts['validate:unlocked'].split(' && ');

  assert.ok(
    validateSteps.includes('pnpm check:release-toolchain'),
    'pnpm all must validate the npm release toolchain',
  );
  assert.ok(
    validateSteps.includes('pnpm check:npm-release-candidate:unbuilt'),
    'pnpm all must exercise release-stamped npm tarballs',
  );
  assert.equal(
    scripts['check:npm-release-candidate:unbuilt'],
    'node scripts/rehearse-npm-release.mjs',
  );

  const npmJobStart = quality.indexOf('  npm-release-candidate:');
  const npmJobEnd = quality.indexOf('\n  supply-chain:', npmJobStart);
  assert.notEqual(npmJobStart, -1, 'PR CI must retain an npm release-candidate job');
  assert.notEqual(npmJobEnd, -1, 'the npm release-candidate job must remain distinct');
  const npmJob = quality.slice(npmJobStart, npmJobEnd);
  assert.match(npmJob, /run: pnpm check:release-toolchain/);
  assert.match(npmJob, /run: pnpm check:npm-release-candidate/);

  assert.match(publish, /run: xvfb-run -a pnpm validate/);
});

test('macOS release installs the finished PKG and exercises recovery', async () => {
  const workflow = await readFile(
    join(root, '.github', 'workflows', 'release-electron.yml'),
    'utf8',
  );
  const macPkgSmokeStart = workflow.indexOf('- name: Smoke-test macOS PKG install and recovery');
  const macPkgSmokeEnd = workflow.indexOf(
    '- name: Verify macOS update metadata was generated',
    macPkgSmokeStart,
  );
  assert.notEqual(macPkgSmokeStart, -1, 'macOS release must install the finished PKG');
  const macPkgSmoke = workflow.slice(macPkgSmokeStart, macPkgSmokeEnd);
  assert.equal(
    macPkgSmoke.match(/install_pkg "/g)?.length,
    4,
    'macOS PKG smoke must cover clean install, reinstall, disabled-state recovery, and reinstall after uninstall',
  );
  assert.equal(
    macPkgSmoke.match(/sudo \/usr\/sbin\/installer -pkg "\$pkg" -target \//g)?.length,
    1,
    'every macOS PKG install must go through the diagnostic wrapper',
  );
  assert.match(macPkgSmoke, /sudo tail -n 400 \/var\/log\/install\.log/);
  assert.match(macPkgSmoke, /process == "package_script_service"/);
  assert.match(macPkgSmoke, /sudo dscl \. -read \/Users\/_gezeld/);
  assert.match(macPkgSmoke, /launchctl disable "system\/\$daemon_label"/);
  assert.match(macPkgSmoke, /assert_installed_health/);
  assert.match(macPkgSmoke, /createServer\(\)\.listen\(6228, "127\.0\.0\.1"/);
  assert.match(macPkgSmoke, /\[\[ "\$port" -ne 6228 \]\]/);
  assert.match(macPkgSmoke, /kill -0 "\$port_blocker_pid"/);
  assert.match(macPkgSmoke, /\.gezel-bundle\.shared-readonly-v1/);
  assert.match(macPkgSmoke, /! -user root -o -perm -002 -o -perm -020/);
  assert.match(macPkgSmoke, /--cacert "\$runtime_dir\/cert\.pem"/);
  assert.match(macPkgSmoke, /service\.staging-999999999-/);
  assert.match(macPkgSmoke, /\[\[ ! -e "\$abandoned_staging" \]\]/);
  assert.match(macPkgSmoke, /sudo \/bin\/bash "\$uninstaller"\n/);
  assert.match(macPkgSmoke, /--remove-machine-data --remove-shared-data/);
  assert.match(macPkgSmoke, /\[\[ -e "\$data_dir\/\.gezel-uninstall-preserve-smoke" \]\]/);
  assert.match(macPkgSmoke, /! \/usr\/sbin\/pkgutil --pkg-info "\$package_id"/);
  assert.match(macPkgSmoke, /trap cleanup EXIT/);
});

test('the release page names the macOS the package needs', async () => {
  const [builder, workflow] = await Promise.all([
    readFile(join(root, 'packages', 'app', 'electron-builder.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'release-electron.yml'), 'utf8'),
  ]);
  // The v1.27002.121 page offered the .pkg to any Mac with Apple silicon, and
  // the package then refused macOS 14.
  const floor = /^ {2}minimumSystemVersion: '(\d+)\.0'$/m.exec(builder)?.[1];
  assert.ok(floor, 'electron-builder.yml must set a whole macOS version as the floor');
  assert.ok(
    workflow.includes(`| Mac with Apple silicon, macOS ${floor} or newer | \`Gezel-`),
    `the Mac row must say macOS ${floor} or newer`,
  );
});

test('Windows ships an installer per arch, each built on its own runner, behind one update feed', async () => {
  const workflow = await readFile(
    join(root, '.github', 'workflows', 'release-electron.yml'),
    'utf8',
  );
  const jobs = workflowJobs(workflow);
  const windows = jobs['build-windows'];
  assert.ok(windows, 'release must build Windows');
  // The service bundle carries the build host's native addons, so each arch
  // is packaged on a runner of that arch, never cross-built.
  assert.match(windows, /- arch: x64\n\s+runner: windows-latest/);
  assert.match(windows, /- arch: arm64\n\s+runner: windows-11-arm/);
  assert.match(windows, /runs-on: \$\{\{ matrix\.runner \}\}/);
  assert.match(windows, /electron-builder --win nsis:\$\{\{ matrix\.arch \}\} --publish never/);
  // Without it the arm64 installer's 7-Zip plugin skips every ARM64-filtered
  // executable and installs an app with no .exe or .dll.
  assert.match(
    windows,
    /ELECTRON_BUILDER_7Z_FILTER: \$\{\{ matrix\.arch == 'arm64' && 'BCJ' \|\| '' \}\}/,
  );
  assert.match(windows, /native-bin\/win32-\$\{\{ matrix\.arch \}\}\/gezel-service-host\.exe/);
  assert.match(windows, /name: windows-artifacts-\$\{\{ matrix\.arch \}\}/);
  assert.doesNotMatch(windows, /win32-x64\/gezel-service-host/);

  // Both legs upload a latest.yml; publishing both would collide and
  // publishing one would hand every machine that arch's installer.
  const release = jobs.release;
  assert.match(
    release,
    /merge-windows-update-feed\.mjs \\\n\s+artifacts\/windows-artifacts-x64\/latest\.yml \\\n\s+artifacts\/windows-artifacts-arm64\/latest\.yml/,
  );
  assert.match(release, /rm artifacts\/windows-artifacts-arm64\/latest\.yml/);
  assert.ok(
    release.indexOf('Merge the Windows update feeds') <
      release.indexOf('Stage assets and generate SHA256SUMS'),
    'the feed is merged before assets are staged, attested and published',
  );
});

// The 1.26339.116 audit found the uninstall smoke checked only that the
// service was gone, and nothing upgraded from what people actually run.
test('Windows checks what uninstall keeps and upgrades from the published release', async () => {
  const workflow = await readFile(
    join(root, '.github', 'workflows', 'release-electron.yml'),
    'utf8',
  );
  const windows = workflowJobs(workflow)['build-windows'];
  assert.ok(windows, 'release must build Windows');
  const uninstall = windows.indexOf('- name: Uninstall Windows installer smoke');
  const published = windows.indexOf('- name: Smoke-test upgrade from the published release');
  assert.ok(
    uninstall > 0 && published > uninstall,
    'the published upgrade starts from a clean machine',
  );
  assert.match(windows, /foreach \(\$tree in @\('service', 'service\.previous'\)\)/);
  assert.match(windows, /assets\\models\\uninstall-smoke\\keep\.bin/);
  assert.match(windows, /shared\\projects\\uninstall-smoke\\keep\.txt/);
  assert.match(windows, /gh release view --repo \$env:GITHUB_REPOSITORY --json tagName/);
  assert.match(windows, /Install-Gezel \$installer\.FullName @\('--updated', '\/S'\)/);
  assert.match(windows, /Wait-ServiceVersion \$env:GEZEL_EXPECTED_VERSION/);
});

test('Linux release builds name their runner image, and the pnpm store is keyed by it', async () => {
  const [electron, npm, docker, setup, installerVerifier] = await Promise.all([
    readFile(join(root, '.github', 'workflows', 'release-electron.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'publish-npm.yml'), 'utf8'),
    readFile(join(root, '.github', 'workflows', 'release-docker.yml'), 'utf8'),
    readFile(join(root, '.github', 'actions', 'setup-workspace', 'action.yml'), 'utf8'),
    readFile(join(root, 'scripts', 'verify-installer-licenses.mjs'), 'utf8'),
  ]);
  // node-pty has no Linux prebuilds, so bundles carry the pty.node pnpm compiled
  // on whichever runner filled the store. One compiled on ubuntu-latest (26.04,
  // glibc 2.43) does not load on 24.04, the Docker base, or Debian 12; on
  // 2026-11-30 all three x64 images failed on it.
  const linux = workflowJobs(electron)['build-linux'];
  assert.ok(linux, 'release must build Linux');
  assert.match(linux, /- arch: x64\n\s+runner: ubuntu-24\.04\n/);
  assert.match(linux, /- arch: arm64\n\s+runner: ubuntu-24\.04-arm\n/);

  const npmJobs = Object.entries(workflowJobs(npm)).filter(([, job]) =>
    /runs-on: ubuntu/.test(job),
  );
  assert.ok(npmJobs.length >= 4, `parsed only ${npmJobs.length} publish-npm.yml jobs`);
  for (const [id, job] of npmJobs) {
    assert.match(job, /runs-on: ubuntu-24\.04\n/, `publish-npm.yml ${id} must run on ubuntu-24.04`);
  }
  assert.doesNotMatch(docker, /ubuntu-latest/);

  const storeKey = String.raw`pnpm-store-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\$\{\{ steps\.store\.outputs\.image \}\}-`;
  assert.match(setup, new RegExp(`key: ${storeKey}\\$\\{\\{ hashFiles`));
  assert.match(setup, new RegExp(`restore-keys: ${storeKey}\\n`));
  assert.match(setup, /image="\$\{ImageOS:-\}"/);

  // The pins keep the runner from compiling above the floor; this check is
  // what notices when something does. The v1.26334.114 draft's x64 packages
  // declared glibc 2.38 and carried a pty.node needing GLIBC_2.42, inside
  // service-bundle.tar.gz, so a scan that reads no tarball proves nothing.
  assert.match(
    installerVerifier,
    /if \(\['\.deb', '\.rpm'\]\.includes\(extname\(artifact\)\.toLowerCase\(\)\)\) \{\n\s+const \{ elfFiles, tarballs, highest \} = await verifyLinuxSymbolFloor\(scratch\);/,
  );
  assert.match(installerVerifier, /if \(tarballs === 0\) \{/);
  const legalStart = electron.indexOf('- name: Verify Linux installer legal payloads');
  const legal = electron.slice(legalStart, electron.indexOf('\n      - ', legalStart + 1));
  assert.match(
    legal,
    /for installer in packages\/app\/dist\/installers\/\*\.deb packages\/app\/dist\/installers\/\*\.rpm; do/,
  );
  assert.match(legal, /node scripts\/verify-installer-licenses\.mjs "\$installer"/);
});
