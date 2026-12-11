function luhn(number) {
  const digits = String(number).replace(/[\s-]/g, '');
  if (!/^\d{2,}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function maskCard(number) {
  const visible = String(number).replace(/[\s-]/g, '');
  const masked = '•'.repeat(Math.max(0, visible.length - 4)) + visible.slice(-4);
  const groups = [];
  for (let end = masked.length; end > 0; end -= 4) {
    groups.unshift(masked.slice(Math.max(0, end - 4), end));
  }
  return groups.join(' ');
}

module.exports = { luhn, maskCard };
