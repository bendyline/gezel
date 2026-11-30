/**
 * Save-time check of the regular expressions an author wrote into a step's
 * gate, compiled the way the gate will compile them. Kept outside checks/:
 * reading a gate needs the gate schema, and checks/ is bundled into the SDK.
 */
import { compileGatePattern } from './checks/gate-pattern.js';
import { type GateCheck, type StepGateUnion, normalizeStepGate } from './schemas/gate.js';

/** A pattern the runtime fills from parameters is checked once it is filled, not before. */
const TEMPLATED = /\{\{[^}]*\}\}/;

function problem(where: string, pattern: string, flags: string | undefined): string | null {
  if (TEMPLATED.test(pattern) || (flags !== undefined && TEMPLATED.test(flags))) return null;
  const compiled = compileGatePattern(pattern, flags);
  if (compiled.ok) return null;
  return `${where} /${pattern}/${flags ?? ''} is not a regular expression JavaScript can run (${compiled.error}).`;
}

/** Why each regular expression in one gate check cannot run; empty when all can. */
export function gateCheckPatternProblems(check: GateCheck): string[] {
  const found: (string | null)[] = [];
  switch (check.kind) {
    case 'contains':
    case 'notContains':
    case 'valuesSubsetOf':
      found.push(problem(`${check.kind} pattern`, check.pattern, check.flags));
      break;
    case 'citationsResolve':
      if (check.pattern)
        found.push(problem('citationsResolve pattern', check.pattern, check.flags));
      break;
    case 'unsupportedClaims':
      for (const entry of check.patterns) {
        found.push(problem('unsupportedClaims pattern', entry.pattern, check.flags ?? 'i'));
      }
      break;
    case 'valueGrounding':
      for (const fact of check.facts) {
        for (const src of [...fact.required, ...(fact.forbidden ?? [])]) {
          found.push(problem(`valueGrounding fact "${fact.id}" pattern`, src, 'i'));
        }
      }
      break;
    default:
      break;
  }
  return found.filter((p): p is string => p !== null);
}

/** Stdlib gate scripts that take an authored `pattern` input. */
const PATTERN_SCRIPTS = new Set(['checkContains', 'checkGrepMatches']);

/** Why each regular expression in a step's gate cannot run; empty when all can. */
export function stepGatePatternProblems(gate: StepGateUnion): string[] {
  const normalized = normalizeStepGate(gate);
  const problems = normalized.checks.flatMap(gateCheckPatternProblems);
  for (const script of normalized.scripts) {
    if (script.scope !== 'standard' || !PATTERN_SCRIPTS.has(script.name)) continue;
    const pattern = script.inputs?.pattern;
    const flags = script.inputs?.flags;
    if (typeof pattern !== 'string') continue;
    const p = problem(`${script.name} pattern`, pattern, typeof flags === 'string' ? flags : 'i');
    if (p) problems.push(p);
  }
  return problems;
}
