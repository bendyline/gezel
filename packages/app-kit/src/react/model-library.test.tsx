import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiLibraryBuild } from '../port/library.js';
import { createFakeAiHost } from '../testing/fake-host.js';
import { createFakeModelLibrary, fakeLibraryModel } from '../testing/fake-library.js';
import { AiSettings } from './components.js';
import { AiProvider } from './context.js';
import { groupName, plainName } from './model-groups.js';
import { ModelLibraryView, type ModelLibraryViewProps } from './model-library.js';

afterEach(cleanup);

const GB = 1024 ** 3;
const fits = { tier: 'fits' as const, label: 'fits in VRAM', detail: '' };
const tooBig = { tier: 'too-big' as const, label: 'too big', detail: '' };
const build = (id: string, more: Partial<AiLibraryBuild> = {}): AiLibraryBuild => ({
  id,
  engine: id.split(':')[0] ?? '',
  quantization: 'Q4_K_M',
  downloadBytes: 5 * GB,
  fit: fits,
  usable: true,
  problem: null,
  ...more,
});
const writer = fakeLibraryModel({
  id: 'llama-cpp:writer-q4',
  label: 'Writer (9B, Q4)',
  group: 'writer@9b',
  quantization: 'Q4_K_M',
  sizeBytes: 5 * GB,
  fit: fits,
  recommended: true,
  builds: [
    build('llama-cpp:writer-q4'),
    build('mlx:writer-q4', { usable: false, problem: 'MLX needs a Mac with Apple silicon.' }),
  ],
});
const writerQ8 = fakeLibraryModel({
  id: 'llama-cpp:writer-q8',
  label: 'Writer (9B, Q8)',
  group: 'writer@9b',
  quantization: 'Q8_0',
  sizeBytes: 10 * GB,
  fit: fits,
  builds: [build('llama-cpp:writer-q8', { quantization: 'Q8_0', downloadBytes: 10 * GB })],
});
const giant = fakeLibraryModel({
  id: 'ds4:giant',
  label: 'Giant (500B, IQ2_XXS)',
  engine: 'ds4',
  fit: tooBig,
  builds: [build('ds4:giant', { fit: tooBig })],
});
const reader = fakeLibraryModel({
  id: 'llama-cpp:reader',
  label: 'Reader (4B, Q4)',
  state: 'ready',
  sizeBytes: 3 * GB,
  contextWindow: 32_768,
  quantization: 'Q4_K_M',
});

async function show(
  models = [reader, writer, writerQ8, giant],
  props: Partial<ModelLibraryViewProps> = {},
) {
  const library = createFakeModelLibrary(models);
  const onChoose = vi.fn();
  render(<ModelLibraryView library={library} chosenId={null} onChoose={onChoose} {...props} />);
  const add = await screen.findByRole('button', { name: 'Add model…' });
  await waitFor(() => expect(add).toHaveProperty('disabled', false));
  const openDialog = () => {
    fireEvent.click(add);
    return within(screen.getByRole('dialog'));
  };
  return { library, onChoose, openDialog };
}
const rowsOf = (scope: { queryAllByRole: typeof screen.queryAllByRole }) =>
  scope.queryAllByRole('listitem').map((row) => row.querySelector('strong')?.textContent);

