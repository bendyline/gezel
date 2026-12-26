export interface StripSourcemapCommentsResult {
  filesChanged: number;
  commentsRemoved: number;
}

export function stripSourcemapCommentsFromBuild(
  root?: string,
): Promise<StripSourcemapCommentsResult>;
