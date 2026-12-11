const MAX_FILTERED_EVENT_TYPES = 64;

/**
 * `?types=a,b,c` on the all-sessions chat event stream: only events of those
 * types are sent. Electron's main process listens for about ten event types
 * and should not receive every token of every reply only to discard it
 * (docs/footprint.md). Malformed entries are ignored; no usable entry means
 * no filter, which is also what a host that predates the parameter does.
 */
export function parseEventTypeFilter(raw: string | null | undefined): ReadonlySet<string> | null {
  if (!raw) return null;
  const types = raw
    .split(',')
    .map((type) => type.trim())
    .filter((type) => /^[a-z][a-z0-9_]{0,63}$/.test(type))
    .slice(0, MAX_FILTERED_EVENT_TYPES);
  return types.length > 0 ? new Set(types) : null;
}
