import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { Activity } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Worker routing has nothing to do with the editor's lifecycle, and its entry
// points are slow to transform (see monaco-base.test.ts).
vi.mock('../squisq-monaco-workers.js', () => ({}));

Object.defineProperty(document, 'queryCommandSupported', {
  configurable: true,
  value: () => false,
});

// Transformed while Vitest collects the file, not inside a test's timeout.
const { EditorShell } = await import('@bendyline/squisq-editor-react');
const squisqMonaco = await import('@bendyline/squisq-editor-react/monaco');

const CSV = 'region,units\nNorth,120\nSouth,98';

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    // jsdom draws nothing; every other canvas call Monaco makes is a no-op.
    value: () =>
      new Proxy({ measureText: () => ({ width: 8 }) } as Record<PropertyKey, unknown>, {
        get: (target, key) => target[key] ?? (() => undefined),
        set: () => true,
      }),
  });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(cleanup);

function View({ shown, onChange }: { shown: boolean; onChange?: (source: string) => void }) {
  return (
    <Activity mode={shown ? 'visible' : 'hidden'}>
      <EditorShell
        initialMarkdown={CSV}
        fileName="sales.csv"
        height="100%"
        showPlayTab={false}
        {...(onChange ? { onChange } : { readOnly: true })}
      />
    </Activity>
  );
}

/** The live code editor, once there is exactly one on the page and it is wired up. */
async function liveEditor() {
  const editor = await waitFor(
    () => {
      const editors = squisqMonaco.editor.getEditors();
      expect(editors).toHaveLength(1);
      expect(editors[0]!.getModel()).not.toBeNull();
      return editors[0]!;
    },
    { timeout: 20_000 },
  );
  // The editor exists a render before its change listener and mount hook do.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  return editor;
}

// Leaving Home with a CSV open beside the chat, then coming back, blanked the
// whole window in 1.26345 and 1.26362: hiding the view disposed the editor, and
// showing it again called setModel on the disposed one.
describe('a code editor in a kept-alive view', () => {
  it('comes back with its text and position after the view is hidden', async () => {
    const view = render(<View shown />);
    const first = await liveEditor();
    first.setPosition({ lineNumber: 3, column: 2 });

    await act(async () => view.rerender(<View shown={false} />));
    expect(squisqMonaco.editor.getEditors()).toHaveLength(0);

    await act(async () => view.rerender(<View shown />));
    const second = await liveEditor();
    expect(second).not.toBe(first);
    expect(second.getValue()).toBe(CSV);
    expect(second.getPosition()).toMatchObject({ lineNumber: 3, column: 2 });
    expect(screen.queryByText(/disposed/i)).toBeNull();
  }, 60_000);

  it('keeps what was typed, and still reports typing after a return', async () => {
    const onChange = vi.fn();
    const view = render(<View shown onChange={onChange} />);
    const first = await liveEditor();
    act(() => {
      first.executeEdits('test', [
        { range: new squisqMonaco.Range(3, 9, 3, 9), text: '\nEast,75' },
      ]);
    });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`${CSV}\nEast,75`));

    for (const shown of [false, true, false, true]) {
      await act(async () => view.rerender(<View shown={shown} onChange={onChange} />));
    }
    const second = await liveEditor();
    expect(second.getValue()).toBe(`${CSV}\nEast,75`);

    act(() => {
      second.executeEdits('test', [
        { range: new squisqMonaco.Range(4, 8, 4, 8), text: '\nWest,61' },
      ]);
    });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`${CSV}\nEast,75\nWest,61`));
  }, 60_000);
});
