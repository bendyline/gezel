/**
 * The one guarantee that keeps `scripts/native-payload.mjs` honest: it must
 * describe exactly what `.github/workflows/build-native.yml`'s matrix builds.
 *
 * Without this, adding an engine leg to the matrix and forgetting the table
 * fails open — the tagged native build packs an archive that quietly lacks
 * the new binary, every downstream gate passes because it only checks the
 * archive *set*, and the first symptom is a user whose engine won't start.
 * Adding a table entry with no matrix leg fails the other way: the tagged
 * build dies at pack time with no obvious cause.
 *
 * Parsed with a line scanner rather than a YAML library — no workspace
 * package depends on one, and pulling in a parser to lint a file we author
 * ourselves isn't worth the supply-chain surface. The scanner asserts it
 * found a plausible matrix so a reformat can't silently no-op the check.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_FOR_BINARY,
  FIRST_NATIVE_RELEASE,
  FIRST_NATIVE_RELEASE_BINARY,
  NATIVE_PAYLOAD,
  allPlatformKeys,
  binariesInRelease,
  expectedBinaries,
  platformKeysForEngine,
  platformKeysInRelease,
  sharedHelperCopies,
} from './native-payload.mjs';
import { shareNativeHelpers } from './share-native-helpers.mjs';

const workflowPath = fileURLToPath(
  new URL('../.github/workflows/build-native.yml', import.meta.url),
);
const workflow = readFileSync(workflowPath, 'utf8');
const unixWrapperPaths = [
  '../native/engines/llama-cpp/build.sh',
  '../native/engines/sd-cpp/build.sh',
  '../native/engines/whisper-cpp/build.sh',
  '../native/engines/ds4/build.sh',
  '../native/helpers/device-health/build.sh',
  '../native/helpers/sandbox/build.sh',
].map((path) => [path, readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')]);
const windowsWrapperPaths = [
  '../native/engines/llama-cpp/build.ps1',
  '../native/engines/sd-cpp/build.ps1',
  '../native/engines/whisper-cpp/build.ps1',
  '../native/helpers/device-health/build.ps1',
  '../native/helpers/service-host/build.ps1',
].map((path) => [path, readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')]);

/** Every `{platform, variant, artifact}` entry in the build matrix. */
function parseMatrix() {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => /^ {8}include:$/.test(line));
  assert.notEqual(start, -1, 'could not find the matrix `include:` block');

  const entries = [];
  let current = null;
  for (const line of lines.slice(start + 1)) {
    // The matrix ends where the job body resumes at four-space indent.
    if (/^ {4}\S/.test(line)) break;
    const entryStart = line.match(/^ {10}- (\w+): (.*)$/);
    if (entryStart) {
      current = {};
      entries.push(current);
      current[entryStart[1]] = unquote(entryStart[2]);
      continue;
    }
    const field = line.match(/^ {12}(\w+): (.*)$/);
    if (field && current) current[field[1]] = unquote(field[2]);
  }
  return entries;
}

function unquote(value) {
  return value
    .trim()
    .replace(/^'(.*)'$/, '$1')
    .replace(/^"(.*)"$/, '$1');
}

/** Matrix entries collapsed into the same shape as NATIVE_PAYLOAD. */
function payloadFromMatrix() {
  const byKey = new Map();
  for (const entry of parseMatrix()) {
    assert.ok(entry.platform, `matrix entry for ${entry.engine} has no platform`);
    assert.ok(entry.artifact, `matrix entry for ${entry.engine} has no artifact`);
    const key = entry.variant ? `${entry.platform}-${entry.variant}` : entry.platform;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(entry.artifact);
  }
  return byKey;
}

test('the build matrix parses into a plausible set of legs', () => {
  const entries = parseMatrix();
  assert.ok(
    entries.length >= 20,
    `parsed only ${entries.length} matrix entries — the scanner has drifted from the workflow's shape`,
  );
  for (const entry of entries) {
    assert.ok(entry.engine, 'every matrix entry names an engine');
    assert.ok(entry.runner, `matrix entry for ${entry.engine} has no runner`);
  }
});

test('Linux legs name their runner image, so the glibc floor cannot move with ubuntu-latest', () => {
  const linux = parseMatrix().filter((entry) => entry.platform.startsWith('linux-'));
  assert.ok(linux.length >= 10, `parsed only ${linux.length} Linux legs`);
  for (const entry of linux) {
    const expected = entry.platform === 'linux-arm64' ? 'ubuntu-24.04-arm' : 'ubuntu-24.04';
    assert.equal(
      entry.runner,
      expected,
      `${entry.engine} ${entry.platform}${entry.variant ? `-${entry.variant}` : ''} must build on ${expected}, the image LINUX_MAX_GLIBC describes`,
    );
  }
  assert.match(workflow, /^ {2}LINUX_MAX_GLIBC: '2\.38'$/m);
});

