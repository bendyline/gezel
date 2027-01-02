# Location queries for knowledge catalogs

Gezk 0.7 (index schema 4) stores document point locations in the router.
`locations` are optional compiler inputs; `document_locations` and the
manifest `spatial` summary are present even for catalogs with no points.
See [the .gezk format documentation](gezk-format.md) for the public contract.
The portable schemas and sphere predicate live in `packages/gezk/src/spatial.ts`;
SQLite candidate scans live in the knowledge reader and its worker host.

## Meaning and scope

Locations have stable document-local IDs, latitude/longitude in WGS84 degrees,
a `subject` or `associated` role, and optional producer provenance. Radius
queries consider only subjects. Multiple subject anchors are allowed; a
river or park anchor does not describe its entire geographic extent.

Membership uses an inclusive spherical distance with radius 6,371,000 metres,
including date-line and pole handling. Missing coordinates are unknown.
The nearest matching anchor represents a document; deduplication happens
before totals and pagination. Bounding boxes accelerate candidates and do
not decide circle membership. No new database extension or dependency is
needed. Polygon intersection and geocoding are future features.

## HTTP and client APIs

Text-free discovery:

```http
POST /api/knowledge/nearby
Content-Type: application/json

{"spatial":{"latitude":47.6062,"longitude":-122.3321,"radiusMeters":50000},"limit":50}
```

Optional `catalogs` narrows enabled catalog IDs. Empty `catalogs` means no
catalogs. The response has `documents`, deduplicated `total`, and optional
`nextCursor`. Each document includes publisher/catalog/version, citation URI,
locations, `distanceMeters`, and `matchedLocation`. Continue with the same
radius and filters. Cursors bind the query and authorized catalog
versions/digests; changed scope or snapshots return HTTP 400 and require a
fresh query. Scope is also rechecked before returning discovery results.

```typescript
await client.nearbyKnowledge({ spatial, limit: 50 });
await client.searchKnowledge({ query: 'maritime history', spatial, catalogs: ['regional-pacific-northwest'] });
```

`POST /api/knowledge/search` accepts the same optional `spatial` radius.
Location discovery and every listing also take a [field filter](knowledge-fields.md).
Catalog filters and geographic eligibility apply before title FTS, passage
FTS and semantic candidate limits. Every eligible shard is searched and
noneligible vector rows are masked before stage-1 top-K. Results keep their
relevance order and include distance/anchor metadata.

## Apps (`/v1/knowledge`)

An app connected with the `knowledge` scope reads places through three calls of
its own, and the phone package answers the same ones
(`createMobileKnowledge`). They see only enabled catalogs meant for apps, and
`catalogs` narrows them further.

```typescript
// What to put on a map, or what surrounds a person: best known first, up to a limit.
const { places, more } = await app.knowledge.places({
  bounds: [{ west: -122.36, south: 47.6, east: -122.32, north: 47.63 }],
  limit: 40,
});
// The same around a point, nearest first.
await app.knowledge.places({ spatial, order: 'distance', limit: 20 });
// Articles about places near a point that bear on a question, with what matched.
await app.knowledge.articles({ query: 'who built the tower?', spatial, maxResults: 4, passages: 2 });
// One article, with its source, credit, licence and location.
await app.knowledge.article({ uri, maxCharacters: 8000, details: true });
```

`places` takes a circle (`spatial`) or `bounds`: one rectangle, or two for an
area across the antimeridian, as in the manifest's coverage. It does not page.
An area can hold thousands of articles (over 900 within 5 km of downtown
Seattle), so it returns the first `limit` and says whether there were `more`;
ask again for a smaller area. Two overlapping regional catalogs give one place.

`prominence` runs from 0 to 1. A catalog can state it; otherwise it is an
**estimate** from the length of the article and the number of other names it has
(`packages/knowledge/src/reader/prominence.ts`), which puts Pike Place Market
ahead of a parking garage and a television station beside a landmark. Order and
thin by it; do not show it to people.

A catalog can also state a place's `kind` (`museum`), its `advisories`
(`tragedy`) and its `precision` (`area` when the point is only the middle of
something). From gezk 0.9 on it declares the
[typed fields](knowledge-fields.md) `gezk.prominence`, `gezk.kind` and
`gezk.advisories`, which a query can also filter on. An older catalog writes them
as `place` in a document's `meta`. Fields are read first. `precision` is written in
`meta` in every version so far ([decision 0052](decisions/0052-catalogs-about-places.md)).
An absent advisory means that nobody looked, not that the subject is harmless.

