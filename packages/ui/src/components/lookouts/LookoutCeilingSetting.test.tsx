import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../test-utils/mockApi.js';

vi.mock('../../api.js', () => ({ api: createMockApi() }));

const { LookoutCeilingSetting } = await import('./LookoutCeilingSetting.js');
const { api } = await import('../../api.js');

describe('LookoutCeilingSetting', () => {
  afterEach(() => {
    vi.mocked(api.getConfig).mockReset();
    vi.mocked(api.updateConfig).mockReset();
  });

  it('shows the built-in ceiling until the person sets one', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({ provider: 'mock' } as never);
    render(<LookoutCeilingSetting />);
    const input = screen.getByRole('spinbutton', { name: 'AI work lookouts may start' });
    await waitFor(() => expect(input).toHaveValue(10));
  });

  it('saves a new ceiling and sends the other ceilings back as they were', async () => {
    vi.mocked(api.getConfig).mockResolvedValue({
      lookouts: { paused: true, dailyCeilings: { firings: 100, followUps: 12 } },
    } as never);
    vi.mocked(api.updateConfig).mockResolvedValue({} as never);
    const user = userEvent.setup();
    render(<LookoutCeilingSetting />);
    const input = screen.getByRole('spinbutton', { name: 'AI work lookouts may start' });
    await waitFor(() => expect(input).toHaveValue(12));

    await user.clear(input);
    // An empty field is someone mid-edit, not a ceiling of nothing.
    expect(api.updateConfig).not.toHaveBeenCalled();
    await user.type(input, '40');
    expect(api.updateConfig).toHaveBeenLastCalledWith({
      lookouts: { dailyCeilings: { firings: 100, followUps: 40 } },
    });
  });
});
