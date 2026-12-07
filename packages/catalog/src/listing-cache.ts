import { createHash } from 'node:crypto';

/** A listing nobody has read for this long is dropped and rebuilt on the next read. */
const LISTING_IDLE_MS = 5 * 60_000;

/**
 * One snapshot per catalog kind, with concurrent readers sharing resolution.
 *
 * Keyed on a digest of the index text rather than the text itself: the
 * community registry's index is 26.7 MB, and keeping it as the key held about
 * 53 MB of string for as long as the daemon ran. A listing unread for
 * `idleMs` is dropped too, so opening the toolset picker once does not pin
 * tens of thousands of parsed items (docs/footprint.md).
 */
export class ListingCache<T> {
  private readonly entries = new Map<
    string,
    {
      path: string;
      digest: string;
      value: Promise<{ items: T; cacheable: boolean }>;
      usedAt: number;
    }
  >();
  private dropTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly idleMs = LISTING_IDLE_MS) {}

  async read(
    kind: string,
    path: string,
    text: string,
    resolve: () => Promise<{ items: T; cacheable: boolean }>,
  ): Promise<T> {
    const digest = createHash('sha1').update(text).digest('hex');
    let entry = this.entries.get(kind);
    if (!entry || entry.path !== path || entry.digest !== digest) {
      entry = { path, digest, value: resolve(), usedAt: Date.now() };
      this.entries.set(kind, entry);
    }
    entry.usedAt = Date.now();
    this.scheduleDrop();
    try {
      const result = await entry.value;
      // An older eligible version can come from a loose file outside the
      // index. Its edits must remain visible even when the index is unchanged.
      if (!result.cacheable && this.entries.get(kind) === entry) this.entries.delete(kind);
      // Callers have always owned their results; sorting or editing one must
      // not change the next request's catalog.
      return structuredClone(result.items);
    } catch (error) {
      if (this.entries.get(kind) === entry) this.entries.delete(kind);
      throw error;
    }
  }

  private scheduleDrop(): void {
    if (this.dropTimer || !(this.idleMs > 0)) return;
    this.dropTimer = setTimeout(() => this.dropIdle(), this.idleMs);
    this.dropTimer.unref?.();
  }

  private dropIdle(): void {
    this.dropTimer = null;
    const now = Date.now();
    for (const [kind, entry] of this.entries) {
      if (now - entry.usedAt >= this.idleMs) this.entries.delete(kind);
    }
    if (this.entries.size > 0) this.scheduleDrop();
  }
}