describe('the models that are here', () => {
  it('lists those and nothing that is only offered', async () => {
    await show();
    expect(rowsOf(screen)).toEqual(['Reader (4B)']);
    expect(screen.queryByText(/Recommended/)).toBeNull();
  });

  it('shows engine, quantization and window only to those who want to know', async () => {
    await show();
    expect(screen.getByRole('listitem').textContent).not.toMatch(/llama|Q4|tokens/);
    cleanup();
    await show([reader], { mode: 'advanced' });
    expect(screen.getByRole('listitem').textContent).toContain(
      '3.0 GB · llama.cpp · Q4_K_M · reads 32K tokens',
    );
  });

  it('chooses a model, and can let go of it only where the app allows that', async () => {
    const { onChoose } = await show();
    fireEvent.click(screen.getByRole('button', { name: 'Use Reader (4B)' }));
    expect(onChoose).toHaveBeenCalledWith(reader);
    cleanup();
    await show([reader], { chosenId: reader.id });
    expect(screen.getByText('In use')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop using' })).toBeNull();
    // Not removed from under the app.
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });

  it('asks before it removes a model, and says what that frees', async () => {
    const { library } = await show();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Reader (4B)' }));
    expect(library.calls).toEqual([]);
    expect(document.activeElement?.textContent).toBe('Keep');
    fireEvent.click(screen.getByRole('button', { name: 'Remove, and free 3.0 GB' }));
    await waitFor(() => expect(library.calls).toEqual(['remove llama-cpp:reader']));
    expect(await screen.findByText('No models yet.')).toBeTruthy();
  });

  it('follows a download, stops it and continues it', async () => {
    const { library } = await show([writer]);
    fireEvent.click(
      screen.getByRole('button', { name: 'Add recommended model (Writer (9B), 5.0 GB)' }),
    );
    const bar = await screen.findByRole('progressbar', { name: 'Download of Writer (9B)' });
    act(() =>
      library.progress(writer.id, {
        phase: 'downloading',
        bytesDone: GB,
        bytesTotal: 5 * GB,
        percent: 20,
      }),
    );
    expect(bar).toHaveProperty('value', 20);
    expect(screen.getByText('1.0 GB of 5.0 GB, 20%')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the download of Writer (9B)' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Resume the download of Writer (9B)' }),
    );
    await waitFor(() =>
      expect(library.calls).toEqual([
        `add ${writer.id}`,
        `cancel ${writer.id}`,
        `add ${writer.id}`,
      ]),
    );
    act(() => library.finish(writer.id, 'The disk is full.'));
    expect((await screen.findByRole('alert')).textContent).toBe('The disk is full.');
  });

  it('says where a model runs that is not on this computer, or may not be', async () => {
    const elsewhere = { source: 'account' as const, state: 'ready' as const };
    await show([
      fakeLibraryModel({ id: 'a:cloud', runsOn: 'cloud', ...elsewhere }),
      fakeLibraryModel({ id: 'b:lan', runsOn: 'local-network', ...elsewhere }),
      fakeLibraryModel({ id: 'c:who-knows', runsOn: null, ...elsewhere }),
    ]);
    const texts = screen.getAllByRole('listitem').map((row) => row.textContent);
    expect(texts[0]).toContain('Runs in the cloud');
    expect(texts[1]).toContain('Runs on your network');
    expect(texts[2]).toContain('May run outside this computer');
  });

  it('shows why something was refused', async () => {
    const { library } = await show([reader]);
    library.refuseNext({ code: 'rate-limited', message: 'This model is answering.' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove Reader (4B)' }));
    fireEvent.click(screen.getByRole('button', { name: /free/ }));
    expect((await screen.findByRole('alert')).textContent).toBe('This model is answering.');
  });
});

describe('adding a model, simply', () => {
  it('offers each model once, without engines, quantizations or what cannot run', async () => {
    const { library, openDialog } = await show();
    const dialog = openDialog();
    expect(rowsOf(dialog)).toEqual(['Writer (9B)', 'Reader (4B)']);
    expect(dialog.queryByRole('combobox')).toBeNull();
    expect(dialog.getAllByRole('listitem')[0]?.textContent).not.toMatch(/llama|MLX|Q\d/);
    expect(document.activeElement).toBe(dialog.getByRole('searchbox'));
    fireEvent.click(dialog.getByRole('button', { name: 'Download Writer (9B)' }));
    // The recommended download, not the larger one of the same model.
    await waitFor(() => expect(library.calls).toEqual(['add llama-cpp:writer-q4']));
    // The row stays where it is while the model becomes ready.
    act(() => library.finish(writer.id));
    await dialog.findAllByText('Downloaded');
    expect(rowsOf(dialog)).toEqual(['Writer (9B)', 'Reader (4B)']);
  });

  it('finds models by name and says when there are none', async () => {
    const dialog = (await show()).openDialog();
    const search = dialog.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'writ' } });
    expect(rowsOf(dialog)).toEqual(['Writer (9B)']);
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    expect(dialog.getByRole('status').textContent).toBe('No model matches “nothing like it”.');
  });
});

