/**
 * The whole body of a tar entry if its first `headBytes` bytes pass `wanted`,
 * else null. Tar skips what is left unread, so a scan for one kind of file
 * holds only files of that kind in memory, one at a time.
 */
export async function readEntryBodyIf(entry, headBytes, wanted) {
  if (entry.size < headBytes) return null;
  // Copied into place: a chunk is a view of a buffer tar may use again.
  const body = Buffer.allocUnsafe(entry.size);
  let length = 0;
  let checked = false;
  for await (const chunk of entry.body) {
    body.set(chunk, length);
    length += chunk.length;
    if (!checked && length >= headBytes) {
      if (!wanted(body)) return null;
      checked = true;
    }
  }
  return body;
}
