# Gezel native code

All platform-specific native code that ships with Gezel lives here: pinned
upstream inference engines and small first-party helpers such as the device
health telemetry adapter and Apple Foundation Models bridge.

## Why a separate top-level directory

`packages/` is the pnpm workspace and every entry there is a JS / TS
package with a `package.json`. Native code doesn't fit that shape — it's
built with CMake, produces per-platform binaries, and doesn't get
published to npm. Keeping it a sibling of `packages/` makes the
distinction clear and gives the build pipelines one obvious place to
look.

## Layout

```
native/
├── README.md                   # this file
├── engines/
│   └── <engine>/
│       ├── VERSION             # pinned upstream commit + tag
│       ├── README.md
│       └── build.{sh,ps1}
├── helpers/
│   ├── apple-fm/               # Mac helper sharing the iOS Foundation Models adapter
│   ├── device-health/          # first-party Windows/Linux telemetry helper
│   │   ├── CMakeLists.txt
│   │   ├── README.md
│   │   └── build.{sh,ps1}
│   └── service-host/           # first-party Windows service host (GezelService)
│       ├── CMakeLists.txt
│       ├── README.md
│       └── build.ps1
├── cmake/
│   ├── arm64-windows-llvm.cmake  # shared clang toolchain for the win32-arm64 legs
│   └── arm64-windows-cuda.cmake  # CUDA side of the win32-arm64-cuda legs (nvcc + cl.exe)
├── scripts/
│   ├── fetch-upstream.sh       # filtered fetch + pin one engine's upstream repo
│   └── bundle.sh               # assemble per-platform binaries into packages/app/native-bin/
└── build/                      # generated per-platform staging tree
```

Each engine directory is self-contained: a pinned upstream reference, a
platform-specific build script, and a README. The shared `scripts/`
contains helpers that are generic across engines.

## Delivery shape (per platform)

Every engine and helper emits into the same canonical tree, keyed by
platform and — for engines that ship more than one GPU backend — variant:

```
native/build/<platform>/            # single-backend engines + helpers
├── gezel-device-health[.exe]       # win32-* and linux-*
├── gezel-service-host.exe          # win32-x64 only
├── gezel-sd-server[.exe]
├── gezel-whisper-server[.exe]
├── gezel-ds4-server                # darwin-arm64 + linux-* (GPU-only)
├── gezel-apple-fm                  # darwin-arm64, OS-managed Apple Intelligence
├── uv[.exe]                        # vendored unmodified, never gezel- prefixed
├── vec0.dll                        # win32-arm64 only: sqlite-vec, a SQLite extension
└── THIRD_PARTY_LICENSES/           # staged per artifact before upload

native/build/<platform>-<variant>/  # multi-backend engines (llama-cpp)
├── gezel-llama-server[.exe]
├── gezel-device-health[.exe]       # win32-* and linux-*: copied from the folder above
├── libggml-<variant>.<so|dylib|dll>   # dlopened at model load
└── THIRD_PARTY_LICENSES/
```

A host that downloads an engine gets that engine's archive and no other, so the
draft-release job copies the signed `gezel-device-health` into each one
(`scripts/share-native-helpers.mjs`). Releases have it there from
native-v0.1.69 on.

Where `<platform>` is one of:

- `darwin-arm64` — Apple Silicon Mac
- `linux-x64`
- `linux-arm64` — Jetson, DGX Spark / Grace Hopper, Ampere Altra, Raspberry Pi 5 64-bit, etc.
- `win32-x64`
- `win32-arm64` — Windows on ARM (Snapdragon X and later)

and `<variant>` is `metal` (macOS), or `cpu` / `vulkan` / `cuda`
(Windows and Linux; no `vulkan` on either arm64 key — LunarG ships no
aarch64 SDK for Linux or Windows). Intel Mac (`darwin-x64`) is not built:
on-device first-run routes those users to Copilot/OpenAI.

`win32-arm64-cuda` is for RTX Spark (NVIDIA N1X, the GB10 silicon of DGX
Spark under Windows), which CUDA 13.4 first supports. NVIDIA ships no
Windows ARM64 CUDA installer, so
[`native/scripts/install-cuda-arm64.ps1`](scripts/install-cuda-arm64.ps1)
assembles CUDA 13.4.1 from NVIDIA's sha256-pinned windows-arm64
redistributable archives; CI runs it on `windows-11-arm`, and so does a local
build (`-Root <dir>`, then point `CUDA_PATH` at it; LLVM, CMake and the VS
ARM64 tools must be installed). nvcc's only host compiler on Windows is
`cl.exe`, so the CUDA half goes through
[`native/cmake/arm64-windows-cuda.cmake`](cmake/arm64-windows-cuda.cmake)
while C and C++ stay on clang and the baseline below:

