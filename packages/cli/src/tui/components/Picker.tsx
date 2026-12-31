import { Box, Text, useInput } from 'ink';
import { type JSX, useState } from 'react';

export interface PickerItem {
  label: string;
  value: string;
  hint?: string;
  /**
   * Optional group this item belongs to. A dim header is drawn above the first
   * visible item of each run. Headers are pure decoration — they are not list
   * entries, so selection and the scroll window still index over items alone.
   */
  section?: string;
}

function matching(items: ReadonlyArray<PickerItem>, filter: string): ReadonlyArray<PickerItem> {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    const text = [item.label, item.hint, item.value].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * Modal list selector used by `/project`, `/gezel`, `/model`, and `/task`. Arrow keys
 * move, Enter selects, Esc cancels. Rendered as an overlay above the feed;
 * owns keyboard focus while open (the prompt input is disabled).
 */
export function Picker(props: {
  title: string;
  items: ReadonlyArray<PickerItem>;
  initialValue?: string;
  /** Bound long inventories to the terminal while keeping every item reachable. */
  windowSize?: number;
  /** Typing narrows the list; Esc clears what was typed before it closes. */
  filterable?: boolean;
  onSelect: (value: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const { title, initialValue, windowSize, filterable = false, onSelect, onCancel } = props;
  const [index, setIndex] = useState(() => {
    const initialIndex = initialValue
      ? props.items.findIndex((item) => item.value === initialValue)
      : -1;
    return Math.max(initialIndex, 0);
  });
  const [filter, setFilter] = useState('');
  const items = matching(props.items, filter);
  const narrow = (next: string) => {
    setFilter(next);
    setIndex(0);
  };
  const visibleCount = Math.max(1, Math.min(windowSize ?? items.length, items.length || 1));
  const start = Math.min(
    Math.max(0, index - Math.floor(visibleCount / 2)),
    Math.max(0, items.length - visibleCount),
  );
  const visibleItems = items.slice(start, start + visibleCount);

  useInput((input, key) => {
    if (key.escape) {
      if (filter) narrow('');
      else onCancel();
      return;
    }
    if (key.upArrow) {
      setIndex((i) => (i <= 0 ? Math.max(items.length - 1, 0) : i - 1));
      return;
    }
    if (key.downArrow) {
      setIndex((i) => (i >= items.length - 1 ? 0 : i + 1));
      return;
    }
    if (key.return) {
      const chosen = items[index];
      if (chosen) onSelect(chosen.value);
      return;
    }
    if (!filterable) return;
    if (key.backspace || key.delete) narrow(filter.slice(0, -1));
    else if (input && !key.ctrl && !key.meta && !key.tab) narrow(filter + input);
  });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
      <Text bold color="cyan">
        {title}
      </Text>
      {filter ? <Text>Search: {filter}</Text> : null}
      {items.length === 0 ? (
        <Text dimColor>{filter ? '(nothing matches)' : '(nothing to choose)'}</Text>
      ) : (
        <>
          {start > 0 ? <Text dimColor> ↑ {start} more</Text> : null}
          {visibleItems.map((item, offset) => {
            const itemIndex = start + offset;
            const previousSection = offset === 0 ? undefined : visibleItems[offset - 1]?.section;
            const showSection = item.section !== undefined && item.section !== previousSection;
            return (
              <Box key={item.value} flexDirection="column">
                {showSection ? <Text dimColor>{item.section}</Text> : null}
                <Text color={itemIndex === index ? 'green' : undefined}>
                  {itemIndex === index ? '❯ ' : '  '}
                  {item.label}
                  {item.hint ? <Text dimColor> — {item.hint}</Text> : null}
                </Text>
              </Box>
            );
          })}
          {start + visibleItems.length < items.length ? (
            <Text dimColor> ↓ {items.length - start - visibleItems.length} more</Text>
          ) : null}
        </>
      )}
      <Text dimColor>
        {filterable ? 'Type to search · ' : ''}↑/↓ move · Enter select · Esc{' '}
        {filter ? 'clear' : 'cancel'}
      </Text>
    </Box>
  );
}
