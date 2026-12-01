/**
 * What a read of a missing artifact answers. It names `list_artifacts` only
 * when this session has it: a pull-request-review report step without the
 * tool was told to call it, guessed five more paths instead, and its turn
 * was aborted (2026-12-01, every MLX run of the benchmark).
 */
export function artifactNotFoundText(path: string, canList: boolean): string {
  return canList
    ? `Artifact "${path}" not found. Call list_artifacts to see what's available.`
    : `Artifact "${path}" not found. Stop guessing: read only paths that appear exactly in your instructions or in a file you have already read.`;
}
