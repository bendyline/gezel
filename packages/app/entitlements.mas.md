# Mac App Store entitlements (`entitlements.mas.plist`, `entitlements.mas.inherit.plist`)

The Mac App Store build signs Gezel.app with `entitlements.mas.plist` and every
other Mach-O in the payload (the Electron helpers, the bundled node and DuckDB
binaries, and the native engines) with `entitlements.mas.inherit.plist`. This
file holds the reasons. Neither plist carries comments: codesign embeds each one
verbatim, so anything written there ships inside every signed Mach-O, where
anyone can read it with `codesign -d --entitlements :- Gezel.app`.
`scripts/store-packaging-contract.test.mjs` keeps both plists comment-free and
checks that every key they grant is explained here, and
`scripts/verify-mas-entitlements.mjs` rejects a signed app whose embedded
entitlements carry a comment.

This is a separate set from `entitlements.mac.plist` (see
[entitlements.mac.md](entitlements.mac.md)), not an extension of it, and the two
are deliberately not shared. The Developer ID build runs under hardened runtime
with no sandbox, where each entitlement gives back a protection the runtime
otherwise grants for free. Here the sandbox denies everything by default and
each entitlement grants a capability back. They work in opposite directions, so
a key can be load-bearing in one file and meaningless, or actively wrong, in the
other.

`scripts/verify-mas-entitlements.mjs` pins both lists against the signed app.
Adding a key is a deliberate, reviewed act, and its reason belongs here in
writing. App Review reads the entitlements too.

## App entitlements (`entitlements.mas.plist`)

### `com.apple.security.app-sandbox`

The sandbox itself. Every other key is a hole deliberately opened back through
it. The Mac App Store requires this key, and it is what makes the rest
meaningful.

### `com.apple.security.network.client`

Outbound connections: the cloud providers the user configures, model and
knowledge-catalog downloads (data, which the store rules permit), and the
daemon's own loopback client calls.

### `com.apple.security.network.server`

Gezel's architecture is a local HTTP daemon that the UI talks to over loopback.
Without this key the service cannot bind a listener and the app has nothing to
connect to.

The hardened-runtime set removed `network.client` and `network.server`, and both
decisions are correct: without `com.apple.security.app-sandbox` the keys gate
nothing. Under the sandbox they are what lets the loopback daemon bind and the
app reach a provider at all, so leaving them out here would ship an app that
does not start.

### `com.apple.security.cs.allow-jit`

V8 and the Chromium renderers JIT-compile. Electron 12+ uses the narrower
MAP_JIT path this key authorizes; Electron cannot start without it.

### `com.apple.security.files.user-selected.read-write`

Projects point at folders the user chooses. Under the sandbox that access
arrives through an open panel and persists as a security-scoped bookmark; this
key is what makes the grant possible at all. It grants nothing on its own: no
folder is reachable until the user picks it.

### `com.apple.security.device.audio-input`

The chat composer's explicit Narrate action records microphone-only audio for
the configured speech-to-text engine. macOS requires the
`NSMicrophoneUsageDescription` string in `electron-builder.yml`'s `extendInfo`
alongside this key.

### `com.apple.security.device.camera`

The chat composer's Take photo key captures a single still through an in-app
viewfinder. Paired with `NSCameraUsageDescription` in `electron-builder.yml`'s
`extendInfo`.

### `com.apple.security.application-groups`

The rendezvous container, `JXA5M4VK3V.com.bendyline.gezel`. A Gezel installed
from the Developer ID package mirrors its runtime discovery metadata (port,
scoped client token, certificate fingerprint; never the daemon root credential,
never the pid) into this shared group, so the store build can adopt the daemon
the user already runs instead of starting a second one beside it. Both builds
must declare the same group for the handoff to work; see
`GEZEL_RUNTIME_MIRROR_DIR` in `packages/service/src/runtime-discovery.ts`.

## Not granted

### `com.apple.security.cs.disable-library-validation`

Left out on purpose. The Developer ID build needs it for two things a store
build does not have: vendor-signed Mach-Os kept byte-identical (node, DuckDB,
the native engines), and native addons fetched at runtime by pnpm and uv. The
MAS lane re-signs every Mach-O in the payload with Bendyline's own Apple
Distribution identity, and the store distribution profile forbids runtime code
downloads outright, so nothing without our team ID is ever loaded. Library
validation can therefore stay on, which is a strictly stronger posture than the
Developer ID build has. It must not be turned off without a concrete binary
that needs it.

## Child entitlements (`entitlements.mas.inherit.plist`)

Under the sandbox a child process does not get its own capability set. It
inherits the parent's, whole, and may not widen it. The store build's security
story rests on that inheritance: a Gezel script running under the bundled node
cannot reach a file the app itself was not granted, and the kernel enforces it
rather than our own path checks.

The file holds three keys. The parent's grants (network, microphone, camera,
user-selected files, the app group) arrive through `com.apple.security.inherit`
and must not be restated: codesign rejects a child that names capabilities
alongside inheritance, and restating them would misrepresent the child as
holding them in its own right.

### `com.apple.security.app-sandbox` (child)

Every sandboxed child must declare the sandbox itself before it can inherit.

### `com.apple.security.inherit`

Take the parent's capability set entire. This is the whole contract: no more
than the app has, and nothing separately negotiable.

### `com.apple.security.cs.allow-jit` (child)

The Electron helper processes are where V8 actually runs, so the JIT exception
has to reach them too. It is harmless on the non-Electron children: node uses
it, and the engines do not.
