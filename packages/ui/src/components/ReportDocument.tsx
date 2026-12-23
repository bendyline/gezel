import { parseGezelHref } from '@bendyline/gezel';
import { LinearDocView } from '@bendyline/squisq-react';
import { markdownToDoc } from '@bendyline/squisq/doc';
import { parseMarkdown } from '@bendyline/squisq/markdown';
import { type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { useEffectiveTheme } from '../theme.js';
import { gezelReadingSurfaceForMode, gezelReportThemeForMode } from './chat-theme.js';
import { makeReportActionFenceRenderers } from './report-actions/ReportActionFence.js';

/** Squisq blocks unknown link schemes; `gezel-nav:` links open in place, so they may render. */
const FILE_LINK_SCHEMES = ['gezel-nav'] as const;

/** Inline code that names a file: a path with an extension and no spaces or scheme. */
export function looksLikeFilePath(text: string): boolean {
  return text.length < 300 && !text.includes('://') && /^[^\s`'"]+\.[A-Za-z0-9]{1,10}$/.test(text);
}

/** A link to a project file: `gezel-nav:` or a plain relative path. */
function fileFromHref(href: string): { path: string; line?: number } | null {
  const parsed = parseGezelHref(href);
  if (parsed?.kind === 'file') return { path: parsed.path, line: parsed.line };
  if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
    return null;
  }
  try {
    return { path: decodeURIComponent(href.replace(/^\.\//, '')) };
  } catch {
    return null;
  }
}

/**
 * A report from a project's artifacts drawer, read in place: rendered with
 * the report theme, its suggested actions live, and — given `onOpenPath` —
 * every file it names (a `gezel-nav:` link, a relative link, or a path in
 * inline code) opening that file instead of navigating away.
 */
export function ReportDocument({
  projectId,
  path,
  onOpenPath,
  onOpenUrl,
  transformContent,
  className,
}: {
  projectId: string;
  path: string;
  onOpenPath?: (path: string, line?: number) => void;
  /**
   * A web link was clicked. Return true when it was handled in place (a
   * saved copy of that page opened); otherwise the link opens as usual.
   */
  onOpenUrl?: (url: string) => boolean;
  /** Change the text before it renders (drop a section shown elsewhere). */
  transformContent?: (content: string) => string;
  className?: string;
}) {
  // The app's theme: without a surface of its own Squisq follows the computer's.
  const mode = useEffectiveTheme();
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setContent(null);
    setError(null);
    let cancelled = false;
    api
      .readProjectArtifact(projectId, path)
      .then((res) => {
        if (!cancelled) setContent(res.content);
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, path]);

  // transformContent is a view-level constant; re-rendering on its identity would re-parse for nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const doc = useMemo(() => {
    if (content === null) return null;
    try {
      const text = transformContent ? transformContent(content) : content;
      return markdownToDoc(parseMarkdown(text), { articleId: `report:${path}` });
    } catch {
      return null;
    }
  }, [content, path]);

  const fenceRenderers = useMemo(
    () => makeReportActionFenceRenderers({ projectId, reportPath: path }),
    [projectId, path],
  );

  // Paths in inline code become keyboard-reachable links. The document
  // renders its blocks after this component commits, so watch for them.
  useEffect(() => {
    const root = body.current;
    if (!onOpenPath || !root) return;
    const mark = () => {
      for (const code of root.querySelectorAll('code:not(.report-document-path)')) {
        if (code.closest('pre') || !looksLikeFilePath(code.textContent?.trim() ?? '')) continue;
        code.classList.add('report-document-path');
        code.setAttribute('role', 'link');
        code.setAttribute('tabindex', '0');
      }
    };
    mark();
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(mark);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [onOpenPath]);

  const open = (target: EventTarget, event: MouseEvent | KeyboardEvent): void => {
    if (!(target instanceof Element)) return;
    const anchor = target.closest('a');
    const href = anchor?.getAttribute('href') ?? '';
    if (anchor && onOpenUrl && /^https?:\/\//i.test(href) && onOpenUrl(href)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!onOpenPath) return;
    if (anchor) {
      const file = fileFromHref(anchor.getAttribute('href') ?? '');
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      onOpenPath(file.path, file.line);
      return;
    }
    const code = target.closest('code');
    const text = code?.textContent?.trim() ?? '';
    if (code && !code.closest('pre') && looksLikeFilePath(text)) {
      event.preventDefault();
      onOpenPath(text);
    }
  };

  return (
    <div
      ref={body}
      className={className ? `report-document ${className}` : 'report-document'}
      aria-busy={content === null && error === null}
      onClickCapture={(e) => open(e.target, e)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') open(e.target, e);
      }}
    >
      {doc ? (
        <LinearDocView
          doc={doc}
          theme={gezelReportThemeForMode(mode)}
          surface={gezelReadingSurfaceForMode(mode)}
          thinMargins
          imageDisplayMode="thumbnail"
          fenceRenderers={fenceRenderers}
          // Only where a click is caught: otherwise the browser would follow the scheme.
          {...(onOpenPath ? { linkSchemes: FILE_LINK_SCHEMES } : {})}
        />
      ) : error ? (
        <p className="error small">{error}</p>
      ) : null}
    </div>
  );
}
