import type { CatalogService } from '@bendyline/gezel-catalog';

/**
 * The context window an installed local model is treated as supporting:
 * the smaller of what its weights declare (GGUF `context_length`, MLX
 * `max_position_embeddings`) and what its catalog entry says, when both are
 * known. Either alone stands when the other is missing.
 *
 * The header is the converter's claim, the catalog is the curated one.
 * Spark-X2.6 4B's GGUF declares 1,048,576 tokens where its entry says
 * 262,144, and adaptive growth, which aims at this number, planned 393,216
 * tokens across two chats on a 64 GB machine (2026-12-08). Only ever
 * lowered, never raised: a header below the catalog is the trained window
 * of these bytes.
 */
export function supportedContextWindow(sources: {
  header?: number | undefined;
  catalog?: number | undefined;
}): number | undefined {
  const known = [sources.header, sources.catalog].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0,
  );
  return known.length > 0 ? Math.floor(Math.min(...known)) : undefined;
}

/** The catalog entry's `contextWindow` for an installed chat model, if any. */
export async function catalogContextWindow(
  catalog: Pick<CatalogService, 'get'>,
  id: string,
): Promise<number | undefined> {
  let detail: Awaited<ReturnType<CatalogService['get']>> | null;
  try {
    detail = await catalog.get('chat-model', id);
  } catch {
    return undefined;
  }
  if (!detail || detail.manifest.kind !== 'chat-model') return undefined;
  const window = detail.manifest.contextWindow;
  return typeof window === 'number' && window > 0 ? window : undefined;
}
