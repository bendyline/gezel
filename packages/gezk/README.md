# @bendyline/gezk

The `.gezk` knowledge-catalog **format**, as code: the manifest and registry
schemas (Zod), the id grammars, `knowledge://` references, the vector
quantization formulas, the SQLite DDL, RFC 8785 canonical JSON, and Ed25519
manifest signatures. It has no dependency on gezel — the product and the
`@bendyline/gezel-knowledge` toolchain (compiler, archive reader, retrieval)
both build on it.

```sh
npm install @bendyline/gezk
```

ESM only, Node 24+. `zod` is the sole runtime dependency.

- `@bendyline/gezk` — browser-safe: schemas, ids, URIs, quantization, DDL, JCS.
- `@bendyline/gezk/node` — everything above plus chunk ids, file digests and
  signing, which need `node:crypto` / `node:fs`.

```ts
import { readFile } from 'node:fs/promises';
import { KnowledgeCatalogManifestSchema, parseKnowledgeUri, quantizeInt8 } from '@bendyline/gezk';
import { type KnowledgeTrustAnchor, verifyManifestSignature } from '@bendyline/gezk/node';

// Citations are a parsed grammar, not string surgery.
parseKnowledgeUri('knowledge://bendyline/handboek/guides/intro#line=3-9');
// → { publisherId: 'bendyline', catalogId: 'handboek', documentId: 'guides/intro',
//     fragment: { lineStart: 3, lineEnd: 9 } }

// A manifest is only ever trusted after it parses AND verifies. Trust anchors
// are the publisher keys you accept, [{ keyId, publicKeyPem }], obtained out of band.
const trustAnchors: KnowledgeTrustAnchor[] = JSON.parse(
  await readFile('./trust-anchors.json', 'utf8'),
);
const manifest = KnowledgeCatalogManifestSchema.parse(
  JSON.parse(await readFile('./extracted/manifest.json', 'utf8')),
);
const verdict = verifyManifestSignature(manifest, trustAnchors);
if (!verdict.ok) throw new Error(`untrusted catalog: ${verdict.reason}`);

// Passage vectors are packed with these exact formulas, never a SQLite extension's.
const packed = quantizeInt8([0.6, -0.8]); // Int8Array [76, -102]
```

Catalogs can declare typed fields (format 0.9). `matchesFieldFilter` defines what
a filter on them means, and needs no database:

```ts
import { matchesFieldFilter } from '@bendyline/gezk';

const fields = [{ id: 'manuals.published', type: 'date' as const, name: 'Published' }];
const since2015 = [{ field: 'manuals.published', from: '2015' }];
matchesFieldFilter(fields, { 'manuals.published': '2019-04' }, since2015); // true
matchesFieldFilter(fields, {}, since2015); // false: it does not say
```

`./extracted/manifest.json` is the manifest of an extracted `.gezk` archive.
Publishers sign it with `signManifest` from `@bendyline/gezk/node`, using a key
from `generateKnowledgeSigningKeyPair`, and publish the public half as a trust
anchor.

The format specification, JSON Schemas, conformance fixtures and the Python
reference reader live in [bendyline/gezk](https://github.com/bendyline/gezk).

## License

MIT © Bendyline
