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
export const NATIVE_ENGINE_RELEASE = '0.1.66';

/** sha256 of the pinned release's `SHA256SUMS` asset. All-zeros = unpinned. */
export const SHA256SUMS_DIGEST = '0136fb80511a04b1c6dcac374a8cb2f9e00ed09690facc9c65f72cf107889779';

// BEGIN PINNED NATIVE ARCHIVE HASHES
/** Exact SHA256 values for every engine archive published by native-v0.1.66. */
export const NATIVE_ENGINE_ARCHIVE_SHA256: Readonly<Record<string, string>> = Object.freeze({
  'gezel-native-0.1.66-darwin-arm64-metal.tar.gz':
    '95fb8b87fb5ba8d47ec9e76f7b9fc46e6ba0dc90cbbbe1d9b32cfb0dac0faa97',
  'gezel-native-0.1.66-darwin-arm64.tar.gz':
    '420182de1d735ec146c18c3789adc6df98c4d01be77774fb4faf8fa9fcf4716f',
  'gezel-native-0.1.66-linux-arm64-cpu.tar.gz':
    'b5fc2ab67ca36dd950341d89e3e79264a378453f2eb02a3bf3fe3b4d9d587ded',
  'gezel-native-0.1.66-linux-arm64-cuda.tar.gz':
    '826cb4828face55eec924bc48d980ee195c8763d39450331bd0912ebf45307fb',
  'gezel-native-0.1.66-linux-arm64.tar.gz':
    'f5024b860b99b933a155fe6413fe781cd155ba2c3aa9825155966194a9f4cd03',
  'gezel-native-0.1.66-linux-x64-cpu.tar.gz':
    '691bf19d4b86cbfc4bd791f2400aa20a918cbb1f3f0ae8c325872cf80b027802',
  'gezel-native-0.1.66-linux-x64-cuda.tar.gz':
    '24ab28047645775397ddb8fa18473406846bfd39e1de3395ee7f2e30162458c2',
  'gezel-native-0.1.66-linux-x64-rocm.tar.gz':
    '5e29a0cfaf2e63c3b259a04cd99ffff076abddef69a6546aa1ae7f5d51916e71',
  'gezel-native-0.1.66-linux-x64-vulkan.tar.gz':
    'f8267569eeb8c04c862ed95a8ffc62fe3666d2d5650e45bc1ab9751ba63ac91c',
  'gezel-native-0.1.66-linux-x64.tar.gz':
    '893eac088a1340d2fc3b3daef0992d130835d14fd6a7454de93e5a776ced1e5d',
  'gezel-native-0.1.66-win32-arm64-cpu.zip':
    'bb711df2e4fc07c9f06b6f53463c73c9c9e7b4ddf5f0d8ec7898403a1923b984',
  'gezel-native-0.1.66-win32-arm64-cuda.zip':
    '22cdf7adf5c1791fb45150a4ac92293d7bf817a370569832fc2bc9c53406aa75',
  'gezel-native-0.1.66-win32-arm64.zip':
    '8ed53766d73704955991e1d7024f55781b407161ad095c798fb3d6eeb7673b81',
  'gezel-native-0.1.66-win32-x64-cpu.zip':
    'ad27538b9292e5e410bc06e1efdae13c012ef55e39512e11c90e971d925b5b98',
  'gezel-native-0.1.66-win32-x64-cuda.zip':
    'd9caa0f73e30a91441ca26a7727064ca869b0c568cb5a8b569861bd9d0dbf842',
  'gezel-native-0.1.66-win32-x64-rocm.zip':
    '841526d36ca8a4744ba6533c780bc23a1558ccffd17d280b26509ed33f63339f',
  'gezel-native-0.1.66-win32-x64-vulkan.zip':
    '7e1f2c731e63bb78ac780014b0d84284bbf31080365e48918ef5963ed30ab4ae',
  'gezel-native-0.1.66-win32-x64.zip':
    '0436074d86736a695cd2c561d935ec4eea5387d3a6509e740b1f5cb53283aa03',
});

/** Download size in bytes of every engine archive published by native-v0.1.66. */
export const NATIVE_ENGINE_ARCHIVE_BYTES: Readonly<Record<string, number>> = Object.freeze({
  'gezel-native-0.1.66-darwin-arm64-metal.tar.gz': 8411647,
  'gezel-native-0.1.66-darwin-arm64.tar.gz': 36265686,
  'gezel-native-0.1.66-linux-arm64-cpu.tar.gz': 10387189,
  'gezel-native-0.1.66-linux-arm64-cuda.tar.gz': 631087385,
  'gezel-native-0.1.66-linux-arm64.tar.gz': 34941742,
  'gezel-native-0.1.66-linux-x64-cpu.tar.gz': 14754419,
  'gezel-native-0.1.66-linux-x64-cuda.tar.gz': 1065005046,
  'gezel-native-0.1.66-linux-x64-rocm.tar.gz': 339836305,
  'gezel-native-0.1.66-linux-x64-vulkan.tar.gz': 27594209,
  'gezel-native-0.1.66-linux-x64.tar.gz': 49518814,
  'gezel-native-0.1.66-win32-arm64-cpu.zip': 6965095,
  'gezel-native-0.1.66-win32-arm64-cuda.zip': 255027591,
  'gezel-native-0.1.66-win32-arm64.zip': 34310670,
  'gezel-native-0.1.66-win32-x64-cpu.zip': 10114496,
  'gezel-native-0.1.66-win32-x64-cuda.zip': 809713604,
  'gezel-native-0.1.66-win32-x64-rocm.zip': 267360861,
  'gezel-native-0.1.66-win32-x64-vulkan.zip': 22591807,
  'gezel-native-0.1.66-win32-x64.zip': 45396280,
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
