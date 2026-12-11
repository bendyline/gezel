/**
 * Default ISO-timestamp helper so every package produces the same shape.
 * A leaf, so the lean `base` entry can offer it without the schema graph.
 */
export function nowIso(): string {
  return new Date().toISOString();
}
