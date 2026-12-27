import type { LookoutInput } from '@bendyline/gezel';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LookoutSentenceBuilder } from './LookoutSentenceBuilder.js';

const choices = {
  cameras: [{ id: 'cam1', name: 'Mud room' }],
  websites: [],
  repos: [],
  mailAccounts: [{ id: 'mail1', name: 'Me at home' }],
  gezels: [],
  craftbooks: [],
};

describe('LookoutSentenceBuilder', () => {
  it('builds the cat lookout from the sentence', async () => {
    const onSave = vi.fn((_input: LookoutInput) => {});
    const user = userEvent.setup();
    render(<LookoutSentenceBuilder choices={choices} onSave={onSave} onCancel={() => {}} />);

    expect(screen.getByText('Mud room')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Something specific' }));
    await user.type(
      screen.getByRole('textbox', { name: 'What to watch for, as a yes-or-no question' }),
      'Is a cat squatting on the floor?',
    );
    await user.click(screen.getByRole('radio', { name: 'Alarm' }));
    await user.click(screen.getByRole('button', { name: 'Keep a lookout' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[0]).toEqual({
      name: 'a cat squatting on the floor',
      source: { kind: 'camera', bindingId: 'cam1' },
      condition: {
        kind: 'ask',
        question: 'Is a cat squatting on the floor?',
        strictness: 'normal',
      },
      actions: [{ kind: 'notify' }, { kind: 'sound', clip: 'alarm' }],
      limits: { cooldownMinutes: 10, maxPerDay: 12, followUpsPerDay: 4 },
      activeHours: null,
    });
  });

  it('says what is missing instead of saving an incomplete lookout', async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    render(<LookoutSentenceBuilder choices={choices} onSave={onSave} onCancel={() => {}} />);
    await user.click(screen.getByRole('radio', { name: 'Something specific' }));
    await user.click(screen.getByRole('button', { name: 'Keep a lookout' }));
    expect(screen.getByText('Say what to watch for, as a yes-or-no question.')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Anything moving' }));
    await user.click(screen.getByRole('checkbox', { name: /Email/ }));
    await user.click(screen.getByRole('button', { name: 'Keep a lookout' }));
    expect(screen.getByText('Who should the email go to?')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('builds a website lookout for words that appear', async () => {
    const onSave = vi.fn((_input: LookoutInput) => {});
    const user = userEvent.setup();
    render(
      <LookoutSentenceBuilder
        choices={{ ...choices, cameras: [], websites: [{ id: 'web1', name: 'shop.test' }] }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText('shop.test')).toBeInTheDocument();
    expect(screen.getByText('has')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Words that appear' }));
    await user.type(screen.getByRole('textbox', { name: 'Words to watch for' }), 'sold out');
    await user.type(
      screen.getByRole('textbox', { name: 'Only pages under this part of the site (optional)' }),
      '/shop',
    );
    await user.click(screen.getByRole('button', { name: 'Keep a lookout' }));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      name: '“sold out” on shop.test',
      source: { kind: 'website', bindingId: 'web1' },
      condition: { kind: 'text-appears', text: 'sold out', pathPrefix: '/shop' },
    });
  });

  it('offers only a local notification for social participation', async () => {
    const onSave = vi.fn();
    render(
      <LookoutSentenceBuilder
        choices={{ ...choices, cameras: [], social: [{ id: 'b', name: 'Bluesky' }] }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByText('Run a plan')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Keep a lookout' }));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      source: { kind: 'social', bindingId: 'b' },
      condition: { kind: 'opportunities' },
      actions: [{ kind: 'notify' }],
    });
  });

  it('builds a pull request lookout that runs a plan, with its own daily limit', async () => {
    const onSave = vi.fn((_input: LookoutInput) => {});
    const user = userEvent.setup();
    render(
      <LookoutSentenceBuilder
        choices={{
          ...choices,
          cameras: [],
          repos: [{ id: 'pulls1', name: 'GitHub Pull Requests' }],
          craftbooks: [{ id: 'pull-request-review', name: 'Pull Request Review' }],
        }}
        onSave={onSave}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText('GitHub Pull Requests')).toBeInTheDocument();
    expect(screen.getByText('has')).toBeInTheDocument();
    // The limit on AI work shows only once the lookout starts some.
    expect(screen.queryByRole('spinbutton', { name: /Start AI work at most/ })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'A new pull request' }));
    await user.click(screen.getByRole('checkbox', { name: 'Drafts too' }));
    await user.click(screen.getByRole('checkbox', { name: 'Run a plan' }));
    const limit = screen.getByRole('spinbutton', { name: /Start AI work at most/ });
    await user.clear(limit);
    await user.type(limit, '20');
    await user.click(screen.getByRole('button', { name: 'Keep a lookout' }));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      name: 'A new pull request in GitHub Pull Requests',
      source: { kind: 'repo', bindingId: 'pulls1' },
      condition: { kind: 'pull-request', events: ['opened'], includeDrafts: true },
      actions: [
        { kind: 'notify' },
        { kind: 'sound', clip: 'chime' },
        { kind: 'run-craftbook', craftbookId: 'pull-request-review' },
      ],
      limits: { followUpsPerDay: 20 },
    });
  });
});
