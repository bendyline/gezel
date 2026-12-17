import { OFFLINE_RUNTIME_CAPABILITIES } from '@bendyline/gezel';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../test-utils/mockApi.js';
import { primitivesMock } from '../../test-utils/primitivesMock.js';

vi.mock('../../api.js', () => ({ api: createMockApi() }));
vi.mock('../../primitives/index.js', () => primitivesMock);
vi.mock('./NewProjectDetailPane.js', () => ({
  NewProjectBrief: () => null,
  SelectionArt: () => null,
  selectionIdentity: () => ({ name: 'Selection', categoryLabel: 'General', description: '' }),
}));

const { NewProjectDialog } = await import('./NewProjectDialog.js');
const { api } = await import('../../api.js');

function catalogItem(manifest: Record<string, unknown>) {
  return {
    sourceId: 'bundled',
    kind: manifest.kind,
    manifest: {
      description: `${String(manifest.name ?? manifest.id)} description`,
      tags: [],
      craftbooks: [],
      schedules: [],
      ...manifest,
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('passes an optional existing folder when creating a seedless catalog type', async () => {
  vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock' } as never);
  vi.mocked(api.listCatalogItems).mockImplementation(
    async (kind) =>
      ({
        items:
          kind === 'project-type'
            ? [
                catalogItem({
                  kind: 'project-type',
                  id: 'media-library',
                  name: 'Media Library',
                  category: 'creative',
                  workspaceSeed: [],
                }),
              ]
            : [],
      }) as never,
  );
  vi.mocked(api.createTypedProject).mockResolvedValue({
    project: { id: 'my-media' },
    applied: { gezelsCreated: [], warnings: [] },
  } as never);
  render(
    <NewProjectDialog open mode="crew" onClose={() => undefined} onCreated={() => undefined} />,
  );
  fireEvent.click(await screen.findByRole('radio', { name: 'Media Library' }));
  fireEvent.change(screen.getByRole('textbox', { name: /Folder \(optional\)/ }), {
    target: { value: 'D:\\Pictures' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: /^Name/ }), {
    target: { value: 'My media' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Create/ }));
  await waitFor(() =>
    expect(api.createTypedProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'My media',
        workingDir: 'D:\\Pictures',
        projectType: expect.objectContaining({ typeId: 'media-library' }),
      }),
    ),
  );
});

it('leaves a typed question empty with its default as a hint, and picks the currency from a list', async () => {
  vi.mocked(api.listCatalogItems).mockImplementation(
    async (kind) =>
      ({
        items:
          kind === 'project-type'
            ? [
                catalogItem({
                  kind: 'project-type',
                  id: 'cash-flow-planner',
                  name: 'Cash Flow Planner',
                  category: 'money',
                  nameTemplate: 'Cash Flow Planner',
                  params: {
                    type: 'object',
                    properties: {
                      business: {
                        type: 'string',
                        title: 'What kind of business is this?',
                        default: 'the business',
                      },
                      currency: {
                        type: 'string',
                        title: 'Which currency is the cash in?',
                        description: 'A three-letter code, e.g. USD, EUR or GBP.',
                        default: 'USD',
                      },
                    },
                    required: ['business', 'currency'],
                  },
                }),
              ]
            : [],
      }) as never,
  );
  vi.mocked(api.createTypedProject).mockResolvedValue({
    project: { id: 'cash-flow-planner' },
    applied: { gezelsCreated: [], warnings: [] },
  } as never);
  render(
    <NewProjectDialog
      open
      mode="crew"
      initialTypeId="cash-flow-planner"
      onClose={() => undefined}
      onCreated={() => undefined}
    />,
  );
  const business = await screen.findByPlaceholderText('the business');
  expect(business).toHaveValue('');
  const currency = screen.getByRole('combobox');
  expect(currency).toHaveValue('USD');
  expect(screen.queryByText(/three-letter code/)).not.toBeInTheDocument();
  fireEvent.change(currency, { target: { value: 'EUR' } });
  fireEvent.click(screen.getByRole('button', { name: /^Create/ }));
  await waitFor(() =>
    expect(api.createTypedProject).toHaveBeenCalledWith(
      expect.objectContaining({
        projectType: {
          typeId: 'cash-flow-planner',
          params: { business: 'the business', currency: 'EUR' },
        },
      }),
    ),
  );
});

it('opens straight on a named type’s form, and on the gallery once the type is gone', async () => {
  vi.mocked(api.listCatalogItems).mockImplementation(
    async (kind) =>
      ({
        items:
          kind === 'project-type'
            ? [
                catalogItem({
                  kind: 'project-type',
                  id: 'media-library',
                  name: 'Media Library',
                  category: 'creative',
                }),
              ]
            : [],
      }) as never,
  );
  const named = render(
    <NewProjectDialog
      open
      mode="crew"
      initialTypeId="media-library"
      onClose={() => undefined}
      onCreated={() => undefined}
    />,
  );
  // Nothing shows until the catalog answers, so the gallery never flashes.
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Project types' })).toBeInTheDocument();
  expect(screen.queryByRole('radio', { name: 'Media Library' })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: /^Name/ })).toHaveValue('Media Library');
  named.unmount();

  render(
    <NewProjectDialog
      open
      mode="crew"
      initialTypeId="retired-type"
      onClose={() => undefined}
      onCreated={() => undefined}
    />,
  );
  expect(await screen.findByRole('radio', { name: 'Media Library' })).toBeInTheDocument();
});

