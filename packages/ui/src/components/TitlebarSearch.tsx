import type { UnifiedSearchResult } from '@bendyline/gezel';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { useApiRead } from '../data/index.js';
import { Popover } from '../primitives/index.js';
import { runtimeCapabilities } from '../runtime-capabilities.js';
import type { SavedWork } from '../views/home/RecentWork.js';
import { JobBrief } from './EverydayJobs.js';
import { SearchPalette } from './SearchPalette.js';
import { type EverydayJob, jobs } from './everyday-jobs.js';
import { navigateToTab, openSavedResult, runNavActions } from './nav-actions.js';
import { everydayGroups } from './search-everyday.js';
import { type SearchGroup, flattenGroups, groupResults, resultToActions } from './search-nav.js';
import { openSearchResults, preloadSearchResults } from './search-results-open.js';
import { useInterests } from './useInterests.js';

type SearchMode = 'search' | 'quick-open';

const DEBOUNCE_MS = 150;

/**
 * Rows one kind may occupy in the dropdown. The palette is a glance surface —
 * a corpus that matched twenty-five times has not earned twenty-five of the
 * ~8 rows on screen, and the overflow stays one click away under "See all
 * results".
 */
const PER_GROUP_LIMIT = 5;

function quickOpenShortcut(): { label: string; aria: string } {
  const platform =
    window.__GEZEL__?.platform ??
    (typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent);
  return platform === 'darwin' || /Mac/i.test(platform)
    ? { label: '⌘P', aria: 'Meta+P' }
    : { label: 'Ctrl+P', aria: 'Control+P' };
}

/**
 * Unified search box that lives in the center of the titlebar. Searches across
 * projects (names, files, content), gezels, documents, code symbols, and
 * memories; selecting a result navigates there. Command/Ctrl+P focuses it in
 * quick-open (name/file) mode, Command/Ctrl+K in full-search mode — both via
 * the `gezel:focus-search` event dispatched from `App`.
 */
