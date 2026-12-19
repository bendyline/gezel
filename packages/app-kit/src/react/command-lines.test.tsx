import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiCommandLine } from '../port/library.js';
import { createFakeModelLibrary } from '../testing/fake-library.js';
import { type ModelLibraryMode, ModelLibraryView } from './model-library.js';

afterEach(cleanup);

const CODEX: AiCommandLine = {
  id: 'codex-cli',
  label: 'Codex',
  company: 'OpenAI',
  state: 'ready',
  problem: null,
  models: [
    { id: 'gpt-a', label: 'GPT A', contextWindow: 262_144, isHere: true },
    { id: 'gpt-b', label: 'GPT B', contextWindow: null, isHere: false },
  ],
};
const CLAUDE: AiCommandLine = {
  id: 'anthropic-cli',
  label: 'Claude Code',
  company: 'Anthropic',
  state: 'missing',
  problem: 'Claude Code is not installed.',
  models: [],
};

async function open(lines?: AiCommandLine[], mode: ModelLibraryMode = 'advanced') {
  const library = createFakeModelLibrary([], undefined, lines);
  render(<ModelLibraryView library={library} mode={mode} chosenId={null} onChoose={() => {}} />);
  const add = screen.getByRole('button', { name: 'Add model…' });
  await waitFor(() => expect(add).toHaveProperty('disabled', false));
  fireEvent.click(add);
  return library;
}
const openTab = () => fireEvent.click(screen.getByRole('tab', { name: 'Command lines' }));

describe('adding a model of a command line', () => {
  it('is offered only in advanced mode, where the app allows it', async () => {
    await open([CODEX], 'simple');
    expect(screen.queryByRole('tab')).toBeNull();
    cleanup();
    await open();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('starts no program until its tab is opened', async () => {
    const library = await open([CODEX, CLAUDE]);
    expect(library.calls).toEqual([]);
    openTab();
    expect(await screen.findByText('Claude Code is not installed.')).toBeTruthy();
    expect(library.calls).toEqual(['look for command lines']);
    // Where the questions go stands beside the button.
    expect(screen.getByText(/goes to OpenAI and counts towards your plan/)).toBeTruthy();
    expect(screen.queryByText(/goes to Anthropic/)).toBeNull();
  });

  it('adds a model, which then says that it runs in the cloud', async () => {
    const library = await open([CODEX]);
    openTab();
    // The first one that is not here yet is picked.
    fireEvent.click(await screen.findByRole('button', { name: 'Add GPT B from Codex' }));
    expect(await screen.findByText('GPT B is in your list of models now.')).toBeTruthy();
    expect(library.calls).toContain('add codex-cli gpt-b');
    fireEvent.change(screen.getByRole('combobox', { name: 'Model of Codex' }), {
      target: { value: 'gpt-a' },
    });
    expect(screen.getByRole('button', { name: 'Add GPT A from Codex' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    const row = within(screen.getByRole('list', { name: 'Models' }));
    expect(row.getByText('GPT B')).toBeTruthy();
    expect(row.getByText('Codex · Runs in the cloud')).toBeTruthy();
  });

  it('shows why a model was not added', async () => {
    const library = await open([CODEX]);
    openTab();
    const add = await screen.findByRole('button', { name: 'Add GPT B from Codex' });
    library.refuseNext({ code: 'invalid-request', message: 'Your plan does not include it.' });
    fireEvent.click(add);
    expect((await screen.findByRole('alert')).textContent).toBe('Your plan does not include it.');
  });
});
