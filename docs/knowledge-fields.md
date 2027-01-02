# Typed fields in knowledge catalogs

A catalog can declare fields: the product a manual is for, the date it was
published, how many pages it has. Every document may give values for them, and
search, browsing, location discovery and counts take a filter on them. This is
gezk 0.9 (index schema 6). Why it works this way is in
[decision 0053](decisions/0053-catalogs-declare-typed-fields.md).

What a filter means is defined once, in
[`gezk/src/fields.ts`](../packages/gezk/src/fields.ts). SQLite lookups are in
[`reader/field-index.ts`](../packages/knowledge/src/reader/field-index.ts), and the
rules for several catalogs in
[`catalog-fields.ts`](../packages/inference/src/knowledge/catalog-fields.ts).

## Declare fields and give values

In `catalog.json`:

```json
"fields": [
  { "id": "manuals.product", "type": "keyword", "many": true, "name": "Product",
    "values": [{ "id": "k2", "name": "K2 kiln" }] },
  { "id": "manuals.published", "type": "date", "name": "Published" },
  { "id": "manuals.pages", "type": "number", "name": "Length in pages" }
]
```

In the front matter of a page:

```yaml
fields:
  manuals.product: [k1, k2]
  manuals.published: 2019-04
```

`compileKnowledgeCatalog` takes the same two things as `fields` and
`document.fields`. The build stops at an undeclared field, a value of the wrong
type, and an id under `gezk.` that the specification does not have.

- A date is `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Write only as much as is known.
- `[]` says "none". Leaving the field out says nothing, which is different.
- Give a field that several catalogs share the same id, the same type and the
  same value ids. Values are compared exactly, upper and lower case included.
- `gezk.kind`, `gezk.prominence` and `gezk.advisories` are the specification's,
  for [catalogs about places](knowledge-spatial.md).

A catalog that declares no fields is written as before, in 0.7 or 0.8. One that
does needs a reader of 0.9, so publish it only after the apps that read it have
one.

## Filters

A filter is a list of at most 16 clauses, and all have to hold.

| Clause | Matches a document that |
| --- | --- |
| `{ field, in: ['k1', 'k2'] }` | has any of these values |
| `{ field, from: '2015', to: '2019-06' }` | has a date or number in this range, both ends included; either may be left out |
| `{ field, not: { in: ['k1'] } }` | says something about the field, and none of its values is one of these |
| `{ field, not: { from: '2015' } }` | says something about the field, and no value can be in the range |
| `{ field, exists: true }` | says something about the field, "none" included |
| `{ field, exists: false }` | says nothing about it |

A document that says nothing about a field passes only the last one. A partial
date stands for all of its days. So `2019` passes neither `from: '2019-06'` nor its
`not`: nobody can tell on which side it lies.

**A catalog that does not declare a field, or declares it with another type, is
left out.** Every answer to a filter lists such catalogs in `notSearched`, with the
fields they lack. A catalog that could not be opened is listed too, with no fields:
its checks failed, or Gezel is still running them. Say so where you show "nothing
found".

A filtered search looks in every shard that has a match, and returns as many
documents from one catalog as rank high enough. It combines with a location.

## HTTP and client APIs

| Call | Filter |
| --- | --- |
| `POST /api/knowledge/search`, `/nearby` | `filter` in the body |
| `GET /api/knowledge/catalogs/:id/topics`, `/documents`, `/documents/initials` | `filter` and `spatial` as JSON in the query |
| `GET /api/knowledge/fields?catalog=` | lists fields, each with the catalogs that declare it |
| `POST /api/knowledge/counts` | counts the values of a `field`; also takes `spatial`, `catalogs`, `period`, `limit`, and `topicId` with exactly one catalog |

```typescript
const filter = [{ field: 'manuals.product', in: ['k2'] }];
const { results, notSearched } = await client.searchKnowledge({ query: 'replace the lid seal', filter });
const { values } = await client.countKnowledge({ field: 'manuals.published', period: 'year', filter });
```

Counts are exact and add up over catalogs by value, most documents first. They say
how many documents were counted over (`documents`), how many of those have a value
(`answered`) and how many say `none`.

A Gezel from before fields ignores `filter` on these routes. The client notices that
`notSearched` is missing, and fails with "This Gezel cannot filter knowledge by fields.
Update Gezel and try again."

## Apps (`/v1/knowledge`)

`retrieve`, `articles` and `places` take `filter`. `articles`, `article` and `places` take
`fields: true` to return what each article says. `fields` and `counts` are calls of their own,
on a phone too.

```typescript
const { fields } = await app.knowledge.fields();
const { values } = await app.knowledge.counts({ field: 'manuals.product', limit: 50 });
const { articles, notSearched } = await app.knowledge.articles({
  query: 'lid seal',
  maxResults: 10,
  filter: [{ field: 'manuals.product', in: [values[0].value] }],
  fields: true,
});
```

An older Gezel refuses a filter, and the SDK throws an error with the code
`unsupported`. It never searches without the filter instead. `fields` and `counts` are a
404 there. `knowledgeContext(…, { filter })` grounds a request in articles that pass.

## Agents and project policy

`search` and `knowledge_nearby` take `filter`, and `knowledge_fields` lists the fields or
counts the values of one. All three stay within the project's knowledge policy
(`POST /api/projects/:id/tools/knowledge-fields` and `/knowledge-counts`). A filter narrows
`search` to knowledge: project files have no fields.

## Reader and offline CLI

```typescript
handle.fields;
const selection = handle.selectDocuments({ filter, spatial });
handle.searchDocumentsFts('seal', 10, selection?.eligible);
handle.searchSemantic(vector, { allowedDocumentIds: selection?.eligible });
handle.documentsPage({ filter, topicId, limit: 50 });
handle.fieldCounts({ field: 'manuals.product', filter });
```

`unansweredFields(filter)` says what the catalog lacks. Ask it first: such a catalog has no
matches, whatever the clause.

```sh
gezel knowledge fields manuals.gezk
gezel knowledge fields manuals.gezk manuals.published --period year
gezel knowledge search manuals.gezk 'lid seal' --filter manuals.product=k2 --filter manuals.published=2015..
```

Parquet export version 5 adds `document-fields.parquet`, one row for each value a document
gives (`document_id`, `field`, `type`, `value`, and `value_number` for a number or boolean),
and one without a value where it says "none".

## Verification

Random catalogs and filters are compared with a scan by `matchesFieldFilter`, for search,
browsing, counts and location. The signed 0.9 conformance fixture carries every field type,
with the matches of a list of filters in `vectors.json`. The 0.5 to 0.8 fixtures are unchanged.
