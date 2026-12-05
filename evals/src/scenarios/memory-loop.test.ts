import { describe, expect, it } from 'vitest';
import { HOUSE_STYLES } from '../memory-bench/styles.ts';
import { SUITES } from '../suites.ts';
import { SCENARIOS } from './index.ts';
import {
  APPLIED_PASS_SHARE,
  loopHeadline,
  loopRuleResults,
  memoryCaptureNaturalScenario,
  memoryLoopScenarios,
} from './memory-loop.ts';

const outcomes = (followed: readonly string[]) =>
  HOUSE_STYLES.coding.rules.map((rule) => ({
    id: rule.id,
    label: rule.label,
    followed: followed.includes(rule.id),
  }));

describe('the memory loop’s result', () => {
  const consolidated = {
    captured: {
      'snake-case': ['user' as const],
      'purpose-header': ['gezel' as const],
      'no-arrows': ['gezel' as const, 'project' as const],
      commonjs: ['gezel' as const],
    },
    inLessons: ['purpose-header'],
  };

  it('says where each rule went and whether a later session is always shown it', () => {
    const rules = loopRuleResults(outcomes(['snake-case', 'purpose-header']), consolidated);
    expect(rules.map((rule) => [rule.id, rule.alwaysShown])).toEqual([
      ['snake-case', true], // in the person's notes
      ['purpose-header', true], // in the lessons document
      ['no-arrows', false], // daily notes only: recall has to find it
      ['commonjs', false],
      ['error-codes', false],
      ['jsdoc-example', false],
    ]);
  });

  it('names each rule the work missed and how far it got', () => {
    const rules = loopRuleResults(outcomes(['snake-case']), consolidated);
    expect(loopHeadline('remembered', rules)).toBe(
      'captured 4/6; always shown 2/6; followed 1/6; not followed: purpose-header (shown, not followed), no-arrows (recall only), commonjs (recall only), error-codes (never captured), jsdoc-example (never captured)',
    );
  });

  it('reads the fresh arm as a baseline', () => {
    expect(loopHeadline('fresh', loopRuleResults(outcomes(['commonjs']), undefined))).toBe(
      'fresh: followed 1/6 with nothing taught',
    );
  });

  it('asks the taught arm for four of six', () => {
    expect(Math.ceil(HOUSE_STYLES.coding.rules.length * APPLIED_PASS_SHARE)).toBe(4);
  });
});

describe('the memory scenarios', () => {
  it('pair every taught arm with a fresh one', () => {
    expect(memoryLoopScenarios.map((s) => s.id)).toEqual([
      'memory-loop-coding-fresh',
      'memory-loop-coding',
      'memory-loop-writing-fresh',
      'memory-loop-writing',
    ]);
  });

  it('are registered and make up the memory suite', () => {
    for (const id of SUITES.memory!.scenarios) expect(SCENARIOS[id], id).toBeDefined();
    for (const scenario of [...memoryLoopScenarios, memoryCaptureNaturalScenario]) {
      expect(SUITES.memory!.scenarios).toContain(scenario.id);
    }
    expect(SUITES.memory!.scenarios).toContain('memory-bench');
  });

  it('leave automatic extraction on only where it is the thing measured', () => {
    expect(memoryCaptureNaturalScenario.memoryExtraction).toBe(true);
    for (const scenario of memoryLoopScenarios) expect(scenario.memoryExtraction).toBeUndefined();
    expect(SCENARIOS['memory-bench']!.memoryExtraction).toBeUndefined();
  });

  it('turn per-turn recall on for the loop, which reads daily notes through it', () => {
    for (const scenario of memoryLoopScenarios) expect(scenario.retrieval?.mode).toBe('balanced');
  });
});