test('Apple system inference ships only on Apple silicon and compiles the shared iOS adapter', () => {
  const entries = parseMatrix().filter((entry) => entry.engine === 'apple-fm');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].platform, 'darwin-arm64');
  assert.equal(entries[0].kind, 'helper');
  assert.equal(entries[0].runner, 'xcode-27');
  assert.ok(expectedBinaries('darwin-arm64').includes('gezel-apple-fm'));
  const build = readFileSync(
    new URL('../native/helpers/apple-fm/build.sh', import.meta.url),
    'utf8',
  );
  assert.match(build, /runtime\/ios\/Sources\/GezelRuntime/);
  assert.match(build, /-weak_framework -Xlinker FoundationModels/);
  assert.match(workflow, /run: bash native\/helpers\/apple-fm\/check-mobile\.sh/);
  const mobile = readFileSync(
    new URL('../.github/workflows/mobile-native.yml', import.meta.url),
    'utf8',
  );
  assert.match(mobile, /options: \[all, ios, android\]/);
  for (const platform of ['ios', 'android']) {
    assert.match(mobile, new RegExp(`name: mobile-sdk-${platform}`));
    assert.match(mobile, new RegExp(`release-sdk\\.py pack ${platform}`));
  }
});

test('tagged native releases require both mobile SDKs and exclude app artifacts', () => {
  const mobile = readFileSync(
    new URL('../.github/workflows/mobile-native.yml', import.meta.url),
    'utf8',
  );
  assert.match(mobile, /workflow_call:/);
  assert.match(workflow, /needs: \[build, mobile\]/);
  assert.match(workflow, /uses: \.\/\.github\/workflows\/mobile-native\.yml/);
  assert.match(workflow, /startsWith\(github.ref, 'refs\/tags\/native-v'\) && 'all'/);
  assert.match(workflow, /pattern: mobile-sdk-\*/);
  assert.match(workflow, /for platform in ios android/);
  assert.match(workflow, /release-sdk\.py verify/);
  assert.match(mobile, /GEZEL_MOBILE_SDK_VERSION: \$\{\{ needs.bridge.outputs.sdk-version \}\}/);
  assert.doesNotMatch(mobile, /secrets: inherit|secrets\./);
  assert.equal(
    (mobile.match(/if: \$\{\{ !startsWith\(github.ref, 'refs\/tags\/native-v'\) \}\}/g) ?? [])
      .length,
    3,
  );
});

test('x64 CUDA builds retain the Pascal PTX compatibility floor', () => {
  const llamaCuda = parseMatrix().filter(
    (entry) =>
      entry.engine === 'llama-cpp' && entry.variant === 'cuda' && entry.platform.endsWith('-x64'),
  );
  assert.equal(llamaCuda.length, 2, 'expected Linux and Windows x64 llama CUDA legs');
  for (const entry of llamaCuda) {
    const architectures = entry.llama_cuda_arch.split(';');
    assert.ok(
      architectures.includes('60-virtual'),
      `${entry.platform} lost the Pascal compute_60 PTX fallback`,
    );
    assert.ok(
      architectures.some((architecture) => architecture.replace(/-(?:real|virtual)$/, '') === '90'),
      `${entry.platform} lost Hopper coverage / the high PTX target`,
    );
  }
});

