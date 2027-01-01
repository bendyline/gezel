# 0053 — Catalogs declare typed fields that searches can filter on

Status: Accepted (2026-12). Amends [0052](0052-catalogs-about-places.md).

## Context

A catalog can be browsed by topic and searched by meaning, words and distance from a point. It
cannot be searched by anything else its producer knows: the year a paper appeared, the product a
manual belongs to, the kind of place an article describes. Producers put such facts in `meta`,
which readers store and never look at.

0052 found the same gap for places and proposed a column for each of three facts. Every further
subject would then need its own columns, its own format version, and words in the specification that
only that subject uses.

Filtering also has to be fast where it matters. A location filter turns into the ids of every
allowed document, and each shard receives all of them as JSON (`json_each`). In a synthetic test,
300,000 ids cost about 160 ms for each shard. Ten shards would take twice the 750 ms that a search
may take.

## Decision

Format 0.9, with index schema 6, lets a catalog declare fields. The format knows their types and
never what they mean. [`gezk/src/fields.ts`](../../packages/gezk/src/fields.ts) holds the types,
the limits and `matchesFieldFilter`, which defines what a filter means. Every index has to agree
with it.

### Declaring

The manifest lists them:

```json
"fields": [
  { "id": "published", "type": "date", "name": "Published" },
  { "id": "product", "type": "keyword", "many": true, "name": "Product",
    "values": [{ "id": "k2", "name": "K2 kiln" }] },
  { "id": "gezk.kind", "type": "keyword", "name": "Kind of place" }
]
```

- **Types:** `keyword`, `date`, `number`, `boolean`. With `many`, a document can have several values.
- **Names:** `name`, and `name` for each value, are what a person sees. `values` may be incomplete.
  A number's unit goes in `name` ("Weight (kg)"). Nothing converts between units, so a separate unit
  would only look as if something did.
- **Reserved ids:** those that begin with `gezk.` belong to the specification, as in `meta`. The
  compiler refuses one it does not know. A reader accepts it, because a later version may add some.
- **Limits:** 64 fields, 1,000 values for one field of one document, 256 bytes for one keyword,
  10,000 named values.

A document gives values in `fields: { "published": "2019-04", "product": ["k2"] }`. The compiler
refuses an undeclared field and a value of the wrong type.

### Three rules about what is not known

1. **Missing is not empty.** A document that says nothing about a field differs from one that says
   "none" (`[]`). Both are stored.
2. **A clause never matches a document that says nothing about its field**, also when it is negated.
   Only `exists: false` finds those.
3. **A partial date stands for its whole period, and a clause matches only what is certain.**
   `2019-04` is inside a range only when the range holds all of April. It is outside only when the
   range holds none of April. In between it is neither, so `not` leaves it out too. A partial date in
   a filter also stands for its whole period: `from: "2015"` begins on January 1.

### Filtering

A filter is a list of up to 16 clauses that must all hold:

```ts
{ field: 'product', in: ['k2', 'k3'] }
{ field: 'published', from: '2015-01-01', to: '2019-12-31' }
{ field: 'gezk.advisories', exists: false }
{ field: 'product', not: { in: ['k1'] } }
```

Each clause needs a type: text asks a keyword or date field, a number asks a number field, `true`
or `false` a boolean field, and a range a date or number field. `exists` asks any.

Search, title search, browsing and nearby all take one. Browsing takes it together with location,
which it could not take before. A count call returns how many of the matching documents have each
value of a field. Counts are always exact. They cost at most 540 ms on 300,000 documents (see
Measured), so there is no "at least" to explain to anybody. A date field can be counted by year or
month, since its single days are rarely what a list should show.

### Searching several catalogs

A filter names a field by its id. The same filter runs in every catalog that is searched, and the
results form one ranked list, as they do for location. There is no shared schema that catalogs sign
up to. Four rules make it work:

1. **Same id, same type.** A catalog that declares the field with another type than the filter needs
   counts as not having it. Such a catalog is left out, whatever the clause asks. `many` may differ.
2. **Values are compared exactly.** `k2` and `K2` are two values. Producers who want their catalogs
   searched together use one list of value ids. The reader never guesses that two values are alike.
3. **An id should say whose meaning it has.** A plain `type` can mean one thing in a catalog of
   manuals and another in a catalog of plants. Producers who share a field give it a common prefix,
   such as `manuals.type`. This is a convention, and the compiler does not check it.
4. **Counts add up across catalogs by value id**, never by the name a person sees. Where catalogs
   give the counted field several types, the one that most of them mean is counted.

Every answer to a filter carries `notSearched`: the catalogs that were left out and the fields they
lack, empty when there are none. An app can then say "not searched" where "nothing found" would be
wrong.

An ordinary search of several catalogs takes at most six documents from each, so that one catalog
cannot fill the list (`PER_CATALOG_CAP` in `unified-search.ts`). Location search has no such limit,
and a filtered search has none either: the filter already says what belongs in the list. Like a
location, a filter is asked of every shard that holds a match, not only of the shards nearest to the
question.

