import * as gezk from '@bendyline/gezk';
import { describe, expect, it } from 'vitest';
import * as core from './knowledge.js';

/**
 * Names the format package exports that product code is expected to import
 * from @bendyline/gezk directly: toolchain-level pieces (DDL, quantization,
 * canonical JSON, slugs, container constants only a writer needs).
 */
const TOOLCHAIN_ONLY = new Set([
  'ROUTER_DDL',
  'ROUTER_DDL_V4',
  'ROUTER_DDL_V6',
  'routerDdlFor',
  'SHARD_DDL',
  'SHARD_DDL_V4',
  'SHARD_DDL_V5',
  'shardDdlFor',
  'quantizeInt8',
  'quantizeBinary',
  'quantizeBinaryForProfile',
  'centerVector',
  'rerankScore',
  'l2Normalize',
  'profileUnitVector',
  'canonicalizeJson',
  'documentSlug',
  'BODY_CODEC_MIN_BYTES',
  'MAX_KNOWLEDGE_DOCUMENT_BYTES',
  'MAX_KNOWLEDGE_DOCUMENT_META_BYTES',
  'MAX_KNOWLEDGE_TOPIC_DEPTH',
  'MAX_KNOWLEDGE_ASSET_BYTES',
  'MAX_KNOWLEDGE_ASSETS_TOTAL_BYTES',
  'MAX_KNOWLEDGE_ASSET_COUNT',
  'MAX_KNOWLEDGE_MEDIA_ASSET_BYTES',
  'MAX_KNOWLEDGE_MEDIA_ASSETS_TOTAL_BYTES',
  'MAX_KNOWLEDGE_ASSET_PATH_LENGTH',
  'sniffAssetType',
  'svgInertnessProblem',
  'ZIP_FIXED_MTIME',
  // The keyword-search stopwords live in gezk only because it is the one
  // package core, knowledge and the service can all import.
  'QUERY_STOP_WORDS',
  // Synchronous hashing for a live index's writer; core's runtime already
  // exports an async `sha256Hex` with a different signature.
  'sha256',
  'sha256Hex',
]);

describe('core forwards the gezk format surface', () => {
  it('re-exports every runtime name of @bendyline/gezk except the toolchain-only ones', () => {
    const missing = Object.keys(gezk).filter(
      (name) => !TOOLCHAIN_ONLY.has(name) && !(name in core),
    );
    expect(missing).toEqual([]);
  });

  it('forwards live bindings, not undefined placeholders', () => {
    expect(typeof core.parseKnowledgeUri).toBe('function');
    expect(typeof core.KnowledgeCatalogManifestSchema.safeParse).toBe('function');
    expect(core.GEZK_FORMAT_VERSION).toBe('0.9');
  });
});
