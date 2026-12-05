import { GezelApiError } from '@bendyline/gezel-client';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';

vi.mock('../api.js', () => ({ api: createMockApi() }));

const { NewScriptDialog } = await import('./NewScriptDialog.js');
const { api } = await import('../api.js');

function renderDialog(onCreated = vi.fn()) {
  render(
    <NewScriptDialog
      open
      projectId="pj-alpha"
      scope="user"
      onClose={vi.fn()}
      onCreated={onCreated}
    />,
  );
  return onCreated;
}

const taken = () =>
  new GezelApiError('Gezel API error 409 on POST /api/scripts/user', 409, {
    error: 'A script with this name already exists',
  });

describe('NewScriptDialog', () => {
  beforeEach(() => {
    vi.mocked(api.createUserScript).mockReset();
    vi.mocked(api.createUserScript).mockResolvedValue({} as never);
  });

  it('creates without a description, named after the chosen starting point', async () => {
    const onCreated = renderDialog();
    const user = userEvent.setup();

    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('new-script');
    await user.click(screen.getByRole('button', { name: /Check files and decide/ }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('check-files');

    const create = screen.getByRole('button', { name: 'Create' });
    expect(create).toBeEnabled();
    await user.click(create);

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('check-files'));
    expect(api.createUserScript).toHaveBeenCalledWith({
      name: 'check-files',
      template: 'check-files',
    });
  });

  it('numbers a suggested name that is already taken', async () => {
    vi.mocked(api.createUserScript)
      .mockRejectedValueOnce(taken())
      .mockRejectedValueOnce(taken())
      .mockResolvedValue({} as never);
    const onCreated = renderDialog();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('new-script-3'));
    expect(vi.mocked(api.createUserScript).mock.calls.map(([body]) => body.name)).toEqual([
      'new-script',
      'new-script-2',
      'new-script-3',
    ]);
  });

  it('reports a clash on a name the person typed instead of renaming it', async () => {
    vi.mocked(api.createUserScript).mockRejectedValue(taken());
    const onCreated = renderDialog();
    const user = userEvent.setup();

    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'mine');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('A script with this name already exists')).toBeInTheDocument();
    expect(api.createUserScript).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();
  });
});