test('sd.cpp CUDA legs build against the llama CUDA leg they share a key with', () => {
  const matrix = parseMatrix();
  const llamaCuda = new Map(
    matrix
      .filter((entry) => entry.engine === 'llama-cpp' && entry.variant === 'cuda')
      .map((entry) => [entry.platform, entry]),
  );
  const sdCuda = matrix.filter((entry) => entry.engine === 'sd-cpp' && entry.variant === 'cuda');
  assert.deepEqual(sdCuda.map((entry) => entry.platform).sort(), [
    'linux-arm64',
    'linux-x64',
    'win32-arm64',
  ]);
  for (const entry of sdCuda) {
    const llama = llamaCuda.get(entry.platform);
    assert.ok(
      llama,
      `no llama-cpp CUDA leg on ${entry.platform} stages the libraries sd-server links`,
    );
    // `cuda_pkg` selects the Linux apt toolkit, `cuda_version` the pinned
    // Windows ARM64 archives.
    for (const field of ['cuda_pkg', 'cuda_version', 'runner']) {
      assert.equal(
        entry[field],
        llama[field],
        `${entry.platform} sd-server must build against the toolkit whose CUDA runtime llama stages (${field})`,
      );
    }
    assert.ok(entry.sd_cuda_arch, `${entry.platform} sd CUDA leg must pin sd_cuda_arch`);
    assert.equal(
      entry.sd_cuda_arch,
      llama.llama_cuda_arch,
      `${entry.platform} sd-server and llama-server ship in one -cuda key; change their GPU coverage together`,
    );
  }

  const sd = unixWrapperPaths.find(([path]) => path.includes('sd-cpp/build.sh'))?.[1] ?? '';
  assert.match(sd, /-DCMAKE_CUDA_ARCHITECTURES=\$sd_cuda_arch/);
  assert.match(
    sd,
    /"\$os" == "Linux" && "\$backend" == "cuda" \]\]; then\s+jobs_flag="-j2"/,
    'an uncapped -j runs the hosted runners out of memory under nvcc',
  );
  assert.match(
    sd,
    /jobs_flag="-j\$\{build_jobs\}"/,
    'an uncapped -j runs the hosted runners out of memory on the CPU and Vulkan legs too',
  );
  assert.match(workflow, /^ {6}SD_CUDA_ARCH: \$\{\{ matrix\.sd_cuda_arch \|\| '' \}\}$/m);

  const sdWindows =
    windowsWrapperPaths.find(([path]) => path.includes('sd-cpp/build.ps1'))?.[1] ?? '';
  assert.match(sdWindows, /-DCMAKE_CUDA_ARCHITECTURES=\$sdCudaArch/);
  assert.match(
    sdWindows,
    /\$env:SD_BACKEND_TAG -eq '1'/,
    'the Windows CUDA sd-server must land in the -cuda key, not over the portable build',
  );
  assert.match(
    sdWindows,
    /if \(\$arm64Cuda\) \{[^}]*'-DCMAKE_POLICY_DEFAULT_CMP0091=NEW'/,
    "without it sd.cpp's own CUDA objects build against the static C runtime on win32-arm64",
  );
});

test('the CUDA whisper-server builds against its key-mate llama leg, statically', () => {
  const matrix = parseMatrix();
  const whisperCuda = matrix.filter(
    (entry) => entry.engine === 'whisper-cpp' && entry.variant === 'cuda',
  );
  assert.deepEqual(
    whisperCuda.map((entry) => entry.platform),
    ['win32-arm64'],
  );
  for (const entry of whisperCuda) {
    const llama = matrix.find(
      (candidate) =>
        candidate.engine === 'llama-cpp' &&
        candidate.variant === 'cuda' &&
        candidate.platform === entry.platform,
    );
    assert.ok(
      llama,
      `no llama-cpp CUDA leg on ${entry.platform} stages the libraries whisper links`,
    );
    for (const field of ['cuda_version', 'runner']) {
      assert.equal(entry[field], llama[field], `${entry.platform} whisper ${field}`);
    }
    assert.equal(
      entry.whisper_cuda_arch,
      llama.llama_cuda_arch,
      `${entry.platform} whisper-server and llama-server ship in one -cuda key; change their GPU coverage together`,
    );
  }
  assert.match(workflow, /^ {6}WHISPER_BACKEND: \$\{\{ matrix\.whisper_backend \|\| '' \}\}$/m);
  assert.match(workflow, /^ {6}WHISPER_CUDA_ARCH: \$\{\{ matrix\.whisper_cuda_arch \|\| '' \}\}$/m);

  // llama-server's ggml*.dll sit in the same folder under the same names,
  // from a different ggml: a shared whisper build would overwrite them.
  const whisperWindows =
    windowsWrapperPaths.find(([path]) => path.includes('whisper-cpp/build.ps1'))?.[1] ?? '';
  assert.match(whisperWindows, /'-DGGML_CUDA=ON', '-DBUILD_SHARED_LIBS=OFF'/);
  assert.match(whisperWindows, /\$outKey = if \(\$arm64Cuda\) \{ "\$platform-cuda" \}/);
  assert.match(whisperWindows, /must link ggml statically/);
});

