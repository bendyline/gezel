# Catalog content

How Gilde content reaches Gezel, and what breaks when schemas and content move apart.

## The three-repo catalog architecture

Catalog **content** is not in this repo. It lives across three repos:

- **gezel** (this repo) — the app plus the catalog *loader*
  (`packages/catalog`: `CatalogService`, sources, npm-toolset install
  pipeline) and schema-aware compilers that genuinely depend on unpublished
  core APIs. It contains no chat-model authoring recipes or generator.
- **[`bendyline/gilde`](https://github.com/bendyline/gilde)** — the
  content: `data/` (chat/image/video models, toolsets, connector types,
  project types, gezel role templates, craftbooks + `test.json` eval
  sidecars, and the bot-managed `data/community/` MCP-registry tier), plus
  every chat-model recipe under `authoring/chat-models/` and its local
  generator. Model introductions require no Gezel source change.
  Repo root **is** the npm package root of `@bendyline/gilde`, so the
  published package and the checkout are interchangeable to the loader,
  with one difference in form: the published tarball carries the community
  tier as a single `data/community/content.pack` (written by gilde's
  `prepack`, removed by `postpack`), which `BundledSource` reads in place,
  because its ~45k loose files were nearly half of an npm install. Gilde owns the
  canonical `tools/build-index.mjs` plus dependency-light PR validation
  (ajv against `schemas/*.schema.json`, which are **generated from
  core's Zod schemas** — see Gotchas). `build-index` writes two indexes
  per kind directory: `raw-index.json`, the item files verbatim (identity,
  every version's stamp, the newest payload), which this build lists from
  and resolves with its own code; and the legacy `index.json`, a resolved
  manifest re-derived through gilde's schema copy and a port of gezel's
  merge, kept only for older builds live-updating on the current minor
  line — drop it at the next minor bump. It takes open-source PRs.
- **[`bendyline/gilde-pipeline`](https://github.com/bendyline/gilde-pipeline)**
  — verifies gilde, publishes `@bendyline/gilde` to npm (patch version
  injected at publish; the committed gilde version is the minor line),
  and deploys the gezelgilde.com Pages site plus the versioned
  `catalog/v1/latest.json` update manifest (the contract the stubbed
  `RemoteSource` will eventually poll).

Gezel consumes the content as an **exact-pinned registry dependency** of
`packages/service`, with the same pin in `packages/catalog` development
dependencies. The published catalog loader declares Gilde as an optional peer:
standalone users of its default source install `@bendyline/gilde` explicitly.
Inference supplies a model-only snapshot generated from the same content via
`dataDir`, so it needs neither the full Gilde payload nor a second loader.
Default content is resolved at runtime through `gildeDataDir()` in
[packages/catalog/src/gilde-data.ts](../../packages/catalog/src/gilde-data.ts),
except in the service, which owns the pin: it resolves Gilde from its own
folder (`bundledGildeDataDir()` in
[gilde-updates/bundled-gilde.ts](../../packages/service/src/gilde-updates/bundled-gilde.ts))
and passes that to every catalog it builds. The catalog's own lookup fails
when it is installed globally beside the service, because Gilde is only its
optional peer.
`GEZEL_GILDE_DATA_DIR` overrides resolution for tests/evals/operators;
authoring scripts locate the sibling checkout via `GILDE_DIR` (default
`../gilde`).

The content-change dance: edit or generate in the sibling `../gilde`
checkout (run `pnpm link:gilde` so the daemon/tests/evals see it) → run
Gilde's `npm run fix && npm run check` → gilde PR → CI
validates → merge → the pipeline publishes → bump the service runtime and catalog development pins in
`packages/service/package.json` and `packages/catalog/package.json` (every `@bendyline/*` package is exempt from
the seven-day release-age hold in `pnpm-workspace.yaml`, so a fresh gilde needs
no exclusion entry) → `pnpm unlink:gilde`. Content regressions
gate in gezel CI against the *pinned* version via the catalog package's
data-contract tests.

**If your content edit uses a value newly added to a core Zod schema**
(a fresh `style.family`, behavior id, tool-grammar format, engine enum,
etc.), run `pnpm gilde:export-schemas` so gilde's validation accepts it,
and rebuild the service: a daemon built before the value drops it (see
below). With stale schemas, `build-index` also **silently drops the item
from the legacy `index.json`** (`--verbose` → `skip … invalid-identity`);
only builds that predate `raw-index.json` read that file.

**Gezel and gilde are not in schema lockstep.** Every catalog read — identity,
version manifest, `craftbook.json`, and each index entry — goes
through core's own schemas via `parseTolerant`
([schemas/tolerant-parse.ts](../../packages/core/src/schemas/tolerant-parse.ts)):
a value this build does not understand (an unknown gate check kind, enum
value, or key in a strict object) is dropped and logged once as
`ignored what this build does not understand`, instead of failing the
whole item. Required values are never dropped; an item that is
structurally incompatible still fails. So content may run ahead of the app,
and the app ahead of gilde's schema snapshot, in either direction. When a
new field is load-bearing (ignoring it would make the item *wrong*, not just
less capable), the content sets `minGezelVersion` and older builds skip that
version. Authoring paths (`craftbook_write`, gilde validation, the exporter)
stay strict.

**Live gilde updates (opt-in, default off).** Between app releases, the
daemon can pick up newer gilde content on its own:
[GildeUpdateManager](../../packages/service/src/gilde-updates/manager.ts) checks
registry.npmjs.org roughly daily for newer `@bendyline/gilde` **patch
releases on the bundled pin's minor line**, verifies the tarball against
the registry's `dist.integrity`, stages it under `~/.gezel/gilde/`, and
activates it only after an empirical no-regression gate
(`validateGildeContentUpgrade` in
[packages/catalog/src/live/](../../packages/catalog/src/live/)): every item
resolvable from the current content must still resolve from the candidate.
Activation is restart-free — the manager owns the effective content root,
`CatalogService` reads it through a provider closure
(`BundledSourceOptions.dataDir` accepts a function), and catalog reads are
lazy, so the flip is visible on the next read; live chat sessions re-resolve
tuning via the `catalogContentSnapshot` drift check in `ensureState`.
Controlled from Settings → About → Catalog content
(`config.gildeUpdates.enabled`, additionally gated by the security policy's
`allowAppNetwork`); surfaced at `/api/gilde-updates`. `GEZEL_GILDE_DATA_DIR`
keeps absolute priority — with it set the manager reports `overridden` and
never fetches, so dev/`link:gilde`/evals are unaffected. Line bumps (new
minor) deliberately ride app releases, and the identity pick-lists in
`mergeIdentityAndVersion` (source.ts) still drop manifest *fields* this
build doesn't know. Newer schema surface inside an existing item no longer
blocks activation: the tolerant read drops what this build cannot use, so
the item still resolves and the no-regression gate passes.

## Rules from past failures

- **Gilde content is external** ([`bendyline/gilde`](https://github.com/bendyline/gilde)) — same shape as squisq: sibling checkout at `../gilde` and `pnpm link:gilde` / `pnpm unlink:gilde`. CI and release workflows run `pnpm check:local-links` before dependency installation so a committed `link:` override fails with a clear message. That guard only *enforces* when `CI` is set (or `GEZEL_ENFORCE_LOCAL_LINKS=1`) — a local `pnpm validate` / `pnpm all` just warns, so the full gate stays runnable while linked, and hard-fails only when a link points at a checkout that is not on disk. Content correctness gates run in gezel CI against the *pinned* `@bendyline/gilde` version (the catalog package's data-contract tests), so a bad content release fails here at bump time, before it ships.
- **`@bendyline/gilde` must keep `./package.json` exported.** The catalog loader locates the content root via `createRequire(...).resolve('@bendyline/gilde/package.json')` ([gilde-data.ts](../../packages/catalog/src/gilde-data.ts)). If a gilde release ships an `exports` map without that subpath, resolution throws and the service boots with an **empty catalog** — no error, just no models/templates/craftbooks. Guarded by `packages/catalog/src/gilde-data.test.ts` (mirror of the mcp `./dist/server.js` gotcha).
- **`gilde/schemas/*.schema.json` are generated from core's Zod schemas.** Regenerate with `pnpm gilde:export-schemas` whenever `packages/core/src/schemas/*` changes, and PR the result to gilde. Drift never fails gezel CI: [gilde-schema-freshness.test.ts](../../packages/catalog/src/gilde-schema-freshness.test.ts) reports it on stderr and in the GitHub job summary, because the runtime reads content tolerantly (see "not in schema lockstep" above) and a stale snapshot only limits what gilde content can *use*. Gilde CI validation is deliberately *looser* than the runtime (Zod refinements don't survive `z.toJSONSchema`); gezel's `.parse()` of the pinned content stays authoritative. The exporter throws on unrepresentable constructs (e.g. `z.transform`) rather than silently weakening gilde CI. **Forgetting to regenerate is quiet, not silent data loss:** gilde's validation flags content that uses the new value, and the legacy `index.json` (read only by builds that predate `raw-index.json`) drops the item (`build-index --verbose` → `skip … invalid-identity`). Current builds list from `raw-index.json`, which carries the files verbatim, so nothing reaches the daemon through gilde's schema copy.
