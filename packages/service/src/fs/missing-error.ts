/**
 * Whether a filesystem error says there is nothing at the path, as opposed to
 * something that would not open. In its own module because the index worker
 * asks too, and must not load what the rest of `state-file.ts` imports.
 */
export function isMissingError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}
