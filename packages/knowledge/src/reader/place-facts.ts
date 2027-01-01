/**
 * What a catalog's producer says about the place a document describes: how
 * well known it is, what kind of place, whether its subject calls for care, and
 * whether its point is the place itself or only the middle of an area.
 *
 * From format 0.9 the first three are fields the specification names
 * (`GEZK_FIELDS`, docs/decisions/0053). Catalogs from before that state them in
 * one named entry of the otherwise opaque document metadata, `meta.place`, which
 * is still the only home of `precision`:
 *
 *   "place": { "prominence": 0.82, "kind": "museum", "precision": "spot" }
 *
 * Each fact is read from the fields first and from the entry after that. A
 * catalog with neither has no facts, and `prominence` is estimated
 * (prominence.ts). Metadata is a producer's own, so each part of it is checked
 * for itself and a malformed one is as good as absent.
 */

import { GEZK_FIELDS, KNOWLEDGE_ID_PATTERN, type KnowledgeFieldValues } from '@bendyline/gezk';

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

/** The facts of one document, from its `meta.place` and its fields. */
export function placeFacts(place: unknown, fields?: KnowledgeFieldValues): PlaceFacts {
  return { ...factsOfMeta(place), ...factsOfFields(fields ?? {}) };
}

/** Values in a catalog's fields were checked when it was built. */
function factsOfFields(fields: KnowledgeFieldValues): PlaceFacts {
  const one = (id: string) => {
    const value = fields[id];
    return Array.isArray(value) ? value[0] : value;
  };
  const prominence = one(GEZK_FIELDS.prominence);
  const kind = one(GEZK_FIELDS.kind);
  const advisories = fields[GEZK_FIELDS.advisories];
  return {
    ...(typeof prominence === 'number' ? { prominence } : {}),
    ...(typeof kind === 'string' ? { kind } : {}),
    ...(Array.isArray(advisories)
      ? { advisories: advisories.slice(0, MAX_ADVISORIES).map(String) }
      : {}),
  };
}

function factsOfMeta(place: unknown): PlaceFacts {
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
