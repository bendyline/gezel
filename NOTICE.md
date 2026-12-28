# Notices and attributions

Gezel itself is released under the [MIT License](https://github.com/bendyline/gezel/blob/main/LICENSE). This file lists
the third-party open source software bundled into, or distributed alongside,
Gezel — along with each component's upstream license and homepage. Release
builds collect the corresponding license and notice texts into the installed
application's `resources/licenses/` directory; the generated manifest maps
each production package to the exact text shipped for it.

Links to files in this document are relative to the root of the
[Gezel repository](https://github.com/bendyline/gezel). In the
`@bendyline/gezel-service` npm package this file is `dist/NOTICE.md`. The
license and notice texts for every package compiled into its browser UI and
Office pane are in `dist/licenses/npm/`, where `manifest.json` maps each
package to its texts (see **Code compiled into the browser bundles**). The
font license texts are in `dist/licenses/fonts/`, harper.js's license is in
`dist/ui/harper/`, and the Kokoro pronunciation dictionaries' license ships
in the `@bendyline/gezel-inference` package at `dist/kokoro-lexicon/LICENSE`.

---

## Runtime dependencies

These ship in the Electron app or the `gezeld` daemon. The Playwright MCP
server and its Chromium browser are deliberately *not* among them; Gezel
downloads those on first boot. The GitHub Copilot CLI is also not bundled: it
is optional, installed on demand only when needed, and an existing compatible
CLI can be used instead. See **Downloaded on first boot or on demand** below.

| Package | License | Homepage |
|---|---|---|
| [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript) | MIT | anthropics/anthropic-sdk-typescript |
| [@hono/node-server](https://github.com/honojs/node-server) | MIT | honojs/node-server |
| [@modelcontextprotocol/sdk](https://modelcontextprotocol.io) | MIT | modelcontextprotocol.io |
| [@napi-rs/keyring](https://github.com/napi-rs/node-keyring) | MIT | napi-rs/node-keyring |
| [@prismatic-io/spectral](https://github.com/prismatic-io/spectral) | MIT | prismatic-io/spectral |
| [@radix-ui/react-alert-dialog](https://radix-ui.com/primitives) | MIT | radix-ui.com |
| [@radix-ui/react-dialog](https://radix-ui.com/primitives) | MIT | radix-ui.com |
| [@radix-ui/react-dropdown-menu](https://radix-ui.com/primitives) | MIT | radix-ui.com |
| [@radix-ui/react-popover](https://radix-ui.com/primitives) | MIT | radix-ui.com |
| [@radix-ui/react-select](https://radix-ui.com/primitives) | MIT | radix-ui.com |
| [@radix-ui/react-tabs](https://radix-ui.com/primitives) | MIT | radix-ui.com |
| [@radix-ui/react-tooltip](https://radix-ui.com/primitives) | MIT | radix-ui.com |
| [@huggingface/transformers](https://github.com/huggingface/transformers.js) | Apache-2.0 | huggingface/transformers.js |
| [@pdf-lib/upng](https://github.com/Hopding/upng) | MIT | Hopding/upng |
| [@vscode/ripgrep](https://github.com/microsoft/vscode-ripgrep) | MIT; the `rg` binary it installs is MIT OR Unlicense | microsoft/vscode-ripgrep |
| [commander](https://github.com/tj/commander.js) | MIT | tj/commander.js |
| [harper.js](https://writewithharper.com) | Apache-2.0 (WASM spell/grammar engine, shipped in the web UI with its LICENSE) | Automattic/harper |
| [hono](https://hono.dev) | MIT | hono.dev |
| [imapflow](https://imapflow.com) | MIT | postalsys/imapflow |
| [jpeg-js](https://github.com/jpeg-js/jpeg-js) | BSD-3-Clause | jpeg-js/jpeg-js |
| [kokoro-js](https://github.com/hexgrad/kokoro) | Apache-2.0 | hexgrad/kokoro |
| [mailparser](https://github.com/nodemailer/mailparser) | MIT | nodemailer/mailparser |
| [monaco-editor](https://github.com/microsoft/monaco-editor) | MIT | microsoft/monaco-editor |
| [nodemailer](https://nodemailer.com) | MIT-0 | nodemailer/nodemailer |
| [onnxruntime-node](https://github.com/microsoft/onnxruntime) | MIT; its Windows build carries Microsoft's proprietary DirectML (see **Binaries carried inside dependencies and the installer**) | microsoft/onnxruntime |
| [openai](https://github.com/openai/openai-node) | Apache-2.0 | openai/openai-node |
| [pino](https://getpino.io) | MIT | getpino.io |
| [react](https://react.dev) | MIT | react.dev |
| [react-dom](https://react.dev) | MIT | react.dev |
| [sqlite-vec](https://github.com/asg017/sqlite-vec) | MIT OR Apache-2.0 | asg017/sqlite-vec |
| [yaml](https://github.com/eemeli/yaml) | ISC | eemeli/yaml |
| [zod](https://zod.dev) | MIT | zod.dev |

## Bundled application runtimes

These executables are part of the desktop distribution rather than ordinary
production dependencies. Their redistribution texts are copied into the
installed `resources/licenses/runtimes/` directory. Electron's Chromium
attribution file is taken from the exact Electron distribution being packaged.

| Component | Pinned version | License | Source |
|---|---|---|---|
| **Electron** | `43.10.1` | MIT, with bundled Chromium notices | [electron/electron](https://github.com/electron/electron) |
| **Node.js** | `24.24.0` | MIT, with bundled third-party notices | [nodejs/node](https://github.com/nodejs/node) |
| **pnpm** | `11.29.1` | MIT | [pnpm/pnpm](https://github.com/pnpm/pnpm) |
| **DuckDB** | `1.5.5` | MIT | [duckdb/duckdb](https://github.com/duckdb/duckdb) |
| **MXC launcher** | `1.0.0` | MIT | [microsoft/mxc](https://github.com/microsoft/mxc) — Microsoft eXecution Containers' `wxc-exec.exe`, taken unmodified from the [`@microsoft/mxc-sdk`](https://www.npmjs.com/package/@microsoft/mxc-sdk) npm package; Windows installers only |

### pnpm embedded dependency graph

The ordinary pnpm package carries its own private `dist/node_modules/` graph;
those packages are executable runtime content, not dependencies from Gezel's
workspace lockfile. The table below is derived from the exact pnpm tarball
bound by `PNPM_PACKAGE_SHA256`. Packaging verifies the original graph, removes
foreign-platform packages, and removes pnpm's optional `@reflink` package scope
after routing its three clone call sites to Node's built-in
`COPYFILE_FICLONE_FORCE` with pnpm's existing ordinary-copy fallback. The
staged graph is then verified again. Packages that cannot occur in a currently
published installer are intentionally omitted.

| Package | Version | License | Installer targets |
|---|---|---|---|
| `abbrev` | `4.0.0` | ISC | all released targets |
| `env-paths` | `2.2.1` | MIT | all released targets |
| `exponential-backoff` | `3.1.3` | Apache-2.0 | all released targets |
| `fdir` | `6.5.0` | MIT | all released targets |
| `graceful-fs` | `4.2.12` | BlueOak-1.0.0 | all released targets |
| `isexe` | `4.0.0` | BlueOak-1.0.0 | all released targets |
| `node-gyp` | `12.3.0` | MIT | all released targets |
| `nopt` | `9.0.0` | ISC | all released targets |
| `picomatch` | `4.0.7` | MIT | all released targets |
| `proc-log` | `6.1.0` | ISC | all released targets |
| `semver` | `7.8.6` | ISC | all released targets |
| `tar` | `8.0.2` | BlueOak-1.0.0 | all released targets |
| `tinyglobby` | `0.2.17` | MIT | all released targets |
| `undici` | `7.30.2` | MIT | all released targets |
| `v8-compile-cache` | `2.4.0` | MIT | all released targets |
| `which` | `6.0.1` | ISC | all released targets |

---

## Sibling packages (same author)

These are developed in the neighbouring [Squisq](https://github.com/bendyline/squisq)
repository and linked into the workspace. Their license matches Squisq's
(MIT). Consuming packages pin every Squisq dependency exactly.

- `@bendyline/squisq` — MIT
- `@bendyline/squisq-calc` — MIT. Spreadsheet calculation; its IronCalc
  backend is the optional `@ironcalc/wasm` peer listed below.
- `@bendyline/squisq-cli` — MIT
- `@bendyline/squisq-react` — MIT
- `@bendyline/squisq-editor-react` — MIT
- `@bendyline/squisq-formats` — MIT
- `@bendyline/squisq-graph` — MIT. A dependency of `@bendyline/squisq`; it has
  no dependencies of its own.
- `@bendyline/squisq-grid-react` — MIT. The editor's data grid, a dependency
  of `@bendyline/squisq-editor-react`.
- `@bendyline/squisq-video` — MIT
- `@bendyline/squisq-video-react` — MIT. Gezel's editors use its
  cover-image, dashboard-image, and media-edit entries. The media-edit worker
  carries Mediabunny (MPL-2.0), which squisq bundles into its own dist; see
  **Code compiled into the browser bundles**. The FFmpeg WebAssembly runtime
  (`@ffmpeg/core`, GPL-2.0-or-later) is not shipped. Only the MIT
  `@ffmpeg/ffmpeg` worker wrapper is emitted, and nothing loads it.

---

## Icon fonts carried inside dependencies

Two icon sets ship inside the packaged UI without being direct dependencies of
this workspace: the bundler emits them from packages listed above. They are
called out separately because their **icon artwork is CC BY 4.0**, which
requires attribution, even though the surrounding package is MIT. They are not
in `packages/ui/src/assets/fonts/`; `pnpm check:notice` inventories them from
the built `packages/service/dist/ui/assets/` tree where they actually ship.

| Asset | License | Arrives via | Source |
|---|---|---|---|
| **Font Awesome Free 7.3.1** (`fa-solid-900`, `fa-regular-400`, `fa-brands-400` WOFF2) | Icons [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); fonts SIL OFL 1.1; code MIT — upstream expression `(CC-BY-4.0 AND OFL-1.1 AND MIT)` | `@bendyline/squisq-editor-react`, whose stylesheet bundles `@fortawesome/fontawesome-free` | [FortAwesome/Font-Awesome](https://github.com/FortAwesome/Font-Awesome) |
| **Visual Studio Code icons** (`codicon.ttf`) | Icons [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the carrying package is MIT | `monaco-editor`, which embeds the codicon font in its distribution | [microsoft/vscode-codicons](https://github.com/microsoft/vscode-codicons) |

Attribution notice, as CC BY 4.0 requires: Font Awesome Free is by
[Fonticons, Inc.](https://fontawesome.com/); the Visual Studio Code icons are
by [Microsoft Corporation](https://github.com/microsoft/vscode-codicons).
Both are used unmodified.

---

## Brand marks in Integrations

The tabs of Settings → Integrations show each product's mark as inline SVG
path data, compiled into the UI from
[ConnectedAppTabIcon.tsx](packages/ui/src/components/ConnectedAppTabIcon.tsx).
The marks are trademarks of their owners. They only name the product a tab
sets up and imply no endorsement.

| Marks | License | Source |
|---|---|---|
| OpenAI, Microsoft, plug | Icons [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Font Awesome Free 7.3.1 by [Fonticons, Inc.](https://fontawesome.com/) |
| Visual Studio Code (`vscode`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Codicons 0.0.46-24 by [Microsoft Corporation](https://github.com/microsoft/vscode-codicons) |
| Claude, Cursor, LibreOffice, Ollama, OpenCode | [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) | [Simple Icons](https://simpleicons.org/) 16.35.0 |

Changes, as CC BY 4.0 requires noting them: the Microsoft glyph is redrawn as
its four squares, each filled with a Microsoft logo color, and the `vscode`
codicon is filled with Visual Studio Code's blue. The Claude mark is filled with
Claude's terracotta. The pi tab's π is drawn in
this repository.

---

## Code compiled into the browser bundles

The web UI and the Office pane compile about 300 third-party packages into
minified JavaScript, which drops their license comments. The service build
reads the bundles' source maps, collects each package's license and notice
files, and stages them in `dist/licenses/npm/` of the
`@bendyline/gezel-service` npm package. Its `manifest.json` uses the same
layout as the installer's `resources/licenses/npm/`. Notice files a package
publishes for code it bundled itself are carried too, such as squisq's
`THIRD_PARTY_LICENSES.txt`.

Some dependencies inline other packages into their published dist without
shipping those packages' licenses. For example, `@mermaid-js/parser` inlines
langium (MIT). Their texts are kept, verbatim from each package's
npm tarball, in [`legal/embedded-licenses/`](legal/embedded-licenses/),
reviewed for each carrier's exact version.

### Weak-copyleft components

These are distributed unmodified, in executable form. Their Source Code Form
is available at the links below.

| Component | Version | License | Carried by | Source Code Form |
|---|---|---|---|---|
| **Mediabunny** (`mediabunny`) | 1.61.0 | MPL-2.0 | `@bendyline/squisq-video-react` (media-edit worker), which bundles it into its own dist | [npm tarball, includes `src/`](https://registry.npmjs.org/mediabunny/-/mediabunny-1.61.0.tgz); [Vanilagy/mediabunny at v1.61.0](https://github.com/Vanilagy/mediabunny/tree/v1.61.0) |
| **elkjs** (`elkjs`), the Eclipse Layout Kernel for JavaScript | 0.12.2 | EPL-2.0 (elected below) | `mermaid`, as a separate file loaded only for a diagram that asks for the ELK layout | [npm tarball](https://registry.npmjs.org/elkjs/-/elkjs-0.12.2.tgz); [kieler/elkjs at 0.12.2](https://github.com/kieler/elkjs/tree/0.12.2), built from the [Eclipse Layout Kernel](https://github.com/eclipse-elk/elk) |

The complete MPL-2.0 text ships with Mediabunny, in squisq-video-react's
`THIRD_PARTY_LICENSES.txt`. The complete EPL-2.0 text ships with elkjs's
entry in `dist/licenses/npm/`.

### License elections

For these dual-licensed packages, Gezel distributes under the license named
in the last column.

| Package | Upstream license | Gezel elects |
|---|---|---|
| `dompurify` | MPL-2.0 OR Apache-2.0 | Apache-2.0 |
| `jszip` | MIT OR GPL-3.0-or-later | MIT |
| `elkjs` | EPL-2.0 OR GPL-3.0-or-later | EPL-2.0 |
| `@ironcalc/wasm` | MIT OR Apache-2.0 | MIT |

---

## Reviewed unmodified component redistributions

Gezel's release policy approves the following exact package versions for
redistribution as unmodified upstream components inside the larger Gezel app.
The exception is package-, version-, and license-scoped: upgrades or license
changes fail the production license gate until reviewed again. Redistribution
does not alter the upstream license terms, and packaged artifacts must retain
the applicable upstream license and notice material.

- `@resvg/resvg-js@2.6.2` and its platform binaries — MPL-2.0.
- `elkjs@0.12.2` — EPL-2.0 OR GPL-3.0-or-later, distributed under EPL-2.0.

`pnpm audit:licenses` encodes these as narrow reviewed exceptions. It remains
red for any different package, version, or reported license expression.

---

## Vendored connector components (Prismatic)

Gezel's `spectral` connector driver runs Apache-2.0
[Prismatic](https://prismatic.io/) integration components off-platform to mirror
external data sources into a project. Two upstreams are involved:

- **[@prismatic-io/spectral](https://github.com/prismatic-io/spectral)** (MIT) —
  the component SDK, pinned at `10.23.0` and bundled with the
  `@bendyline/gezel-connectors-spectral` package (also in the runtime table
  above). It is the host runtime a vendored component's action executes against.
- **[prismatic-io/components](https://github.com/prismatic-io/components)**
  (Apache-2.0) — the individual connector components. Rather than depend on the
  whole library, we **vendor the minimal read slice** of each component we ship,
  as readable source under
  [`packages/connectors-spectral/vendor/<component>/`](packages/connectors-spectral/vendor/).
  Every vendored file carries an in-source provenance header (the Apache-2.0
  §4 attribution; upstream ships no `NOTICE` file to propagate), and the set is
  recorded in
  [`vendor/provenance.json`](packages/connectors-spectral/vendor/provenance.json)
  with a pinned content hash — gated by `pnpm --filter
  @bendyline/gezel-connectors-spectral verify:vendor`.

  The standalone npm package distributes its own `NOTICE.md`, the full
  Apache-2.0 text under `THIRD_PARTY_LICENSES/`, and the machine-readable
  `vendor/provenance.json` ledger. Both compiled entry points carry a prominent
  banner identifying the modified Apache-derived portions. The npm legal-payload
  gate packs the package and rejects a release if any of those files or banners
  is missing.

Component read-slices vendored so far:

| Component | Upstream | License |
|---|---|---|
| **Airtable** (`listRecords`) | [@prismatic-io/airtable](https://github.com/prismatic-io/components/tree/main/components/airtable) | Apache-2.0 |

---

## Native engines and bundled binaries

Gezel builds (or downloads) several native, non-npm tools and stages the
release artifacts under `packages/app/native-bin/` for each platform. Upstream
engine pins live in `native/engines/<name>/VERSION`; first-party helpers with
compiled third-party source live under `native/helpers/`. Distributable license
copies and their engine- and helper-aware manifest live in
[`native/licenses/`](native/licenses/).

| Component | Pinned version | License | Source |
|---|---|---|---|
| **llama.cpp** (`llama-server`, `libllama*`, `libmtmd*`) | tag `v1.2.0` | MIT | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) |
| **ggml** (`libggml*` — CPU, Metal and BLAS on macOS, CUDA, Vulkan backends) | bundled with llama.cpp, whisper.cpp, and stable-diffusion.cpp | MIT | [ggml-org/ggml](https://github.com/ggml-org/ggml) |
| **AMD ROCm runtime** (`-rocm` variants of `llama-server` only, x64: HIP runtime, Code Object Manager, rocm-kpack, hipBLAS, rocBLAS and its per-GPU kernels, rocSOLVER, hipBLASLt, origami; on Linux also ROCr, rocprofiler-register, roctracer, rocRoller, LLVM, and TheRock's private copies of libdrm, numactl, elfutils' libelf, zlib, zstd, xz's liblzma and bzip2), redistributed unmodified apart from rocBLAS's kernel packs, trimmed to rocBLAS's own kernels | ROCm SDK `10.0.0` (TheRock wheels, pinned in `native/scripts/rocm-sdk-requirements.txt`) | MIT (AMD components); Apache-2.0 WITH LLVM-exception (LLVM, Code Object Manager); libdrm MIT; numactl LGPL-2.1; libelf LGPL-3.0-or-later OR GPL-2.0-or-later; zlib; zstd BSD-3-Clause; liblzma 0BSD; bzip2 — texts ship in each `-rocm` archive's `THIRD_PARTY_LICENSES/AMD-ROCm/` | [ROCm/TheRock](https://github.com/ROCm/TheRock) |
| **ds4 / DwarfStar** (`ds4-server` + `metal/*.metal` shaders) | commit `f9d70f7b` (`main-2026-12-16`) | MIT | [antirez/ds4](https://github.com/antirez/ds4) |
| **stable-diffusion.cpp** (`sd-server`) | tag `master-1254-25168e5` | MIT | [leejet/stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) |
| **whisper.cpp** (`whisper-server`) | tag `v1.9.6` | MIT | [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) |
| **uv** (precompiled binary, not built from source) | tag `0.13.12` | Apache-2.0 OR MIT | [astral-sh/uv](https://github.com/astral-sh/uv) |
| **sqlite-vec** (`vec0.dll`, Windows ARM64 only, built from the release amalgamation against SQLite's public-domain headers; every other platform loads the npm prebuild listed above) | tag `v0.1.9` | MIT OR Apache-2.0 | [asg017/sqlite-vec](https://github.com/asg017/sqlite-vec) |
| **Vulkan loader** (`libvulkan.so.1`, bundled beside stable-diffusion.cpp on `linux-x64` and llama.cpp on `linux-x64-vulkan`) | build-platform version | Apache-2.0 | [KhronosGroup/Vulkan-Loader](https://github.com/KhronosGroup/Vulkan-Loader) |
| **AMD Display Library (ADL) SDK headers** (ABI definitions compiled into Windows `gezel-device-health.exe`; no AMD binary redistributed) | `18.0` | MIT | [GPUOpen-LibrariesAndSDKs/display-library](https://github.com/GPUOpen-LibrariesAndSDKs/display-library) |

The `ggml` compute library is an in-tree copy inside llama.cpp and
whisper.cpp and a submodule (leejet's fork) inside stable-diffusion.cpp. It is
compiled into the libraries and binaries that ship with each engine, and its
MIT license travels with them. ggml carries code under its own notices, compiled
into every ggml engine: a **YaRN** RoPE implementation (MIT, © 2023 Jeffrey
Quesnelle and Bowen Peng), FP16 conversion from **Maratyszcza/FP16** (MIT,
© 2017 Facebook Inc., 2017 Georgia Institute of Technology, 2019 Google LLC),
and vector math adapted from **Arm Optimized Routines** (MIT OR Apache-2.0 WITH
LLVM-exception, © Arm Limited). CUDA builds of llama.cpp,
stable-diffusion.cpp and whisper.cpp also compile NVIDIA's **CUB** (BSD-3-Clause, © Duane
Merrill and NVIDIA) from the CUDA toolkit, and Vulkan builds compile the
Khronos **Vulkan-Headers** (Apache-2.0 OR MIT). The bundled Vulkan loader
compiles in **cJSON** (MIT, © 2009 Dave Gamble, with Khronos, Valve and LunarG
notices on the loader's copy). The license texts these notices
require ship in `native/licenses/` with every native artifact. `uv` is used only to bootstrap the managed Python venv for
the MLX provider. The MLX engine is **oMLX** (Apache-2.0, © 2025 oMLX
contributors, https://github.com/jundot/omlx), whose engine layer Gezel's
`gezel_mlx_server.py` embeds; it is installed into that venv at runtime from
oMLX's own release wheels, together with the MLX framework, `mlx-lm` and
`mlx-vlm` (MIT) from PyPI, and none of them is bundled. oMLX's README credits
code adapted from vllm-mlx, MLX and mlx-lm (MIT), MTPLX, mlx-serve (MIT),
TensorFold, Splash and dflash-mlx (Apache-2.0); its license and those notices
ship inside the wheel. oMLX's Lightning MTP verify kernels are powered by
**MTPLX** (Apache-2.0, © 2026 Youssof Altoukhi,
https://github.com/youssofal/mtplx), whose NOTICE asks products built on it to
show "Powered by MTPLX" with that link where users can see it; on a Mac, Gezel
shows it under Settings → About → Legal and privacy. Gezel itself ships
unmodified copies of **Qwen4**'s tokenizer and processor code
(`tokenization_qwen4.py`, `encoding_qwen4.py`, `processing_qwen4.py`;
Apache-2.0, © 2026 Alibaba Cloud, https://huggingface.co/Qwen/Qwen4-35B-A3B)
with their LICENSE, in the inference package's
`providers/mlx/python/gezel_vetted/qwen4/`; the MLX engine uses them in place
of the copies a Qwen4 checkpoint carries. The `duckdb` CLI —
the query engine for observation corpora — is listed under **Bundled
application runtimes** above rather than here: like Node.js and pnpm it is a
precompiled binary we redistribute exactly as its upstream published it,
signed and notarized by the DuckDB Foundation under their own identity, so it
is not an artifact of the `native/` build pipeline.

The Windows device-health helper contains a minimal set of ABI structures,
constants, callback types, and function signatures derived from AMD's
MIT-licensed ADL SDK headers. It dynamically loads the AMD display driver's
`atiadlxx.dll` from Windows System32 at runtime; Gezel does not redistribute
that AMD binary. The ADL code is excluded from Linux builds, which read AMD and
Intel telemetry from DRM/hwmon sysfs instead.

The **ds4** engine (antirez's specialized DeepSeek/GLM inference engine) is MIT-licensed:
its `LICENSE` carries the copyrights *"The ds4.c authors"*, *"The ggml
authors"* and *"DeepSeek"* — its Metal kernels derive from ggml, the same MIT
as llama.cpp above. The `ds4-server` binary statically incorporates antirez's
**rax** radix tree (BSD-3-Clause, © Salvatore Sanfilippo) and his **Iris**
JPEG/PNG decoder (`third_party/iris`, MIT, © 2026 Salvatore Sanfilippo), and
`metal/dsv4_rope.metal` embeds a **YaRN** RoPE implementation (MIT, © 2023
Jeffrey Quesnelle and Bowen Peng) — all permissive and attributed in-source. We ship only `ds4-server`
plus its `metal/` shader sources (compiled at runtime by the OS's own Metal
framework, which is not redistributed); ds4's GGUF quantizer under
`gguf-tools/` and its BSD `linenoise` CLI dependency are **not** linked into
`ds4-server` and are not bundled. On Apple Silicon the ds4 bundle is therefore
fully permissive (MIT + BSD-3). The Linux **CUDA** build additionally bundles
NVIDIA's `libcudart`/`libcublas` runtime libraries — see the proprietary-
components note below (the same NVIDIA redistributables llama.cpp's CUDA
variant ships).

**llama.cpp**, **whisper.cpp**, and **stable-diffusion.cpp** all compile
**cpp-httplib** (MIT, © yhirose) and **nlohmann/json** (MIT, © Niels Lohmann)
into their servers; nlohmann/json embeds Björn Hoehrmann's UTF-8 decoder (MIT,
© 2008-2009 Björn Hoehrmann) and Florian Loitsch's Grisu2 (MIT, © 2009 Florian
Loitsch).

**llama.cpp** also compiles in **llamafile**'s sgemm kernels (MIT, © 2024
Mozilla Foundation) in every CPU backend; image resampling adapted from
**Pillow** (MIT-CMU, © Secret Labs AB, Fredrik Lundh, Jeffrey A. Clark and
contributors), **rotate-bits** (MIT, © 2021 William Casarin), and the
**Wuffs** image decoders (Apache-2.0 OR MIT, © The Wuffs Authors) in `libmtmd`;
and Unicode data tables generated from the Unicode Character Database
(Unicode-3.0). The linux-arm64 SVE CPU variants add an `exp` routine borrowed
from Intel's **OpenVINO** (Apache-2.0). The Vulkan variants compile their
shaders at run time with Google's **shaderc** (Apache-2.0), **glslang**
(BSD-3-Clause, BSD-2-Clause, MIT and Apache-2.0, © The Khronos Group and
others), **SPIRV-Tools** (Apache-2.0) and **SPIRV-Headers** (MIT, © The Khronos
Group), all linked into `libggml-vulkan`. Its miniaudio, `subprocess.h`,
base64, and sha256 code are public domain or MIT-0 and carry no notice
requirement.

**whisper.cpp** decodes audio with **miniaudio** (including dr_wav, dr_flac, and
dr_mp3, which builds on minimp3) and **stb_vorbis**. We take these under their
public-domain, MIT-0, and CC0 options, which carry no notice requirement.

The **stable-diffusion.cpp** `sd-server` binary additionally incorporates
**Oniguruma** 6.9.10 (BSD-2-Clause, © K.Kosako) and **utf8proc** (MIT, with
`utf8proc_data.c` derived from Unicode data under the Unicode license) for
Hugging Face tokenizers; **libwebp** and **libwebm** (BSD-3-Clause plus Google's
patent grants, © Google) for WebP and WebM output; **darts-clone**
(BSD-2-Clause, © Susumu Yata); **kuba--/zip** (MIT) with **miniz** (MIT, © RAD
Game Tools, Valve Software, Rich Geldreich, and Tenacious Software); a unigram
tokenizer ported from Google's **sentencepiece** (Apache-2.0); and interpolation
helpers from **NumCpp** (MIT, © David Pilger). Its stb_image, stb_image_write,
and stb_image_resize code is taken under the public-domain option. CUDA builds
also compile **SageAttention** kernels (Apache-2.0, © Jintao Zhang and Haofeng
Huang), parts of which are adapted from FlashInfer (Apache-2.0, © FlashInfer
team), and NVIDIA's **CUTLASS** 3.9.2 templates for its INT8, INT4 and BF16
matrix kernels and CuTe attention (BSD-3-Clause, © NVIDIA Corporation &
Affiliates). Its CuTe window-attention kernel is adapted from **FlashAttention**
2.8.3 (BSD-3-Clause, © Tri Dao and contributors). The binary embeds tokenizer
vocabularies: CLIP's BPE merges (MIT, © 2021 OpenAI), the T5 and UMT5 tokenizers (Apache-2.0, Google), Qwen2 merges
(Apache-2.0, Alibaba Cloud), a Mistral tokenizer (Apache-2.0, Mistral AI), and
the Gemma 3 tokenizer, which Google distributes with Gemma under the Gemma Terms
of Use. `LICENSE-stable-diffusion-cpp-APACHE-2.0.txt` is the Apache-2.0 text for
sentencepiece and the tokenizer data.

The DeepSeek-V4 model **weights** ds4 runs are not bundled — they are
downloaded on demand from Hugging Face (`antirez/deepseek-v4-gguf`, MIT) and
carry their own license; see **Catalog models** below.

---

## Binaries carried inside dependencies and the installer

These binaries arrive inside an npm package, or are added by the installer
build, under terms the carrying package's metadata does not state. Their
license and notice texts are copied into the installed
`resources/licenses/standards/` directory and attached to the carrying
package's entry in the license manifest. The texts, their upstream sources, and
the exact package versions they were reviewed for are recorded in
[`legal/licenses/manifest.json`](legal/licenses/manifest.json); packaging fails
when a production package carries one of these binaries without a reviewed
entry.

| Binary | Carried by | Version | License |
|---|---|---|---|
| **ONNX Runtime** (`onnxruntime.dll`, `libonnxruntime.*`) | `onnxruntime-node` | `1.30.0` | MIT, with ONNX Runtime's third-party notices |
| **ONNX Runtime CUDA and TensorRT execution providers** (`libonnxruntime_providers_*.so`, Linux x64 only; fetched by `onnxruntime-node`'s install script when an npm install runs it, so never in Gezel's own builds) | `onnxruntime-node` | `1.30.0` | MIT, with ONNX Runtime's third-party notices |
| **ONNX Runtime Web** (`ort-wasm-simd-threaded*.wasm`) | `onnxruntime-web` | commit `8d85527a` | MIT, with ONNX Runtime's third-party notices |
| **DirectML** (`DirectML.dll`, Windows only) | `onnxruntime-node` | `1.15.4` | **Proprietary** — Microsoft DirectML license terms |
| **DirectX Shader Compiler** (`dxcompiler.dll`, `dxil.dll`, Windows only) | `onnxruntime-node` | `1.8.2502` | NCSA |
| **Elevate** (`resources/elevate.exe`, Windows installer only) | electron-builder's NSIS toolset | `1.0.0.2894` | MIT |

---

## Mobile native components

The iOS and Android apps compile their own native stack rather than reusing the
desktop server binaries. Upstream pins live in
[`native/mobile/speech/pins.json`](native/mobile/speech/pins.json) and, for the
inference engine, the same [`native/engines/llama-cpp/VERSION`](native/engines/llama-cpp/VERSION)
the desktop build reads. Every license text below is staged into the app bundle
under `licenses/native/` and is checked at packaging time by
`packages/mobile/scripts/verify-android-package.py` and `verify-ios-archive.py`.

| Component | Pinned version | License | Source |
|---|---|---|---|
| **llama.cpp** (`libgezel-llama`, compiled into the app) | same pin as the desktop engine | MIT | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) |
| **ggml** | bundled with llama.cpp/whisper.cpp | MIT | [ggml-org/ggml](https://github.com/ggml-org/ggml) |
| **whisper.cpp** (`libGezelSpeech`, speech-to-text) | `v1.9.6` (commit `96ec4d98`) | MIT | [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp) |
| **ONNX Runtime** (`libonnxruntime.so`, `onnxruntime.xcframework`) | `1.28.0` | MIT | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime), Microsoft's own Android AAR (Maven Central) and iOS framework (NuGet `Microsoft.ML.OnnxRuntime`) |
| **Capacitor** (app shell, Android and iOS runtimes) | `8.5.2` | MIT | [ionic-team/capacitor](https://github.com/ionic-team/capacitor) |

Apple Foundation Models and Android ML Kit are operating-system APIs the app
calls. Nothing from either is redistributed.

### No eSpeak NG in the speech pipeline

Kokoro text-to-speech runs on ONNX Runtime directly. It previously ran through
sherpa-onnx, whose text-to-speech build links **eSpeak NG (GPL-3)** whether or
not anything calls it, so the engine would have shipped inside an MIT app bound
for the App Store and Google Play. sherpa-onnx served only Kokoro here —
recognition already calls whisper.cpp directly — so it was removed, together
with the `espeak-ng-data` directory the voice pack carries and the
piper-phonemize grapheme-to-phoneme layer. None of the three is distributed in
any build.

The desktop daemon had the same exposure by a different route: `kokoro-js`
depends on `phonemizer`, which embeds eSpeak NG compiled to WebAssembly behind
an Apache-2.0 package name. The private workspace package
[`packages/phonemizer-compat`](packages/phonemizer-compat/README.md) occupies
that dependency slot, so the engine is never installed or shipped, and any call
into it throws. This mirrors the existing `packages/sharp-compat` stub.

Both hosts now turn text into phonemes with `@bendyline/gezel/kokoro`
([`packages/core/src/kokoro`](packages/core/src/kokoro)), first-party code
under Gezel's own license.

### Bundled speech models and data

Unlike the desktop models below, these ship inside the mobile app bundle.

| Asset | Used for | License | Source |
|---|---|---|---|
| **Whisper `tiny`** (multilingual GGML) | on-device speech-to-text | MIT | [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp) |
| **Kokoro-82M int8 multi-lang v1.0** voice pack (model, voices, tokens) | on-device text-to-speech | Apache-2.0 | [csukuangfj/kokoro-int8-multi-lang-v1_0](https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0), the sherpa-onnx maintainer's copy of its [`tts-models`](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) release asset, pinned by revision |
| **Kokoro pronunciation dictionaries** (`lexicon-us-en`, `lexicon-gb-en`, `lexicon-zh`) | turning text into phonemes | Apache-2.0 | same voice pack; English entries derive from [hexgrad/misaki](https://github.com/hexgrad/misaki) |

The voice pack is published by the sherpa-onnx project but is data, not
sherpa-onnx code, and it is still used now that the library is gone. The two
English dictionaries are **also redistributed with the desktop daemon**, gzipped,
under `packages/inference/assets/kokoro/` beside the voice pack's Apache-2.0
`LICENSE`, so both hosts pronounce a sentence the same way;
`scripts/build-kokoro-lexicon.mjs` stages them from the pinned pack.

Upstream describes the dictionaries as Apache-2.0. For the record, misaki's
author states that roughly half the English entries were generated by running
eSpeak NG over a word list ([hexgrad/misaki#51](https://github.com/hexgrad/misaki/issues/51));
the `gold` half has no stated source. That concerns pronunciation data, not
program code, and no eSpeak NG code is distributed in any form.

The voice pack keeps one pronunciation per word. Words whose pronunciation
depends on how they are used ("present", "content", "read") are restored from
misaki's `gold` dictionaries (Apache-2.0, pinned at commit `fba1236`) into
`packages/core/src/kokoro/senses-data.ts`, generated by
`scripts/build-kokoro-senses.mjs`. That table ships in `@bendyline/gezel`, with
misaki's license at `dist/kokoro/LICENSE.misaki.txt`.

---

## Runtime-downloaded models

Some features download model weights from Hugging Face on first use and
cache them outside the app bundle (in the OS cache or `~/.gezel`). These
weights are third-party and carry their own licenses.

| Model | Used for | License | Source |
|---|---|---|---|
| **whisper** `tiny.en` / `base.en` / `small.en` (GGML) | speech-to-text (whisper.cpp provider) | MIT | [ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp) |
| **Kokoro-82M** (ONNX) | text-to-speech (kokoro-js provider) | Apache-2.0 | [onnx-community/Kokoro-82M-v1.0-ONNX](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) |
| **Kokoro timestamped export metadata** (config and tokenizer) | offline shared speech-model loading; bundled in core, license at `dist/speech-models/LICENSE.kokoro.txt` | Apache-2.0 | [onnx-community/Kokoro-82M-v1.0-ONNX-timestamped](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/tree/dd4401a9add81ac692d20e240d22ec9dda82cc29) |
| **all-MiniLM-L6-v2** | semantic memory embeddings (`@huggingface/transformers`) | Apache-2.0 | [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2) |
| **bge-small-en-v1.5** | default text-search embeddings (`@huggingface/transformers`) | MIT | [Xenova/bge-small-en-v1.5](https://huggingface.co/Xenova/bge-small-en-v1.5) |
| **EmbeddingGemma 2** (ONNX q8: text model, vision and audio encoders; sha256-pinned) | searching photos, video and sound by meaning, and the `embeddinggemma-2-512@1` knowledge-catalog profile (`@huggingface/transformers`) | Apache-2.0, with the [Gemma Prohibited Use Policy](https://ai.google.dev/gemma/prohibited_use_policy) | [onnx-community/embeddinggemma-2-ONNX](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX) (from [google/embeddinggemma-2](https://huggingface.co/google/embeddinggemma-2)) |
| **YuNet 2023mar** (ONNX) | face detection (face-recognition opt-in; sha256-pinned) | MIT | [opencv/opencv_zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) |
| **AuraFace-v1** (`glintr100.onnx`) | face embeddings (face-recognition opt-in; sha256-pinned) | Apache-2.0 | [fal/AuraFace-v1](https://huggingface.co/fal/AuraFace-v1) |

---

## Downloaded on first boot or on demand

These third-party components are **not** bundled into any installer. Gezel
downloads the Playwright MCP server on first boot from the public npm registry
into the user's own Gezel home (`system-toolsets/`), using the bundled pnpm and
a version+integrity set pinned in
[`packages/service/src/system-toolsets/locks.ts`](packages/service/src/system-toolsets/locks.ts).

GitHub Copilot support is optional and is not part of the first-boot download.
When the user chooses Copilot, Gezel can install the pinned Copilot SDK and CLI
into `system-toolsets/` on demand. If a compatible Copilot CLI is already on
`PATH` or explicitly configured through `COPILOT_CLI_PATH`, Gezel uses it
instead of installing another managed CLI copy.

Gezel does **not** redistribute these packages — they are fetched from npm on
the user's own machine, and each is governed by its own license as published
by its author. The install is pinned rather than floating so every machine
resolves the exact versions reviewed at release time.

| Package | Used for | License |
|---|---|---|
| [@github/copilot-sdk](https://github.com/github/copilot-sdk) | GitHub Copilot chat provider | MIT |
| [@github/copilot](https://github.com/github/copilot-cli) and its `@github/copilot-{darwin,linux,linuxmusl,win32}-{arm64,x64}` binary siblings, pulled in transitively by the SDK | GitHub Copilot chat provider | **Proprietary** — GitHub Copilot CLI License |
| [@playwright/mcp](https://github.com/microsoft/playwright-mcp) | browser-automation MCP toolset | Apache-2.0 |

The Playwright component additionally downloads a **Chromium** build
(~281 MB) from Playwright's own CDN into `~/.gezel/playwright-browsers/`, via
`playwright install chromium`. That browser is not bundled either, and carries
Chromium's own BSD-3-Clause license plus the third-party notices shipped inside
it. It is a separate copy from the Chromium inside Electron listed under
**Bundled application runtimes** above.

Because none of the above is present in any installer, none of it appears in
the CycloneDX SBOM published with each release or in the `resources/licenses/`
bundle installed alongside the app — both inventory only what Gezel actually
redistributes.

---

## Catalog models

The model catalog (the external
[@bendyline/gilde](https://github.com/bendyline/gilde) content package,
bundled into the app) describes chat and image models that users can
download on demand. Gezel
does **not** redistribute these weights — they are fetched from their
upstream registries (Hugging Face, ollama.com) at install time — but the
catalog references them, so their publishers and licenses are listed
here. Each model's `manifest.json` carries an authoritative `license`,
`maintainer`, and `upstream` field; this section is a summary.

**Chat models** — publishers: Meta, Google, Alibaba (Qwen), Mistral AI,
DeepSeek, OpenAI (gpt-oss), NVIDIA (Nemotron), plus community quantizers
(e.g. antirez). Licenses in use:

- **Apache-2.0** — most Qwen, Gemma, Mistral 7B, gpt-oss
- **MIT** — DeepSeek family
- **MIT-Modified** — Mistral Medium (revenue carve-out)
- **Llama 3.2 Community License** — Meta Llama models
- **NVIDIA Open Model License** — NVIDIA Nemotron models

**Image models** — publishers: Stability AI, Black Forest Labs (FLUX),
Cagliostro Lab (Animagine), ByteDance. Licenses in use:

- **Apache-2.0** — FLUX.1 [schnell], FLUX.2 [klein]
- **CreativeML Open RAIL / RAIL++-M**, **OpenRAIL++** — Stable Diffusion
  1.5 / SDXL family, SDXL-Lightning
- **Stability AI Community / Non-Commercial Research License** — newer
  Stability AI checkpoints
- **FLUX.1 [dev] Non-Commercial License** — FLUX.1 [dev]
- **Fair AI Public License 1.0-SD** — Animagine XL

> **Note:** several catalog model licenses are non-OSI and carry
> commercial or acceptable-use restrictions (Llama Community,
> NVIDIA Open Model, FLUX.1 [dev] Non-Commercial, the various
> RAIL licenses). Review the per-model license before commercial use.

---

## Development dependencies

Used to build and test Gezel but not shipped to end users.

| Package | License | Homepage |
|---|---|---|
| [@biomejs/biome](https://biomejs.dev) | MIT OR Apache-2.0 | biomejs.dev |
| [@playwright/test](https://playwright.dev) | Apache-2.0 | playwright.dev |
| [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react) | MIT | vitejs/vite-plugin-react |
| [esbuild](https://esbuild.github.io/) | MIT | esbuild.github.io |
| [playwright](https://playwright.dev) | Apache-2.0 | playwright.dev |
| [tsup](https://tsup.egoist.dev/) | MIT | tsup.egoist.dev |
| [typescript](https://www.typescriptlang.org/) | Apache-2.0 | typescriptlang.org |
| [vite](https://vite.dev) | MIT | vite.dev |
| [vitest](https://vitest.dev) | MIT | vitest.dev |

---

## Bundled fonts and emoji

The UI ships the following WOFF2 assets under
[packages/ui/src/assets/fonts/](packages/ui/src/assets/fonts/). Each carries
its own license which travels with the file.

| Asset | License | Source |
|---|---|---|
| **Hanken Grotesk** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-hanken-grotesk.txt) | [Hanken Design](https://github.com/hanken-design/HankenGrotesk) |
| **PT Serif** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-pt-serif.txt) | [Google Fonts](https://fonts.google.com/specimen/PT+Serif) |
| **Playfair Display** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-playfair-display.txt) | [Google Fonts](https://fonts.google.com/specimen/Playfair+Display) |
| **Source Serif 4** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-source-serif-4.txt) | [Adobe Fonts](https://github.com/adobe-fonts/source-serif) |
| **Inter** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-inter.txt) | [Inter](https://github.com/rsms/inter) |
| **Oswald** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-oswald.txt) | [Google Fonts](https://fonts.google.com/specimen/Oswald) |
| **Roboto** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-roboto.txt) | [Google Fonts](https://fonts.google.com/specimen/Roboto) |
| **Merriweather** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-merriweather.txt) | [Google Fonts](https://fonts.google.com/specimen/Merriweather) |
| **Lora** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-lora.txt) | [Google Fonts](https://fonts.google.com/specimen/Lora) |
| **JetBrains Mono** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-jetbrains-mono.txt) | [JetBrains](https://github.com/JetBrains/JetBrainsMono) |
| **IBM Plex Sans** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-ibm-plex-sans.txt) | [IBM](https://github.com/IBM/plex) |
| **DM Serif Display** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-dm-serif-display.txt) | [Google Fonts](https://fonts.google.com/specimen/DM+Serif+Display) |
| **DM Sans** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-dm-sans.txt) | [Google Fonts](https://fonts.google.com/specimen/DM+Sans) |
| **Cormorant Garamond** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-cormorant-garamond.txt) | [Google Fonts](https://fonts.google.com/specimen/Cormorant+Garamond) |
| **Crimson Text** | [SIL Open Font License 1.1](packages/ui/src/assets/fonts/licenses/LICENSE-crimson-text.txt) | [Google Fonts](https://fonts.google.com/specimen/Crimson+Text) |
| **OpenMoji Color** | [CC BY-SA 4.0](packages/ui/src/assets/fonts/LICENSE-CC-BY-SA-4.0.txt) | [OpenMoji](https://openmoji.org/) |

OpenMoji attribution note: emojis rendered via this font are by the
[OpenMoji project](https://openmoji.org/) — the open-source emoji and icon
project, [Hochschule für Gestaltung Schwäbisch Gmünd](https://www.hfg-gmuend.de/).

---

## Proprietary and non-permissive components

Most of Gezel's own **code** dependencies (npm packages and native engines) are
permissively licensed (MIT / Apache-2.0 / BSD / ISC). The reviewed resvg
component redistribution is documented above. Three proprietary
components are redistributed:

- **NVIDIA CUDA runtime** (`libcudart`, `libcublas`, `libcublasLt` on Linux;
  `cudart`/`cublas` DLLs on Windows) is bundled beside the **CUDA variants** of
  the `llama-server`, `ds4-server`, and (on Linux and Windows on ARM) `sd-server` engines so they
  run without a local CUDA Toolkit install. These are NVIDIA-proprietary libraries, redistributed under
  the **NVIDIA CUDA Toolkit EULA** (`cudart`/`cublas` are on NVIDIA's
  redistributable list). The NVIDIA GPU **driver** itself (`libcuda.so.1` /
  `nvcuda.dll`) is *not* bundled — it must already be present on the user's
  machine. The Metal (macOS), CPU, ROCm, and Vulkan builds bundle no
  proprietary GPU components. (The Visual C++ runtime below is installer-scoped
  on Windows, so it accompanies every Windows variant including those.)

  The **ROCm variants** bundle AMD's open-source ROCm runtime instead (see the
  native table above). On Linux that includes two LGPL libraries AMD's
  TheRock build links privately under `librocm_sysdeps_*` names:
  **numactl**'s `libnuma` (LGPL-2.1) and **elfutils**' `libelf`
  (LGPL-3.0-or-later OR GPL-2.0-or-later). Both are shared libraries loaded
  dynamically and shipped as AMD built them, so they can be replaced. Their
  complete source, as AMD built them (numactl 2.0.19 and elfutils 0.195 with
  the build scripts and patches of TheRock tag `therock-10.0`, pinned in
  `scripts/rocm-lgpl-sources.mjs`), is published as
  `gezel-third-party-sources-<version>.tar` on every native release that
  carries the Linux ROCm archive, and each such archive's
  `THIRD_PARTY_LICENSES/AMD-ROCm/README.txt` names that release. The AMD GPU
  **driver** is not bundled.

- **Microsoft Visual C++ 2015-2022 Redistributable (x64 or ARM64)**
  (`vc_redist.x64.exe` or `vc_redist.arm64.exe`, matching the installer's
  architecture) is embedded in the **Windows installer only** and run
  once during installation (`/install /quiet /norestart`, see
  `packages/app/installer/nsis-hooks.nsh`). It is required rather than
  optional: every native engine binary Gezel ships on Windows imports
  `MSVCP140.dll`, `VCRUNTIME140.dll` and `VCRUNTIME140_1.dll`, which are not
  Windows components — without the redistributable the loader fails those DLLs
  before `main()` and local models never start. It is redistributed under
  Microsoft's [redistributable
  terms](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution),
  which permit shipping it with an application that requires it.

  It is installed centrally rather than copied app-local, so Windows Update
  services it. The Microsoft Store package is the exception: an MSIX cannot
  run an installer, so it carries the same runtime's DLLs (`msvcp140*.dll`,
  `vcruntime140*.dll`) beside the engines instead, under the same terms. `packages/app/scripts/stage-vc-redist.mjs` takes the copy
  belonging to the Visual Studio toolset that compiled those engine DLLs — a
  CRT must match its compiling toolset — and refuses to stage any file whose
  Authenticode signature is not valid and does not name Microsoft Corporation.

  Unlike every other component in this file, its licence text is **not** copied
  into `resources/licenses/`: Microsoft ships the redistributable as a single
  self-extracting executable whose terms live in the Visual Studio licence
  rather than as a text file beside the binaries. The link above is the
  authoritative text. macOS and Linux builds do not carry it.

- **Microsoft DirectML** (`DirectML.dll` 1.15.4) ships inside the
  `onnxruntime-node` package in the **Windows** build only, where ONNX Runtime
  can use it for GPU execution. It is Microsoft-proprietary, redistributed
  under the Microsoft DirectML license terms, which permit distributing it in
  applications built with machine-learning frameworks for Windows. Its license
  and third-party notices are installed as
  `resources/licenses/standards/LICENSE-directml.txt` and
  `NOTICE-directml-ThirdPartyNotices.txt`. The DirectX Shader Compiler DLLs
  beside it are not proprietary at the shipped version: from v1.8.2502 its
  release assigns `dxil.dll` to the NCSA license too. macOS and Linux builds do
  not carry either.

Separately, the **GitHub Copilot CLI** (`@github/copilot` and its
platform-specific binary siblings, pulled in transitively by
`@github/copilot-sdk`) is proprietary, under the free-of-charge **GitHub
Copilot CLI License**. Gezel does not redistribute it: when Copilot is selected,
Gezel can install it from npm into the user's own Gezel home on demand or use a
compatible CLI that is already installed — see **Downloaded on first boot or
on demand** above.

Some **catalog models** likewise ship under non-OSI licenses with
acceptable-use or commercial restrictions (Llama Community License,
NVIDIA Open Model License, FLUX.1 [dev] Non-Commercial, the RAIL
licenses, and Mistral's MIT-Modified). Gezel
does not redistribute those weights either, but see the **Catalog models**
section above before relying on any of them commercially.

---

## Transitive dependencies

The packages above pull in hundreds of transitive dependencies. They appear in
the pnpm lockfile with pinned versions and are predominantly permissive (MIT /
Apache-2.0 / BSD / ISC / CC0), except for the explicitly reviewed components
documented above. A machine-readable summary can be produced at any time with:

```sh
pnpm licenses list --prod --long
```

Any dependency that surfaces with a non-permissive license (GPL, AGPL,
commercial-only, proprietary) should be flagged and either replaced or
documented here explicitly. The audit is enforced by a script:

```sh
pnpm audit:licenses
```

which runs `node scripts/check-licenses.mjs` and fails CI if a transitive
dependency appears outside the permissive allowlist or carries an
`Unknown` license without being pre-approved in the script's
`KNOWN_UNKNOWN` map. When adding or upgrading a dependency, run it once
locally and handle any offenders before pushing.

---

## Regenerating this file

The "Runtime" and "Development" tables are derived from workspace
`package.json` files. A one-shot shell pipeline that rebuilds them:

```sh
for p in $(jq -r '.dependencies // {}, .devDependencies // {} | keys[]' \
    packages/*/package.json package.json | sort -u | grep -v '^@bendyline/' | grep -v '^@types/'); do
  dir=$(ls -d node_modules/.pnpm/"$(echo $p | tr / +)"@*/node_modules/"$p" 2>/dev/null | head -1)
  lic=$(jq -r '.license // "?"' "$dir/package.json")
  hp=$(jq -r '.homepage // .repository.url // ""' "$dir/package.json" | sed 's/^git+//; s/\.git$//')
  echo "| $p | $lic | $hp |"
done
```

The vendored-font manifest in
[`packages/ui/src/assets/fonts/README.md`](packages/ui/src/assets/fonts/README.md)
maps Gezel's source assets to their canonical license texts. The redistributed
inventory is the built `packages/service/dist/ui/assets/` tree. `pnpm
check:notice` reconciles every built WOFF/WOFF2/TTF/OTF file — including Font
Awesome and codicon from dependencies — with the notice rows and verifies the
19 legal files staged into the service's npm payload byte-for-byte.

The **Code compiled into the browser bundles** inventory is generated, not
hand-maintained. The service build stages `dist/licenses/npm/` from the UI and
Office source maps (`scripts/service-bundled-licenses.mjs`). `pnpm check:notice`
recomputes it from the built maps and fails on a stale manifest. It also fails
on a dependency that inlines packages missing from `legal/embedded-licenses/`
for its exact version. Copyleft licenses fail it too: a bundled package under
a weak-copyleft license needs a **Weak-copyleft components** row, whose
version and npm tarball link must match what the carrier declares. A
dual-licensed package with a copyleft option needs a **License elections**
row, and a package under a strong-copyleft license alone is refused.
`node scripts/service-bundled-licenses.mjs --embedded` lists what each
dependency inlines.

The **Bundled application runtimes** table is checked against Electron's exact
installed package version and the Node.js, pnpm, DuckDB and MXC launcher pins
compiled into the desktop app. Packaging also fails unless the license text of
every runtime the installer carries is present in the generated legal bundle
(DuckDB's and the MXC launcher's only where their bundle was staged).

The **Native engines**, **Runtime-downloaded models**, and **Catalog
models** sections are also hand-maintained, since none of those
components live in the pnpm lockfile:

- Native engines: update when `native/engines/<name>/VERSION` changes or
  a new engine is added under `native/engines/`. `pnpm check:notice` compares
  the visible versions above to every `VERSION` file and requires the matching
  entry in `native/licenses/manifest.json` to name the same pinned commit.
- Native helpers: add a `native/licenses/manifest.json` helper entry whenever a
  first-party helper gains `THIRD_PARTY_NOTICES.md`. The notice gate reconciles
  that helper-local disclosure, the central license text, its `NOTICE.md` row,
  and the exact installer platforms carrying the affected code.
- Binaries carried inside dependencies: update the table together with
  `legal/licenses/manifest.json` when a carrying package changes version.
  Packaging scans every production package for these binaries and fails when
  one is not covered for the exact installed version.
- Vendored connector components: update the "Vendored connector components
  (Prismatic)" table when a new component slice is added under
  `packages/connectors-spectral/vendor/`. The authoritative list — with
  per-slice upstream, license, and content hash — is
  `packages/connectors-spectral/vendor/provenance.json`; `pnpm --filter
  @bendyline/gezel-connectors-spectral verify:vendor` fails if a slice drifts
  from it.
- Catalog models: the per-model `license`/`maintainer`/`upstream` fields
  in the gilde repo's `data/**/manifest.json` (sibling checkout
  `../gilde`, published as `@bendyline/gilde`) are authoritative; refresh
  the summary when a new publisher or license class appears, e.g.:

  ```sh
  for f in ../gilde/data/{chat,image}-models/**/manifest.json; do
    jq -r '"\(.license)\t\(.maintainer.name)"' "$f"
  done | sort -u
  ```
