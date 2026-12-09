/**
 * `GEZEL_UNATTENDED=1`: a daemon that serves runs nobody watches, such as a
 * benchmark container, a CI job, or `gezel run --unattended` when no daemon
 * is running. It does the work it is asked for and starts nothing on its
 * own: no background model calls, no indexing, no downloads, no night work.
 *
 * The profile fills in the existing switches that each stop one of those,
 * and leaves alone any the environment already set, so a caller can still
 * turn one back on. `startService` reads {@link isUnattendedDaemon} for the
 * background loops that have no switch of their own.
 */

export const UNATTENDED_ENV = 'GEZEL_UNATTENDED';

/** The switches the profile sets, each with what it stops. */
export const UNATTENDED_SWITCHES: Readonly<Record<string, string>> = {
  // The Playwright and Chromium install and the first-run model pick.
  GEZEL_SKIP_SYSTEM_BOOTSTRAP: '1',
  // Reading finished conversations into memory: a model call per turn.
  GEZEL_DISABLE_MEMORY_EXTRACTION: '1',
  // The text and image embedders, and the relevance model: loads and downloads.
  GEZEL_DISABLE_EMBEDDINGS: '1',
  GEZEL_DISABLE_IMAGE_EMBEDDINGS: '1',
  GEZEL_DISABLE_RELEVANCE_MODEL: '1',
  // Model summaries of indexed files.
  GEZEL_DISABLE_BACKGROUND_ENRICH: '1',
  // Moving projects to a newer version of their app.
  GEZEL_DISABLE_PROJECT_TYPE_UPGRADES: '1',
};

export function isUnattendedDaemon(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[UNATTENDED_ENV]?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

/**
 * Set each of the profile's switches the environment leaves unset, when the
 * profile is on. Returns the names it set, for the boot log.
 */
export function applyUnattendedProfile(env: NodeJS.ProcessEnv = process.env): string[] {
  if (!isUnattendedDaemon(env)) return [];
  const set: string[] = [];
  for (const [name, value] of Object.entries(UNATTENDED_SWITCHES)) {
    if (env[name] !== undefined) continue;
    env[name] = value;
    set.push(name);
  }
  return set;
}