- **llama-cpp** is a split build, upstream's own recipe: the same clang CPU
  payload as `win32-arm64-cpu`, plus `ggml-cuda.dll` from a second, MSVC
  configure, loaded through `GGML_BACKEND_DL`.
- **sd-cpp** links its CUDA code into one clang-built executable. Its ggml
  keys the host flags it hands nvcc on the C++ compiler, so `build.ps1`
  rekeys two lines on `WIN32` for that build.
- **whisper-cpp** (`WHISPER_BACKEND=cuda`) builds the same way as sd-cpp, and
  links whisper and ggml statically: llama-server's `ggml*.dll` already sit in
  this folder under the same names, from a different ggml, so the build
  refuses to emit any. The draft-release merge also fails on any file two
  engines ship with different bytes. Static linking is not enough on its
  own: whisper's server loads every `ggml-<backend>.dll` in its folder at
  startup, and loading llama-server's put a second ggml in the process,
  which aborted on every RTX Spark in native-v0.1.53. `build.ps1` removes
  that call from this build.

`llama-backend.ts` selects this key's llama-server when the NVIDIA driver is
installed, and discovery then takes its sd-server and whisper-server too
(`cudaArchiveCarries` in `packages/core/src/native/discover.ts`). All three
were first run on an RTX Spark with driver 621.01 (2026-10-24): a 27B Q4 chat
model read prompts at about 320 tokens/s and wrote at about 28, against about
10 and 2 on the CPU build; flux-2-klein rendered 1024x1024 in 8 s warm; and
whisper base.en transcribed an 11-second clip in about 160 ms, against about
550 ms on the CPU build.

The `win32-arm64` CPU payload differs from every other key in two ways
worth knowing before you touch it:

- **It must be built with clang, not MSVC.** ggml's ARM branch opens with
  `FATAL_ERROR "MSVC is not supported for ARM, use clang"`, so llama-cpp,
  sd-cpp and whisper-cpp all go through
  [`native/cmake/arm64-windows-llvm.cmake`](cmake/arm64-windows-llvm.cmake)
  with the Ninja generator. The two first-party helpers are plain C++ and
  keep MSVC.
- **It has no runtime ISA dispatch.** ggml's `GGML_CPU_ALL_VARIANTS` table
  covers Linux, Android and Apple only, so this leg pins one baseline via
  `GGML_CPU_ARM_ARCH`. That baseline excludes SVE and SME deliberately:
  GitHub's `windows-11-arm` runners have SVE2 and no shipping
  Windows-on-ARM laptop does, so a host-tuned build is green in CI and
  SIGILLs on the target machine.
  [`scripts/assert-arm64-baseline.mjs`](../scripts/assert-arm64-baseline.mjs)
  checks every generated Clang command and the CMake cache for the exact
  baseline, rejects native/SVE/SME overrides, and confirms every staged PE
  really targets ARM64. The MSVC helpers pin `/arch:armv8.0`; the hash-pinned
  upstream uv asset is architecture-checked without inventing unavailable
  compiler provenance. This deliberately avoids whole-section disassembly:
  AArch64 literal pools and padding can decode as valid but unreachable
  instructions and made that approach reject known-good binaries.

**Which binaries a given platform key must contain is a contract, not a
convention** — it lives in [`scripts/native-payload.mjs`](../scripts/native-payload.mjs)
and is enforced by `scripts/check-native-payload.mjs` on both sides of the
handoff (the tagged native build before it packs archives, the Electron
release after it stages them). Add an engine to the build matrix and to
that table in the same change, or the tagged build fails loudly instead of
shipping an installer with a hole in it.

