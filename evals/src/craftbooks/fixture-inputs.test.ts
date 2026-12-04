import { describe, expect, it } from 'vitest';
import { evalSpecFromTestSpec } from './adapter.ts';
import { evalFixtureInputs } from './fixture-inputs.ts';
import { loadCraftbookTestSpecsSync } from './test-spec-loader.ts';

const loaded = loadCraftbookTestSpecsSync().find((spec) => spec.craftbookId === 'codemod-sweep')!;

it('lets the installed app repair workflow failures and expires evidence across test versions', () => {
  const current = structuredClone(loaded);
  current.hasSpawn = false;
  current.spec.mode = 'workflow';
  current.spec.setup.projectType = { typeId: 'sample-app' };
  expect(evalSpecFromTestSpec(current).repairPolicy).toBe('runtime');
  delete current.spec.setup.projectType;
  expect(evalSpecFromTestSpec(current).repairPolicy).toBe('runtime');
  delete current.spec.mode;
  const old = evalSpecFromTestSpec(current, {
    validatedSpecVersion: '9.9.9',
    coverage: { status: 'validated', notes: 'Different book version.' },
  });
  expect(old.coverage.status).toBe('implemented');
  expect(old.repairPolicy).toBeUndefined();
});

describe('pinned fixture input correction', () => {
  it('keeps the unchanged helper seeded and graded without requiring it to be opened', () => {
    const original = structuredClone(loaded);
    const adapted = evalSpecFromTestSpec(loaded);
    const helper = adapted.setup?.files?.find((file) => file.path === 'src/log.js');
    expect(helper?.modelInput).toBe(false);
    expect(helper?.content).toBe(
      loaded.spec.setup.files?.find((file) => file.path === 'src/log.js')?.content,
    );
    expect(adapted.success.unchangedFixtures).toContain('src/log.js');
    expect(adapted.success.checks).toEqual(loaded.spec.success.checks);
    expect(adapted.setup?.files?.filter((file) => file.path !== 'src/log.js')).toEqual(
      loaded.spec.setup.files?.filter((file) => file.path !== 'src/log.js'),
    );
    expect(loaded).toEqual(original);
  });

  it.each(['version', 'book', 'content', 'explicit-input', 'invariant', 'surface'])(
    'does not exempt a fixture when its %s contract changes',
    (change) => {
      const changed = structuredClone(loaded);
      const helper = changed.spec.setup.files!.find((file) => file.path === 'src/log.js')!;
      if (change === 'version') changed.version = '1.0.7';
      if (change === 'book') changed.craftbookId = 'another-book';
      if (change === 'content') helper.content += '\n// fetchUserData\n';
      if (change === 'explicit-input') helper.modelInput = true;
      if (change === 'invariant') changed.spec.success.unchangedFixtures = [];
      if (change === 'surface') helper.surface = 'artifact';
      expect(evalFixtureInputs(changed)).toEqual(changed.spec.setup.files);
    },
  );
});
