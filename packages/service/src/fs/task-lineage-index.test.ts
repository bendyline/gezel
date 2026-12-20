import { describe, expect, it } from 'vitest';
import { TaskLineageIndex } from './task-lineage-index.js';

describe('TaskLineageIndex', () => {
  it('maps parents to children and follows a child that changes parent', () => {
    const index = new TaskLineageIndex();
    index.note({ projectId: 'p', num: 1 });
    index.note({ projectId: 'p', num: 3, parentTaskRef: 'p/1' });
    index.note({ projectId: 'p', num: 2, parentTaskRef: 'p/1' });
    index.note({ projectId: 'q', num: 2, parentTaskRef: 'p/1' });
    expect(index.childNums('p', 'p/1')).toEqual([2, 3]);
    expect(index.childNums('q', 'p/1')).toEqual([2]);

    index.note({ projectId: 'p', num: 3, parentTaskRef: 'p/2' });
    index.note({ projectId: 'p', num: 2 });
    expect(index.childNums('p', 'p/1')).toEqual([]);
    expect(index.childNums('p', 'p/2')).toEqual([3]);
  });

  it('knows which tasks belong to a subtree, at any depth', () => {
    const index = new TaskLineageIndex();
    index.note({ projectId: 'p', num: 1 });
    index.note({ projectId: 'p', num: 2, parentTaskRef: 'p/1' });
    index.note({ projectId: 'p', num: 3, parentTaskRef: 'p/2' });
    index.note({ projectId: 'p', num: 4 });
    expect([1, 2, 3, 4].map((num) => index.isWithin('p', num, 'p/1'))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(index.isWithin('p', 1, 'p/2')).toBe(false);
    // A parent in another project ends the chain, and a cycle does not hang.
    index.note({ projectId: 'p', num: 5, parentTaskRef: 'q/1' });
    index.note({ projectId: 'p', num: 6, parentTaskRef: 'p/7' });
    index.note({ projectId: 'p', num: 7, parentTaskRef: 'p/6' });
    expect(index.isWithin('p', 5, 'p/1')).toBe(false);
    expect(index.isWithin('p', 6, 'p/1')).toBe(false);
  });

  it('is complete only once a full listing says so', () => {
    const index = new TaskLineageIndex();
    index.note({ projectId: 'p', num: 2, parentTaskRef: 'p/1' });
    expect(index.isComplete('p')).toBe(false);
    index.markComplete('p');
    expect(index.isComplete('p')).toBe(true);
    expect(index.isComplete('q')).toBe(false);
  });
});
