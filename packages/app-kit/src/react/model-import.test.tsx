import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiModelReview } from '../port/library.js';
import { type FakeImports, createFakeModelLibrary } from '../testing/fake-library.js';
import { type ModelLibraryMode, ModelLibraryView } from './model-library.js';

afterEach(cleanup);

const GB = 1024 ** 3;
const review = (more: Partial<AiModelReview> = {}): AiModelReview => ({
  id: 'r1',
  label: 'Tiny Writer',
  source: 'huggingface',
  author: 'someone',
  license: 'mit',
  engine: 'llama-cpp',
  choices: [
    { id: 'q4.gguf', quantization: 'Q4_K_M', bytes: 4 * GB, fit: null },
    { id: 'q8.gguf', quantization: 'Q8_0', bytes: 8 * GB, fit: null },
  ],
  choice: 'q4.gguf',
  downloadBytes: 4 * GB,
  checks: [
    { status: 'pass', title: 'Engine support', detail: 'It runs.' },
    { status: 'warn', title: 'Tools', detail: 'It may not call tools.' },
  ],
  blocked: false,
  isHere: false,
  catalogModel: null,
  ...more,
});

async function open(imports?: FakeImports, mode: ModelLibraryMode = 'advanced') {
  const library = createFakeModelLibrary([], imports);
  const view = render(
    <ModelLibraryView library={library} mode={mode} chosenId={null} onChoose={() => {}} />,
  );
  const add = screen.getByRole('button', { name: 'Add model…' });
  await waitFor(() => expect(add).toHaveProperty('disabled', false));
  fireEvent.click(add);
  const dialog = within(screen.getByRole('dialog'));
  return { library, dialog, view };
}
const tab = (name: string) => screen.getByRole('tab', { name });

describe('where a model can come from', () => {
  it('asks only in advanced mode, and only where the app offers it', async () => {
    const { dialog } = await open({ review: () => review() });
    expect(dialog.getAllByRole('tab').map(({ textContent }) => textContent)).toEqual([
      'Catalog',
      'Hugging Face',
    ]);
    cleanup();
    expect((await open({ review: () => review() }, 'simple')).dialog.queryByRole('tab')).toBeNull();
    cleanup();
    expect((await open()).dialog.queryByRole('tab')).toBeNull();
  });

  it('follows the arrow keys', async () => {
    await open({ review: () => review(), files: null });
    fireEvent.keyDown(tab('Catalog'), { key: 'ArrowLeft' });
    expect(tab('File').getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab('File'));
  });
});

describe('a model from Hugging Face', () => {
  const look = async (imports: FakeImports) => {
    const opened = await open(imports);
    fireEvent.click(tab('Hugging Face'));
    const field = opened.dialog.getByRole('textbox', { name: 'Link or name' });
    fireEvent.change(field, { target: { value: ' someone/tiny ' } });
    fireEvent.click(opened.dialog.getByRole('button', { name: 'Look' }));
    const card = within(await opened.dialog.findByRole('region', { name: 'Tiny Writer' }));
    return { ...opened, card };
  };

  it('is looked at first, shows what to know, and is downloaded only then', async () => {
    const { library, card, dialog } = await look({ review: () => review() });
    expect(library.calls).toEqual(['review someone/tiny']);
    expect(card.getByText(/It may not call tools/)).toBeTruthy();
    expect(card.getByText('Passed 1 of 2 checks')).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'Download 4.0 GB' }));
    expect(await dialog.findByText('Tiny Writer is in your list of models now.')).toBeTruthy();
    expect(library.calls.at(-1)).toBe('accept r1');
  });

  it('is looked at again for another download of it', async () => {
    const { library, card } = await look({
      review: (_reference, choice) => review({ choice: choice ?? 'q4.gguf' }),
    });
    fireEvent.change(card.getByRole('combobox'), { target: { value: 'q8.gguf' } });
    await waitFor(() => expect(library.calls.at(-1)).toBe('review someone/tiny q8.gguf'));
  });

  it('cannot be added when a check failed', async () => {
    const failed = { status: 'fail' as const, title: 'Chat model', detail: 'It has no tokenizer.' };
    const { card } = await look({ review: () => review({ blocked: true, checks: [failed] }) });
    expect(card.getByText(/It has no tokenizer/)).toBeTruthy();
    expect(card.getByRole('button', { name: /^Download/ })).toHaveProperty('disabled', true);
  });

  it('gives way to the same model in the catalog', async () => {
    const catalogModel = { id: 'llama-cpp:tiny', label: 'Tiny (1B, Q4)' };
    const { library, card } = await look({ review: () => review({ catalogModel }) });
    fireEvent.click(card.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(library.calls.at(-1)).toBe('add llama-cpp:tiny'));
    expect(tab('Catalog').getAttribute('aria-selected')).toBe('true');
  });

  it('says why it could not be looked at', async () => {
    const { dialog, library } = await open({ review: () => review() });
    const refusal = { code: 'invalid-request', message: 'That repository has no GGUF.' } as const;
    if (library.imports) library.imports.review = async () => ({ ok: false, error: refusal });
    fireEvent.click(tab('Hugging Face'));
    fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'a/b' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Look' }));
    expect((await dialog.findByRole('alert')).textContent).toBe(refusal.message);
  });
});

describe('a model from files', () => {
  const file = review({ id: 'f1', source: 'file', choices: [], choice: 'a.gguf' });

  it('is copied in, looked at and added', async () => {
    const { library, dialog } = await open({ review: () => review(), files: file });
    fireEvent.click(tab('File'));
    fireEvent.click(dialog.getByRole('button', { name: 'Choose files…' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'Add this model' }));
    await dialog.findByText('Tiny Writer is in your list of models now.');
    expect(library.calls).toEqual(['pick files', 'accept f1']);
  });

  it('leaves no copy behind when the person changes their mind', async () => {
    const { library, dialog, view } = await open({ review: () => review(), files: file });
    fireEvent.click(tab('File'));
    fireEvent.click(dialog.getByRole('button', { name: 'Choose files…' }));
    await dialog.findByRole('button', { name: 'Add this model' });
    view.unmount();
    expect(library.calls).toEqual(['pick files', 'discard f1']);
  });

  it('stays as it is when the picker is closed', async () => {
    const { library, dialog } = await open({ review: () => review(), files: null });
    fireEvent.click(tab('File'));
    fireEvent.click(dialog.getByRole('button', { name: 'Choose files…' }));
    await waitFor(() => expect(library.calls).toEqual(['pick files']));
    expect(dialog.queryByRole('region')).toBeNull();
    expect(dialog.queryByRole('alert')).toBeNull();
  });
});
