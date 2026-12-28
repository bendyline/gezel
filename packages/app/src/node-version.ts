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
export const NODE_VERSION = '24.24.0';

/** Node embedded in the pinned Electron release. Update this when upgrading Electron. */
export const ELECTRON_NODE_VERSION = '24.24.0';

/** sha256 of the version-tagged Node.js LICENSE file shipped beside the runtime. */
export const NODE_LICENSE_SHA256 =
  '0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b';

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
  'macos-arm64': 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14',
  'macos-x64': '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272',
  'linux-x64': 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
  'linux-arm64': 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8',
  'win-x64': '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e',
  'win-arm64': 'd195496fd982b3eb399836039a4e94a110c887aa500d33ac3e4c0a4f347de096',
};