test('Windows-on-ARM CUDA targets RTX Spark with a pinned toolkit', () => {
  const legs = parseMatrix().filter(
    (entry) => entry.platform === 'win32-arm64' && entry.variant === 'cuda',
  );
  assert.deepEqual(legs.map((entry) => entry.engine).sort(), [
    'llama-cpp',
    'sd-cpp',
    'whisper-cpp',
  ]);
  for (const entry of legs) {
    assert.equal(
      entry.runner,
      'windows-11-arm',
      `${entry.engine} must build where its ARM64 checks run`,
    );
    assert.equal(entry.cuda_version, '13.4.1', `${entry.engine} toolkit`);
    // N1X is GB10 silicon: the same target as the linux-arm64 CUDA legs.
    assert.equal(
      entry.llama_cuda_arch ?? entry.sd_cuda_arch ?? entry.whisper_cuda_arch,
      '121a-real',
      entry.engine,
    );
  }

  // The toolkit is assembled by one script, which CI and a local RTX Spark
  // build both run, so the pins live there.
  const start = workflow.indexOf('      - name: Install CUDA Toolkit (Windows ARM64)');
  const end = workflow.indexOf('      # ── Linux CPU baseline build deps', start);
  assert.notEqual(start, -1, 'could not find the Windows ARM64 CUDA install step');
  assert.notEqual(end, -1, 'could not find the end of the Windows ARM64 CUDA install step');
  assert.match(workflow.slice(start, end), /native\/scripts\/install-cuda-arm64\.ps1 -Root /);
  const step = readFileSync(
    fileURLToPath(new URL('../native/scripts/install-cuda-arm64.ps1', import.meta.url)),
    'utf8',
  );
  const pins = [...step.matchAll(/'([a-z_]+\/windows-arm64\/[\w.-]+\.zip)'\s*=\s*'([0-9a-f]+)'/g)];
  assert.deepEqual(pins.map(([, path]) => path.split('/')[0]).sort(), [
    'cccl',
    'cuda_crt',
    'cuda_cudart',
    'cuda_cuobjdump',
    'cuda_nvcc',
    'cuda_nvml_dev',
    'libcublas',
    'libnvvm',
  ]);
  for (const [, path, digest] of pins) {
    assert.match(digest, /^[0-9a-f]{64}$/, `${path} is not pinned to a sha256`);
  }
  assert.match(step, /Get-FileHash -Algorithm SHA256/);
  assert.match(step, /https:\/\/developer\.download\.nvidia\.com\/compute\/cuda\/redist/);

  const llama =
    windowsWrapperPaths.find(([path]) => path.includes('llama-cpp/build.ps1'))?.[1] ?? '';
  assert.match(llama, /'-DGGML_CPU=OFF'/, 'ggml-cuda.dll must come from a CPU-less MSVC configure');
  assert.match(llama, /--target ggml-cuda/);
  assert.match(llama, /arm64-windows-cuda\.cmake/);
});

test('ROCm legs build exactly the GPU targets discovery trusts, from a pinned SDK', () => {
  // Discovery decides from ROCM_GFX_TARGETS before a download and from the
  // build's own record after one; a target in one list and not the others is
  // a GPU handed to a build with no code for it.
  const core = readFileSync(
    fileURLToPath(new URL('../packages/core/src/native/rocm-devices.ts', import.meta.url)),
    'utf8',
  );
  const block = core.match(/export const ROCM_GFX_TARGETS[^=]*=\s*Object\.freeze\(\[([^\]]*)\]/);
  assert.ok(block, 'could not find ROCM_GFX_TARGETS in rocm-devices.ts');
  const targets = [...block[1].matchAll(/'(gfx[0-9a-f]+)'/g)].map(([, gfx]) => gfx);
  assert.ok(targets.length >= 1);

  const legs = parseMatrix().filter((entry) => entry.variant === 'rocm');
  assert.deepEqual(legs.map((entry) => entry.platform).sort(), ['linux-x64', 'win32-x64']);
  for (const entry of legs) {
    assert.equal(entry.engine, 'llama-cpp');
    assert.equal(entry.needs_rocm, 'true', `${entry.platform} installs the ROCm SDK`);
    assert.deepEqual(entry.rocm_gpu_targets.split(';'), targets, `${entry.platform} targets`);
  }
  // MSVC 14.51 (windows-latest) breaks HIP's <cmath>, as it broke nvcc.
  assert.equal(legs.find((entry) => entry.platform === 'win32-x64').runner, 'windows-2022');

  const defaults = [
    [/'(gfx[0-9a-fgx;]+)'\s*\n\}/, 'build.ps1'],
    [/LLAMA_ROCM_TARGETS:-([0-9a-fgx;]+)\}/, 'build.sh'],
  ];
  for (const [pattern, name] of defaults) {
    const contents = [...unixWrapperPaths, ...windowsWrapperPaths].find(([path]) =>
      path.endsWith(`llama-cpp/${name}`),
    )[1];
    const match = contents.match(pattern);
    assert.ok(match, `could not find the default ROCm targets in ${name}`);
    assert.deepEqual(match[1].split(';'), targets, `${name} default targets`);
  }
  const llama =
    windowsWrapperPaths.find(([path]) => path.includes('llama-cpp/build.ps1'))?.[1] ?? '';
  assert.match(llama, /--target ggml-hip/);
  assert.match(llama, /trim-rocm-kpack\.mjs/);

  const requirements = readFileSync(
    fileURLToPath(new URL('../native/scripts/rocm-sdk-requirements.txt', import.meta.url)),
    'utf8',
  );
  const pinned = [
    ...requirements.matchAll(
      /^([a-z0-9-]+)==([\w.]+)((?:\s*\\\s*\n\s*--hash=sha256:[0-9a-f]{64})+)/gm,
    ),
  ];
  const devices = pinned
    .map(([, name]) => name.match(/^rocm-sdk-device-(gfx[0-9a-f]+)$/)?.[1])
    .filter(Boolean);
  assert.deepEqual(devices, targets, 'one pinned device wheel per target');
  for (const [, name, , hashes] of pinned) {
    const count = hashes.match(/--hash=/g).length;
    // Every wheel needs its Linux and its Windows hash; the source archive has one.
    assert.equal(count, name === 'rocm' ? 1 : 2, `${name} is not pinned for both platforms`);
  }
  assert.deepEqual(
    pinned.map(([, name]) => name).filter((name) => !name.startsWith('rocm-sdk-device-')),
    ['rocm', 'rocm-sdk-core', 'rocm-sdk-libraries', 'rocm-sdk-devel'],
  );
  for (const step of ['Install ROCm SDK (Linux)', 'Install ROCm SDK (Windows)']) {
    const start = workflow.indexOf(`      - name: ${step}`);
    assert.notEqual(start, -1, `could not find ${step}`);
    const body = workflow.slice(start, workflow.indexOf('      - name:', start + 10));
    assert.match(body, /--require-hashes --no-deps/, step);
    assert.match(body, /rocm-sdk-requirements\.txt/, step);
  }
});

