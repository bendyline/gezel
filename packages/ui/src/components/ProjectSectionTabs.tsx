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

/**
 * The same section names and navigation on desktop and narrow project
 * surfaces. Work, Files and Ask lead; every other section follows them, and
 * whatever the row has no room for moves into its "…" menu.
 */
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
  const work =
    items.find((i) => i.value === 'output') ??
    items.find((i) => i.value === 'map') ??
    items.find((i) => i.value === 'tasks');
  const files = items.find((i) => i.value === 'files');
  const ask = items.find((i) => i.value === 'chat');
  const main = [work, files, ask].filter((i): i is ProjectSectionTab => !!i);
  const other = items.filter((i) => !main.includes(i));

  return (
    <div className={`project-section-tabs${compact ? ' is-compact' : ''}`}>
      <Tabs.Root value={value} onValueChange={onValueChange}>
        <FittedTabsList
          ariaLabel="Project sections"
          value={value}
          onPreload={onPreload}
          overflowMenu={{ label: 'More sections', onSelect: onValueChange }}
          items={[...main, ...other].map((item) => ({
            ...item,
            label:
              item === work
                ? item.value === 'map' && item.label !== 'Overview'
                  ? item.label
                  : 'Work'
                : item === ask
                  ? 'Ask'
                  : item.label,
            testId: `project-tab-${item.value}`,
          }))}
        />
      </Tabs.Root>
    </div>
  );
}
