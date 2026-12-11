// A leaf, so the lean `base` entry and the HTTP client can build and read
// task refs without loading the task schemas.

/** Build the stable `projectId/num` ref string used across UI, MCP, HTTP. */
export function taskRef(projectId: string, num: number): string {
  return `${projectId}/${num}`;
}

/** Parse a `projectId/num` ref. Returns null if the shape doesn't match. */
export function parseTaskRef(ref: string): { projectId: string; num: number } | null {
  const idx = ref.lastIndexOf('/');
  if (idx < 0 || idx === ref.length - 1) return null;
  const projectId = ref.slice(0, idx);
  const numStr = ref.slice(idx + 1);
  if (!projectId) return null;
  const num = Number.parseInt(numStr, 10);
  if (!Number.isFinite(num) || num <= 0 || String(num) !== numStr) return null;
  return { projectId, num };
}
