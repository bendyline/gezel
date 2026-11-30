/**
 * Join one round's reply text onto what the turn has said so far. Each round
 * follows a tool round, so its text starts a new paragraph: joined bare, a
 * turn's three closing summaries read "…fix them in `index.html`.The gate
 * rejected the evaluate step…" (choplifter, 2026-11-28).
 */
export function appendRoundText(soFar: string, round: string): string {
  if (!round) return soFar;
  if (!soFar) return round;
  if (/\n\s*$/.test(soFar) || /^\s*\n/.test(round)) return `${soFar}${round}`;
  return `${soFar}\n\n${round}`;
}
