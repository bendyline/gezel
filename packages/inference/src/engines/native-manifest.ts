/**
 * Source-pinned root of trust for runtime engine downloads.
 *
 * The daemon can download native engine binaries (`llama-server`, …) on
 * demand from the `native-v<version>` GitHub release (see
 * `resolver.ts`). To make the *published gezel package* the trust anchor
 * — rather than blindly trusting whatever the release happens to contain
 * — we bake in:
 *
 *   - `NATIVE_ENGINE_RELEASE`  the release version this build resolves
 *     against (the `native-v<X>` tag, minus the prefix).
 *   - `SHA256SUMS_DIGEST`      the sha256 of that release's `SHA256SUMS`
 *     asset. The resolver verifies the downloaded `SHA256SUMS` file
 *     against this digest.
 *   - `NATIVE_ENGINE_ARCHIVE_SHA256` every engine archive hash from that same
 *     manifest. The resolver requires the requested archive to appear in
 *     this source-bundled map, checks that the remote manifest agrees, and
 *     hashes the downloaded archive against the bundled value.
 *   - `NATIVE_ENGINE_MACOS_NOTARIZED` whether the pinned native release
 *     was independently submitted to Apple's notary service. This is
 *     release provenance, separate from notarizing an Electron app that
 *     later embeds it. Bare command-line binaries cannot carry a stapled
 *     ticket or pass app-bundle `spctl` assessment; runtime trust is the
 *     accepted release workflow plus these source-pinned hashes and the
 *     Developer ID signature.
 *
 * This mirrors the `NODE_SHA256` pin in
 * [node-version.ts](../../../app/src/node-version.ts): a placeholder of
 * all-zeros means "no public release pinned yet" and the resolver
 * refuses to download (rather than trusting an unverifiable release).
 *
 * Bumping: use `scripts/pin-native-release.mjs`; it rewrites the release,
 * manifest digest, and complete archive map together. Never hand-edit a
 * digest to match a download — that defeats the point.
 *
 * Dev/integration override: set `GEZEL_NATIVE_ENGINE_VERSION` to point at
 * a real dev release before the public pin exists. With the digest still
 * a placeholder the resolver runs in "unpinned" mode — it verifies each
 * archive against the release's own `SHA256SUMS` (catching corruption)
 * but logs that it could not anchor to a baked-in digest.
 */

/** Native release version this build pins. Placeholder until first public release. */
export const NATIVE_ENGINE_RELEASE = '0.1.68';

/** sha256 of the pinned release's `SHA256SUMS` asset. All-zeros = unpinned. */
export const SHA256SUMS_DIGEST = '0c3e63b48a64c6822133ddd405e2945740ce47da797c374cdeac024fde34b4a3';

// BEGIN PINNED NATIVE ARCHIVE HASHES
/** Exact SHA256 values for every engine archive published by native-v0.1.68. */
export const NATIVE_ENGINE_ARCHIVE_SHA256: Readonly<Record<string, string>> = Object.freeze({
  'gezel-native-0.1.68-darwin-arm64-metal.tar.gz':
    '8498eebb6296cc7ad07a783221515621653cf681b23c84342a4fac3d4486418a',
  'gezel-native-0.1.68-darwin-arm64.tar.gz':
    'b3c0183296abb2e057d9cf599efbfc4ada2ffc1d025485aa82db1e499adc2ae4',
  'gezel-native-0.1.68-linux-arm64-cpu.tar.gz':
    'adc47894fade444645656863a0f8e23e186d4de2e9b59c4c0d49e31ca254a7b6',
  'gezel-native-0.1.68-linux-arm64-cuda.tar.gz':
    '6ee9a69321bf6e3947d11abdae4b95c8f4f57300f8c80784efc35b4b5de2c149',
  'gezel-native-0.1.68-linux-arm64.tar.gz':
    'fa78b3feb1d2e2e3d4e8750ce1a0fa9b2f0e30571cff01a4b1e5fd140b411d22',
  'gezel-native-0.1.68-linux-x64-cpu.tar.gz':
    'f28b1f917caefffcab3c0bfed4000c09459d29609f703d0231557d98273faa6a',
  'gezel-native-0.1.68-linux-x64-cuda.tar.gz':
    '08d12c83a7a48a1f3d2c0e12502fc6905aedbe0c855d889b40ee0f9aa00d44db',
  'gezel-native-0.1.68-linux-x64-rocm.tar.gz':
    '4c9d99ae720602f063513e1e4c9b6e187da1e402abd8da244abac621872e90a4',
  'gezel-native-0.1.68-linux-x64-vulkan.tar.gz':
    'ac1cd2305a486ef10a1233ae0d7bd4212990bb4d2dcba7f2a88b2eed91040000',
  'gezel-native-0.1.68-linux-x64.tar.gz':
    '3254687e435e2928af98f342ee26a1a8bc0e4eecc56b237e18e0a5702e820242',
  'gezel-native-0.1.68-win32-arm64-cpu.zip':
    '6276444de746fd90f2fe1ef21f3daf5a9e4258b3a458c6ad5a6fd592b387cbf9',
  'gezel-native-0.1.68-win32-arm64-cuda.zip':
    '59ef87b884a4909e9c890df59b9ab3252c6b92c19628336f2f61bc06906f57be',
  'gezel-native-0.1.68-win32-arm64.zip':
    'f4ad0f4070ebe6769c0e24b1ebea9ba843b3fdbc2889d6e929ef0aaf43e412ac',
  'gezel-native-0.1.68-win32-x64-cpu.zip':
    'dcf9a1182b5b8a4fd11ad1680305d2073fec28070c5261ef2d4efe52473df0d3',
  'gezel-native-0.1.68-win32-x64-cuda.zip':
    'f8a7bc3d17a9d3089957d99177ac88498f0c56e3596e38f409df2e93d2c53a13',
  'gezel-native-0.1.68-win32-x64-rocm.zip':
    '7ef05a40dad962215851e59168fab7a7a036fbbc869f2c52db175035eda08215',
  'gezel-native-0.1.68-win32-x64-vulkan.zip':
    'e50bbd6bd0b172d6fae4c834b01d0ed70d4f66b4e1ed1d7d79e4fc14de0acd63',
  'gezel-native-0.1.68-win32-x64.zip':
    '3ca737030bd569e1c6608f9f5c0068f559af6c4f6165ae0c702108c2d4d027a6',
});

