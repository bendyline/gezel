# Hardened-runtime entitlements (`entitlements.mac.plist`)

`entitlements.mac.plist` is the entitlement set for Gezel.app and, through
`entitlementsInherit`, every Electron helper inside it. This file holds the
reasons. The plist itself carries no comments: codesign embeds it verbatim, so
anything written there ships inside every signed Mach-O, where anyone can read
it with `codesign -d --entitlements :- Gezel.app`.
`scripts/macos-entitlements.test.mjs` keeps the plist comment-free and checks
that every key it grants is explained here, and
`scripts/verify-macos-entitlements.mjs` rejects a signed app whose embedded
entitlements carry a comment.

Each entry gives back a protection hardened runtime otherwise grants for free,
so the set is deliberately minimal: an entitlement stays only while a concrete
thing in the payload needs it. `scripts/macos-entitlements.test.mjs` pins the
list; adding one is a deliberate, reviewed act, and its reason belongs here in
writing. `scripts/verify-macos-entitlements.mjs` must keep confirming the
effective signed payload, not just the source file.

## Granted

### `com.apple.security.cs.allow-jit`

V8 and the Chromium renderers JIT-compile. Supported Electron 12+ releases use
the narrower MAP_JIT path this entitlement authorizes; Electron cannot start
without it.

### `com.apple.security.cs.disable-library-validation`

Library validation would require every Mach-O loaded into the process to carry
Bendyline's team ID. Two things in the payload legitimately do not:

1. `scripts/sign-macho-tree.mjs` preserves a third-party binary that already
   ships a valid distribution Developer ID signature byte-for-byte, rather than
   re-signing vendor code as ours. Those carry their vendor's team ID by design.
2. Toolsets and Python packages installed at runtime (pnpm into
   `~/.gezel/system-toolsets`, uv into `~/.gezel/python`) bring prebuilt native
   addons that no one signed for us and that cannot be signed at build time,
   because they are fetched after the build.

This is the one entitlement here that genuinely widens what may enter the
process, and it is load-bearing: without it those loads fail at dlopen.
Narrowing it means changing what gets loaded, not the plist.

### `com.apple.security.device.audio-input`

Narrate (the chat composer's explicit voice action) records microphone-only
audio. Under hardened runtime macOS denies the microphone outright without this
key: no consent prompt, no entry under Privacy & Security, however
`NSMicrophoneUsageDescription` reads. Narrate was broken this way from 15889b3b
until the v1.26270.76 audit.

It also reaches the helpers because the plist is `entitlementsInherit` too.
That is deliberate: Chromium captures audio in its audio-service utility process
(the plain helper), and Chromium's own `app-entitlements.plist` grants the key
to that helper as well. TCC still attributes the request to Gezel.app and the
user still decides; sandboxed renderers cannot open a device either way.

### `com.apple.security.device.camera`

The chat composer's Take photo key opens an in-app viewfinder that captures one
still from the camera. Hardened runtime refuses the camera without this key the
same way it refused the microphone: no prompt, no Privacy & Security entry, just
a NotAllowed error. Inherited by the helpers for the same reason as
audio-input: Chromium opens capture devices in its utility process, while TCC
still attributes the request to Gezel.app and the user decides. The renderer
policy (`src/electron-boundaries.ts`) only admits a video-only request from the
trusted main frame.

### `com.apple.security.automation.apple-events`

The ambient wallpaper (`src/ambient-display/darwin.ts`) runs `/usr/bin/osascript`
so System Events can read and set the desktop picture. TCC attributes that Apple
Event to Gezel as the responsible process, and a hardened-runtime app without
this key is refused with -1743 before the user is ever asked. Paired with
`NSAppleEventsUsageDescription` in `electron-builder.yml`'s `extendInfo`, which
is the text of that consent prompt.

## Removed

The v1.26211.26 release audit removed four unnecessary entitlements. If a
future change needs one back, write the reason here first.

### `com.apple.security.cs.allow-unsigned-executable-memory`

An Electron 11-and-older compatibility exception. Electron 12+ uses the narrower
MAP_JIT path authorized by allow-jit on supported Darwin architectures;
@electron/notarize explicitly says not to grant unsigned executable memory on
newer releases because it increases attack surface.
`scripts/macos-entitlements.test.mjs` pins that Electron-version floor.

### `com.apple.security.cs.allow-dyld-environment-variables`

Once justified as needed to spawn gezeld from the extracted service bundle, but
this entitlement controls whether *this* process honours `DYLD_*` variables
handed to it, and has no bearing on execing a child. Nothing in the tree sets a
`DYLD_` variable, and native engines locate their sibling dylibs through
`@loader_path` / `@rpath` load commands rather than the environment. All it
bought was a `DYLD_INSERT_LIBRARIES` injection path into a signed process.

### `com.apple.security.network.client` and `com.apple.security.network.server`

App Sandbox capability keys. Gezel's Developer ID build is deliberately not App
Sandbox-enabled: its local-first model requires user-selected workspaces, local
tools and child processes. Without `com.apple.security.app-sandbox` these keys
do not gate ordinary loopback or outbound sockets, so they granted nothing and
made the hardened-runtime set look larger. (The Mac App Store build is
sandboxed and does need them; see [entitlements.mas.md](entitlements.mas.md).)
