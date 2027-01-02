# @bendyline/gezel-knowledge

The `.gezk` knowledge-catalog toolchain for
[gezel](https://github.com/bendyline/gezel): a deterministic compiler, a
verified archive reader, and a read-only catalog handle with two-stage
`bit+int8` retrieval. One format and one runtime serve a 200-document
personal reference and a 2,000,000-document Wikipedia-class corpus.

```bash
npm install @bendyline/gezel-knowledge
# Building a catalog and semantic search also need the embedding runtime:
npm install @huggingface/transformers@^4.3.1
```

Reading a catalog and full-text search work without `@huggingface/transformers`.

## What a `.gezk` is

An open format (format version 0.9, preliminary until format 1.0; 0.5–0.8
archives still open, and the writer emits the oldest generation that can
express a catalog): a ZIP whose first entry is
the stored `mimetype` magic (`application/vnd.gezk+zip`), then
`manifest.json`, `README.md`, `LICENSES/`, a `router.db` (topics, document
directory, brotli bodies, routing centroids) and shard SQLite databases with
FTS5 and quantized vectors in plain BLOB tables. Nothing beyond stock SQLite
is needed to read one. The format definitions are the separate
[`@bendyline/gezk`](https://www.npmjs.com/package/@bendyline/gezk) package,
whose npm version is independent of the format version it writes;
the specification, JSON Schemas, conformance fixtures and a Python reference
reader live in [bendyline/gezk](https://github.com/bendyline/gezk).

## Building a catalog

Building embeds every passage, so it needs `@huggingface/transformers`
(^4.3.1) installed beside this package. It is imported only when a build or a
semantic search starts, so everything else works without it. The first build
downloads the profile's embedding model (about 130 MB for `bge-small-en-v1.5`).

```ts
import {
  BGE_SMALL_EN_V15_1,
  MARKDOWN_CHUNKS_2,
  compileKnowledgeCatalog,
  createProfileEmbedder,
  loadMarkdownCatalog,
} from '@bendyline/gezel-knowledge';

const source = await loadMarkdownCatalog('./my-notes', { language: 'en' });
const embedder = await createProfileEmbedder(BGE_SMALL_EN_V15_1);
await compileKnowledgeCatalog({
  catalog: {
    id: 'my-notes',
    version: '1.0.0',
    name: 'My Notes',
    language: 'en',
    publisher: { id: 'me', name: 'Me' },
    createdAt: new Date().toISOString(),
    license: { name: 'MIT', spdx: 'MIT', attributionRequired: false },
  },
  topics: source.topics,
  documents: (async function* () {
    for (const doc of source.documents) yield doc;
  })(),
  outputPath: './my-notes-1.0.0.gezk',
  embeddingProfile: BGE_SMALL_EN_V15_1,
  chunkingProfile: MARKDOWN_CHUNKS_2,
  embed: (texts) => embedder.embed(texts),
  countTokens: (text) => embedder.countTokens(text),
  workDir: './.gezk-work',
});
```

Every archive ships a `README.md` and `LICENSES/catalog.txt`; the compiler
generates minimal ones from the catalog block unless you pass richer texts in
`extraFiles`. The `gezel knowledge` CLI wraps this same API (`init`, `build`,
`validate`, `inspect`, `search`), entirely offline — no daemon.

With a multimodal profile (`EMBEDDINGGEMMA_2_512_1`), pass `embedMedia` too and
every image, video and audio file a document references becomes searchable
media rows (one per image, one per 30-second window), stored after the text
chunks so text chunk ids do not move. The compiler hands `embedMedia` the
asset bytes and its modality and expects raw model vectors back; it projects
them through the profile (`profileUnitVector`). `@bendyline/gezel-service/media`
exports a ready implementation (`createCatalogMediaEmbedder`) that decodes
images in pure JS and cuts video and audio with the system ffmpeg.

A catalog can declare typed fields (`fields` beside `topics`), and each document
give values for them (`document.fields`), for readers to filter and count on:

```ts
import type { KnowledgeField, KnowledgeFieldValues } from '@bendyline/gezk';

const fields: KnowledgeField[] = [
  { id: 'manuals.product', type: 'keyword', many: true, name: 'Product' },
  { id: 'manuals.published', type: 'date', name: 'Published' },
];
const valuesOfOneDocument: KnowledgeFieldValues = {
  'manuals.product': ['k2'],
  'manuals.published': '2019-04',
};
```

Pass the same list to `loadMarkdownCatalog` to read the values from front matter.
A catalog with fields is format 0.9, and one without is written as before.

## Reading a catalog

```ts
import { CatalogHandle, extractGezkVerified } from '@bendyline/gezel-knowledge';

await extractGezkVerified('./my-notes-1.0.0.gezk', './extracted');
const handle = CatalogHandle.open('./extracted');
const topics = handle.topics();
const hits = handle.searchDocumentsFts('woodworking');
handle.close();
```

To keep to some of the documents, select them once and hand the selection to any
search. Listings, counts and location queries take the filter itself:

```ts
import { CatalogHandle } from '@bendyline/gezel-knowledge';

const handle = CatalogHandle.open('./extracted');
const filter = [{ field: 'manuals.product', in: ['k2'] }];
if (handle.unansweredFields(filter).length === 0) {
  const selection = handle.selectDocuments({ filter });
  handle.searchDocumentsFts('lid seal', 10, selection?.eligible);
  handle.documentsPage({ filter, limit: 50 });
  handle.fieldCounts({ field: 'manuals.published', period: 'year', filter });
}
```

Extraction verifies every file against the manifest (both directions —
undeclared and missing files are equally fatal) and rejects unsafe archive
entries. Catalog databases are opened strictly read-only and immutable.
Semantic search loads a shard's sign-bit rows into memory once (9.6 MB for a
full 200,000-chunk shard) and scores the float query against them through a
per-byte lookup table (the query is centered first when the catalog's profile
is `centered-sign`); the int8 rerank reads the top 1,024 candidates by rowid.
A query of the wrong width is refused with `CatalogQueryError('dimension')`.
Media rows (0.8) are scored exactly in their own lane, `searchMedia`, and
`assetFile` returns a declared asset's verified path for range streaming.

## Stability

Published for the gezel toolchain and the Bendyline content pipeline. The
archive format is versioned (`formatVersion` / `indexSchemaVersion`) and
readers never migrate a catalog — incompatibility is a typed, reported
state. While the format is `0.x`, a minor release may break compatibility;
each reader names the exact versions it supports.
