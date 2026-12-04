import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const scripts = (await readdir(scriptsDir))
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  .sort();

// Gate scripts follow the check* naming convention; everything else is an
// action script and must say so explicitly (`kind: 'action'`).
const gateScripts = scripts.filter((name) => name.startsWith('check'));
const actionScripts = scripts.filter((name) => !name.startsWith('check'));

describe('standard script contracts', () => {
  it('keeps the expected standard library breadth', () => {
    expect(gateScripts).toHaveLength(52);
    expect(actionScripts).toEqual([
      'ensureIndexFresh.ts',
      'finalizeReceiptInventory.ts',
      'mergeCorpusCoverage.ts',
      'prepareTranslationSources.ts',
      'publishCorpusBatches.ts',
      'publishCorpusCoverageShard.ts',
      'publishGeneratedFileObservations.ts',
      'publishInterviewEvidence.ts',
      'publishSurveyChoiceCounts.ts',
      'publishTranslationChanges.ts',
      'storeRecords.ts',
      'summarizePullRequestCorpus.ts',
      'summarizePullRequestObservations.ts',
      'tallySurveyChoices.ts',
    ]);
  });

  it.each(scripts)('%s has loadable, discoverable metadata', async (filename) => {
    const source = await readFile(join(scriptsDir, filename), 'utf8');
    const expectedName = basename(filename, '.ts');

    expect(source).toContain('export const meta = defineScript({');
    expect(source).toMatch(new RegExp(`name:\\s*['"]${expectedName}['"]`));
    expect(source).toMatch(/description:\s*/);
    expect(source).toMatch(/inputs:\s*{/);
    expect(source).toMatch(/outputs:\s*{/);
    expect(source).toMatch(/requires:\s*\[[^\]]+\]/s);
    expect(source).toContain('gezel.output(');
  });

  it.each(gateScripts)('%s declares the gate contract', async (filename) => {
    const source = await readFile(join(scriptsDir, filename), 'utf8');

    expect(source).toMatch(/kind:\s*['"]gate['"]/);
    expect(source).toMatch(/decision:\s*{/);
    expect(source).toMatch(/message:\s*{/);
  });

  it.each(actionScripts)('%s declares kind action explicitly', async (filename) => {
    const source = await readFile(join(scriptsDir, filename), 'utf8');

    expect(source).toMatch(/kind:\s*['"]action['"]/);
  });

  it.each(scripts)('%s stays inside the SDK capability boundary', async (filename) => {
    const source = await readFile(join(scriptsDir, filename), 'utf8');

    expect(source).not.toMatch(/from\s+['"]node:/);
    expect(source).not.toMatch(/\bprocess\s*\./);
    expect(source).not.toMatch(/\b(?:eval|Function)\s*\(/);
    expect(source).not.toMatch(/\b(?:fetch|XMLHttpRequest)\s*\(/);
  });
});
