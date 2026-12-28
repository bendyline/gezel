/** Statuses that carry no body. `new Response(stream, …)` throws for them. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

/** Build the Response a webview `fetch` resolves with, opening a body only when the status allows one. */
export function responseFromStart(
  start: { status: number; statusText: string; headers: Record<string, string> },
  openBody: () => ReadableStream<Uint8Array>,
): Response {
  return new Response(NULL_BODY_STATUSES.has(start.status) ? null : openBody(), {
    status: start.status,
    statusText: start.statusText,
    headers: new Headers(start.headers),
  });
}
