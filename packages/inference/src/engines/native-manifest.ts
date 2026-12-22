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
export const NATIVE_ENGINE_RELEASE = '0.1.69';

/** sha256 of the pinned release's `SHA256SUMS` asset. All-zeros = unpinned. */
export const SHA256SUMS_DIGEST = '5c09077a8cddf55d2837256f6e36d860e80b16586595fc6e733b40c9b944f5aa';

// BEGIN PINNED NATIVE ARCHIVE HASHES
/** Exact SHA256 values for every engine archive published by native-v0.1.69. */
export const NATIVE_ENGINE_ARCHIVE_SHA256: Readonly<Record<string, string>> = Object.freeze({
  'gezel-native-0.1.69-darwin-arm64-metal.tar.gz':
    '734feca17354bc2df8fb858c96961e11ff16ca99dffacf58e267dd69979730e7',
  'gezel-native-0.1.69-darwin-arm64.tar.gz':
    '46a6c1fe976761cc5a2341923646d3df350e48c45fc20d67408df9e890eb2b8b',
  'gezel-native-0.1.69-linux-arm64-cpu.tar.gz':
    'a30ad4c9b8c69abfef1a9489e65c9f1f2b6e03ff28ece5a745723e6359c7bdb2',
  'gezel-native-0.1.69-linux-arm64-cuda.tar.gz':
    '3a1d2ff2183ccf4bbf85af0b52aa0b0a9291af9496b5da39c613cae6a994b73e',
  'gezel-native-0.1.69-linux-arm64.tar.gz':
    'cb2fca8d945bb52bcf17bb2b7cad058822d1b5eb463ba2fe3cf0c3d0ef8dbd64',
  'gezel-native-0.1.69-linux-x64-cpu.tar.gz':
    '57d09bcc12caf254458461a393ad1fedd4056d63f9b715997bd09e4aff365834',
  'gezel-native-0.1.69-linux-x64-cuda.tar.gz':
    'e48222dbf5e647bf18bcfd0861d674df0345e58525787d64b7046ddabc23aef9',
  'gezel-native-0.1.69-linux-x64-rocm.tar.gz':
    '66282b6fc55a8f7d929f6ddd8871bd88f8a9ed302d3f29da69dd0f2c0448e0af',
  'gezel-native-0.1.69-linux-x64-vulkan.tar.gz':
    '54bb6edc460c9a46b02ee4fd8426e47bed34c28d18f969864ee9901a6a4d1bae',
  'gezel-native-0.1.69-linux-x64.tar.gz':
    'ac2d5707f53e3978fd08ea43ed3cf2c4ca55fa60c37c765e1a6edabbdd955aba',
  'gezel-native-0.1.69-win32-arm64-cpu.zip':
    '7a34d5a728c586ace7bf1dfd561795388b3069c1d211cff984c74d6e86a6b623',
  'gezel-native-0.1.69-win32-arm64-cuda.zip':
    '6c124d29173fb87e0dbd11a63dc281702b6fc0f0d410726ea50dadd3bc3102e2',
  'gezel-native-0.1.69-win32-arm64.zip':
    'a29e5a39e68fa6901b99cf78582b73d0627ae95d33c8ebacccde576c962a2f6a',
  'gezel-native-0.1.69-win32-x64-cpu.zip':
    '55abe8ecb88e3b09831d61487182be542418e9affdd3418a9d22a8320533aeae',
  'gezel-native-0.1.69-win32-x64-cuda.zip':
    '7ef04e047f76b7208de4712f3aa6fb00d17fa131c3ab36aea9af9b9fb1d5f0a2',
  'gezel-native-0.1.69-win32-x64-rocm.zip':
    '1965935dfd3b3b71ebf9a61d3b1b5a024dbbddf4718749e7d67bc39154181ac7',
  'gezel-native-0.1.69-win32-x64-vulkan.zip':
    '315ac6dd77f5222aa6974e39af4e7a2cedce4b9a433816c46ab5c2d01c917c1b',
  'gezel-native-0.1.69-win32-x64.zip':
    '375321fe5b5aa04a855c41103e8fd72bd26140b51b71047177db0d76a35736cf',
});

/** Download size in bytes of every engine archive published by native-v0.1.69. */
export const NATIVE_ENGINE_ARCHIVE_BYTES: Readonly<Record<string, number>> = Object.freeze({
  'gezel-native-0.1.69-darwin-arm64-metal.tar.gz': 8962698,
  'gezel-native-0.1.69-darwin-arm64.tar.gz': 39348832,
  'gezel-native-0.1.69-linux-arm64-cpu.tar.gz': 10952916,
  'gezel-native-0.1.69-linux-arm64-cuda.tar.gz': 637124218,
  'gezel-native-0.1.69-linux-arm64.tar.gz': 37145378,
  'gezel-native-0.1.69-linux-x64-cpu.tar.gz': 15482761,
  'gezel-native-0.1.69-linux-x64-cuda.tar.gz': 1111383111,
  'gezel-native-0.1.69-linux-x64-rocm.tar.gz': 396290840,
  'gezel-native-0.1.69-linux-x64-vulkan.tar.gz': 19881427,
  'gezel-native-0.1.69-linux-x64.tar.gz': 53132141,
  'gezel-native-0.1.69-win32-arm64-cpu.zip': 7536684,
  'gezel-native-0.1.69-win32-arm64-cuda.zip': 262824962,
  'gezel-native-0.1.69-win32-arm64.zip': 38350220,
  'gezel-native-0.1.69-win32-x64-cpu.zip': 10725699,
  'gezel-native-0.1.69-win32-x64-cuda.zip': 811047945,
  'gezel-native-0.1.69-win32-x64-rocm.zip': 323579461,
  'gezel-native-0.1.69-win32-x64-vulkan.zip': 13207636,
  'gezel-native-0.1.69-win32-x64.zip': 47002126,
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