`articles` with `passages` returns what the search found, without the relevance
bar `retrieve` holds passages to. Each says how it matched: by `meaning` (over
the measured floor of the catalog's search model) or by `words` (it shares words
with the query, and may be about something else). An app that uses them applies a
bar of its own. `retrieve` also takes `spatial` and `catalogs`, and still
returns nothing it cannot vouch for: without the search model and the relevance
model that is nothing at all.

`update({ action: 'install', catalogId, searchModel: 'skip' })` installs a
catalog without its search model, which is larger than most regional catalogs
(487 MB). It is then searched by keyword, and updates keep the choice until an
install says `download`.

Older Gezels refuse `/places` with a 404 and the new fields with a 400. Responses
carry the new fields only for requests that ask for them, because released SDKs
parse responses strictly.

## Agents and project policy

`POST /api/projects/:id/tools/knowledge-nearby` and
`client.toolKnowledgeNearby(projectId, request)` provide discovery under the
project's knowledge policy. Global first-party routes keep their existing
session-token restrictions. Policy lookup errors fail closed for radius
queries. Disabled, quarantined and unselected catalogs contribute nothing.

MCP exposes `knowledge_nearby` with the request above, plus optional `cursor`.
The existing `search` tool accepts `spatial` and `catalogs`. Radius search
uses `sources: ["knowledge"]`; path prefixes and numeric search offsets are
rejected for that form. Omitted sources are narrowed to knowledge by the
MCP adapter. Plain search retains its current behavior.

## Authored Markdown catalogs

The Markdown importer accepts typed `locations` in YAML front matter and
rejects invalid coordinates. These fields are separate from opaque metadata:

```yaml
locations:
  - id: museum
    latitude: 47.6062
    longitude: -122.3321
    role: subject
```

## Reader and offline CLI

```typescript
const page = handle.nearbyDocuments(spatial, { limit: 50, offset: 0 });
const eligible = handle.selectDocuments({ spatial })?.eligible;
handle.searchDocumentsFts('museum', 10, eligible);
handle.searchSemantic(vector, { allowedDocumentIds: eligible });
```

```sh
gezel knowledge nearby catalog.gezk --latitude 47.6062 --longitude -122.3321 --radius-meters 50000 --json
gezel knowledge search catalog.gezk 'maritime history' --latitude 47.6062 --longitude -122.3321 --radius-meters 50000
```

The Python reference exposes `nearby_documents(radius, offset=0, limit=50)`
and optional `spatial=radius` on its document, passage and semantic searches.

## Regional catalogs and next builds

The published `regional-*` catalogs in gilde are gezk 0.7 and carry their
points in `document_locations`. Archives without that table (0.6 and older)
have no locations; their opaque `meta` is never read as coordinates.

Regional catalogs overlap: an article about a border city ships in every
region it borders (Pacific Northwest and Canada & Alaska share 683 of the
former's 1,106 articles). Source-article IDs (`wikipedia-<page-id>` or
`wikivoyage-<page-id>`) therefore deduplicate across catalogs within one
publisher, whatever the catalog is called. Other document IDs keep their
publisher/catalog identity. A discovery result uses the nearest copy and a
citation to that exact catalog.

Qualla spool build version 4 retains every linked article location per region,
with stable article-based IDs and coordinate provenance. Its local
`--compiler-module` option permits using the 0.7 compiler while npm packages
remain unpublished; `export-region-knowledge-parquet --exporter-module`
uses the same local module for location exports. Use a new output tree and release version; frozen
2026.10.1 archives and spools remain immutable. A builder-version change is
refused beside sealed catalogs until a new output tree or explicit replacement
is requested. Export reuse also requires the current export schema version.

Parquet export version 4 added `document-locations.parquet`, joined to documents
by `document_id`, without copying embeddings for each point. It includes
`location_id`, double-precision coordinates, role and nullable provenance
JSON. Checksummed export reports list it.

## Verification

Tests cover coordinate validation, multiple anchors, zero/world radii,
antimeridian/poles, pre-limit lexical and semantic masks, cross-region
deduplication, cursors, project policy, real HTTP/client calls, and deterministic
Parquet round trips. The signed 0.7 conformance fixture and public JSON schemas
include location data; the published 0.5 and 0.6 fixtures/schemas are unchanged.
A real 50 km Seattle query against the completed Pacific Northwest catalog
matches Qualla's canonical distance function at 174 documents.
