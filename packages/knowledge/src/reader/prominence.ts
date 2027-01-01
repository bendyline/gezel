/**
 * How much there is to say about a document, as a stand-in for how well known
 * its subject is. Catalogs carry no measure of prominence yet, and "the places
 * on this map" needs one: downtown Seattle alone has over 900 articles.
 *
 * The estimate reads what every catalog already stores: the size of the body,
 * and how many other names the document goes by. It orders the documents of an
 * area sensibly (Pike Place Market ahead of a parking garage) and knows
 * nothing else: a radio station with a long history ranks beside a landmark.
 * Values run from 0 to 1 and are comparable between catalogs.
 */

/** Markdown compresses to about this share of its size with brotli. */
const BROTLI_RATIO = 0.4;
/** A body of this many compressed bytes adds the first step. */
const BODY_STEP_BYTES = 256;
/** A 64 KiB article with a dozen names reaches the top of the scale. */
const SCALE = 10;

export function estimateProminence(document: {
  bodyBytes: number;
  bodyCodec: string;
  aliases: number;
}): number {
  const bytes = document.bodyBytes * (document.bodyCodec === 'br' ? 1 : BROTLI_RATIO);
  const score =
    Math.log2(1 + Math.max(0, bytes) / BODY_STEP_BYTES) +
    0.5 * Math.log2(1 + Math.max(0, document.aliases));
  return Math.round(Math.min(1, score / SCALE) * 10_000) / 10_000;
}
