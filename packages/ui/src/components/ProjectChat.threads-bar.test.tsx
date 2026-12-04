import type { ChatEventEnvelope, GezelSummary, ProjectDetail } from '@bendyline/gezel';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../test-utils/mockApi.js';
import * as primitivesMock from '../test-utils/primitivesMock.js';

/**
 * The threads bar (task and thread cards above a project chat) is off unless
 * the project turned it on in Project Settings.
 */

const stream = vi.hoisted(() => ({
  async *consume(): AsyncGenerator<ChatEventEnvelope> {
    await new Promise<void>(() => {});
  },
}));

vi.mock('../api.js', () => ({ api: createMockApi() }));
vi.mock('../primitives/index.js', () => primitivesMock);
vi.mock('../shared-chat-events.js', () => ({
  streamSharedProjectChatEvents: () => stream.consume(),
}));
vi.mock('./GezelIcon.js', () => ({ GezelIcon: () => <span /> }));
vi.mock('../views/tasks/NewTaskDialog.js', () => ({ NewTaskDialog: () => null }));
vi.mock('./ProjectTimeline.js', () => ({ ProjectTimeline: () => <div data-testid="timeline" /> }));
vi.mock('./SessionSwitcher.js', () => ({ SessionSwitcher: () => null }));
vi.mock('./FolderTreeSwitcher.js', () => ({ FolderTreeSwitcher: () => null }));
vi.mock('./ChatComposer.js', () => ({ ChatComposer: () => <div data-testid="chat-composer" /> }));
vi.mock('./ChatPillRow.js', () => ({ ChatPillRow: () => <div data-testid="threads-bar" /> }));
vi.mock('./ChatReferences.js', () => ({
  ChatReferences: ({
    banner,
    children,
  }: {
    banner?: (api: Record<string, unknown>) => ReactNode;
    children: (api: Record<string, unknown>) => ReactNode;
  }) => {
    const referenceApi = {
      onToolActivity: vi.fn(),
      onArtifactReference: vi.fn(),
      onWorkspaceReference: vi.fn(),
      onTaskReference: vi.fn(),
    };
    return (
      <div>
        {banner?.(referenceApi)}
        {children(referenceApi)}
      </div>
    );
  },
}));

const { ProjectChat } = await import('./ProjectChat.js');
const { api } = await import('../api.js');

const PROJECT = {
  id: 'p1',
  name: 'site',
  voormanGezelId: 'g1',
  gezelIds: ['g1'],
} as unknown as ProjectDetail;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listGezels).mockResolvedValue({
    gezels: [{ id: 'g1', name: 'Amadou' }] as unknown as GezelSummary[],
  });
  vi.mocked(api.listInflightTurns).mockResolvedValue({ inflight: [] });
  vi.mocked(api.listProjectTasks).mockResolvedValue({ tasks: [] });
  vi.mocked(api.listTaskSessions).mockResolvedValue({ sessions: [] });
  vi.mocked(api.listChatSessions).mockResolvedValue({ sessions: [] });
});

describe('ProjectChat threads bar', () => {
  it('is hidden when the project never turned it on', async () => {
    render(<ProjectChat project={PROJECT} />);
    await waitFor(() => expect(screen.getByTestId('chat-composer')).toBeInTheDocument());
    expect(screen.queryByTestId('threads-bar')).not.toBeInTheDocument();
  });

  it('is hidden when the project turned it off', async () => {
    render(<ProjectChat project={{ ...PROJECT, threadsBarVisible: false }} />);
    await waitFor(() => expect(screen.getByTestId('chat-composer')).toBeInTheDocument());
    expect(screen.queryByTestId('threads-bar')).not.toBeInTheDocument();
  });

  it('shows when the project turned it on', async () => {
    render(<ProjectChat project={{ ...PROJECT, threadsBarVisible: true }} />);
    await waitFor(() => expect(screen.getByTestId('threads-bar')).toBeInTheDocument());
  });
});
