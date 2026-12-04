/**
 * Single source of truth for the MLX Python venv spec: the venv name and
 * the package lists `UvRuntime.ensureVenv` provisions.
 *
 * Two code paths provision this venv and they MUST request the identical
 * spec: the lazy first-chat path (`buildMlxProvider` awaits `ensureVenv`
 * before spawning the engine) and the parallel warm `MlxModelManager` starts
 * at install time, so the multi-minute install overlaps the weight download.
 * `ensureVenv` keys its fast path on the sorted package sets, so any
 * divergence makes the second caller reinstall. Funnel both through
 * {@link mlxVenvSpec}.
 *
 * The engine is oMLX (Apache-2.0, https://github.com/jundot/omlx): its
 * engine layer runs inside gezel_mlx_server.py. oMLX is not on PyPI; each
 * GitHub release publishes one wheel per CPython minor (with its custom
 * Metal kernels, which are ABI-coupled to its exact mlx pin), so each wheel
 * is pinned by file name and SHA-256 and only the one for the venv's Python
 * is installed. It is installed with `--no-deps`: its metadata names
 * mlx-lm, mlx-vlm, mlx-audio and mlx-embeddings as git commits, and a git
 * dependency makes uv shell out to `git` (the developer-tools dialog on a
 * Mac without them). Its runtime dependencies are listed here instead,
 * from PyPI, leaving out what only its admin UI uses (ddgs, markitdown,
 * mlx-embeddings, socksio).
 *
 * mlx-lm stays at the 0.32.2 release rather than oMLX's git pin (eight
 * commits later: model fixes, a [THINK] token fix, Mistral 3 Medium). The
 * engine was verified against this exact set on an M5 Max (2026-12-02):
 * gemma4-e4b and qwen3.8-27b with its MTP drafter merged, through the real
 * server: plain and tool-call turns, tool results, thinking budget, JSON
 * schema (xgrammar), images, cancel, prompt-cache reuse and priority.
 *
 * `torch` + `torchvision` stay even though nothing computes in torch: many
 * catalog models (Qwen 3.5/3.6, Gemma vision variants) ship a
 * `video_preprocessor_config.json`, and transformers builds their
 * `*VideoProcessor` class behind hard `requires_backends('torch',
 * 'torchvision')` guards even when no video is ever fed in.
 *
 * Earlier pins and the measurements behind them (mlx-vlm 0.6.6 through
 * 0.8.1 under the previous sidecar) are in this file's history.
 */

import type { PinnedWheel } from '../../python/uv-runtime.js';

/** Default mlx-vlm pin. Advanced users override via `config.mlxPackageSpec`
 * (Settings → This Mac → Advanced); oMLX 0.8.5 was built against 0.8.1.
 * Keep upgrades explicit and re-sweep the MLX catalog whenever a pin moves. */
export const MLX_DEFAULT_PACKAGE_SPEC = 'mlx-vlm==0.8.1';

/** The oMLX release the engine runs on. */
export const OMLX_VERSION = '0.8.5';

/** One wheel per CPython minor, as published on the release (GitHub's
 * asset digests). The engine needs macOS 15+: the wheels are tagged
 * `macosx_15_0`. */
const OMLX_WHEEL_DIGESTS: ReadonlyArray<{ python: string; sha256: string }> = [
  { python: '3.11', sha256: '31e217f4b90f3902066298c1f9e03b3f7213b31051259c25a3061a5ed0477698' },
  { python: '3.12', sha256: '97b89298d279ee1cad8b501cea2da539cce828d95f7faace339030a921a907cf' },
  { python: '3.13', sha256: '435da683ba7d7ddefff139042b8efa8a1595be99dd5788527833b7f2010c8859' },
];

/**
 * Where the wheels are fetched from, in order. Gezel's copy comes first, so
 * new installs keep working if the publisher's release disappears; the
 * publisher's release is the fallback. The digests make the two
 * interchangeable. `node scripts/mirror-omlx-wheels.mjs` uploads the copy.
 */
export const OMLX_WHEEL_SOURCES: readonly string[] = [
  `https://github.com/bendyline/gezel/releases/download/omlx-v${OMLX_VERSION}`,
  `https://github.com/jundot/omlx/releases/download/v${OMLX_VERSION}`,
];

/** The oMLX wheels, one per CPython minor. */
export function omlxWheels(): PinnedWheel[] {
  return OMLX_WHEEL_DIGESTS.map(({ python, sha256 }) => {
    const tag = `cp${python.replace('.', '')}`;
    return {
      name: 'omlx',
      file: `omlx-${OMLX_VERSION}-${tag}-${tag}-macosx_15_0_universal2.whl`,
      sha256,
      python,
      sources: OMLX_WHEEL_SOURCES,
    };
  });
}

/** Venv name passed to `UvRuntime.ensureVenv` (and its dir basename). */
export const MLX_VENV_NAME = 'mlx';

/** The MLX venv as `UvRuntime.ensureVenv` options (name and package lists). */
export interface MlxVenvSpec {
  name: string;
  packages: string[];
  pinnedWheels: PinnedWheel[];
}

/**
 * The MLX venv spec. `packageSpec` is the user's optional
 * `config.mlxPackageSpec` override of the mlx-vlm pin.
 */
export function mlxVenvSpec(packageSpec?: string): MlxVenvSpec {
  return {
    name: MLX_VENV_NAME,
    packages: mlxVenvPackages(packageSpec),
    pinnedWheels: omlxWheels(),
  };
}

/**
 * oMLX's runtime dependencies for text and vision chat, from PyPI. `mlx`
 * is exact: the wheel's custom kernels are built against it. xgrammar and
 * apache-tvm-ffi are oMLX's `grammar` extra (structured output), pinned as
 * it pins them.
 */
export function mlxVenvPackages(packageSpec?: string): string[] {
  return [
    packageSpec ?? MLX_DEFAULT_PACKAGE_SPEC,
    'mlx==0.32.5',
    'mlx-lm==0.32.2',
    'mlx-audio==0.6.5',
    // oMLX 0.8.5 requires >=5.25.0,<5.26.
    'transformers==5.25.1',
    'xgrammar==0.2.9',
    'apache-tvm-ffi==0.1.11',
    'torch',
    'torchvision',
    'regex',
    'mistral-common>=1.10',
    'tokenizers>=0.19.0',
    'huggingface-hub>=1.19.0',
    'numpy>=1.24.0,<2.4',
    'tqdm',
    'pyyaml',
    'itsdangerous',
    'jinja2>=3.1.6',
    'rich',
    'sentencepiece',
    'tiktoken',
    'protobuf',
    'requests',
    'httpx>=0.27.0,<1',
    'tabulate',
    'psutil',
    'setproctitle',
    'fastapi',
    'uvicorn',
    'python-multipart',
    'jsonschema',
    'openai-harmony',
    'cohere-melody>=0.9.0',
    'Pillow',
  ];
}