it('leads every category with the General shelf', async () => {
  vi.mocked(api.listCatalogItems).mockImplementation(
    async (kind) =>
      ({
        items:
          kind === 'project-type'
            ? [
                catalogItem({
                  kind: 'project-type',
                  id: 'chat',
                  name: 'Chat',
                  category: 'general',
                }),
                catalogItem({
                  kind: 'project-type',
                  id: 'software-project',
                  name: 'Software Project',
                  category: 'code',
                }),
                catalogItem({
                  kind: 'project-type',
                  id: 'checkers',
                  name: 'Checkers',
                  category: 'game',
                }),
              ]
            : [],
      }) as never,
  );
  render(
    <NewProjectDialog open mode="crew" onClose={() => undefined} onCreated={() => undefined} />,
  );
  await screen.findByRole('radio', { name: 'Chat' });
  const sectionTitles = () =>
    [...document.querySelectorAll('.gz-npd-section-title')].map((el) => el.textContent);

  fireEvent.click(screen.getByRole('button', { name: /^All/ }));
  expect(sectionTitles()[0]).toBe('General');

  fireEvent.click(screen.getByRole('button', { name: /^Games/ }));
  expect(sectionTitles()).toEqual(['General', 'Games']);
  for (const name of ['General', 'Existing Folder', 'Chat', 'Checkers']) {
    expect(screen.getByRole('radio', { name })).toBeInTheDocument();
  }
  expect(screen.queryByRole('radio', { name: 'Software Project' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /^General/ }));
  expect(sectionTitles()).toEqual(['General']);
});

const repos = [
  {
    name: 'first',
    fullName: 'octocat/first',
    url: 'https://github.com/octocat/first',
    private: false,
  },
  {
    name: 'second',
    fullName: 'octocat/second',
    url: 'https://github.com/octocat/second',
    private: false,
  },
];

async function openGitHubPicker(): Promise<HTMLInputElement> {
  render(
    <NewProjectDialog open mode="crew" onClose={() => undefined} onCreated={() => undefined} />,
  );
  fireEvent.click(screen.getByRole('radio', { name: 'GitHub' }));
  await waitFor(() => expect(api.listGitHubRepos).toHaveBeenCalled());
  return screen.getByRole('textbox', { name: /GitHub repository/i }) as HTMLInputElement;
}

async function pickRepo(input: HTMLInputElement, fullName: string): Promise<void> {
  fireEvent.focus(input);
  const option = await screen.findByRole('button', { name: new RegExp(fullName) });
  fireEvent.mouseDown(option);
}

