import { defineScript, gezel } from '@bendyline/gezel-sdk';
import { gateResult } from '@bendyline/gezel-sdk/checks';
export const meta = defineScript({
  name: 'checkCalendarLabels',
  kind: 'gate',
  description: 'Check weekday and calendar dates in a dated handoff.',
  inputs: {
    file: { type: 'string', required: true, description: 'Handoff artifact.' },
    scopeFile: {
      type: 'string',
      required: true,
      description: 'Scope containing the reference date when provided.',
    },
  },
  outputs: {
    decision: { type: 'string', description: 'Approve or reject.' },
    message: { type: 'string', description: 'Correction for the planner.' },
  },
  requires: ['artifacts.read'],
} as const);
function calendarDay(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const iso = /^(\d{4}-\d{2}-\d{2})(?=$|T|\s)/.exec(value.trim())?.[1];
  if (!iso) return null;
  const day = new Date(`${iso}T12:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === iso ? day : null;
}

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const weekday =
  '(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sun|Mon|Tue(?:s)?|Wed(?:s)?|Thu(?:rs?)?|Fri|Sat)\\.?';
const month = `(${months.map((m) => `${m.slice(0, 3)}(?:${m.slice(3)})?`).join('|')}|Sept)\\.?`;
const dateToken = `(\\d{4}-\\d{2}-\\d{2}|${month.replace('(', '(?:')}\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{1,2}\\s+${month.replace('(', '(?:')}(?:\\s+\\d{4})?)`;
const separator = '[\\s,|:()–—-]{1,9}';

// Dates in a countdown can fall in December before a January departure.
// With no year on the label, resolve it to the nearest occurrence to departure.
function labelDay(label: string, anchor: Date): Date | null {
  if (/^\d{4}-/.test(label)) return calendarDay(label);
  const name = /[a-z]{3,}/i.exec(label)?.[0]?.slice(0, 3).toLowerCase();
  const monthIndex = months.findIndex((m) => m.slice(0, 3).toLowerCase() === name);
  const numbers = label.match(/\d+/g) ?? [];
  const day = Number(numbers[0]);
  const year = anchor.getUTCFullYear();
  const years = numbers[1] ? [Number(numbers[1])] : [year, year - 1, year + 1];
  const candidates = years
    .map((y) =>
      calendarDay(
        `${String(y)}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      ),
    )
    .filter((d): d is Date => d !== null);
  return (
    candidates.sort(
      (a, b) => Math.abs(a.getTime() - anchor.getTime()) - Math.abs(b.getTime() - anchor.getTime()),
    )[0] ?? null
  );
}

function verify(text: string, scope: string): string | null {
  const header = scope
    .replace(/[*_`]/g, '')
    .split(/\r?\n/)
    .find((line) => /^\s*(?:[-*>#]\s*)*reference date\s*:/i.test(line));
  const iso = header?.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  const anchor = calendarDay(iso);
  const lines = text.replace(/[*_`]/g, '').split(/\r?\n/);
  const pattern = new RegExp(
    `\\b(?:${weekday}${separator}${dateToken}|${dateToken}${separator}${weekday})(?![\\w-])`,
    'gi',
  );
  for (const line of lines) {
    for (const match of line.matchAll(pattern)) {
      const label = (match[2] ?? match[3])!;
      const stated = (match[1] ?? match[4])!;
      const hasYear = /\b\d{4}\b/.test(label);
      if (!hasYear && !anchor)
        return 'A numbered date next to a weekday needs a year or a household reference date. Keep the requested weekday on its own if the date is unknown.';
      const day = labelDay(label, anchor ?? new Date('2000-01-01T12:00:00Z'));
      if (!day) return `Invalid date in "${match[0]}". Check the calendar.`;
      const actual = weekdays[day.getUTCDay()]!;
      if (actual.slice(0, 3).toLowerCase() !== stated.slice(0, 3).toLowerCase())
        return `Correct "${match[0]}". ${day.toISOString().slice(0, 10)} is ${actual}.`;
    }
  }
  return null;
}
const problem = verify(
  await gezel.artifacts.read(String(gezel.input.file)),
  await gezel.artifacts.read(String(gezel.input.scopeFile)),
);
gezel.output(gateResult(!problem, problem ?? 'The calendar labels in the handoff agree.'));