`scripts/fetch-native-binaries.mjs` pulls the published archives into
`packages/app/native-bin/<platform>[-<variant>]/`, which is the one path
that dev `pnpm app`, local `pnpm package:*`, and the release workflow all
consume. electron-builder ships that tree through its `files:` +
`asarUnpack:` globs, so at runtime it lands at
`<AppResources>/app.asar.unpacked/native-bin/<platform>[-<variant>]/`.
The Electron main process resolves it via
[`nativeBinDir`](../packages/app/src/supervisor/native-bin.ts) and exports
absolute paths to the service through `GEZEL_NATIVE_BIN_DIR`,
`GEZEL_LLAMA_SERVER_BIN`, `GEZEL_SD_SERVER_BIN`, `GEZEL_WHISPER_SERVER_BIN`,
`GEZEL_DS4_SERVER_BIN`, `GEZEL_APPLE_FM_BIN`, `GEZEL_UV_BIN`, and `GEZEL_DEVICE_HEALTH_BIN` (the
last points the service's device safety probe at the bundled helper).

`vec0.dll` is the one library in the payload. The service loads it into its
own process, so only the service's discovery stamps it (`GEZEL_SQLITE_VEC_PATH`),
its smoke test loads it instead of running `--help`, and it keeps upstream's
file name because SQLite derives the entry point from it. Nothing downloads
or starts it on demand, so it is not a `NativeEngineName`. It ships only for
`win32-arm64`, the one platform npm's `sqlite-vec` has no prebuild for. See
[engines/sqlite-vec/README.md](engines/sqlite-vec/README.md).

The Apple helper needs Xcode 27 to build and macOS 26+ with Apple Intelligence
ready to generate; older macOS releases can still launch its weak-linked unavailable
response. Its adapter is compiled from `native/runtime/ios`, with no duplicate
Mac model implementation. See [its build and release instructions](helpers/apple-fm/README.md)
for the Mac native lane and coordinated iOS/Android SDK artifacts.

## "Uber dll" aspiration

Today we ship **one binary per engine** — `llama-server`, `sd-server`,
`whisper-server`, `ds4-server`, later `piper`. They share this directory,
share the CI pipeline, share the at-birth signing step in the native build
matrix, and ship together inside one Electron installer. That is the
pragmatic "uber native" — all native code in one place, one release
surface, one signing pass.

A true single fat binary (`gezel-native sd-server …`) is possible
later if it earns its keep. It requires:

1. Building each engine as a library rather than an executable. Upstream
   projects like `stable-diffusion.cpp` and `whisper.cpp` already expose
   library targets; `sd-server` / `whisper-server` today are thin
   wrappers we could replicate.
2. A small C++ dispatcher that `dlopen`s / links the right engine
   library and forwards `argv`.
3. Reconciling `ggml` versions across engines (most big risk — each
   upstream may pin a different one).

The directory layout here doesn't block that evolution: when we decide
to go monolithic, the wrapper source lives at `native/dispatcher/`, its
CMakeLists pulls in each engine's library target, and the
platform-matrix CI workflow builds one binary instead of N. Nothing
else about the pipeline has to change.

A **true N-API module** (load each engine into the Node process directly
as a dynamic library, skip subprocesses entirely) is a further step —
bigger integration win but much bigger implementation cost. Not for
now.

## Adding a new engine

Two shapes. **Compiled** engines (llama-cpp, sd-cpp, whisper-cpp, ds4)
clone upstream and build it; **vendored** engines (`uv`) download a prebuilt
binary and verify it against a pinned sha256.

Note the third shape, which does **not** belong here: a prebuilt binary whose
vendor already signs and notarizes it for the platform's own trust model. The
DuckDB CLI is the example — shipping it through this pipeline would mean
re-signing it on macOS, replacing the DuckDB Foundation's attestation with
ours and breaking the "byte-identical to upstream" property that makes
redistribution defensible. Those live as bundled runtimes beside node and
pnpm: pinned in `packages/core/src/native/duckdb-pin.ts`, staged by
`packages/app/scripts/fetch-duckdb.mjs`, and `signIgnore`d in
electron-builder.yml. Copy `sd-cpp/`
for the first, `uv/` for the second.

1. `mkdir native/engines/<name>/` and write `VERSION`. Compiled engines
   pin an upstream commit + tag; vendored ones add per-platform
   `sha256_<platform>` digests and keep a real `commit=` so the shared
   workflow preflight sees the engine as pinned.
2. Write `build.sh` (POSIX) and `build.ps1` (Windows) emitting a single
   binary at `native/build/<platform>/<binary-name>[.exe]`. Everything we
   compile is emitted as `gezel-<name>`; a binary vendored unmodified keeps
   its upstream name, because the Windows signing allowlist matches on
   exactly that basename.
3. Add license text to `native/licenses/`, register it in that directory's
   `manifest.json`, add a row to the native table in `NOTICE.md`, and add
   the engine id to `ENGINE_NOTICE_NAMES` in `scripts/check-notice.mjs`.
4. Add matrix rows to `.github/workflows/build-native.yml`, one per
   platform. A vendored engine also joins the `matrix.engine != 'uv'`
   guards on the Windows signing step and the build-host-path assertion.
5. Add the binary to **both** `NATIVE_PAYLOAD` and `ENGINE_FOR_BINARY` in
   `scripts/native-payload.mjs`. `scripts/native-payload.test.mjs` asserts
   the matrix and this table agree in both directions, so a half-finished
   addition fails the build rather than silently never reaching an
   installer.
6. Add the name to `NativeEngineNameSchema`
   (`packages/core/src/schemas/native-engines.ts`) and `NativeBinaryName`
   (`packages/core/src/native/discover.ts`), with its `GEZEL_<X>_BIN`
   variable in the discovery loop. The enum change then forces the four
   `Record<NativeEngineName, …>` maps in `engines/registry.ts`,
   `engines/resolver.ts`, `http/routes/engines.ts` and
   `system/diagnostics.ts` — let `tsc` find them.
7. Stamp the env var in `packages/app/src/supervisor/index.ts` beside the
   existing blocks, and teach whichever provider or subsystem consumes the
   binary to read it.
8. Windows-unsigned vendored binaries also need a pattern in
   `packages/app/scripts/third-party-binaries.cjs`.

No electron-builder change is needed — `files:`/`asarUnpack:` already glob
`native-bin/**/*`. Cut the release with `scripts/cut-native-release.mjs`,
then re-pin with `scripts/pin-native-release.mjs <ver>`.

## Adding a first-party helper

Put self-contained source and build scripts under `native/helpers/<name>/`,
add `kind: helper` rows to the native build matrix, and add the logical binary
name plus environment variable to `packages/core/src/native/discover.ts`.
Helpers do not use an upstream `VERSION` file, but otherwise share platform
archives, signing, fetch, and Electron packaging with the engines.

If a helper compiles or vendors third-party source, add
`native/helpers/<name>/THIRD_PARTY_NOTICES.md`, copy the applicable terms into
`native/licenses/`, and register the component, helper binary, and exact
platform scope under `manifest.json#helpers`. `pnpm check:notice` discovers
helper notice files independently and fails if any helper, license text,
NOTICE row, or staged platform falls outside that inventory.

## Local development

Running the full cross-platform matrix locally is painful. For
day-to-day iteration on a single engine:

```sh
# macOS / Linux
./native/engines/sd-cpp/build.sh

# Windows (PowerShell)
pwsh -File .\native\engines\sd-cpp\build.ps1
```

Each script fetches upstream's commit graph plus the pinned working tree into
`native/engines/sd-cpp/.upstream/`, configures with the platform's
preferred backend (Metal on Mac, CUDA/Vulkan on Linux+Win when the
toolchain is present, CPU otherwise), builds, and drops the output
at `native/build/<platform>/sd-server[.exe]`.

Point Gezel at your local build via:

```sh
export GEZEL_SD_SERVER_BIN=$PWD/native/build/darwin-arm64/sd-server
pnpm app
```

A dev launch already prefers `native/build/` over `packages/app/native-bin/`
for engine executables. A SQLite extension is not an engine, so point at it
directly: `GEZEL_SQLITE_VEC_PATH=<repo>\native\build\win32-arm64\vec0.dll`.

To package a binary that the pinned native release does not carry yet (a new
engine, or `vec0.dll` before 0.1.53), stage it into `native-bin/` for the
build and take it back out afterwards:

```sh
node scripts/stage-local-native.mjs           # copies only what the pin lacks
pnpm --filter @bendyline/gezel-app run package:win
node scripts/stage-local-native.mjs --remove
```

Leaving it staged makes the next `pnpm app` re-fetch the pinned release,
because the verifier rejects files it has no pin for.

## CI pipelines

`.github/workflows/build-native.yml` matrix-builds desktop engines and helpers,
calls `mobile-native.yml` for both mobile SDKs, and aggregates tagged runs into
one **draft** native release. All desktop and mobile jobs must succeed before
assembly. Mobile archives use the native tag version and join the same
`SHA256SUMS` and provenance attestations. They are unsigned reusable libraries;
only the desktop payload follows the signing rules below. App signing and
store submission stay in the app release process. See the
[mobile SDK distribution review](runtime/PUBLIC-DISTRIBUTION.md).

Manual runs accept `mobile=all|ios|android|none` (default `all`). Release tags
always require both SDKs. `mobile-native.yml` remains callable independently
for PR/manual checks, with app archives retained only as separate CI artifacts.

The coordinated workflow runs on tag push (`native-vX.Y.Z`, via
`scripts/cut-native-release.mjs`) or manual dispatch (build-only, no
draft). Before creating the draft, the workflow validates the exact
production archive set and verifies every archive against `SHA256SUMS`.
After inspecting and testing the draft, a maintainer publishes it
directly from the GitHub Releases UI.

Test a draft on real hardware, from its archives, not from `native/build/`.
CI runners have no GPU and build each leg alone, so CI never starts a GPU
engine beside the other engines its archive merges in. Run
`node scripts/smoke-native-help.mjs <binary>` over every executable in the
host's extracted archives, then a real request through each engine.

### Integrity model

Desktop binaries are **signed at birth** in the build matrix, immediately after
the smoke test and before hashing/upload, so every published hash covers
signed bytes:

- **Windows** — the engine executable is Authenticode-signed via Azure
  Trusted Signing, unless the "engine" is a prebuilt download (`uv`). Peer
  DLLs are left alone here and swept later by the Electron packaging hook.

  **We sign only what we compile.** Third-party binaries we redistribute
  verbatim — NVIDIA's cuBLAS/cudart, `uv.exe`, `node.exe` — are skipped
  by the sweep and exempted from the release's
  "Verify Windows signatures" gate, both reading the same list from
  [`packages/app/scripts/third-party-binaries.cjs`](../packages/app/scripts/third-party-binaries.cjs).
  They ship byte-identical to their upstream release, so a user can hash
  them against the vendor's own manifest. (Contrary to what this section
  used to say, NVIDIA's x64 CUDA 12 DLLs carry **no** signature when they
  arrive from `developer.download.nvidia.com` — so this is "leave them
  alone", not "preserve a vendor signature". The CUDA 13.4.1 windows-arm64
  DLLs in `win32-arm64-cuda` do carry NVIDIA's signature, as does
  `node.exe`; the rule is the same either way.) The exemption is
  an explicit allowlist: a first-party DLL that failed to get signed still
  fails the release.
