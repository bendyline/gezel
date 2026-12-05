import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../fs/store.js';
import { runLessonsDistillation, splitPinnedLessons } from './lessons.js';
import { MemoryManager } from './manager.js';

vi.mock('@bendyline/gezel-inference/internal/memory/embeddings', () => {
  const vectorFor = (text: string): number[] => {
    const vector = new Array<number>(16).fill(0);
    for (let i = 0; i < text.length; i++) {
      vector[i % vector.length]! += text.charCodeAt(i) / 255;
    }
    const magnitude = Math.hypot(...vector) || 1;
    return vector.map((v) => v / magnitude);
  };

  class EmbeddingsDisabledError extends Error {
    readonly code = 'EMBEDDINGS_DISABLED';
  }

  return {
    EmbeddingsDisabledError,
    embeddingsDisabledReason: () => null,
    embed: async (text: string) => vectorFor(text),
    embedQuery: async (text: string) => vectorFor(text),
    embedBatch: async (texts: string[]) => texts.map(vectorFor),
  };
});

let home: string;
let store: Store;
let memory: MemoryManager;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'gezel-memlessons-'));
  store = new Store({ home });
  await store.ensureLayout();
  await store.ensureDefaultProject();
  memory = new MemoryManager(store);
  await store.createGezel({ name: 'Learner' });
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true }).catch(() => {});
});

/**
 * Seed enough new gezel-scope notes to clear the note-count gate. Appends
 * markdown directly — save()'s near-dup check would collapse these similar
 * fixtures under the mock embedder, and dedup isn't what's under test here.
 * A distillation reads only notes it has not read, so a later run in a test
 * seeds a new batch under its own label.
 */
async function seedNotes(batch = 'round', count = 8): Promise<void> {
  for (let i = 0; i < count; i++) {
    await store.appendMemory(
      'gezel',
      'learner',
      `Lesson source note ${batch} ${i}: user consistently asked for single-file deliverables without external dependencies.`,
      'pref',
    );
  }
}

function args(oneShot: (prompt: string) => Promise<string>, config = {}) {
  return {
    store,
    memory,
    oneShot: async (prompt: string, _t: number, _o: { useKlerk: true; jobLabel: string }) =>
      oneShot(prompt),
    config,
    gezelId: 'learner',
  };
}

