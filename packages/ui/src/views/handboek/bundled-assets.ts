import gezelMarkUrl from '../../assets/gezel-mark.png';

/**
 * Brand images referenced by curated articles as `../assets/<name>`
 * (file-relative, so the markdown reads on GitHub and passes the repo
 * link checker) — the same paths the static-site export serves by
 * copying the content tree's `assets/` folder. In-app they resolve to
 * the already-bundled originals so no HTTP round-trip (or new service
 * route) is needed. Keyed content-root-relative; leading `../` segments
 * are stripped before lookup, mirroring the exporter's rewrite.
 *
 * Kept apart from the Help media provider, which renders figures with
 * `react-dom/server`: Home shows a Help article through this file alone and
 * should not load a server renderer to do it.
 */
const BUNDLED_ASSETS: Record<string, string> = {
  'assets/gezel-mark.png': gezelMarkUrl,
};

/** The bundled URL for a curated article's brand image, or undefined. */
export function bundledAssetUrl(relPath: string): string | undefined {
  return BUNDLED_ASSETS[relPath.replace(/^(\.\.?\/)+/, '')];
}

/**
 * Point curated markdown's brand images at the bundled originals before
 * the doc is built. `resolveUrl` answers the same paths, but squisq's
 * `useMediaUrl` paints the unresolved relative path first and swaps in
 * the provider's answer a microtask later — long enough for the browser
 * to request `/assets/<name>`, which no service route serves (404 in the
 * console on every Handboek open). Rewriting up front means the first
 * paint is already correct. Only the image target changes, so block
 * structure — and the narration segments aligned to it — is untouched.
 */
export function inlineBundledAssets(markdown: string): string {
  return markdown.replace(/(!\[[^\]]*\]\()([^)\s]+)/g, (match, prefix: string, target: string) => {
    const bundled = bundledAssetUrl(target);
    return bundled ? `${prefix}${bundled}` : match;
  });
}
