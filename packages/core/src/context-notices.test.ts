import { describe, expect, it } from 'vitest';
import {
  CONDENSED_TOOL_OUTPUT_NOTICE,
  HISTORY_TRIMMED_NOTICE,
  TRIMMED_TOOL_RESULT_NOTICE,
  autoCompactedNotice,
  compactionMarkerNotice,
  contextLoopHaltNotice,
  isContextMaintenanceNotice,
  shortenedForFitNotice,
} from './context-notices.js';

describe('context-maintenance notices', () => {
  it('recognizes what the emitters produce', () => {
    expect(autoCompactedNotice(1, 40_960)).toBe(
      'Auto-compacted 1 earlier message in this 40,960-token context window so the current turn could continue.',
    );
    expect(isContextMaintenanceNotice(autoCompactedNotice(34, 40_960))).toBe(true);
    expect(isContextMaintenanceNotice(CONDENSED_TOOL_OUTPUT_NOTICE)).toBe(true);
    expect(isContextMaintenanceNotice(TRIMMED_TOOL_RESULT_NOTICE)).toBe(true);
    expect(isContextMaintenanceNotice(HISTORY_TRIMMED_NOTICE)).toBe(true);
    expect(shortenedForFitNotice(2)).toBe(
      'Shortened 2 long earlier messages in what the model read, so this turn fits its context window. Your thread is unchanged.',
    );
    expect(isContextMaintenanceNotice(shortenedForFitNotice(1))).toBe(true);
  });

  it('leaves real warnings alone', () => {
    expect(isContextMaintenanceNotice('Provider is busy.')).toBe(false);
    expect(
      isContextMaintenanceNotice('Context compaction failed; older messages may be lost.'),
    ).toBe(false);
    expect(isContextMaintenanceNotice('Shortened the wait for the next model load.')).toBe(false);
  });
});

describe('context markers as one line', () => {
  it('says what a compaction did, and that the thread kept its messages', () => {
    expect(compactionMarkerNotice({ removedCount: 14, compactionCount: 2 })).toBe(
      'Context compacted (compaction #2): 14 earlier messages summarized for the model. Your thread keeps them.',
    );
    expect(compactionMarkerNotice()).toBe(
      'Context compacted: earlier messages were summarized for the model.',
    );
  });

  it('turns the stored halt into a sentence for the person', () => {
    const stored =
      "[Stopped: this turn triggered context compaction 2 times without making progress, which usually means I'm stuck repeating the same approach. Try giving me a more specific next step, or start a new session if the previous direction was a dead end.]";
    expect(contextLoopHaltNotice(stored)).toBe(
      'The context was compacted 2 times in one turn without the work moving forward. Give a more specific next step, or start a new thread if this direction was a dead end.',
    );
    expect(contextLoopHaltNotice('[Stopped: something else]')).toBe('something else');
  });
});
