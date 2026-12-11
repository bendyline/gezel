function ordinal(n) {
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th';
  return `${n}${suffix}`;
}

function formatPercent(ratio, digits = 0) {
  return `${(ratio * 100).toFixed(digits)}%`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

const NUMERALS = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

function romanize(n) {
  if (!Number.isInteger(n) || n < 1 || n > 3999) return null;
  let rest = n;
  let out = '';
  for (const [value, numeral] of NUMERALS) {
    while (rest >= value) {
      out += numeral;
      rest -= value;
    }
  }
  return out;
}

function unromanize(text) {
  const s = String(text).toUpperCase();
  if (!/^[MDCLXVI]+$/.test(s)) return null;
  const values = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 };
  let total = 0;
  for (let i = 0; i < s.length; i += 1) {
    const value = values[s[i]];
    const next = values[s[i + 1]] || 0;
    total += value < next ? -value : value;
  }
  return romanize(total) === s ? total : null;
}

function formatRange(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1;
    if (j - i >= 2) {
      parts.push(`${sorted[i]}-${sorted[j]}`);
    } else {
      for (let k = i; k <= j; k += 1) parts.push(String(sorted[k]));
    }
    i = j + 1;
  }
  return parts.join(', ');
}

function parseRange(text) {
  const found = new Set();
  for (const part of String(text).split(',')) {
    const p = part.trim();
    if (!p) continue;
    const span = p.match(/^(\d+)\s*-\s*(\d+)$/);
    if (span) {
      for (let n = Number(span[1]); n <= Number(span[2]); n += 1) found.add(n);
    } else if (/^\d+$/.test(p)) {
      found.add(Number(p));
    } else {
      return null;
    }
  }
  return [...found].sort((a, b) => a - b);
}

module.exports = {
  ordinal,
  formatPercent,
  formatBytes,
  romanize,
  unromanize,
  formatRange,
  parseRange,
};
