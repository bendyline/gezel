/**
 * Regular expressions an author writes into a gate: `contains` and its kin,
 * the grounding checks, and the stdlib `checkContains` / `checkGrepMatches`
 * scripts. One compiler, so the save-time check and the gate agree.
 *
 * Authors, people and models alike, bring PCRE and Python habits. The common
 * one is a leading inline-flag group: `(?i)PASS`. JavaScript accepts the
 * scoped form `(?i:PASS)` but rejects a bare leading `(?i)` as an invalid
 * group, so the gate answered "invalid gate pattern" on every attempt and a
 * started task cannot change its checks: Inkling 2 Mini authored one in
 * craftbook-author-linear and the run could never pass (2026-11-27). A
 * leading group of flags JavaScript has (`i`, `m`, `s`), alone or after `^`,
 * is read as those flags.
 */
import { type GateCheck, type StepGateUnion, normalizeStepGate } from '../schemas/gate.js';

const LEADING_INLINE_FLAGS = /^(\^?)\(\?([ims]+)\)/;

export type GatePatternResult = { ok: true; re: RegExp } | { ok: false; error: string };

export function compileGatePattern(pattern: string, flags?: string): GatePatternResult {
  let source = pattern;
  let merged = flags ?? '';
  for (let m = LEADING_INLINE_FLAGS.exec(source); m; m = LEADING_INLINE_FLAGS.exec(source)) {
    source = `${m[1]}${source.slice(m[0].length)}`;
    merged += m[2];
  }
  try {
    return { ok: true, re: new RegExp(source, [...new Set(merged)].join('')) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // V8 says "Invalid regular expression: /<source>/<flags>: <reason>"; keep the reason.
    const reason = message.startsWith('Invalid regular expression:')
      ? message.slice(message.lastIndexOf(': ') + 2)
      : message;
    return { ok: false, error: reason };
  }
}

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