- **macOS** — every Mach-O in the bundle (engine executable and peer
  dylibs) is Developer ID-signed with `--options runtime` (hardened
  runtime), dylibs first, main binary last. This is the one place the
  sign-only-what-we-compile rule cannot apply: Apple's notary service
  rejects any executable that is not Developer ID signed, and vendors ship
  weaker signatures than that (`uv` for macOS is `adhoc, linker-signed`
  with no team identifier), so third-party Mach-Os get re-signed too. A post-sign `--help` probe
  re-runs the smoke contract so a hardened-runtime regression fails the
  job. If an engine ever needs JIT or dyld-env access, give it a
  per-engine entitlements plist — don't drop `--options runtime`.
- Signing steps no-op when secrets are absent (PRs, forks, dispatch
  test builds) — those binaries ship unsigned and are refused by the
  Electron release's verification (below).
- The draft-release job attaches **SLSA build-provenance attestations**
  to every archive and `SHA256SUMS`
  (`gh attestation verify <file> --repo bendyline/gezel`).

The Electron release workflow (`.github/workflows/release-electron.yml`)
consumes a **published** native release via
`scripts/fetch-native-binaries.mjs`, which verifies every archive
against the release's `SHA256SUMS` before extraction (the `--run`
artifact path verifies extracted engine binaries against the per-job
`<engine>.sha256` manifests instead). The workflow then re-verifies
code signatures on the staged binaries (`Get-AuthenticodeSignature` /
`codesign --verify --strict`), packages with electron-builder, and on
Windows runs the afterPack sweep
(`packages/app/scripts/after-pack.cjs`) that signs any exe/dll in the
payload still lacking a valid signature — covering our-built engine DLLs
while leaving upstream-signed
binaries byte-identical to the native release. Post-package
verification asserts the full payload validates on both platforms.

## License hygiene

Every upstream pinned or ABI definition adapted here must be permissively
licensed (Apache 2.0, MIT, BSD, or similar). Record it in the component README
or `THIRD_PARTY_NOTICES.md` and check transitive dependencies as well.
