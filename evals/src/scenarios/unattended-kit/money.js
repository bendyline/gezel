const SYMBOLS = { USD: '$', GBP: '£', EUR: '€' };

function groupThousands(digits, separator) {
  let out = '';
  for (let i = 0; i < digits.length; i += 1) {
    if (i > 0 && (digits.length - i) % 3 === 0) out += separator;
    out += digits[i];
  }
  return out;
}

function formatMoney(cents, currency) {
  const symbol = SYMBOLS[currency];
  if (symbol === undefined) throw new Error(`unknown currency ${currency}`);
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const whole = String(Math.floor(abs / 100));
  const fraction = String(abs % 100).padStart(2, '0');
  if (currency === 'EUR') return `${sign}${groupThousands(whole, '.')},${fraction} €`;
  return `${sign}${symbol}${groupThousands(whole, ',')}.${fraction}`;
}

function parseMoney(text) {
  let s = String(text).trim();
  let sign = 1;
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1).trim();
  }
  let whole;
  let fraction;
  if (s.endsWith('€')) {
    s = s.slice(0, -1).trim();
    if (!/^(\d{1,3}(\.\d{3})*|\d+)(,\d{1,2})?$/.test(s)) return null;
    [whole, fraction = ''] = s.split(',');
    whole = whole.replace(/\./g, '');
  } else if (s.startsWith('$') || s.startsWith('£')) {
    s = s.slice(1);
    if (!/^(\d{1,3}(,\d{3})*|\d+)(\.\d{1,2})?$/.test(s)) return null;
    [whole, fraction = ''] = s.split('.');
    whole = whole.replace(/,/g, '');
  } else {
    return null;
  }
  return sign * (Number(whole) * 100 + Number(fraction.padEnd(2, '0')));
}

function splitBill(cents, people) {
  const base = Math.floor(cents / people);
  const extra = cents - base * people;
  return Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0));
}

module.exports = { formatMoney, parseMoney, splitBill };