describe('runLessonsDistillation', () => {
  it('writes lessons.md from distilled output', async () => {
    await seedNotes();
    const { updated } = await runLessonsDistillation(
      args(async () => '- Prefer single-file deliverables without external dependencies.'),
    );
    expect(updated).toBe(true);
    const content = await store.readMemoryLessons('learner');
    expect(content).toContain('single-file deliverables');
  });

  it('keeps the person’s pinned lessons word for word through a rewrite', async () => {
    await seedNotes();
    await store.writeMemoryLessons(
      'learner',
      '## Pinned\n\n- Always answer in British English.\n\n## Habits\n\n- Old habit.\n',
    );
    let prompt = '';
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return '- New habit.';
      }),
    );
    expect(prompt).toContain('Pinned by the person');
    expect(prompt).toContain('- Old habit.');
    expect(await store.readMemoryLessons('learner')).toBe(
      '## Pinned\n\n- Always answer in British English.\n\n## Learned\n\n- New habit.\n',
    );
  });

  it('does not read one distillation’s bullets as pinned at the next', async () => {
    await seedNotes();
    await store.writeMemoryLessons('learner', '## Pinned\n\n- Always answer in British English.\n');
    await runLessonsDistillation(args(async () => '- First habit.'));
    await seedNotes('second');
    let prompt = '';
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return '- Second habit.';
      }),
    );
    // The first batch is the current document to rewrite, not the person's own words.
    expect(prompt).toMatch(/Current document:\n## Learned\n\n- First habit\./);
    expect(prompt).toContain(
      'Pinned by the person (kept as written; do not repeat it):\n## Pinned\n\n- Always answer in British English.\n\n',
    );
    expect(await store.readMemoryLessons('learner')).toBe(
      '## Pinned\n\n- Always answer in British English.\n\n## Learned\n\n- Second habit.\n',
    );
  });

  it('leaves a heading the model chose in place of its own', async () => {
    await seedNotes();
    await store.writeMemoryLessons('learner', '## Pinned\n\n- Tabs, not spaces.\n');
    await runLessonsDistillation(args(async () => '## Reviews\n\n- Name the file and line.'));
    expect(await store.readMemoryLessons('learner')).toBe(
      '## Pinned\n\n- Tabs, not spaces.\n\n## Reviews\n\n- Name the file and line.\n',
    );
  });

  it('rewrites (not appends) on subsequent runs and feeds the current doc back in', async () => {
    await seedNotes();
    await runLessonsDistillation(args(async () => '- First lesson.'));
    await seedNotes('second');
    let sawCurrent = false;
    await runLessonsDistillation(
      args(async (prompt) => {
        sawCurrent = prompt.includes('- First lesson.');
        return '- Replacement lesson.';
      }),
    );
    const content = await store.readMemoryLessons('learner');
    expect(sawCurrent).toBe(true);
    expect(content).toContain('Replacement lesson');
    expect(content).not.toContain('First lesson');
  });

  it('hard-truncates oversize output at 1.2× maxChars on a line boundary', async () => {
    await seedNotes();
    const oversize = Array.from({ length: 100 }, (_, i) => `- Bullet number ${i} padding.`).join(
      '\n',
    );
    await runLessonsDistillation(
      args(async () => oversize, { memory: { lessons: { maxChars: 200 } } }),
    );
    const content = await store.readMemoryLessons('learner');
    expect(content.length).toBeLessThanOrEqual(241); // 200 * 1.2 + trailing newline
    expect(content.endsWith('.\n')).toBe(true); // cut on a line boundary
  });

  it('leaves the previous document untouched on NONE, empty, or a thrown one-shot', async () => {
    await seedNotes();
    await runLessonsDistillation(args(async () => '- Keep me.'));
    for (const [index, behave] of [
      async () => 'NONE',
      async () => '',
      async () => {
        throw new Error('klerk down');
      },
    ].entries()) {
      await seedNotes(`batch-${index}`);
      const { updated } = await runLessonsDistillation(args(behave));
      expect(updated).toBe(false);
      expect(await store.readMemoryLessons('learner')).toContain('Keep me');
    }
  });

  it('skips below the min-input gate and when disabled by config', async () => {
    let called = false;
    const stub = async () => {
      called = true;
      return '- x';
    };
    // No notes seeded → under the gate.
    expect((await runLessonsDistillation(args(stub))).updated).toBe(false);
    expect(called).toBe(false);

    await seedNotes();
    expect(
      (await runLessonsDistillation(args(stub, { memory: { lessons: { enabled: false } } })))
        .updated,
    ).toBe(false);
    expect(called).toBe(false);
  });

  it('reads only the notes written since it last read them', async () => {
    await seedNotes('first');
    let prompt = '';
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return '- One.';
      }),
    );
    expect(prompt).toContain('note first 0');

    // Nothing new: no model call at all.
    let called = false;
    expect(
      await runLessonsDistillation(
        args(async () => {
          called = true;
          return '- x';
        }),
      ),
    ).toEqual({ updated: false, reason: 'too-few-notes' });
    expect(called).toBe(false);

    await seedNotes('second', 3);
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return '- Two.';
      }),
    );
    expect(prompt).toContain('note second 2');
    expect(prompt).not.toContain('note first 0');
  });

  it('waits for three new notes, and keeps them pending until then', async () => {
    await seedNotes('few', 2);
    expect(await runLessonsDistillation(args(async () => '- x'))).toEqual({
      updated: false,
      reason: 'too-few-notes',
    });
    await seedNotes('more', 1);
    let prompt = '';
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return '- Three.';
      }),
    );
    expect(prompt).toContain('note few 0');
    expect(prompt).toContain('note more 0');
  });

  it('moves past notes the model found nothing in, and rereads after a failure', async () => {
    await seedNotes('a', 3);
    await runLessonsDistillation(
      args(async () => {
        throw new Error('scribe down');
      }),
    );
    let reread = false;
    await runLessonsDistillation(
      args(async (p) => {
        reread = p.includes('note a 0');
        return 'NONE';
      }),
    );
    expect(reread).toBe(true);
    // NONE read them: they are not offered again.
    let called = false;
    await runLessonsDistillation(
      args(async () => {
        called = true;
        return 'NONE';
      }),
    );
    expect(called).toBe(false);
  });

  it('does not skip a note saved in the minute of the last distillation', async () => {
    await seedNotes('early', 3);
    await runLessonsDistillation(args(async () => '- First.'));
    // Same minute, one second later: the watermark's minute alone would hide these.
    await seedNotes('same-minute', 3);
    let prompt = '';
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return '- Second.';
      }),
    );
    expect(prompt).toContain('note same-minute 0');
    expect(prompt).not.toContain('note early 0');
  });

  it('leaves out notes kept on this computer', async () => {
    await seedNotes('plain', 3);
    await store.appendMemory('gezel', 'learner', 'Kept on this computer.', 'pref', {
      kept: 'gmail-1',
    });
    let prompt = '';
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return '- x';
      }),
    );
    expect(prompt).not.toContain('Kept on this computer.');
  });

  it('forbids project facts and completion status in the prompt', async () => {
    await seedNotes();
    let prompt = '';
    await runLessonsDistillation(
      args(async (p) => {
        prompt = p;
        return 'NONE';
      }),
    );
    expect(prompt).toContain('FORBIDDEN: project-specific facts');
    expect(prompt).toContain('completion status');
    expect(prompt).toContain('REWRITE the document from scratch');
  });
});

describe('splitPinnedLessons', () => {
  it('takes the pinned section out from its heading to the next one', () => {
    expect(splitPinnedLessons('- a\n\n## pinned\n- b\n## Other\n- c')).toEqual({
      pinned: '## pinned\n- b',
      rest: '- a\n\n## Other\n- c',
    });
    expect(splitPinnedLessons('- only distilled')).toEqual({
      pinned: '',
      rest: '- only distilled',
    });
  });
});
