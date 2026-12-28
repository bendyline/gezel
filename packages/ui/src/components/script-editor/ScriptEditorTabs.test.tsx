import type { ScriptMeta } from '@bendyline/gezel';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

/** What typing in the Script tab does. */
let typeScript: (source: string) => void = () => {};

vi.mock('./ScriptCodeEditor.js', async () => {
  const React = await import('react');
  return {
    ScriptCodeEditor: React.forwardRef(function MockCodeEditor(
      { onChangeContent }: { onChangeContent?: (source: string) => void },
      ref,
    ) {
      typeScript = (source) => onChangeContent?.(source);
      React.useImperativeHandle(ref, () => ({
        getValue: () => '',
        setValue: () => {},
        collapsePreamble: () => {},
        revealLine: () => {},
        setServerDiagnostics: () => {},
      }));
      return <div data-testid="code" />;
    }),
  };
});
vi.mock('./ScriptMetaForm.js', () => ({
  ScriptMetaForm: ({
    value,
    onChange,
  }: {
    value: { description: string };
    onChange: (next: unknown) => void;
  }) => (
    <>
      <output>{value.description}</output>
      <button
        type="button"
        onClick={() => onChange({ ...value, description: 'Counts every open task.' })}
      >
        Change description
      </button>
    </>
  ),
}));

const { ScriptEditorTabs } = await import('./ScriptEditorTabs.js');

const META: ScriptMeta = {
  name: 'count-tasks',
  description: 'Counts the open tasks.',
  requires: [],
} as ScriptMeta;

describe('ScriptEditorTabs', () => {
  // With no semicolon after the meta block, a form edit replaced the script
  // body along with it, and the next save wrote the loss to disk.
  it('keeps the script when Properties are edited in a file without semicolons', async () => {
    const body =
      "const input = gezel.input\ngezel.log('counting', input)\ngezel.output({ ok: true })";
    const source = `import { defineScript, gezel } from '@bendyline/gezel-sdk'

export const meta = defineScript({
  name: 'count-tasks',
  description: 'Counts the open tasks.',
  requires: [],
})

${body}
`;
    const onChangeContent = vi.fn();
    render(
      <ScriptEditorTabs
        projectId="default"
        scriptName="count-tasks"
        initialSource={source}
        initialMeta={META}
        onChangeContent={onChangeContent}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('tab', { name: 'Properties' }));
    await user.click(screen.getByRole('button', { name: 'Change description' }));

    const saved = onChangeContent.mock.lastCall?.[0] as string;
    expect(saved).toContain("description: 'Counts every open task.'");
    expect(saved.endsWith(`});\n\n${body}\n`)).toBe(true);
  });

  it('offers no form when the meta shares its statement with other code', () => {
    render(
      <ScriptEditorTabs
        projectId="default"
        scriptName="count-tasks"
        initialSource={"export const meta = { name: 'count-tasks' }, limit = 3;\n"}
        initialMeta={META}
      />,
    );
    expect(screen.getByRole('tab', { name: 'Properties' })).toBeDisabled();
  });

  // The tab went by the text it opened with, so it stayed off until the script
  // was closed and opened again.
  it.each([
    ['broken', "export const meta = defineScript({ name: 'count-tasks', description: });\n"],
    ['missing', "gezel.log('no setup block yet');\n"],
  ])('offers the form again once a %s setup block is fixed', async (_state, broken) => {
    const fixed =
      "export const meta = defineScript({ name: 'count-tasks', description: 'Counts late tasks.', requires: [] });\n";
    render(
      <ScriptEditorTabs projectId="default" scriptName="count-tasks" initialSource={broken} />,
    );
    const tab = screen.getByRole('tab', { name: 'Properties' });
    expect(tab).toBeDisabled();
    act(() => typeScript(fixed));
    expect(tab).toBeEnabled();
    await userEvent.setup().click(tab);
    expect(screen.getByRole('status')).toHaveTextContent('Counts late tasks.');

    // Broken again after that, the form goes by the text as it is now.
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Script' }));
    act(() => typeScript(broken));
    await userEvent.setup().click(tab);
    expect(tab).toBeDisabled();
    act(() => typeScript(fixed.replace('late', 'done')));
    expect(tab).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent('Counts done tasks.');
  });
});
