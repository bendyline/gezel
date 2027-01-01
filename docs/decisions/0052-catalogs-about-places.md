# 0052 — Catalogs about places say what a place is

Status: Proposed (2026-12). Points 1 to 3 amended by [0053](0053-catalogs-declare-typed-fields.md):
they are typed fields, not columns, and are in format 0.9.

## Context

The regional catalogs (`regional-<slug>`, 27 of them, 17.9 GB together) hold
every Wikipedia article with a position. Qualla is the first app to put their
articles on a map and in the mouths of people who live there, and it found four
things the format does not say. Figures are from
`regional-pacific-northwest` 2026.10.5 (320 MB, 23,564 articles).

- **How well known a place is.** 916 articles lie within 5 km of downtown
  Seattle. `placesIn` can only estimate, from the length of an article and the
  number of its other names, and ranks a television station beside a landmark.
- **What it is.** The one-line summary has to be read for its head noun:
  "historic bank building in Portland" is a building, "football league season"
  is no place at all. That is a page of patterns in the app, for each language.
- **Whether it calls for care.** A game must not send somebody cheerfully to a
  massacre. Only words in the title and summary tell.
- **Whether the point is the place.** A 2017 football tournament, a law school
  and a radio station all sit on the coordinates of their city or campus.

Two more things make the catalogs larger than they need to be, which matters
most on phones:

- Every passage is stored in full beside the article it was cut from: about 120
  of the 320 MB.
- Search vectors take about 60 MB, and need a 487 MB model to be of use. An app
  that searches by keyword (`searchModel: 'skip'`) downloads them for nothing.

## Decision

The next format version after 0.8 adds, all optional:

1. **`documents.prominence`**, a number from 0 to 1, comparable between catalogs
   of one publisher.
2. **`documents.kind`**, one id from a list the specification names (`museum`,
   `park`, `bridge`, …) or a producer's own. Absent means "not said"; `none`
   means the subject is no place, such as an event or an organization.
3. **`documents.advisories`**, a list of ids. The specification names
   `tragedy`: the subject is people being killed or hurt.

   *1 to 3 amended by [0053](0053-catalogs-declare-typed-fields.md):* a catalog
   declares them as the fields `gezk.prominence`, `gezk.kind` and
   `gezk.advisories`, which mean what is said here.
4. **`locations[].precision`**: `spot` when the point is the place, `area` when
   it is only the middle of something larger or was shared by default.
5. **Passages as ranges.** A chunk stores where it starts and ends in its
   document's Markdown instead of its text. `chunk_uid` does not change: it is
   still made from the text.
6. **A keyword-only edition.** A catalog without an embedding profile, vector
   tables or a smoke query for them. It keeps its catalog id and says so in the
   manifest, so an app can ask for the smaller of two editions.

The writer keeps emitting the oldest generation that can express a catalog, so
nothing changes for catalogs that use none of this.

**Until then**, 1 to 4 travel in the document metadata every reader since 0.6
stores, under one named entry:

```json
"meta": { "place": { "prominence": 0.82, "kind": "museum", "precision": "spot" } }
```

`packages/knowledge/src/reader/place-facts.ts` is the only code that reads it.
`placesIn`, `/v1/knowledge/places` and the articles found near a point pass the
facts on, and `prominence` is estimated only where the catalog says nothing. A
catalog with typed fields ([0053](0053-catalogs-declare-typed-fields.md)) fills
the same facts from them first, so apps do not notice the change.

## Alternatives

- **Leave it to apps.** Each would guess again, in its own way and from less
  than the producer had: Wikidata's classes and the number of languages an
  article exists in are known when the catalog is built, and not afterwards.
- **Keep it in the metadata for good.** That is free, but a query cannot use an
  index on it, a validator cannot check it, and the Python reader would not
  know of it.
- **A category tree for places.** Topics already are one. `kind` answers a
  different question (what symbol to draw) with one word.

## Consequences

- Passages as ranges make every hit read its document. Bodies are compressed
  one by one, so this costs one decompression per hit; it has to be measured
  against the 250 ms gate for proactive retrieval before it is accepted.
- A keyword-only edition doubles what a publisher keeps, though not what anybody
  downloads.
- `advisories` helps an app be considerate. It is not a content filter, and the
  specification has to say so: absence means nobody looked, not that a subject
  is harmless.