describe('adding a model, with every choice', () => {
  it('offers each engine and quantization, and says why one cannot be chosen', async () => {
    const { library, openDialog } = await show(undefined, { mode: 'advanced' });
    const dialog = openDialog();
    expect(rowsOf(dialog)).toEqual(['Writer (9B)', 'Giant (500B)', 'Reader (4B)']);
    const version = dialog.getByRole('combobox', { name: 'Version of Writer (9B)' });
    const options = within(version).getAllByRole('option') as HTMLOptionElement[];
    expect(options.map(({ textContent, disabled }) => [textContent, disabled])).toEqual([
      ['Q4_K_M · llama.cpp · 5.0 GB · fits in VRAM', false],
      ['Q8_0 · llama.cpp · 10 GB · fits in VRAM', false],
      ['Q4_K_M · MLX · 5.0 GB · MLX needs a Mac with Apple silicon.', true],
    ]);
    fireEvent.change(version, { target: { value: 'llama-cpp:writer-q8' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Download Writer (9B)' }));
    await waitFor(() => expect(library.calls).toEqual(['add llama-cpp:writer-q8']));
    const giantButton = dialog.getByRole('button', { name: 'Download Giant (500B)' });
    expect(giantButton).toHaveProperty('disabled', true);
  });

  it('lets a person add a second version beside the one they have', async () => {
    const { library, openDialog } = await show([{ ...writer, state: 'ready' }, writerQ8], {
      mode: 'advanced',
    });
    const dialog = openDialog();
    expect(dialog.getByText('Downloaded')).toBeTruthy();
    fireEvent.change(dialog.getByRole('combobox', { name: 'Version of Writer (9B)' }), {
      target: { value: writerQ8.id },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Download Writer (9B)' }));
    await waitFor(() => expect(library.calls).toEqual([`add ${writerQ8.id}`]));
  });

  it('says who made a model, and links to its license instead of listing what it can do', async () => {
    const page = 'https://huggingface.co/acme/Writer-9B';
    const made = {
      ...writer,
      maker: 'Acme',
      license: 'Apache 2.0',
      licenseUrl: page,
      contextWindow: 262_144,
      toolTurns: {
        supported: true,
        maxTools: 64,
        transcript: 'wire' as const,
        reliability: 'verified' as const,
      },
    };
    const dialog = (await show([made], { mode: 'advanced' })).openDialog();
    const row = dialog.getByRole('listitem');
    expect(within(row).getByText(/^Made by/).textContent).toBe('Made by Acme · Apache 2.0');
    expect(row.textContent).not.toMatch(/tokens|tools/);
    const link = within(row).getByRole('link', {
      name: 'Apache 2.0, the license of Writer (9B), on Hugging Face',
    });
    expect(link.getAttribute('href')).toBe(page);
    expect(link.getAttribute('rel')).toBe('noreferrer');
  });

  it('narrows the list to one engine', async () => {
    const dialog = (await show(undefined, { mode: 'advanced' })).openDialog();
    fireEvent.change(dialog.getByRole('combobox', { name: 'Engine' }), {
      target: { value: 'ds4' },
    });
    expect(rowsOf(dialog)).toEqual(['Giant (500B)']);
  });

  it("can be drawn in the app's own dialog", async () => {
    const library = createFakeModelLibrary([writer]);
    render(
      <ModelLibraryView
        library={library}
        chosenId={null}
        onChoose={() => {}}
        renderDialog={({ title, children }) => <section aria-label={title}>{children}</section>}
      />,
    );
    const add = screen.getByRole('button', { name: 'Add model…' });
    await waitFor(() => expect(add).toHaveProperty('disabled', false));
    fireEvent.click(add);
    expect(screen.queryByRole('dialog')).toBeNull();
    const own = within(screen.getByRole('region', { name: 'Add a model' }));
    expect(rowsOf(own)).toEqual(['Writer (9B)']);
  });
});

it("draws in an app's AI settings once the app asks for it", async () => {
  const library = createFakeModelLibrary([reader, writer]);
  const info = { id: reader.id, label: 'Reader', local: true, contextWindow: null };
  const host = createFakeAiHost({
    preferences: { enabled: true },
    models: [{ ...info, isDefault: true }],
    library,
  });
  const { rerender } = render(
    <AiProvider host={host}>
      <AiSettings />
    </AiProvider>,
  );
  expect(await screen.findByRole('combobox', { name: 'Model' })).toBeTruthy();
  rerender(
    <AiProvider host={host}>
      <AiSettings models="simple" />
    </AiProvider>,
  );
  expect(await screen.findByText('In use')).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
});

describe('names', () => {
  it('drops what only says how a model was made smaller', () => {
    expect(plainName('Qwen 3.5 (4B, Q4)')).toBe('Qwen 3.5 (4B)');
    expect(plainName('DeepSeek V4 Flash (IQ2_XXS)')).toBe('DeepSeek V4 Flash');
    expect(plainName('Ternary Bonsai 27B (2-bit)')).toBe('Ternary Bonsai 27B');
    expect(plainName('GPT-OSS (20B, MoE, Q4)')).toBe('GPT-OSS (20B, MoE)');
    expect(plainName('Claude')).toBe('Claude');
  });

  it('finds what the downloads of one model share', () => {
    expect(groupName(['Laguna S 2.1 (118B-A8B, Q4)', 'Laguna S 2.1 (118B-A8B, Q6 MLX)'])).toBe(
      'Laguna S 2.1 (118B-A8B)',
    );
    expect(groupName(['DeepSeek V4 Flash (MXFP4)', 'DeepSeek V4 Flash (mixed 2/4-bit)'])).toBe(
      'DeepSeek V4 Flash',
    );
    expect(groupName(['One', 'Other'])).toBe('One');
  });
});
