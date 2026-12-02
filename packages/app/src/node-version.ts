/**
 * Pinned Node.js release that ships with this Gezel version.
 *
 * Gezel bundles a standalone Node binary so features that need a node
 * runtime — sandboxed `run_nodejs_script`, and Copilot login via
 * `pnpm dlx @github/copilot login` — work on user machines without a
 * global Node install. We pin a specific release + sha256 per
 * platform; the fetch script verifies the download against these
 * sha's and hard-fails on mismatch.
 *
 * Bumping: run `node scripts/bump-node.mjs <version>` — it fetches
 * every platform asset, computes sha256s, and rewrites this file. The
 * PR diff is the audit trail. Never hand-edit a sha.
 *
 * Node.js distributes differently per platform:
 *   - Windows x64: standalone `node.exe` at /dist/v{v}/win-x64/node.exe
 *   - macOS/Linux: `.tar.gz` at /dist/v{v}/node-v{v}-{os}-{arch}.tar.gz
 *     (fetch-node extracts only the `bin/node` binary)
 *
 * The sha256 recorded here is the sha of the exact asset the fetch
 * script downloads: the raw node.exe on Windows, the whole tarball on
 * unix.
 */
export const NODE_VERSION = '24.22.3';

/** Node embedded in the pinned Electron release. Update this when upgrading Electron. */
export const ELECTRON_NODE_VERSION = '24.22.3';

/** sha256 of the version-tagged Node.js LICENSE file shipped beside the runtime. */
export const NODE_LICENSE_SHA256 =
  '5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace';

/**
 * sha256 of each platform asset. Keys match the suffix used by the
 * fetch/bump scripts — `macos-arm64`, `macos-x64`, `linux-x64`,
 * `linux-arm64` point at the tarball sha; `win-x64` points at the
 * raw `node.exe` sha.
 *
 * Placeholder zeros cause the fetch script to skip the download in
 * dev (same behaviour as `pnpm-version.ts`). Populate via
 * `scripts/bump-node.mjs`.
 */
export const NODE_SHA256: Record<string, string> = {
  'macos-arm64': 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd',
  'macos-x64': '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7',
  'linux-x64': '061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2',
  'linux-arm64': '261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8',
  'win-x64': '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6',
  'win-arm64': '172e320db179ce416fc012b96b9917dacfb442beb081de57c4deaed7b5a24644',
};

/**
 * Map node's `(process.platform, process.arch)` to our release key.
 * Returns null for unsupported combos so callers fail loudly.
 */
export function nodeReleaseKey(platform: NodeJS.Platform, arch: string): string | null {
  if (platform === 'darwin' && arch === 'arm64') return 'macos-arm64';
  if (platform === 'darwin' && arch === 'x64') return 'macos-x64';
  if (platform === 'linux' && arch === 'x64') return 'linux-x64';
  if (platform === 'linux' && arch === 'arm64') return 'linux-arm64';
  if (platform === 'win32') {
    if (arch === 'x64') return 'win-x64';
    if (arch === 'arm64') return 'win-arm64';
  }
  return null;
}
