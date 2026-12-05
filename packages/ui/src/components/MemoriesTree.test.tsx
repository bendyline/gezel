import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));

const { MemoriesTree, ProjectMemoriesEditor, UserMemoriesEditor, memoryReadingLine } = await import(
  './MemoriesTree.js'
);
const { api } = await import('../api.js');

/** Edit the text and run the autosave's one-second debounce on a fake clock. */
async function editAndAutosave(editor: HTMLElement, value: string): Promise<void> {
  vi.useFakeTimers();
  fireEvent.change(editor, { target: { value } });
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  vi.useRealTimers();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('MemoriesTree', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(api.listMemoryDays).mockResolvedValue({ days: ['2026-08-04'] });
    vi.mocked(api.readMemorySummary).mockResolvedValue({ content: '' });
    vi.mocked(api.readMemoryLessons).mockResolvedValue({ content: '# Lessons' });
    vi.mocked(api.readMemoryDay).mockResolvedValue({ content: 'Personal memory' });
  });

  it('loads only the selected gezel memory scope', async () => {
    render(<MemoriesTree gezelId="lyudmyla" gezelName="Lyudmyla" />);

    const day = await screen.findByRole('button', { name: '2026-08-04' });
    expect(api.listMemoryDays).toHaveBeenCalledTimes(1);
    expect(api.listMemoryDays).toHaveBeenCalledWith('gezel', 'lyudmyla');
    expect(api.listProjects).not.toHaveBeenCalled();

    fireEvent.click(day);
    const editor = await screen.findByRole('textbox', { name: 'Lyudmyla memory for 2026-08-04' });
    expect(editor).toHaveValue('Personal memory');
    expect(api.readMemoryDay).toHaveBeenCalledWith('gezel', 'lyudmyla', '2026-08-04');

    await editAndAutosave(editor, 'Corrected memory');
    expect(api.updateMemoryDay).toHaveBeenCalledWith(
      'gezel',
      'lyudmyla',
      '2026-08-04',
      'Corrected memory',
    );
  });

  it('says how far memory has read the gezel’s conversations', async () => {
    vi.mocked(api.getMemoryStatus).mockResolvedValue({
      lastReadAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      waitingSessions: 2,
      waitingMessages: 7,
    });
    render(<MemoriesTree gezelId="lyudmyla" gezelName="Lyudmyla" />);
    expect(await screen.findByTestId('memories-reading')).toHaveTextContent(
      'Conversations last read into memory 3 hours ago. 2 are waiting to be read.',
    );
    expect(api.getMemoryStatus).toHaveBeenCalledWith('lyudmyla');
  });

  it('leaves the reading line out against a daemon without the status route', async () => {
    vi.mocked(api.getMemoryStatus).mockRejectedValue(new Error('404'));
    render(<MemoriesTree gezelId="lyudmyla" gezelName="Lyudmyla" />);
    await screen.findByRole('button', { name: '2026-08-04' });
    expect(screen.queryByTestId('memories-reading')).toBeNull();
  });

  it('lets the person write the lessons, saying which lines are kept', async () => {
    render(<MemoriesTree gezelId="lyudmyla" gezelName="Lyudmyla" />);

    fireEvent.click(await screen.findByRole('button', { name: 'lessons' }));
    const editor = await screen.findByRole('textbox', { name: 'Lyudmyla lessons' });
    expect(editor).toHaveValue('# Lessons');
    expect(screen.getByText(/kept exactly as written/)).toBeInTheDocument();

    await editAndAutosave(editor, '## Pinned\n\n- Answer in Dutch.');
    expect(api.writeMemoryLessons).toHaveBeenCalledWith(
      'lyudmyla',
      '## Pinned\n\n- Answer in Dutch.',
    );
  });
});

describe('UserMemoriesEditor', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(api.listMemoryDays).mockResolvedValue({ days: ['2026-10-07'] });
    vi.mocked(api.readMemoryDay).mockResolvedValue({
      content: '## 08:00 [pref]\n\nTea, not coffee.\n',
    });
  });

  it('edits what the crew knows about the person in the shared scope', async () => {
    render(<UserMemoriesEditor />);

    expect(await screen.findByText('About you')).toBeInTheDocument();
    const editor = await screen.findByRole('textbox', { name: 'About you memory for 2026-10-07' });
    expect(api.listMemoryDays).toHaveBeenCalledWith('user', 'user');
    await editAndAutosave(editor, '## 08:00 [pref]\n\nCoffee after all.\n');
    expect(api.updateMemoryDay).toHaveBeenCalledWith(
      'user',
      'user',
      '2026-10-07',
      '## 08:00 [pref]\n\nCoffee after all.\n',
    );
  });
});

describe('ProjectMemoriesEditor', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(api.listMemoryDays).mockResolvedValue({ days: ['2026-08-04'] });
    vi.mocked(api.readMemoryDay).mockResolvedValue({
      content: '## 08:15 [decision]\n\nOriginal project memory.\n',
    });
    vi.mocked(api.updateMemoryDay).mockResolvedValue({ ok: true, indexed: true });
  });

  it('shows project days and autosaves edits to the project scope', async () => {
    render(<ProjectMemoriesEditor projectId="alpha" projectName="Alpha" />);

    expect(await screen.findByRole('heading', { name: 'Memories' })).toBeInTheDocument();
    const editor = await screen.findByRole('textbox', {
      name: 'Alpha memory for 2026-08-04',
    });
    expect(editor).toHaveValue('## 08:15 [decision]\n\nOriginal project memory.\n');

    await editAndAutosave(editor, '## 09:30 [fact]\n\nEdited project memory.\n');
    expect(api.updateMemoryDay).toHaveBeenCalledWith(
      'project',
      'alpha',
      '2026-08-04',
      '## 09:30 [fact]\n\nEdited project memory.\n',
    );
  });
});

describe('memoryReadingLine', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  it('says when nothing has been read', () => {
    expect(memoryReadingLine({ waitingSessions: 0, waitingMessages: 0 }, now)).toBe(
      'No conversation has been read into memory yet.',
    );
    expect(memoryReadingLine({ waitingSessions: 1, waitingMessages: 2 }, now)).toBe(
      'No conversation has been read into memory yet. 1 is waiting to be read.',
    );
  });

  it('says when everything has been read', () => {
    expect(
      memoryReadingLine(
        { lastReadAt: '2026-12-03T12:00:00Z', waitingSessions: 0, waitingMessages: 0 },
        now,
      ),
    ).toBe('Conversations last read into memory yesterday. None are waiting.');
  });
});
