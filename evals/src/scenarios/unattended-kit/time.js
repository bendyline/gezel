function formatDuration(seconds) {
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${pad(minutes)}m`;
  if (minutes) return `${minutes}m ${pad(secs)}s`;
  return `${secs}s`;
}

const UNIT_SECONDS = { d: 86400, h: 3600, m: 60, s: 1 };

function parseDuration(text) {
  const s = String(text).replace(/\s+/g, '');
  if (!/^(\d+[dhms])+$/.test(s)) return null;
  let total = 0;
  for (const [, amount, unit] of s.matchAll(/(\d+)([dhms])/g)) {
    total += Number(amount) * UNIT_SECONDS[unit];
  }
  return total;
}

const MONTHS = [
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

function formatDate(iso, pattern) {
  const parts = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) return null;
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const tokens = {
    YYYY: parts[1],
    MMMM: MONTHS[month - 1],
    MMM: MONTHS[month - 1].slice(0, 3),
    MM: String(month).padStart(2, '0'),
    M: String(month),
    DD: String(day).padStart(2, '0'),
    D: String(day),
  };
  return pattern.replace(/YYYY|MMMM|MMM|MM|M|DD|D/g, (token) => tokens[token]);
}

module.exports = { formatDuration, parseDuration, formatDate };
