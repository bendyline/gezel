import { useEffect, useRef, useState } from 'react';
import * as Tabs from '../primitives/Tabs.js';
import { type FittedTabMenu, FittedTabsList } from './FittedTabsList.js';
import type { SectionIconName } from './SectionIcon.js';
import '../styles/project-section-tabs.css';

export interface ProjectSectionTab {
  value: string;
  label: string;
  icon: SectionIconName;
  disabled?: boolean;
  /** A tab holding several choices of its own (the Views tab). */
  menu?: FittedTabMenu;
}

/** The same section names and navigation on desktop and narrow project surfaces. */
export function ProjectSectionTabs({
  items,
  value,
  onValueChange,
  onPreload,
  compact = false,
}: {
  items: readonly ProjectSectionTab[];
  value: string;
  onValueChange: (value: string) => void;
  onPreload?: (value: string) => void;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const work =
    items.find((i) => i.value === 'output') ??
    items.find((i) => i.value === 'map') ??
    items.find((i) => i.value === 'tasks');
  const files = items.filter((i) => ['workspace', 'artifacts'].includes(i.value));
  const file =
    files.find((i) => i.value === value) ?? files.find((i) => i.value === 'artifacts') ?? files[0];
  const ask = items.find((i) => i.value === 'chat');
  const main = [work, file, ask].filter((i): i is ProjectSectionTab => !!i);
  const other = items.filter((i) => !main.includes(i) && !files.includes(i));
  const selected = other.find((i) => i.value === value);
  const visible = [...main, ...(expanded ? other : selected ? [selected] : [])];
  const listRef = useRef<HTMLDivElement>(null);
  // Icons fit the row in every layout we ship, but a phone holding every
  // optional section can still overflow; keep the current tab in view then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: selection and layout changes can move the active tab outside the scrollport.
  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [value, compact]);

  return (
    <div ref={listRef} className={`project-section-tabs${compact ? ' is-compact' : ''}`}>
      <Tabs.Root value={value} onValueChange={onValueChange}>
        <FittedTabsList
          ariaLabel="Project sections"
          value={value}
          onPreload={onPreload}
          keepLabels
          items={visible.map((item) => ({
            ...item,
            label:
              item === work
                ? item.value === 'map' && item.label !== 'Overview'
                  ? item.label
                  : 'Work'
                : item === file
                  ? 'Files'
                  : item === ask
                    ? 'Ask'
                    : item.label,
            testId: `project-tab-${item.value}`,
          }))}
        />
      </Tabs.Root>
      {other.length > 0 && (
        <button
          className="gz-key"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Less' : 'More'}
        </button>
      )}
    </div>
  );
}
