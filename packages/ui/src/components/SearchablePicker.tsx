import { Fragment, type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { DropdownChevron, Popover } from '../primitives/index.js';

/** A list longer than this needs searching; a shorter one stays a plain dropdown. */
export const LONG_LIST = 20;

export interface SearchableRow {
  value: string;
  label: string;
  /** Small facts after the name. */
  facts?: readonly string[];
  /** Heading the row sits under. Rows of one group must be next to each other. */
  group?: string | undefined;
  /** Shown on the closed control, when the name alone would not say enough. */
  chosenLabel?: string;
}

/** Rows that hold every typed word, anywhere in what the row shows or in its value. */
export function searchRows(rows: readonly SearchableRow[], query: string): SearchableRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((row) => {
    const text = [row.label, row.group, row.value, ...(row.facts ?? [])].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * Whether the typed text should be offered as the answer itself. Besides when
 * nothing matches, that is when it reads as an ID no row has: an ID is often
 * the start of a longer one, so a match says nothing about what was meant
 * (`anthropic/claude-sonnet-5` beside a listed `anthropic/claude-sonnet-5.5`).
 * A plain word, such as "claude", is a search.
 */
export function offersTypedText(
  rows: readonly SearchableRow[],
  matches: readonly SearchableRow[],
  typed: string,
): boolean {
  if (!typed) return false;
  if (matches.length === 0) return true;
  const wanted = typed.toLowerCase();
  return /^(?=.*[\d/:._-])\S+$/.test(wanted) && !rows.some((r) => r.value.toLowerCase() === wanted);
}

/**
 * A dropdown with a search box, for lists too long to scan. The search box
 * keeps focus while the arrow keys move through the rows below it.
 */
export function SearchablePicker({
  value,
  rows,
  onChange,
  ariaLabel,
  placeholder,
  searchPlaceholder,
  onUseTyped,
  typedLabel,
  note,
  disabled = false,
}: {
  value: string;
  rows: readonly SearchableRow[];
  onChange: (value: string) => void;
  ariaLabel: string;
  /** The closed control's text when `value` is not in the list. */
  placeholder: string;
  searchPlaceholder: string;
  /** Takes what was typed as the answer; see `offersTypedText`. */
  onUseTyped?: (text: string) => void;
  typedLabel?: (text: string) => string;
  /** One line under the list, for what the facts mean. */
  note?: string | undefined;
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const activeRef = useRef<HTMLDivElement | null>(null);
  const matches = useMemo(() => (open ? searchRows(rows, query) : []), [open, rows, query]);
  const chosen = rows.find((row) => row.value === value);
  const typed = query.trim();
  const offersTyped = onUseTyped !== undefined && offersTypedText(rows, matches, typed);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `active` picks which row the ref points at.
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active, open]);

  const changeOpen = (next: boolean) => {
    if (next) {
      setQuery('');
      setActive(
        Math.max(
          0,
          rows.findIndex((row) => row.value === value),
        ),
      );
    }
    setOpen(next);
  };
  const choose = (row: SearchableRow | undefined) => {
    if (row) onChange(row.value);
    else if (offersTyped) onUseTyped(typed);
    else return;
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const last = matches.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(active + 1, last),
      ArrowUp: Math.max(active - 1, 0),
      PageDown: Math.min(active + 8, last),
      PageUp: Math.max(active - 8, 0),
    };
    if (event.key in moves) {
      event.preventDefault();
      setActive(moves[event.key] ?? 0);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(matches[active]);
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="gz-select-trigger"
          aria-label={`${ariaLabel}: ${chosen?.label ?? placeholder}`}
          disabled={disabled}
        >
          <span>{chosen?.chosenLabel ?? chosen?.label ?? placeholder}</span>
          <span className="gz-select-icon" aria-hidden>
            <DropdownChevron />
          </span>
        </button>
      </Popover.Trigger>
      {open && (
        <Popover.Content className="gz-search-picker" align="start" aria-label={ariaLabel}>
          <input
            type="text"
            className="gz-search-picker-input"
            role="combobox"
            aria-label={searchPlaceholder}
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={matches[active] ? `${id}-${active}` : undefined}
            placeholder={searchPlaceholder}
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <div
            id={`${id}-list`}
            className="gz-search-picker-list"
            // biome-ignore lint/a11y/useSemanticElements: a native select cannot be searched or hold the facts.
            role="listbox"
            aria-label={ariaLabel}
            tabIndex={-1}
          >
            {matches.map((row, index) => (
              <Fragment key={`${row.group ?? ''}:${row.value}`}>
                {row.group !== undefined && row.group !== matches[index - 1]?.group && (
                  <div className="gz-select-label" role="presentation">
                    {row.group}
                  </div>
                )}
                {/* biome-ignore lint/a11y/useKeyWithClickEvents: the search box handles the keys for every row. */}
                <div
                  id={`${id}-${index}`}
                  ref={index === active ? activeRef : undefined}
                  // biome-ignore lint/a11y/useSemanticElements: options of the listbox above.
                  role="option"
                  tabIndex={-1}
                  aria-selected={row.value === value}
                  className="gz-select-item gz-search-picker-row"
                  data-highlighted={index === active ? '' : undefined}
                  onPointerMove={() => setActive(index)}
                  onClick={() => choose(row)}
                >
                  <span>{row.label}</span>
                  {row.facts && row.facts.length > 0 && (
                    <span className="model-picker-option-hint">{row.facts.join(' · ')}</span>
                  )}
                </div>
              </Fragment>
            ))}
            {matches.length === 0 && !offersTyped && (
              <p className="gz-search-picker-empty">Nothing matches “{typed}”.</p>
            )}
          </div>
          {offersTyped && (
            <button
              type="button"
              className="gz-search-picker-typed"
              onClick={() => choose(undefined)}
            >
              {typedLabel ? typedLabel(typed) : `Use “${typed}”`}
            </button>
          )}
          {note && matches.length > 0 && <p className="gz-search-picker-note">{note}</p>}
        </Popover.Content>
      )}
    </Popover.Root>
  );
}
