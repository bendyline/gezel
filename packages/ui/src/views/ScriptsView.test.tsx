import { OFFLINE_RUNTIME_CAPABILITIES } from '@bendyline/gezel';
import type { Project, ScriptInputField, ScriptMeta } from '@bendyline/gezel';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));

const { ScriptsView } = await import('./ScriptsView.js');
const { api } = await import('../api.js');

const PROJECTS: Project[] = [
  { id: 'pj-alpha', name: 'Alpha' } as Project,
  { id: 'pj-beta', name: 'Beta' } as Project,
];

function makeMeta(name: string, inputs?: Record<string, ScriptInputField>): ScriptMeta {
  return {
    name,
    description: `Description of ${name}`,
    inputs,
  } as ScriptMeta;
}

describe('ScriptsView', () => {
  beforeEach(() => {
    vi.mocked(api.listProjects).mockResolvedValue({ projects: PROJECTS } as never);
    const corpus = {
      scripts: [
        { name: 'hello', meta: makeMeta('Hello World') },
        {
          name: 'echo',
          meta: makeMeta('Echo', {
            text: {
              type: 'string',
              description: 'what to echo',
              required: true,
            } as ScriptInputField,
          }),
        },
      ],
    };
    vi.mocked(api.listUserScripts).mockResolvedValue(corpus as never);
    vi.mocked(api.listProjectScripts).mockResolvedValue(corpus as never);
    vi.mocked(api.runProjectScript).mockResolvedValue({
      runId: 'run-deadbeef-1234',
      status: 'ok',
      output: { result: 'echo: hello' },
      callsSummary: [],
    } as never);
  });

  it('opens on the shared library and lists its scripts', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(api.listUserScripts).toHaveBeenCalled();
    });
    expect(api.listProjectScripts).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox', { name: 'Scripts from' })).toHaveValue('shared-library');
  });

  it('renders the empty-state when the shared library has no scripts', async () => {
    vi.mocked(api.listUserScripts).mockResolvedValue({ scripts: [] } as never);
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByText(/No shared scripts yet/)).toBeInTheDocument();
    });
  });

  it('renders the empty-state when a project has no scripts', async () => {
    vi.mocked(api.listProjectScripts).mockResolvedValue({ scripts: [] } as never);
    render(<ScriptsView projectId="pj-beta" />);
    await waitFor(() => {
      expect(screen.getByText(/No scripts yet/)).toBeInTheDocument();
    });
  });

  it('neither picker offers a placeholder option', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Hello World' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('option', { name: /pick/ })).not.toBeInTheDocument();
    // First script stands selected without the user choosing one.
    expect(screen.getByRole('combobox', { name: 'Script' })).toHaveValue('hello');
  });

  it('lists each script in the picker and selects one from the dropdown', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Hello World' })).toBeInTheDocument();
    });
    expect(screen.getByRole('option', { name: 'Echo' })).toBeInTheDocument();

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Script' }), 'hello');

    // The detail pane should now show the script's name in an <h2>.
    await waitFor(() => {
      const h2s = screen.getAllByRole('heading', { level: 2 });
      expect(h2s.some((h) => h.textContent === 'Hello World')).toBe(true);
    });
  });

  it('selecting a script with inputs renders the input form', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByText('Echo')).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Script' }), 'echo');

    await waitFor(() => {
      expect(screen.getByText(/Inputs/)).toBeInTheDocument();
    });
    expect(screen.getByText(/what to echo/)).toBeInTheDocument();
  });

  it('Run dispatches a shared-library script in the user scope', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByText('Echo')).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Script' }), 'echo');
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toBeInTheDocument();
    });
    await user.type(screen.getByRole('textbox'), 'hi');
    await user.click(screen.getByRole('button', { name: /^Run$/ }));

    await waitFor(() => {
      expect(api.runProjectScript).toHaveBeenCalledWith('default', {
        name: 'echo',
        scope: 'user',
        input: { text: 'hi' },
      });
    });
  });

  it('Run dispatches runProjectScript with the project id and gathered input', async () => {
    render(<ScriptsView projectId="pj-alpha" />);
    await waitFor(() => {
      expect(screen.getByText('Echo')).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Script' }), 'echo');
    await waitFor(() => {
      expect(screen.getByRole('textbox')).toBeInTheDocument();
    });
    await user.type(screen.getByRole('textbox'), 'hi');

    await user.click(screen.getByRole('button', { name: /^Run$/ }));

    await waitFor(() => {
      expect(api.runProjectScript).toHaveBeenCalledWith('pj-alpha', {
        name: 'echo',
        input: { text: 'hi' },
      });
    });
  });

  it('after a successful run, surfaces the run id and status', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Hello World' })).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Script' }), 'hello');
    await user.click(screen.getByRole('button', { name: /^Run$/ }));

    await waitFor(() => {
      expect(screen.getByText(/Run run-dead/)).toBeInTheDocument();
    });
    // Status badge should read "ok".
    expect(screen.getByText(/— ok/)).toBeInTheDocument();
  });

  it('switching to a project refetches that project\u2019s scripts', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(api.listUserScripts).toHaveBeenCalled();
    });
    vi.mocked(api.listProjectScripts).mockResolvedValue({
      scripts: [{ name: 'beta-script', meta: makeMeta('Beta only') }],
    } as never);

    await screen.findByRole('option', { name: 'Beta' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Scripts from' }), {
      target: { value: 'pj-beta' },
    });

    await waitFor(() => {
      expect(api.listProjectScripts).toHaveBeenCalledWith('pj-beta');
    });
    // The lone project script is both an option and, auto-selected, the
    // detail heading; the heading is what proves the switch landed.
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'Beta only' })).toBeInTheDocument();
    });
  });

  it('runProjectScript error surfaces in the inline error chip', async () => {
    vi.mocked(api.runProjectScript).mockRejectedValue(new Error('script timed out'));
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Hello World' })).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Script' }), 'hello');
    await user.click(screen.getByRole('button', { name: /^Run$/ }));

    await waitFor(() => {
      expect(screen.getByText(/script timed out/)).toBeInTheDocument();
    });
  });

  it('hides the source picker when projectId prop is provided', async () => {
    render(<ScriptsView projectId="pj-beta" />);
    await waitFor(() => {
      expect(api.listProjectScripts).toHaveBeenCalledWith('pj-beta');
    });
    expect(screen.queryByText(/^Scripts from$/)).not.toBeInTheDocument();
  });

  it('Edit code opens the script editor tab for the selected script', async () => {
    render(<ScriptsView projectId="pj-beta" />);
    await waitFor(() => {
      expect(screen.getByText('Hello World')).toBeInTheDocument();
    });

    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Script' }), 'hello');

    const openTab = vi.fn();
    window.addEventListener('gezel:open-tab', openTab);
    await user.click(screen.getByRole('button', { name: 'Edit code' }));
    window.removeEventListener('gezel:open-tab', openTab);

    expect(openTab).toHaveBeenCalledTimes(1);
    const detail = (openTab.mock.calls[0]?.[0] as CustomEvent).detail;
    expect(detail).toMatchObject({ kind: 'script', projectId: 'pj-beta', name: 'hello' });
  });

  it('Edit code opens a shared script in the user scope', async () => {
    render(<ScriptsView />);
    await waitFor(() => {
      expect(screen.getByText('Hello World')).toBeInTheDocument();
    });

    // The detail pane fills in a tick after the list; waiting only on the
    // list name races the button into existence.
    const editCode = await screen.findByRole('button', { name: 'Edit code' });
    const openTab = vi.fn();
    window.addEventListener('gezel:open-tab', openTab);
    await userEvent.setup().click(editCode);
    window.removeEventListener('gezel:open-tab', openTab);

    const detail = (openTab.mock.calls[0]?.[0] as CustomEvent).detail;
    expect(detail).toMatchObject({ kind: 'script', name: 'hello', scope: 'user' });
  });

  it('New script opens the creation dialog', async () => {
    render(<ScriptsView projectId="pj-beta" />);
    await waitFor(() => {
      expect(screen.getByText('Hello World')).toBeInTheDocument();
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New script' }));
    expect(await screen.findByText(/Draft it with AI/)).toBeInTheDocument();
    expect(screen.getByText('Fetch a URL and summarize it')).toBeInTheDocument();
  });
  it('offers the same offline source editor with working starter templates', async () => {
    const previous = window.__GEZEL__;
    window.__GEZEL__ = { token: '', ...previous, capabilities: OFFLINE_RUNTIME_CAPABILITIES };
    try {
      render(<ScriptsView projectId="pj-beta" />);
      await screen.findByText('Hello World');
      await userEvent.click(screen.getByRole('button', { name: 'New script' }));
      expect(screen.getByText('Check files and decide')).toBeInTheDocument();
      expect(screen.getByText('Start blank')).toBeInTheDocument();
      expect(screen.queryByText('Draft it with AI')).not.toBeInTheDocument();
      expect(screen.queryByText('Fetch a URL and summarize it')).not.toBeInTheDocument();
    } finally {
      window.__GEZEL__ = previous;
    }
  });
  it('uses the same run form for a host with bundled scripts and no authoring', async () => {
    const previous = window.__GEZEL__;
    window.__GEZEL__ = {
      token: '',
      ...previous,
      capabilities: { ...OFFLINE_RUNTIME_CAPABILITIES, scriptAuthoring: false },
    };
    vi.mocked(api.listStandardScripts).mockResolvedValue({
      scripts: [{ name: 'checkFileExists', meta: makeMeta('Check file') }],
    } as never);
    try {
      render(<ScriptsView projectId="pj-beta" />);
      await screen.findByText('Check file');
      expect(screen.queryByRole('button', { name: 'New script' })).not.toBeInTheDocument();
      expect(await screen.findByRole('button', { name: 'View code' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^Run$/ }));
      expect(api.runProjectScript).toHaveBeenCalledWith('pj-beta', {
        name: 'checkFileExists',
        scope: 'standard',
        input: {},
      });
    } finally {
      window.__GEZEL__ = previous;
    }
  });
});