export function TitlebarSearch({ compact = false }: { compact?: boolean }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [compactSearchActive, setCompactSearchActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sourcesIncomplete, setSourcesIncomplete] = useState(false);
  const [results, setResults] = useState<UnifiedSearchResult[]>([]);
  // The query these results answer, which trails `query` by the debounce.
  // Highlighting off the live box would blink the marks out for a moment on
  // every keystroke, because the rows on screen don't contain the new letter
  // yet.
  const [resultsQuery, setResultsQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const wellRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef<SearchMode>('search');
  const shortcut = quickOpenShortcut();
  const resultsId = useId();
  const paletteOpen = open && query.trim().length > 0;

  const focusInput = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  useEffect(() => {
    if (compactSearchActive) focusInput();
  }, [compactSearchActive, focusInput]);

  const [saved, setSaved] = useState<SavedWork[]>([]);
  const [job, setJob] = useState<EverydayJob>();
  const { areas } = useInterests();
  const full = paletteOpen && modeRef.current !== 'quick-open' && runtimeCapabilities().tasks;
  const projects = useApiRead('listProjects', full && runtimeCapabilities().taskOutputs ? [] : null)
    .data?.projects;
  useEffect(() => {
    if (!projects) return;
    const ctrl = new AbortController();
    const read = async () => {
      const { recentWork } = await import('../views/home/RecentWork.js');
      if (ctrl.signal.aborted) return;
      const recent = await recentWork(12, projects, ctrl.signal, 16);
      if (!ctrl.signal.aborted) setSaved(recent.saved);
    };
    void read().catch(() => {
      /* Ordinary search remains available. */
    });
    return () => {
      ctrl.abort();
      setSaved([]);
    };
  }, [projects]);
  const groups: SearchGroup[] = useMemo(
    () =>
      full
        ? everydayGroups(resultsQuery, results, saved, areas, PER_GROUP_LIMIT)
        : groupResults(results, { perGroupLimit: PER_GROUP_LIMIT }),
    [results, full, resultsQuery, saved, areas],
  );
  const flat = useMemo(() => flattenGroups(groups), [groups]);

  // Debounced fetch; abort the previous in-flight request on each keystroke.
  //
  // Two phases, because they have wildly different costs. The name catalog
  // answers in milliseconds, while the full search waits on the content
  // fan-out — whose first call also pays the embedding model's cold load
  // (measured at ~41s on a fresh install). Showing phase one immediately is
  // what keeps the box from looking dead while phase two runs.
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setResultsQuery('');
      setOpen(false);
      setLoading(false);
      setFailed(false);
      setSourcesIncomplete(false);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      // Mount the palette BEFORE the first request. The popover only exists
      // while `open`, so opening it on the response made "Searching…"
      // unreachable on the very first query — the box silently ignored the
      // user for as long as the request took.
      setLoading(true);
      setFailed(false);
      setSourcesIncomplete(false);
      setOpen(true);
      let namesShown = false;
      try {
        const quick = await api.quickOpen(q, { signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setResults(quick.results);
        setResultsQuery(q);
        setActiveIndex(0);
        namesShown = true;
        if (modeRef.current === 'quick-open') return;
        const full = await api.search(q, { mode: 'full', signal: ctrl.signal });
        if (ctrl.signal.aborted) return;
        setResults(full.results);
        setResultsQuery(q);
        setSourcesIncomplete(full.sourcesIncomplete === true);
        setActiveIndex(0);
      } catch {
        // An abort is the ordinary keystroke path, not a failure. A genuine
        // failure with nothing on screen has to say so — silently leaving an
        // empty palette reads as "no matches", which is a different claim.
        if (!ctrl.signal.aborted && !namesShown) setFailed(true);
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query]);

  // Focus shortcut from App (Command/Ctrl+P or K). Stores the mode and focuses the input.
  useEffect(() => {
    const onFocusSearch = (e: Event) => {
      const detail = (e as CustomEvent<{ mode?: SearchMode }>).detail;
      modeRef.current = detail?.mode ?? 'search';
      window.dispatchEvent(new CustomEvent('gezel:close-header-popovers'));
      if (compact && !compactSearchActive) {
        setCompactSearchActive(true);
      } else {
        focusInput();
      }
      if (query.trim()) setOpen(true);
    };
    window.addEventListener('gezel:focus-search', onFocusSearch);
    return () => window.removeEventListener('gezel:focus-search', onFocusSearch);
  }, [compact, compactSearchActive, focusInput, query]);

  // Cooperative dismissal: close our palette when another header popover opens.
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener('gezel:close-header-popovers', close);
    return () => window.removeEventListener('gezel:close-header-popovers', close);
  }, []);

  const reset = useCallback(() => {
    setOpen(false);
    setQuery('');
    setResults([]);
    inputRef.current?.blur();
    setCompactSearchActive(false);
  }, []);

  // Closing the palette ends the search. The query used to stay in the well,
  // so the next focus reopened stale results for a question already answered.
  const dismiss = useCallback(() => {
    setOpen(false);
    setQuery('');
    setResults([]);
  }, []);

  const pick = useCallback(
    (result: UnifiedSearchResult) => {
      const choice = result.kind === 'task' && jobs.find((j) => result.id === `brief:${j.title}`);
      const row =
        result.kind === 'file' &&
        result.id.startsWith('saved:') &&
        saved[Number(result.id.slice(6))];
      if (choice) setJob(choice);
      else if (row) openSavedResult(row.project.id, row.file, { hideOutput: true });
      else runNavActions(resultToActions(result));
      reset();
    },
    [reset, saved],
  );

  const onInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (flat.length > 0) {
          setOpen(true);
          setActiveIndex((i) => Math.min(i + 1, flat.length - 1));
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
      } else if (e.key === 'Enter') {
        const target = flat[activeIndex];
        if (target) {
          e.preventDefault();
          pick(target);
        }
      } else if (e.key === 'Escape') {
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        } else if (compact && compactSearchActive) {
          e.preventDefault();
          reset();
        } else {
          inputRef.current?.blur();
        }
      }
    },
    [activeIndex, compact, compactSearchActive, dismiss, flat, open, pick, reset],
  );

  return (
    <>
      {job && (
        <JobBrief
          job={job}
          projectId="default"
          close={() => setJob(undefined)}
          created={(task) => {
            setJob(undefined);
            navigateToTab({ kind: 'task', ref: task.ref });
          }}
        />
      )}
      <Popover.Root open={paletteOpen} onOpenChange={(next) => (next ? setOpen(true) : dismiss())}>
        <Popover.Anchor asChild>
          {compact && !compactSearchActive ? (
            <button
              type="button"
              className="titlebar-search-trigger"
              aria-label="Search"
              title="Search"
              onClick={() => {
                modeRef.current = 'search';
                window.dispatchEvent(new CustomEvent('gezel:close-header-popovers'));
                setCompactSearchActive(true);
              }}
            >
              <SearchIcon className="titlebar-search-trigger-icon" />
            </button>
          ) : (
            <div
              ref={wellRef}
              className="titlebar-search"
              data-testid="titlebar-search"
              data-compact-search={compact ? 'active' : undefined}
            >
              <SearchIcon />
              <input
                ref={inputRef}
                type="text"
                className="titlebar-search-input"
                data-testid="titlebar-search-input"
                placeholder="Search projects, files, docs…"
                aria-label="Search"
                aria-keyshortcuts={shortcut.aria}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={paletteOpen}
                aria-controls={paletteOpen && flat.length > 0 ? resultsId : undefined}
                aria-activedescendant={
                  paletteOpen && flat[activeIndex]
                    ? `${resultsId}-option-${activeIndex}`
                    : undefined
                }
                value={query}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onInputKeyDown}
                onFocus={() => {
                  window.dispatchEvent(new CustomEvent('gezel:close-header-popovers'));
                  preloadSearchResults();
                  if (query.trim() && results.length > 0) setOpen(true);
                }}
              />
              {!compact && query === '' && (
                <span className="titlebar-search-shortcut" aria-hidden="true">
                  {shortcut.label}
                </span>
              )}
              {compact && (
                <button
                  type="button"
                  className="titlebar-search-close"
                  aria-label="Close search"
                  title="Close search"
                  onClick={reset}
                >
                  <SearchCloseIcon />
                </button>
              )}
            </div>
          )}
        </Popover.Anchor>
        {query.trim().length > 0 ? (
          <Popover.Content
            className="search-palette-popover"
            // Pinned to the well's left edge, never centered on it. The search
            // well is the header's only shrinkable child, so every status pill
            // that expands or collapses changes its width — and a centered
            // palette slid sideways by half that delta while the user was
            // reading it. The left edge is the one stable coordinate.
            align="start"
            sideOffset={6}
            // Keep keyboard focus in the input while the user arrows the list.
            onOpenAutoFocus={(e) => e.preventDefault()}
            // A click back into the well edits the query; it is not a dismissal.
            onInteractOutside={(e) => {
              if (wellRef.current?.contains(e.target as Node)) e.preventDefault();
            }}
          >
            <SearchPalette
              id={resultsId}
              groups={groups}
              query={resultsQuery}
              activeIndex={activeIndex}
              loading={loading}
              failed={failed}
              sourcesIncomplete={sourcesIncomplete}
              onPick={pick}
              onHover={setActiveIndex}
              onSeeAll={() => {
                const q = query.trim();
                if (!q) return;
                reset();
                openSearchResults(q);
              }}
            />
          </Popover.Content>
        ) : null}
      </Popover.Root>
    </>
  );
}

function SearchIcon({ className = 'titlebar-search-icon' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        d="M7 1.8a5.2 5.2 0 1 0 0 10.4A5.2 5.2 0 0 0 7 1.8zm3.8 8.9 3.4 3.4"
      />
    </svg>
  );
}

function SearchCloseIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="m3.5 3.5 9 9m0-9-9 9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}
