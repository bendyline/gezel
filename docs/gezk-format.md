# The `.gezk` format in gezel

For the reader-facing technical overview, see [How knowledge works in Gezel](handboek/technical/how-knowledge-works.md). [Working with knowledge catalogs](handboek/technical/knowledge-command-line.md) covers the CLI authoring and management commands.

The `.gezk` knowledge-catalog format is an **open format** specified outside
this repository: [bendyline/gezk](https://github.com/bendyline/gezk) holds
the draft specification (`spec/gezk-0.9.md`, CC BY 4.0; each earlier version
keeps its own), the JSON Schemas per version, the conformance kit and a
Python reference reader. Gezel is its reference
TypeScript implementation and the decision that opened it is
[ADR 0012](decisions/0012-gezk-open-format.md).

Current implementation: **0.9** (index schema 6), retaining reads of 0.5
(schema 2), 0.6 (schema 3), 0.7 (schema 4) and 0.8 (schema 5). The writer emits
the **oldest** generation that can express a catalog — 0.7, unless the catalog
uses 0.8 vocabulary or declares fields — so catalog updates keep reaching readers
that predate 0.8.

0.9 adds **typed fields** over 0.8
([decision 0053](decisions/0053-catalogs-declare-typed-fields.md), and
[how to use them](knowledge-fields.md)):

- **The manifest's `fields`** is required and lists what the catalog declares: an
  id, a type (`keyword`, `date`, `number`, `boolean`), a name for people, `many`,
  and names for keyword values. The router repeats the list as `fields_json` in
  its `meta`.
- **Documents are numbered.** In the router, `documents.n` runs densely from 1
  and is the rowid of `fts_documents`. `chunk_first` and `chunk_count` say which
  rows of the shard's `chunks` are the document's. `id` stays unique.
- **`field_values(field, value, n)`** has one row for each value, where `field`
  is the position in the list. A date is stored as it was written, a boolean as 0
  or 1. **`field_empty(field, n)`** has a row where a document says "none".
- **Shards do not change**, apart from the schema version they state.
- **`gezk.kind`, `gezk.prominence` and `gezk.advisories`** have a meaning of their
  own (`GEZK_FIELDS`). Other ids under `gezk.` are reserved: the compiler refuses
  them, and a reader accepts them.

0.8 adds, over 0.7:

- **Profile fields.** `model.files` pins every further file the runtime
  loads (external-data weight sidecars such as `onnx/model.onnx_data`, and
  configs), so a digest covers the weights and not just a graph header.
  `truncation: { method: 'prefix', sourceDimensions }` is Matryoshka
  truncation: keep the first `dimensions` values of the model output and
  L2-normalize again, for passages and queries alike (`profileUnitVector`).
  `media` records how image, video and audio rows were embedded. Any of
  these forces 0.8, because an older reader's strip-mode schema would drop
  them silently and then embed queries the wrong way.
- **Media rows** (index schema 5). The shard `chunks` table gains `modality`
  (`text|image|video|audio`), `asset_path`, `mime_type`, `width`/`height`,
  `start_ms`/`end_ms`, `thumbnail_path` and `attribution_json`. A media row
  keeps every chunk invariant (dense ids, both vector tables, FTS over its
  caption or transcript) and follows its document's text chunks, so text
  chunk ids never change. `counts.media` is required in 0.8.
- **Audio and video assets** (`mp4`, `webm`, `mp3`, `m4a`, `ogg`, `opus`,
  `wav`, `flac`) with their own limits: 512 MiB per file and 8 GiB in total,
  beside the image limits of 8 MiB and 256 MiB.
- **Query width is checked.** A query whose length differs from the
  catalog's `dimensions` is refused with a typed `CatalogQueryError`
  before any scan; the daemon falls back to keyword search for that group.

Both versions have a draft specification in bendyline/gezk (`spec/gezk-0.8.md`
and `spec/gezk-0.9.md`), and the Python reference reader there reads them. The
local JSON Schemas (`packages/gezk/schemas/`) and conformance kit are the same
as the ones there. Until a release of Gezel that reads 0.9 is out, publish no
catalog with fields.

The shared TOC reference contract (0.7) is documented in
[gezk-shared-toc.md](gezk-shared-toc.md) and the 0.7 draft in bendyline/gezk,
whose Python reference reader exercises the same conformance kit. Publishing
the draft specification, schema URLs, and npm reader releases remains a
coordinated release step. Readers
support exactly the versions they name, so older readers reject 0.7 instead of
losing its shared references. Each document still has one body and search index.
0.6 is additive over 0.5: documents are filed at the leaf of their topic
path and readers roll descendants up at read time (0.5 filed everything at
a root, which left nested topics empty), `documents.ordinal` orders a
topic's documents, `documents.meta_json` carries opaque producer metadata,
manifest topics may carry `parentId`/`sortKey`/`description`, and images
ship under `assets/`. `GEZK_FORMAT_GENERATIONS` in `packages/gezk` is the
version set every gate reads.

## Where things live here

| Concern | Package / file |
| --- | --- |
| Format definitions: manifest, registry, document and profile schemas, id grammars, `knowledge://` references, quantization, DDL, canonical JSON, signing | [`packages/gezk`](../packages/gezk) (`@bendyline/gezk`; `./node` adds the crypto/fs pieces). No gezel dependency. |
| Compiler, deterministic archive writer, verified archive reader, catalog handle (browse, FTS, two-stage semantic search), validator, profile registry, Markdown adapter | [`packages/knowledge`](../packages/knowledge) (`@bendyline/gezel-knowledge`) |
| Product plumbing: user registry, machine inventory, install/update requests, history kinds | [`packages/core/src/schemas/knowledge.ts`](../packages/core/src/schemas/knowledge.ts), which re-exports the format names **explicitly** — an `export *` from an external package is lowered by esbuild to a runtime namespace copy that never reaches the bundle's own exports (`knowledge-reexports.test.ts` guards the list) |
| The daemon's knowledge worker, install pipeline, broker, search arm | [`packages/service/src/knowledge/`](../packages/service/src/knowledge/), [`machine-engine/knowledge-assets.ts`](../packages/inference/src/machine-engine/knowledge-assets.ts) |
| Product architecture (trust tiers, placement, UX, retrieval budgets) | [knowledge-catalogs.md](knowledge-catalogs.md) |

## Keeping the public artifacts in step

Both are generated, never hand-edited, and written into the sibling
`../gezk` checkout (`GEZK_DIR` overrides):

```bash
pnpm --filter @bendyline/gezk export-schemas              # schemas/<version>/*.schema.json from the Zod definitions
pnpm --filter @bendyline/gezel-knowledge build-conformance # conformance/ (fixture + vectors), also vendored into packages/knowledge/conformance/
```

`packages/knowledge/src/conformance.test.ts` holds this implementation to
the vendored kit; the gezk repository's CI holds the Python reader to the
same files. Regenerate both whenever the format changes, and bump the spec.
When the public checkout is unavailable, append `--local` to either generator
to update the Gezel-local artifacts only: `packages/gezk/schemas/` and
`packages/knowledge/conformance/`. This does not update the public repository
or the website.

The conformance generator never wipes the kit: the previous generation's
fixture stays under `fixtures/` and its facts move to `vectors.legacy[]`,
so both readers keep proving they open it. The schemas of an earlier line
are frozen in their own directory; only the current version's is rewritten.

## Gezel-specific runtime notes (not part of the format)

- **One knowledge worker thread** owns every catalog SQLite connection
  (`node:sqlite` is synchronous); shard scans run sequentially inside it,
  32 open shard connections are kept in an LRU, and each mounted shard's
  sign-bit rows stay resident up to a 256 MB budget across catalogs.
- **Routing knobs**: `S = 3` shards for proactive retrieval, `S = 6` for
  explicit search, shared globally across active catalogs; stage-1 keeps
  `K = min(4096, max(1024, 32·finalK))` candidates with `finalK = 24`. These
  are runtime constants (`packages/knowledge/src/format/constants.ts`), not
  format constants. K used to be `min(512, max(128, 8·finalK))` = 192; on a
  43,859-chunk multilingual-e5-small catalog that pool held only 22% of the
  exact top-24 for natural-language questions (raw sign bits), which is how
  "Who painted the Mona Lisa?" returned three other Mona Lisa copies and not
  the article. With the `centered-sign` profile revision and the asymmetric
  scan, 1,024 candidates hold 99%.
- **Stage-1 scan**: the reader scores the float query against each row's
  bits (`asymmetricTopK`, Σ q·±1 via a per-byte lookup table, ~8 ms per
  200k-row shard) rather than binarizing the query for a popcount; for a
  `centered-sign` profile the query is centered first with the center from
  the catalog's own profile echo. The hamming scan stays as the format's
  baseline and the self-KNN smoke.
- **Latency gates** (warm, from the knowledge-bench eval): ≤ 250 ms p95
  proactive retrieval, ≤ 750 ms p95 explicit search.
- **Query embedding is verified, not assumed.** A catalog's query vector
  comes from the daemon's own pipeline (`shared`) only when the daemon's
  model is a registered profile *and* its cached `onnx/model.onnx`,
  `tokenizer.json` and any `model.files` hash to the digests that profile pins
  (`daemonEmbedderVerified` in `memory/embed-core.ts`, checked once per
  process). Otherwise a profile embedder loads exactly the pinned graph —
  precision read off `model.onnxFile`, never a transformers.js default —
  and refuses to serve if the fetched files differ from the pins
  (`artifact-verify.ts`); the catalog then searches by keyword only. The
  daemon's memory pipeline itself stays on the repo's `main` cache key so
  existing installs do not re-download; the digest check is what makes
  sharing it safe.
- **Merge weight** `MERGE_WEIGHTS.knowledge = 370`. Explicit search fuses
  the vector arm, the doc-title FTS arm and the chunk-body FTS arm per
  document by reciprocal rank (k = 60; weights 1 / 1 / 0.5) and maps the
  fused rank to relevance as `11 / (11 + rank)` — rank 0 is a strong 1.0.
  The former `clamp01((cosine − 0.30) / 0.50)` mapping saturated: e5-small
  cosines sit in a 0.7–0.9 band for everything, so every vector hit scored
  ≈ 0.9–1.0 and outranked an exact title match capped at 0.6.
- **Installed layout**: `~/.gezel/knowledge/catalogs/<publisher>/<catalog>/<version>/<digest16>/`
  (private tier) or the machine asset store (shared tier); the user registry
  keeps one catalog id per install, so product routes address catalogs by
  id while citations carry the publisher.
