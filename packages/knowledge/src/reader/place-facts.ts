/**
 * What a catalog's producer says about the place a document describes: how
 * well known it is, what kind of place, whether its subject calls for care, and
 * whether its point is the place itself or only the middle of an area.
 *
 * The format has no typed fields for these yet (docs/decisions/0052). Until it
 * does, they are read from one named entry of the otherwise opaque document
 * metadata, `meta.place`, as a regional catalog writes it:
 *
 *   "place": { "prominence": 0.82, "kind": "museum", "precision": "spot" }
 *
 * A catalog without the entry has no facts, and `prominence` is estimated
 * (prominence.ts). Metadata is a producer's own, so each field is checked for
 * itself and a malformed one is as good as absent.
 */

import { KNOWLEDGE_ID_PATTERN } from '@bendyline/gezk';

export interface PlaceFacts {
  /** 0 to 1, comparable between catalogs. */
  prominence?: number;
  /** The producer's word for what it is: `museum`, `park`, `bridge`. */
  kind?: string;
  /** Why a reader may want warning, or an app may want to leave it out: `tragedy`. */
  advisories?: string[];
  /** `area` when the point is only the middle of something larger, or shared by default. */
  precision?: 'spot' | 'area';
}

const MAX_ADVISORIES = 8;

export function placeFacts(place: unknown): PlaceFacts {
  if (place === null || typeof place !== 'object') return {};
  const { prominence, kind, advisories, precision } = place as Record<string, unknown>;
  // An empty list is an answer too: somebody looked and found nothing. A list
  // with nothing readable in it is not.
  const words = Array.isArray(advisories)
    ? [
        ...new Set(
          advisories.filter((word) => typeof word === 'string' && KNOWLEDGE_ID_PATTERN.test(word)),
        ),
      ]
    : [];
  const looked = Array.isArray(advisories) && (words.length > 0 || advisories.length === 0);
  return {
    ...(typeof prominence === 'number' && prominence >= 0 && prominence <= 1 ? { prominence } : {}),
    ...(typeof kind === 'string' && KNOWLEDGE_ID_PATTERN.test(kind) ? { kind } : {}),
    ...(looked ? { advisories: words.slice(0, MAX_ADVISORIES) as string[] } : {}),
    ...(precision === 'spot' || precision === 'area' ? { precision } : {}),
  };
}
