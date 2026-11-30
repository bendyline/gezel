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
 *
 * This folder ships as `@bendyline/gezel-sdk/checks`, bundled into script
 * sandboxes, so it imports no schemas: the save-time checks that read a gate
 * live in ../gate-pattern-problems.ts.
 */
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
