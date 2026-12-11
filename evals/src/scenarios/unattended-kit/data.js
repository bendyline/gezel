function csvLine(fields) {
  return fields
    .map((field) => {
      const s = String(field);
      return /[",\n\r]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    })
    .join(',');
}

function parseCsvLine(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      fields.push(field);
      field = '';
    } else {
      field += c;
    }
  }
  fields.push(field);
  return fields;
}

function table(rows) {
  if (rows.length === 0) return '';
  const columns = Math.max(...rows.map((row) => row.length));
  const numeric = [];
  const widths = [];
  for (let c = 0; c < columns; c += 1) {
    const body = rows.slice(1).map((row) => row[c]);
    numeric[c] = body.length > 0 && body.every((value) => typeof value === 'number');
    widths[c] = Math.max(...rows.map((row) => String(row[c] ?? '').length));
  }
  return rows
    .map((row) => {
      const cells = [];
      for (let c = 0; c < columns; c += 1) {
        const s = String(row[c] ?? '');
        cells.push(numeric[c] ? s.padStart(widths[c]) : s.padEnd(widths[c]));
      }
      return cells.join('  ').trimEnd();
    })
    .join('\n');
}

module.exports = { csvLine, parseCsvLine, table };
