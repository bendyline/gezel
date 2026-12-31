import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SearchablePicker, searchRows } from './SearchablePicker.js';

const ROWS = [
  { value: 'default', label: 'Provider default' },
  { value: 'anthropic/sonnet', label: 'Sonnet', group: 'Recommended', facts: ['$3 in, $15 out'] },
  { value: 'qwen/small:free', label: 'Qwen Small', group: 'Recommended', facts: ['Free'] },
  { value: 'qwen/large', label: 'Qwen Large', group: 'Qwen', facts: ['$1 in, $2 out', 'images'] },
];

function open(over: Partial<Parameters<typeof SearchablePicker>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <SearchablePicker
      value="qwen/large"
      rows={ROWS}
      onChange={onChange}
      ariaLabel="Model"
      placeholder="Provider default"
      searchPlaceholder="Search 3 models"
      {...over}
    />,
  );
  return { onChange, user: userEvent.setup() };
}

describe('searchRows', () => {
  it('matches every typed word against the name, heading, facts and id', () => {
    const found = (query: string) => searchRows(ROWS, query).map((row) => row.value);
    expect(found('qwen free')).toEqual(['qwen/small:free']);
    expect(found('IMAGES')).toEqual(['qwen/large']);
    expect(found('anthropic/')).toEqual(['anthropic/sonnet']);
    expect(found('  ')).toHaveLength(4);
  });
});

describe('SearchablePicker', () => {
  it('opens on the chosen row with the search box ready', async () => {
    const { user } = open();
    await user.click(screen.getByRole('button', { name: 'Model: Qwen Large' }));
    const box = screen.getByRole('combobox', { name: 'Search 3 models' });
    expect(box).toHaveFocus();
    const chosen = screen.getByRole('option', { name: /Qwen Large/ });
    expect(chosen).toHaveAttribute('aria-selected', 'true');
    expect(box).toHaveAttribute('aria-activedescendant', chosen.id);
    expect(within(screen.getByRole('listbox')).getAllByText('Recommended')).toHaveLength(1);
  });

  it('narrows as the person types and picks with the keyboard', async () => {
    const { onChange, user } = open();
    await user.click(screen.getByRole('button', { name: 'Model: Qwen Large' }));
    await user.keyboard('qwen{ArrowDown}');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledWith('qwen/large');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('offers what was typed only when nothing matches it', async () => {
    const onUseTyped = vi.fn();
    const { onChange, user } = open({ onUseTyped });
    await user.click(screen.getByRole('button', { name: 'Model: Qwen Large' }));
    await user.keyboard('qwen');
    expect(screen.queryByRole('button', { name: /^Use/ })).not.toBeInTheDocument();
    await user.keyboard('/brand-new');
    await user.click(screen.getByRole('button', { name: 'Use “qwen/brand-new”' }));
    expect(onUseTyped).toHaveBeenCalledWith('qwen/brand-new');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('says so when nothing matches and nothing can be typed in', async () => {
    const { user } = open();
    await user.click(screen.getByRole('button', { name: 'Model: Qwen Large' }));
    await user.keyboard('zzz');
    expect(screen.getByText('Nothing matches “zzz”.')).toBeInTheDocument();
  });
});