/** Download size in bytes of every engine archive published by native-v0.1.68. */
export const NATIVE_ENGINE_ARCHIVE_BYTES: Readonly<Record<string, number>> = Object.freeze({
  'gezel-native-0.1.68-darwin-arm64-metal.tar.gz': 8962879,
  'gezel-native-0.1.68-darwin-arm64.tar.gz': 39350606,
  'gezel-native-0.1.68-linux-arm64-cpu.tar.gz': 10911595,
  'gezel-native-0.1.68-linux-arm64-cuda.tar.gz': 637084786,
  'gezel-native-0.1.68-linux-arm64.tar.gz': 37136595,
  'gezel-native-0.1.68-linux-x64-cpu.tar.gz': 15433057,
  'gezel-native-0.1.68-linux-x64-cuda.tar.gz': 1111305128,
  'gezel-native-0.1.68-linux-x64-rocm.tar.gz': 396256687,
  'gezel-native-0.1.68-linux-x64-vulkan.tar.gz': 19830827,
  'gezel-native-0.1.68-linux-x64.tar.gz': 53124079,
  'gezel-native-0.1.68-win32-arm64-cpu.zip': 7360001,
  'gezel-native-0.1.68-win32-arm64-cuda.zip': 262648396,
  'gezel-native-0.1.68-win32-arm64.zip': 38350204,
  'gezel-native-0.1.68-win32-x64-cpu.zip': 10526250,
  'gezel-native-0.1.68-win32-x64-cuda.zip': 810834581,
  'gezel-native-0.1.68-win32-x64-rocm.zip': 323379995,
  'gezel-native-0.1.68-win32-x64-vulkan.zip': 13007905,
  'gezel-native-0.1.68-win32-x64.zip': 47002317,
});
// END PINNED NATIVE ARCHIVE HASHES

/**
 * True only when the pinned release's standalone macOS archives were
 * Developer ID signed and accepted by Apple's notary service before
 * packaging. Electron notarization is a separate distribution contract.
 */
export const NATIVE_ENGINE_MACOS_NOTARIZED = true;

/**
 * The download size of the archive the resolver fetches for this platform
 * and variant, when this build pins it. Undefined under a dev release
 * override, whose archives this build has no sizes for.
 */
export function pinnedEngineArchiveBytes(
  platformKey: string,
  variant: string | undefined,
  platform: NodeJS.Platform = process.platform,
): number | undefined {
  if (effectiveEngineRelease() !== NATIVE_ENGINE_RELEASE) return undefined;
  const key = variant ? `${platformKey}-${variant}` : platformKey;
  const ext = platform === 'win32' ? 'zip' : 'tar.gz';
  return NATIVE_ENGINE_ARCHIVE_BYTES[`gezel-native-${NATIVE_ENGINE_RELEASE}-${key}.${ext}`];
}

/** True when a sha256 hex string is the all-zeros placeholder. */
export function isPlaceholderDigest(digest: string): boolean {
  return /^0{64}$/.test(digest.trim().toLowerCase());
}

/**
 * Whether engine auto-download is even possible in this build: a real
 * release is pinned, or a dev override points at one. When false, the
 * lazy on-device hook stays dormant and the daemon shows the existing
 * "install / point at an external engine" guidance instead of kicking a
 * download that can't succeed.
 */
export function isEnginePinned(): boolean {
  return (
    (!isPlaceholderDigest(SHA256SUMS_DIGEST) &&
      Object.keys(NATIVE_ENGINE_ARCHIVE_SHA256).length > 0) ||
    !!process.env.GEZEL_NATIVE_ENGINE_VERSION
  );
}

/**
 * Effective release version: the dev override env var wins over the
 * source pin so integration tests can target a real dev release without
 * editing source. Returns the version with any `native-v`/`v` prefix
 * stripped (the resolver re-adds `native-v`).
 */
export function effectiveEngineRelease(): string {
  const override = process.env.GEZEL_NATIVE_ENGINE_VERSION;
  const raw = override?.trim() ? override.trim() : NATIVE_ENGINE_RELEASE;
  return raw.replace(/^native-v/, '').replace(/^v/, '');
}
