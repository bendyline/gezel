/**
 * Where each document's chunks are in a catalog of index schema 6: its shard,
 * its first chunk and how many it has. Turns a filter's documents into the
 * shards that hold any of them and the chunks a shard's scan may return.
 *
 * Twelve bytes for each document, read from a covering index once and kept
 * with the other scan data.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { DocumentSelection, RowMask } from './document-selection.js';
import { CatalogOpenError } from './open.js';

interface ShardDocuments {
  n: Uint32Array;
  first: Uint32Array;
  count: Uint32Array;
}

export class ChunkLayout {
  private readonly shards = new Map<number, ShardDocuments>();

  constructor(
    db: DatabaseSync,
    private readonly shardChunks: ReadonlyArray<{ id: number; chunkCount: number }>,
  ) {
    const read = db.prepare(
      `SELECT json_group_array(n) AS n, json_group_array(chunk_first) AS first,
              json_group_array(chunk_count) AS count
       FROM documents WHERE shard_id = ? AND chunk_first IS NOT NULL`,
    );
    for (const { id, chunkCount } of shardChunks) {
      const row = read.get(id) as { n: string; first: string; count: string };
      const column = (json: string): Uint32Array => Uint32Array.from(JSON.parse(json) as number[]);
      const documents = { n: column(row.n), first: column(row.first), count: column(row.count) };
      // A range that leaves the shard would let a filter return the wrong chunks.
      documents.first.forEach((first, i) => {
        if (first < 1 || first + (documents.count[i] as number) - 1 > chunkCount) {
          throw new CatalogOpenError(
            `document ${documents.n[i]} has chunks outside shard ${id}`,
            'corrupt',
          );
        }
      });
      this.shards.set(id, documents);
    }
  }

  get bytes(): number {
    let bytes = 0;
    for (const { n } of this.shards.values()) bytes += n.byteLength * 3;
    return bytes;
  }

  /** The shards that hold a chunk of any selected document, in order. */
  shardsOf(selection: DocumentSelection): number[] {
    return this.shardChunks
      .filter(({ id }) => this.shards.get(id)?.n.some((n) => selection.has(n)))
      .map(({ id }) => id);
  }

  /** The chunks of the selected documents in one shard. */
  mask(shardId: number, selection: DocumentSelection): RowMask {
    const rows = this.shardChunks.find(({ id }) => id === shardId)?.chunkCount ?? 0;
    const bytes = new Uint8Array(rows);
    let size = 0;
    const documents = this.shards.get(shardId);
    if (documents) {
      const { n, first, count } = documents;
      for (let i = 0; i < n.length; i++) {
        if (!selection.has(n[i] as number)) continue;
        const start = (first[i] as number) - 1;
        const length = count[i] as number;
        bytes.fill(1, start, start + length);
        size += length;
      }
    }
    return { bytes, size };
  }
}
