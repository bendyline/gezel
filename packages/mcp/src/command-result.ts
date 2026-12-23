export function commandResultIsError(result: {
  ok: boolean;
  approvalPending?: boolean;
}): boolean {
  return !result.ok && result.approvalPending !== true;
}

/**
 * The reason behind a failure whose own text misleads. The sandbox turns
 * `node:sqlite` off (it can open any path on the machine), and Node then says
 * the module does not exist: a SQL task spent half its run looking for another
 * Node, a `sqlite3` binary and a package to install (2026-12-22).
 */
export function commandFailureHint(
  result: { ok: boolean; stderr: string },
  toolIsAuthorized: (name: string) => boolean = () => false,
): string | null {
  if (result.ok) return null;
  if (/No such built-in module: node:sqlite\b/.test(result.stderr)) {
    const why =
      'why: `node:sqlite` is switched off in the script sandbox, so a script here cannot open a SQLite database, and no change to the script turns it on.';
    return toolIsAuthorized('run_sql')
      ? `${why} Use \`run_sql\`: \`load\` the schema and data files and run the query with \`file\` or \`sql\`.`
      : `${why} Check the work by reading the schema and data instead, and say plainly that it was not run.`;
  }
  return null;
}
