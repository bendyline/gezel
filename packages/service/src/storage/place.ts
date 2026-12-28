import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, cp, lstat, mkdir, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Put a restored folder in place without replacing anything created since the
 * review.
 *
 * Additions once went through the same swap as replacements, which parks and
 * then deletes whatever sits at the target, so a gezel or project created after the review
 * was lost. The exclusive file-by-file copy that replaced it kept that promise
 * but took minutes and twice the disk for a multi-GB workspace, and a copy that
 * died midway left a half-populated target that blocked every retry. Now the
 * staged tree moves into place in one create-only rename. Only a move across
 * volumes (a relocated gezels folder, a machine-shared project) copies, and it
 * copies into a hidden sibling that moves into place once complete, so the
 * target is either absent or whole.
 */
export async function placeFolder(staged: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  try {
    await renameIntoPlace(staged, target);
    return;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
  }
  // A leading dot is never an entity id, so nothing lists a half-copied item.
  const landing = join(
    dirname(target),
    `.restore-incoming-${basename(target)}-${randomUUID().slice(0, 8)}`,
  );
  try {
    await cp(staged, landing, { recursive: true, force: false, errorOnExist: true });
    await renameIntoPlace(landing, target);
  } catch (err) {
    await rm(landing, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Rename a directory onto a name nothing holds, never replacing what does.
 *
 * Node has no create-only rename, and each platform's plain rename replaces
 * something: POSIX swaps out an empty directory, and Windows overwrites a file
 * (it refuses any directory, empty or not). So POSIX reserves the name with an
 * exclusive mkdir and renames over its own empty reservation; anything written
 * into the reservation meanwhile makes the rename fail instead of vanish.
 * Windows checks first and relies on that refusal for the case that matters,
 * since anything Gezel creates at an entity's path is a directory.
 */
async function renameIntoPlace(from: string, to: string): Promise<void> {
  if (process.platform === 'win32') {
    if (await lexists(to)) throw appearedAfterReview(to);
    await renameRetryingWindowsLocks(from, to);
    return;
  }
  try {
    await mkdir(to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw appearedAfterReview(to);
    throw err;
  }
  try {
    await rename(from, to);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOTEMPTY' || code === 'EEXIST') throw appearedAfterReview(to);
    // rmdir refuses a directory someone has since written into, so this
    // only ever removes the empty reservation.
    await rmdir(to).catch(() => {});
    throw err;
  }
}

/**
 * A freshly extracted tree is what Defender and the Search indexer open, and
 * a handle inside it fails a directory rename with EPERM for a few
 * milliseconds. EPERM is also how Windows refuses a destination that exists,
 * so every failure checks the destination before deciding to wait.
 */
async function renameRetryingWindowsLocks(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      if (await lexists(to)) throw appearedAfterReview(to);
      const code = (err as NodeJS.ErrnoException).code;
      const transient = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!transient || attempt === 6) throw err;
      await sleep(10 * 2 ** (attempt - 1));
    }
  }
}

function appearedAfterReview(target: string): Error {
  return new Error(`refusing to overwrite ${target}; it appeared after the restore review`);
}

function lexists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/** Copy without ever replacing anything; false when the name is taken. */
export async function placeFile(source: string, destination: string): Promise<boolean> {
  if (
    await lstat(destination).then(
      () => true,
      () => false,
    )
  )
    return false;
  try {
    await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    // The name was free a moment ago, so a partial copy is ours to remove.
    await rm(destination, { force: true }).catch(() => {});
    throw err;
  }
}