test('releases published before a key existed are not asked for it', () => {
  for (const [key, version] of Object.entries(FIRST_NATIVE_RELEASE)) {
    assert.ok(NATIVE_PAYLOAD[key], `FIRST_NATIVE_RELEASE names ${key}, which nothing ships`);
    const [major, minor, patch] = version.split('.').map(Number);
    const before = `${major}.${minor}.${patch - 1}`;
    assert.ok(!platformKeysInRelease(before).includes(key), `${before} predates ${key}`);
    assert.ok(platformKeysInRelease(version).includes(key), `${version} first ships ${key}`);
    assert.ok(platformKeysInRelease(`${major}.${minor + 1}.0`).includes(key));
  }
  const unchanged = allPlatformKeys().filter((key) => !FIRST_NATIVE_RELEASE[key]);
  assert.deepEqual(platformKeysInRelease('0.0.1'), unchanged);
  assert.deepEqual(platformKeysInRelease('native-v99.0.0'), allPlatformKeys());
  assert.throws(() => platformKeysInRelease('latest'), /not a native release version/);

  // Every check against an already-published release passes it, or the
  // first new key fails every desktop release until the next native one.
  for (const name of ['release-electron.yml', 'release-msix.yml', 'release-mas.yml']) {
    const contents = readFileSync(
      fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)),
      'utf8',
    );
    assert.match(contents, /check-native-payload\.mjs --list-keys --release "\$version"/, name);
    assert.doesNotMatch(contents, /check-native-payload\.mjs --list-keys\)/, name);
  }
});

test('releases published before a binary existed are not asked for it', () => {
  for (const [entry, version] of Object.entries(FIRST_NATIVE_RELEASE_BINARY)) {
    const [key, binary] = entry.split('/');
    assert.ok(
      NATIVE_PAYLOAD[key]?.includes(binary),
      `FIRST_NATIVE_RELEASE_BINARY names ${entry}, which nothing ships`,
    );
    const [major, minor, patch] = version.split('.').map(Number);
    const before = `${major}.${minor}.${patch - 1}`;
    const file = expectedBinaries(key).find((name) => name.startsWith(binary));
    assert.ok(!binariesInRelease(key, before).includes(binary), `${before} predates ${entry}`);
    assert.ok(binariesInRelease(key, version).includes(binary), `${version} ships ${entry}`);
    assert.ok(!expectedBinaries(key, before).includes(file), `${key} in ${before}`);
    assert.ok(expectedBinaries(key).includes(file), 'a new build always carries it');
    // Gated per key: other keys that already carry the binary are not asked to drop it.
    for (const other of allPlatformKeys()) {
      if (other === key || FIRST_NATIVE_RELEASE_BINARY[`${other}/${binary}`]) continue;
      if (NATIVE_PAYLOAD[other]?.includes(binary)) {
        assert.ok(binariesInRelease(other, before).includes(binary), `${other} in ${before}`);
      }
    }
  }
  assert.equal(expectedBinaries('no-such-key', '0.1.52'), null);

  // The packaging jobs stage the pinned release, so their check must ask only
  // for what that release carries: without --release, an arm64 runner wants
  // the vec0.dll that first ships in a later release and fails the build.
  for (const name of ['release-electron.yml', 'release-msix.yml', 'release-mas.yml']) {
    const contents = readFileSync(
      fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)),
      'utf8',
    );
    const checks = contents.match(/check-native-payload\.mjs --root [^\n]*/g) ?? [];
    assert.ok(checks.length > 0, `${name} checks its staged payload`);
    for (const check of checks) assert.match(check, /--release "\$version"$/, name);
  }
});