A document that is in two catalogs is found twice, and counted in both. Fields do not change that.

### Storing

The router holds every value once, and decides alone:

```sql
-- documents gains:
n INTEGER PRIMARY KEY,                   -- dense from 1, and the rowid of fts_documents
id TEXT NOT NULL UNIQUE,
chunk_first INTEGER,                     -- the chunks of one document are neighbors in its shard

CREATE TABLE field_values(
  field INTEGER NOT NULL,                -- position in the declared list
  value NOT NULL,                        -- text, number, 0 or 1; a date as it was written
  n INTEGER NOT NULL,
  PRIMARY KEY (field, value, n)
) WITHOUT ROWID;
CREATE INDEX field_values_document ON field_values(n, field);
CREATE TABLE field_empty(                -- who says "none"
  field INTEGER NOT NULL, n INTEGER NOT NULL,
  PRIMARY KEY (field, n)
) WITHOUT ROWID;
```

The reader resolves the clauses to document numbers, turns those into one byte for each chunk of a
shard, and the vector scan skips the rest. Word search reads its ranked rows through the same bytes.
Shards are those of schema 5: nothing in them is about fields. `ROUTER_DDL` was the same for every
version so far and is now one for each, like the shard's.

### What this does to 0052

- `kind`, `prominence` and `advisories` become the declared fields `gezk.kind`, `gezk.prominence`
  and `gezk.advisories`. Their meaning and the names the specification lists stay as 0052 has them,
  including that an absent advisory means nobody looked.
- [`place-facts.ts`](../../packages/knowledge/src/reader/place-facts.ts) reads them from fields first
  and from `meta.place` after that, so apps notice nothing.
- `precision`, passages as ranges, and the keyword-only edition stay in 0052.

### Order of release

The writer keeps emitting the oldest version that can express a catalog. A catalog without fields
stays 0.7 or 0.8, byte for byte.

An older reader refuses a 0.9 file. So readers ship first, in every host and in Python, and the first
public catalog with fields follows at least one release later.

An older daemon does not know `filter`. The app routes (`/v1/knowledge`) refuse an unknown key. The
owner routes (`/api/knowledge`) drop it, and would answer as if nothing had been asked. So a new
daemon always sends `notSearched` with a filtered answer, and the clients take an answer without it
for a Gezel that has to be updated.

## Alternatives

- **A column for each fact, as in 0052.** Fast and plain, and every new subject is a format version.
- **Filter on `meta`.** No new format, but nothing checks types, no index helps, and "missing" and
  "empty" cannot be told apart across producers.
- **One SQL table with a column for each declared field.** Simple to read, but fields with many
  values need a second way, and most columns are empty in a mixed catalog.
- **The values in each shard as well**, so that a shard can decide alone. This was the first design.
  It doubles what a value costs, resolves the same filter once for each shard, and leaves two copies
  that can disagree. No reader opens a shard without the router.
- **Keep sending document ids to the shards.** It is what makes wide filters slow.
- **Any combination of and, or and not.** Nobody has asked for it. `in` covers the common "or", and
  a list of clauses leaves room to add more later.

## Measured

On a synthetic catalog of 300,000 documents, 600,000 passages, 3 shards and 1.29 million values,
Windows, 60 questions for each row. A search is the vector, passage and title lanes over every
shard, with the filter's own work in it, and without the time to embed the question.

| Filter | Median | 95th percentile | Slowest | Of that, the filter |
| --- | --- | --- | --- | --- |
| none | 208 ms | 357 ms | 1,231 ms (the first) | |
| matches 1% | 77 ms | 215 ms | 269 ms | 1 to 2 ms |
| matches 90% | 179 ms | 388 ms | 478 ms | 14 to 17 ms |
| three clauses | 91 ms | 273 ms | 307 ms | 23 to 26 ms |

The first search of all reads the vectors from disk. Counting the values of a field takes 5 to 18 ms
under the 1% filter, up to 334 ms under the 90% filter, and up to 540 ms under three clauses. Every
page of a browsed listing takes at most 221 ms.

**A value costs about 31 bytes**, 16 in the table and 16 in its index. The same catalog of 20,000
documents is 52 bytes larger for each value with fields than without, which includes the numbered
documents.

## Consequences

- Filters that match almost everything are cheap. Those were the slow ones.
- Location without a filter still takes its old path. It can move to this one: resolve to document
  numbers once. That is a later change, and the results must stay the same.
- The public specification stops at 0.7. Version 0.8 has to be written down before 0.9 can be.
- Media counts are in every manifest from 0.8 on, and no longer only where the version is exactly
  `0.8`.
- Gezel's own Knowledge view has no filter controls yet.

## What keeps it true

- `document-selection.test.ts` and `gezk-fields.test.ts` compare search, browsing and counts with a
  scan by `matchesFieldFilter`, on random catalogs and filters.
- The conformance kit has a 0.9 archive with its expected answers. The 0.5 to 0.8 archives in it are
  unchanged.
- `field-filter.test.ts` in the service searches catalogs that share a field, give it another type,
  or lack it.
