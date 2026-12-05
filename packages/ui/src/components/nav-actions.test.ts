import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSavedResult } from './nav-actions.js';
import { consumeOpenFile } from './pending-open-file.js';

function captureOpenFile(): { details: unknown[]; stop: () => void } {
  const details: unknown[] = [];
  const listener = (event: Event) => details.push((event as CustomEvent).detail);
  window.addEventListener('gezel:open-file', listener);
  return { details, stop: () => window.removeEventListener('gezel:open-file', listener) };
}

describe('openSavedResult', () => {
  afterEach(() => {
    consumeOpenFile('p1');
    vi.restoreAllMocks();
  });

  it('asks the project to hide its output pane when Recent work opens a file', () => {
    const open = captureOpenFile();
    openSavedResult('p1', { kind: 'artifact', path: 'reports/plan.md' }, { hideOutput: true });
    open.stop();

    expect(open.details).toEqual([
      { projectId: 'p1', path: 'reports/plan.md', source: 'artifacts', hideOutput: true },
    ]);
  });

  it('leaves the output pane alone by default', () => {
    const open = captureOpenFile();
    openSavedResult('p1', { kind: 'workspace', path: 'notes.md' });
    open.stop();

    expect(open.details).toEqual([{ projectId: 'p1', path: 'notes.md', source: 'workspace' }]);
  });

  it('opens an app page full window whatever the options say', () => {
    const open = captureOpenFile();
    openSavedResult(
      'p1',
      { kind: 'workspace', path: 'deck.json', view: 'output-page' },
      { hideOutput: true },
    );
    open.stop();

    expect(open.details).toEqual([]);
  });
});
