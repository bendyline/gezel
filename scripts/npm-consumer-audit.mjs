/**
 * Severity gate for `npm audit --json` over the clean npm-consumer install in
 * check-package-consumers.mjs.
 *
 * WHY a separate module: the consumer check does all of its work at import
 * time, so its decision logic could not be tested.
 *
 * Critical only, like the workspace gates the CI workflows run. High
 * advisories are printed, never failed: most are unreachable from Gezel, and
 * they arrive on npm's schedule, so blocking on them turned releases red for
 * advisories published hours earlier with no fix in the pinned major (13 node-tar
 * highs, 2026-12-02). The desktop gate's reviewed pnpm patches and exceptions do
 * not reach external npm consumers, so this check keeps its own allowlist.
 *
 * ReDoS advisories never block (`isRegexDenialOfService`); the check prints
 * them instead.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRegexDenialOfService } from './audit-vulnerability-policy.mjs';

const BLOCKING = new Set(['critical']);
const REPORTED = new Set(['high', 'critical']);

export const AUDIT_ALLOWLIST_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  'npm-consumer-audit-allowlist.json',
);

/**
 * @typedef {{ id: string, reason: string, expires: string }} AllowlistEntry
 * @typedef {{ id: string, severity: string, pkg: string, title: string, regexDenial: boolean }} Advisory
 */

/** @returns {AllowlistEntry[]} */
export function readAuditAllowlist(path = AUDIT_ALLOWLIST_PATH) {
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const entries = Array.isArray(parsed?.advisories) ? parsed.advisories : [];
  for (const entry of entries) {
    if (!entry?.id || !entry?.reason || !/^\d{4}-\d{2}-\d{2}$/.test(entry?.expires ?? '')) {
      throw new Error(
        `${path}: every allowlist entry needs an advisory id, a reason, and an expires date (YYYY-MM-DD)`,
      );
    }
  }
  return entries;
}

/**
 * Critical advisories that are not ReDoS and that no unexpired allowlist entry
 * covers. Advisory ids come from the GHSA URL npm reports.
 *
 * @param {any} report parsed `npm audit --json`
 * @param {AllowlistEntry[]} allowlist
 * @param {Date} [now]
 * @returns {Advisory[]}
 */
export function blockingAdvisories(report, allowlist, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const accepted = new Set(allowlist.filter((e) => e.expires >= today).map((e) => e.id));
  return reportedAdvisories(report).filter(
    (a) => BLOCKING.has(a.severity) && !a.regexDenial && !accepted.has(a.id),
  );
}

/**
 * High and critical advisories the check prints but never blocks on: every
 * high advisory, and ReDoS at any severity.
 *
 * @param {any} report parsed `npm audit --json`
 * @returns {Advisory[]}
 */
export function nonBlockingAdvisories(report) {
  return reportedAdvisories(report).filter((a) => !BLOCKING.has(a.severity) || a.regexDenial);
}

/** @returns {Advisory[]} */
function reportedAdvisories(report) {
  const found = new Map();
  for (const [pkg, vulnerability] of Object.entries(report?.vulnerabilities ?? {})) {
    for (const via of vulnerability?.via ?? []) {
      // String entries point at another package's advisory; the object form
      // is the advisory itself, reported under the package it affects.
      if (typeof via !== 'object' || via === null) continue;
      if (!REPORTED.has(via.severity)) continue;
      const id = /GHSA-[\w-]+/i.exec(String(via.url ?? ''))?.[0] ?? String(via.source ?? via.title);
      found.set(`${id}:${pkg}`, {
        id,
        severity: via.severity,
        pkg,
        title: String(via.title ?? ''),
        regexDenial: isRegexDenialOfService(via),
      });
    }
  }
  return [...found.values()];
}
