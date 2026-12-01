import { describe, expect, it } from 'vitest';
import { artifactNotFoundText } from './artifact-not-found.js';

describe('artifactNotFoundText', () => {
  it('points at list_artifacts when the session has it', () => {
    expect(artifactNotFoundText('tasks/1/a.md', true)).toContain('Call list_artifacts');
  });

  it('never names list_artifacts on a roster without it', () => {
    const text = artifactNotFoundText('data/pr-52.json', false);
    expect(text).toContain('"data/pr-52.json" not found');
    expect(text).not.toContain('list_artifacts');
    expect(text).toContain('Stop guessing');
  });
});