test('libraries keep their own extension on Windows keys', () => {
  assert.ok(expectedBinaries('win32-arm64').includes('vec0.dll'));
  assert.ok(expectedBinaries('win32-arm64').includes('uv.exe'));
  assert.ok(!expectedBinaries('win32-arm64').includes('vec0.dll.exe'));
});

test('native-payload.mjs covers exactly the platform keys the matrix builds', () => {
  const fromMatrix = [...payloadFromMatrix().keys()].sort();
  assert.deepEqual(allPlatformKeys().sort(), fromMatrix);
});

test('each platform key lists exactly the binaries its matrix legs emit, and the shared helpers', () => {
  for (const [key, artifacts] of payloadFromMatrix()) {
    const shared = sharedHelperCopies().filter(({ to }) => to === key);
    assert.deepEqual(
      expectedBinaries(key)?.slice().sort(),
      [...artifacts, ...shared.map(({ file }) => file)].sort(),
      `payload for ${key} disagrees with the build matrix`,
    );
  }
});

test('every Windows and Linux engine archive gets the device-health helper of its platform', (t) => {
  const copies = sharedHelperCopies();
  const engineKeys = allPlatformKeys().filter((key) => /^(?:win32|linux)-[^-]+-/.test(key));
  assert.ok(engineKeys.length >= 12, `found only ${engineKeys.length} engine keys`);
  assert.deepEqual(
    copies.map(({ to }) => to),
    engineKeys,
  );
  for (const { from, file } of copies) assert.ok(expectedBinaries(from).includes(file));

  // The release job copies after every leg is unpacked, and before the gate that asks for them.
  const at = (text) => {
    const index = workflow.indexOf(text);
    assert.notEqual(index, -1, `${text} is not in the workflow`);
    return index;
  };
  const copying = at('node scripts/share-native-helpers.mjs --root native/build');
  assert.ok(at('- name: Stage into native/build/') < copying);
  assert.ok(copying < at('node scripts/check-native-payload.mjs --root native/build --all'));

  const root = mkdtempSync(join(tmpdir(), 'gezel-share-helpers-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const key of allPlatformKeys()) mkdirSync(join(root, key));
  assert.throws(() => shareNativeHelpers(root), /gezel-device-health.* is missing/);
  for (const { from, file } of copies) writeFileSync(join(root, from, file), `built for ${from}`);
  assert.deepEqual(
    shareNativeHelpers(root),
    copies.map(({ to, file }) => `${to}/${file}`),
  );
  for (const { from, to, file } of copies)
    assert.equal(readFileSync(join(root, to, file), 'utf8'), `built for ${from}`);
  // Again changes nothing, but another build's helper is never replaced.
  shareNativeHelpers(root);
  writeFileSync(join(root, copies[0].to, copies[0].file), 'another build');
  assert.throws(() => shareNativeHelpers(root), /different bytes/);
});

test('no platform key is declared with an empty binary list', () => {
  for (const key of allPlatformKeys()) {
    assert.ok(NATIVE_PAYLOAD[key].length > 0, `${key} declares no binaries`);
  }
});

test('every staged binary is classified as an upstream engine or first-party', () => {
  // generate-sbom.mjs turns this mapping into the native components of the
  // published SBOM. An unclassified binary would be silently absent from it,
  // which is the failure mode the July 2026 audit found (the SBOM listed npm
  // packages only). Fail here instead, where the omission is obvious.
  const staged = new Set(Object.values(NATIVE_PAYLOAD).flat());
  for (const binary of staged) {
    assert.ok(
      binary in ENGINE_FOR_BINARY,
      `${binary} is staged but not classified in ENGINE_FOR_BINARY — give it an engine id, or null if we build it ourselves`,
    );
  }
  for (const binary of Object.keys(ENGINE_FOR_BINARY)) {
    assert.ok(staged.has(binary), `ENGINE_FOR_BINARY lists ${binary}, which nothing stages`);
  }
});

test('platformKeysForEngine reports where each engine actually ships', () => {
  // ds4 is GPU-only and llama-cpp is the sole multi-variant engine; both are
  // documented in native-payload.mjs's header, so a regression in either is a
  // regression in what the SBOM claims ships where.
  assert.deepEqual(platformKeysForEngine('ds4'), [
    'darwin-arm64',
    'linux-x64-cuda',
    'linux-arm64-cuda',
  ]);
  assert.ok(
    platformKeysForEngine('llama-cpp').every((key) => /-(?:cpu|vulkan|cuda|rocm|metal)$/.test(key)),
    'llama-cpp ships only under variant-suffixed keys',
  );
  assert.deepEqual(platformKeysForEngine('not-an-engine'), []);

  for (const engineId of new Set(Object.values(ENGINE_FOR_BINARY).filter(Boolean))) {
    assert.ok(
      platformKeysForEngine(engineId).length > 0,
      `${engineId} is mapped but ships on no platform key`,
    );
  }
});

test('standalone notarization trusts Accepted notarytool results without app assessment', () => {
  const start = workflow.indexOf('      - name: Notarize macOS native payload');
  const end = workflow.indexOf('      - name: Tear down keychain (macOS)', start);
  assert.notEqual(start, -1, 'could not find the standalone notarization step');
  assert.notEqual(end, -1, 'could not find the end of the standalone notarization step');
  const step = workflow.slice(start, end);

  assert.match(step, /xcrun notarytool submit/);
  assert.match(step, /\[\[ "\$status" != "Accepted" \|\| -z "\$submission_id" \]\]/);
  assert.doesNotMatch(
    step,
    /^\s*spctl\s/m,
    'bare command-line payloads must not be assessed as app bundles',
  );
});

test('Windows native signing passes resolved file paths to signtool', () => {
  const start = workflow.indexOf('      - name: Sign Windows native payload (Authenticode)');
  const end = workflow.indexOf('      - name: Import Apple signing certificate (macOS)', start);
  assert.notEqual(start, -1, 'could not find the Windows native signing step');
  assert.notEqual(end, -1, 'could not find the end of the Windows native signing step');
  const step = workflow.slice(start, end);

  assert.match(step, /"\$\(\$target\.FullName\)"/);
  assert.doesNotMatch(
    step,
    /"\$target\.FullName"/,
    'PowerShell appends literal `.FullName` inside this interpolation form',
  );
  assert.match(workflow, /TRUSTED_SIGNING_TOOL_ARCH=\$\(\$dlibDir\.Name\.ToLowerInvariant\(\)\)/);
  assert.match(step, /\$signingArch = \$env:TRUSTED_SIGNING_TOOL_ARCH/);
  assert.match(step, /Join-Path \$_\.FullName "\$signingArch\\signtool\.exe"/);
  assert.doesNotMatch(
    step,
    /\$env:PROCESSOR_ARCHITECTURE/,
    'signtool architecture must match the Trusted Signing plugin, not the runner host',
  );
});

test('macOS deployment compatibility is declared and checked before signing', () => {
  assert.match(workflow, /^\s{2}MACOSX_DEPLOYMENT_TARGET: '13\.3'$/m);
  const start = workflow.indexOf('      - name: Assert macOS deployment target');
  const end = workflow.indexOf('      # ── Code-sign the engine binaries', start);
  assert.notEqual(start, -1, 'could not find the macOS deployment-target gate');
  assert.notEqual(end, -1, 'could not find the signing boundary after the macOS gate');
  const step = workflow.slice(start, end);

  assert.match(step, /vtool -show-build/);
  assert.match(step, /version_gt "\$minos" "\$floor"/);
  assert.match(step, /No Mach-O files found/);
});

test('Unix native payloads fail closed on hosted-runner path leaks', () => {
  const start = workflow.indexOf('      - name: Assert no build-host paths');
  const end = workflow.indexOf('      # ── Code-sign the engine binaries', start);
  assert.notEqual(start, -1, 'could not find the build-host path gate');
  assert.notEqual(end, -1, 'could not find the signing boundary after the path gate');
  const step = workflow.slice(start, end);

  assert.match(step, /matrix\.engine != 'uv'/);
  assert.match(step, /!startsWith\(matrix\.platform, 'win32'\)/);
  assert.match(step, /\/home\/runner\/work\//);
  assert.match(step, /\/Users\/runner\/work\//);
  assert.doesNotMatch(step, /\[A-Za-z\]:\\\\a\\\\/);
});

test('Unix native wrappers configure stable source path remapping', () => {
  for (const [path, contents] of unixWrapperPaths) {
    assert.match(
      contents,
      /-ffile-prefix-map=/,
      `${path} does not configure source path remapping`,
    );
  }

  for (const path of [
    '../native/engines/llama-cpp/build.sh',
    '../native/engines/sd-cpp/build.sh',
    '../native/engines/whisper-cpp/build.sh',
  ]) {
    const contents = unixWrapperPaths.find(([candidate]) => candidate === path)?.[1] ?? '';
    assert.match(contents, /CMAKE_OSX_DEPLOYMENT_TARGET/);
  }

  for (const path of [
    '../native/engines/llama-cpp/build.sh',
    '../native/engines/sd-cpp/build.sh',
    '../native/engines/whisper-cpp/build.sh',
    '../native/engines/ds4/build.sh',
  ]) {
    const contents = unixWrapperPaths.find(([candidate]) => candidate === path)?.[1] ?? '';
    assert.match(
      contents,
      /MACOSX_DEPLOYMENT_TARGET:-13\.3/,
      `${path} does not default to the declared macOS 13.3 floor`,
    );
  }

  const llama = unixWrapperPaths.find(([path]) => path.includes('llama-cpp/build.sh'))?.[1] ?? '';
  const sd = unixWrapperPaths.find(([path]) => path.includes('sd-cpp/build.sh'))?.[1] ?? '';
  const ds4 = unixWrapperPaths.find(([path]) => path.includes('ds4/build.sh'))?.[1] ?? '';
  assert.match(llama, /CMAKE_CUDA_FLAGS=.*-Xcompiler=-ffile-prefix-map=/);
  assert.match(sd, /CMAKE_CUDA_FLAGS=.*-Xcompiler=-ffile-prefix-map=/);
  // sd.cpp's Metal build enables OBJC/OBJCXX, which ignore CMAKE_C(XX)_FLAGS.
  assert.match(sd, /CMAKE_OBJC_FLAGS=\$source_map_flags/);
  assert.match(sd, /CMAKE_OBJCXX_FLAGS=\$source_map_flags/);
  assert.match(ds4, /NVCCFLAGS=.*source_map|nvcc_flags\+=.*-ffile-prefix-map=/);
});

test('DS4 CUDA builds retain upstream architecture feature promotion', () => {
  const ds4 = unixWrapperPaths.find(([path]) => path.includes('ds4/build.sh'))?.[1] ?? '';
  assert.match(
    ds4,
    /nvcc_flags='-O3 --use_fast_math \$\(NVCC_ARCH_FLAGS\)'/,
    'DS4 wrapper must retain upstream NVCC_ARCH_FLAGS in its NVCCFLAGS override',
  );
  assert.doesNotMatch(
    ds4,
    /nvcc_flags\+=["'] -arch=/,
    'DS4 wrapper must not replace upstream architecture promotion with a plain -arch',
  );

  const spark = parseMatrix().find(
    (entry) => entry.engine === 'ds4' && entry.platform === 'linux-arm64',
  );
  assert.equal(spark?.ds4_cuda_arch, 'sm_121');
  assert.equal(spark?.cuda_pkg, '13-0');
});

test('Windows native wrappers avoid experimental path remapping', () => {
  for (const [path, contents] of windowsWrapperPaths) {
    assert.doesNotMatch(contents, /\/pathmap:/, `${path} enables MSVC /pathmap`);
    assert.doesNotMatch(
      contents,
      /\/experimental:deterministic/,
      `${path} enables an experimental MSVC mode`,
    );
  }
});

test('native tar archives normalize ownership, ordering, and timestamps', () => {
  const intermediate = workflow.slice(
    workflow.indexOf('      - name: Pack build output'),
    workflow.indexOf(
      '      - uses: actions/upload-artifact',
      workflow.indexOf('      - name: Pack build output'),
    ),
  );
  assert.match(intermediate, /--uid 0 --gid 0 --uname root --gname root/);
  assert.match(intermediate, /--owner=0 --group=0 --numeric-owner/);

  const release = workflow.slice(
    workflow.indexOf('      - name: Pack tarballs'),
    workflow.indexOf('      - name: Validate archive sizes'),
  );
  assert.match(release, /source_date_epoch=.*git show/);
  assert.match(release, /--sort=name/);
  assert.match(release, /--mtime="@\$\{source_date_epoch\}"/);
  assert.match(release, /--owner=0 --group=0 --numeric-owner/);
});