describe('NewProjectDialog GitHub repository drafting', () => {
  beforeEach(() => {
    vi.mocked(api.listCatalogItems).mockResolvedValue({ items: [] } as never);
    vi.mocked(api.getGitHubIdentity).mockResolvedValue({
      signedIn: true,
      login: 'bendymike',
    } as never);
    vi.mocked(api.getConfig).mockResolvedValue({
      provider: 'mock',
      klerkGezelId: 'klerk-1',
      showPoppetjes: true,
      showWorkInProgressFeatures: false,
    } as never);
    vi.mocked(api.listGezels).mockResolvedValue({
      gezels: [{ id: 'klerk-1', name: 'Lukas', role: 'Klerk' }],
    } as never);
    vi.mocked(api.listGitHubRepos).mockResolvedValue({ repos } as never);
    vi.mocked(api.previewGitHubRepo).mockImplementation(async (url) => {
      const repo = url.endsWith('/second') ? 'second' : 'first';
      return {
        owner: 'octocat',
        repo,
        canonicalUrl: url,
        readme: `# ${repo}`,
        readmeTruncated: false,
      } as never;
    });
  });

  it('keeps the picker enabled and ignores the old draft when another repo is selected', async () => {
    const firstDraft = deferred<{ about: string; missionObjectives: string }>();
    vi.mocked(api.previewProjectAbout).mockImplementation(async (body) => {
      if (body.name === 'first') return firstDraft.promise;
      return {
        about: 'Second repository about text that is long enough for the project form.',
        missionObjectives:
          'Ship the second repository objectives without applying stale text from the first.',
      };
    });

    const input = await openGitHubPicker();
    await pickRepo(input, 'octocat/first');
    await screen.findByText('Lukas is drafting About and Mission objectives…');
    expect(input).toBeEnabled();

    await pickRepo(input, 'octocat/second');
    await waitFor(() => expect(api.previewProjectAbout).toHaveBeenCalledTimes(2));
    const firstSignal = vi.mocked(api.previewProjectAbout).mock.calls[0]?.[1];
    expect(firstSignal?.aborted).toBe(true);

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('second');
      expect(screen.getByRole('textbox', { name: /^About/ })).toHaveValue(
        'Second repository about text that is long enough for the project form.',
      );
    });

    await act(async () => {
      firstDraft.resolve({
        about: 'Stale first repository about text that must never reach the form.',
        missionObjectives: 'Stale first repository mission that must never reach the form.',
      });
      await firstDraft.promise;
    });
    expect(screen.getByRole('textbox', { name: /^About/ })).toHaveValue(
      'Second repository about text that is long enough for the project form.',
    );
  });

  it('shows the working Klerk and lets the user cancel the draft', async () => {
    const draft = deferred<{ about: string; missionObjectives: string }>();
    vi.mocked(api.previewProjectAbout).mockReturnValue(draft.promise);

    const input = await openGitHubPicker();
    await pickRepo(input, 'octocat/first');

    await screen.findByText('Lukas is drafting About and Mission objectives…');
    expect(screen.getByTitle('Lukas is working')).toHaveClass('gezel-icon--pulse');
    const signal = vi.mocked(api.previewProjectAbout).mock.calls[0]?.[1];

    fireEvent.click(screen.getByRole('button', { name: 'Cancel draft' }));
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(input).toBeEnabled();

    await act(async () => {
      draft.resolve({
        about: 'Cancelled text that must not reach the form even if the provider returns it.',
        missionObjectives: 'Cancelled objectives that must not reach the form after cancellation.',
      });
      await draft.promise;
    });
    expect(screen.getByRole('textbox', { name: /^About/ })).toHaveValue('');
  });

  it('shows connector-backed project types and the Email kind with preview features off', async () => {
    const plainType = catalogItem({
      kind: 'project-type',
      id: 'plain-office',
      name: 'Plain Office',
      category: 'general',
    });
    const socialType = catalogItem({
      kind: 'project-type',
      id: 'social-feed',
      name: 'Social Feed',
      category: 'communication',
      craftbooks: ['social-digest'],
    });
    vi.mocked(api.listCatalogItems).mockResolvedValue({ items: [plainType, socialType] } as never);

    render(
      <NewProjectDialog open mode="crew" onClose={() => undefined} onCreated={() => undefined} />,
    );

    expect(await screen.findByRole('radio', { name: 'Plain Office' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Social Feed' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'E-Mail' })).toBeInTheDocument();
  });

  it('hands an existing folder to the add-folder sheet, which gives it its crew', async () => {
    const onClose = vi.fn();
    const addFolder = vi.fn();
    window.addEventListener('gezel:add-folder', addFolder);
    try {
      render(<NewProjectDialog open mode="crew" onClose={onClose} onCreated={() => undefined} />);
      fireEvent.click(await screen.findByRole('radio', { name: 'Existing Folder' }));
      expect(onClose).toHaveBeenCalled();
      expect(addFolder).toHaveBeenCalled();
      expect(api.createProject).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('gezel:add-folder', addFolder);
    }
  });
});

it('offers the existing general project workflow without unsupported host choices', async () => {
  const bridge = window.__GEZEL__;
  window.__GEZEL__ = { token: 'test-token', capabilities: OFFLINE_RUNTIME_CAPABILITIES };
  try {
    const view = render(
      <NewProjectDialog open mode="crew" onClose={() => undefined} onCreated={() => undefined} />,
    );
    expect(screen.queryByRole('radio', { name: 'GitHub' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Folder' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Email' })).not.toBeInTheDocument();
    expect(api.listCatalogItems).not.toHaveBeenCalled();
    const general = screen.getByRole('radio', { name: 'General' });
    fireEvent.click(general);
    expect(screen.getByRole('textbox', { name: /Name/i })).toBeInTheDocument();
    view.unmount();
  } finally {
    window.__GEZEL__ = bridge;
  }
});

it("offers a phone's bundled project types, and shows one the device cannot run as unavailable", async () => {
  const bridge = window.__GEZEL__;
  window.__GEZEL__ = {
    token: 'test-token',
    capabilities: { ...OFFLINE_RUNTIME_CAPABILITIES, projectTypes: true },
  };
  vi.mocked(api.listCatalogItems).mockImplementation(
    async (kind) =>
      ({
        items:
          kind === 'project-type'
            ? [
                catalogItem({
                  kind: 'project-type',
                  id: 'checkers',
                  name: 'Checkers',
                  category: 'game',
                }),
                {
                  ...catalogItem({
                    kind: 'project-type',
                    id: 'chess',
                    name: 'Chess',
                    category: 'game',
                  }),
                  unavailableReason: 'Needs a larger model than the one this device runs.',
                },
              ]
            : [],
      }) as never,
  );
  try {
    const view = render(
      <NewProjectDialog open mode="crew" onClose={() => undefined} onCreated={() => undefined} />,
    );
    expect(await screen.findByRole('radio', { name: 'Checkers' })).toBeEnabled();
    const chess = screen.getByRole('radio', {
      name: 'Chess (Needs a larger model than the one this device runs.)',
    });
    expect(chess).toBeDisabled();
    expect(chess).toHaveTextContent('Needs a larger model');
    view.unmount();
  } finally {
    window.__GEZEL__ = bridge;
  }
});
