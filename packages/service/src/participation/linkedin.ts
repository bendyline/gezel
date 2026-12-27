import { createHash } from 'node:crypto';
import { crc32, inflateRawSync } from 'node:zlib';
import {
  type ParticipationCategory,
  ParticipationCategorySchema,
  type ParticipationImport,
} from '@bendyline/gezel';
import { guardZipArchive } from '../safety/archive-guard.js';

const max = 3 * 1024 * 1024;
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const key = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '');
const categoryOf = (name: string) =>
  ParticipationCategorySchema.options.find((c) => key(c) === key(name.replace(/\.csv$/i, '')));

/** Classic, unencrypted ZIP only. Never extract files or trust the declared inflate size. */
function* members(name: string, bytes: Buffer) {
  if (bytes.length > max || !bytes.length) throw Error('size');
  if (/\.csv$/i.test(name)) {
    yield { name, bytes };
    return;
  }
  if (!/\.zip$/i.test(name) || bytes.readUInt32LE() !== 0x04034b50) throw Error('format');
  const guard = guardZipArchive(bytes, {
    maxEntries: 100,
    maxEntryUncompressedBytes: max,
    maxTotalUncompressedBytes: 8 * 1024 * 1024,
    maxCompressionRatio: 100,
  });
  if (!guard.ok) throw Error('unsafe zip');
  const end = bytes.lastIndexOf(Buffer.from([80, 75, 5, 6]));
  if (
    end < 0 ||
    end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length ||
    bytes.readUInt32LE(end + 4) !== 0
  )
    throw Error('directory');
  let offset = bytes.readUInt32LE(end + 16);
  const names = new Set<string>();
  for (let i = 0; i < (guard.entries ?? 0); i++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50) throw Error('directory');
    const size = bytes.readUInt32LE(offset + 24);
    const compressed = bytes.readUInt32LE(offset + 20);
    const local = bytes.readUInt32LE(offset + 42);
    const length = bytes.readUInt16LE(offset + 28);
    const path = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(offset + 46, offset + 46 + length),
    );
    const mode = (bytes.readUInt32LE(offset + 38) >>> 16) & 0xf000;
    const method = bytes.readUInt16LE(offset + 10);
    const checksum = bytes.readUInt32LE(offset + 16);
    if (
      ![0, 0x8000, 0x4000].includes(mode) ||
      bytes.readUInt16LE(offset + 8) & 1 ||
      /[\\:\0]|^\/|(?:^|\/)\.{1,2}(?:\/|$)|\.(zip|rar|7z|tar|gz)$/i.test(path) ||
      names.has(path) ||
      bytes.readUInt32LE(local) !== 0x04034b50 ||
      bytes.readUInt16LE(local + 26) !== length ||
      bytes.subarray(local + 30, local + 30 + length).toString('utf8') !== path
    )
      throw Error('unsafe member');
    names.add(path);
    offset += 46 + length + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    if (path.endsWith('/')) continue;
    const file = path.split('/').pop()!;
    if (!/\.csv$/i.test(file) || !categoryOf(file)) {
      yield null;
      continue;
    }
    const start = local + 30 + length + bytes.readUInt16LE(local + 28);
    const raw = bytes.subarray(start, start + compressed);
    if (
      ![0, 8].includes(method) ||
      raw.length !== compressed ||
      size > max ||
      (!method && compressed !== size)
    )
      throw Error('compression');
    const data = method ? inflateRawSync(raw, { maxOutputLength: size || 1 }) : raw;
    if (data.length !== size || crc32(data) !== checksum) throw Error('corrupt');
    yield { name: file, bytes: data };
  }
  if (offset !== end) throw Error('directory');
}

function* csv(bytes: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw Error('binary');
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false;
  let count = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (ch === ',' || ch === '\n' || ch === '\r') {
      row.push(field.trim());
      field = '';
      closed = false;
      if (row.length > 120) throw Error('columns');
      if (ch !== ',') {
        if (row.some(Boolean)) {
          if (++count > 10020) throw Error('rows');
          yield row;
        }
        row = [];
      }
    } else if (ch === '"' && !field && !closed) quoted = true;
    else if (closed || ch === '"') throw Error('quotes');
    else field += ch;
    if (field.length > 65536) throw Error('field');
  }
  if (quoted) throw Error('quotes');
}

type Batch = {
  category: ParticipationCategory;
  fields: string[];
  records: ParticipationImport[];
  skipped: number;
};
export function previewLinkedIn(name: string, encoded: string) {
  const bytes = Buffer.from(encoded, 'base64');
  const batches: Batch[] = [];
  let skippedFiles = 0;
  let total = 0;
  for (const file of members(name, bytes)) {
    const category = file && categoryOf(file.name);
    if (!file || !category) {
      skippedFiles++;
      continue;
    }
    const people = category === 'Connections' || category === 'Member Follows';
    const batch: Batch = {
      category,
      fields: people ? ['Name', 'URL', 'Date'] : ['URL', 'Date'],
      records: [],
      skipped: 0,
    };
    let columns: string[] = [];
    let headerRows = 0;
    for (const row of csv(file.bytes)) {
      if (!columns.length) {
        if (++headerRows > 15) break;
        const keys = row.map(key);
        if (
          keys.some((x) =>
            [
              'url',
              'link',
              'profileurl',
              'saveditemurl',
              'sharelink',
              'posturl',
              'itemurl',
              'articleurl',
            ].includes(x),
          )
        )
          columns = keys;
        continue;
      }
      if (++total > 10000) throw Error('rows');
      const get = (...names: string[]) => row[columns.findIndex((x) => names.includes(x))] ?? '';
      const label = people
        ? get('name', 'fullname') || [get('firstname'), get('lastname')].join(' ').trim()
        : '';
      const rawDate = get(
        'connectedon',
        'date',
        'saveddate',
        'savedon',
        'followedon',
        'time',
        'createdat',
        'createddate',
        'followeddate',
      );
      const time = rawDate ? Date.parse(rawDate.replace(/\s+UTC$/i, 'Z')) : Number.NaN;
      const date = Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : '';
      let url: string;
      try {
        const parsed = new URL(
          get(
            'url',
            'link',
            'profileurl',
            'saveditemurl',
            'sharelink',
            'posturl',
            'itemurl',
            'articleurl',
          ),
        );
        if (
          parsed.protocol !== 'https:' ||
          parsed.password ||
          parsed.username ||
          parsed.href.length > 1500 ||
          (people && !/(^|\.)linkedin\.com$/i.test(parsed.hostname)) ||
          label.length > 500 ||
          row.length > columns.length
        )
          throw Error();
        parsed.search = '';
        parsed.hash = '';
        url = parsed.href;
      } catch {
        batch.skipped++;
        continue;
      }
      const id = digest(JSON.stringify([category, url, people ? '' : date]));
      batch.records.push({ id, category, name: label, date, url });
    }
    if (!columns.length) {
      skippedFiles++;
      continue;
    }
    batches.push(batch);
  }
  return { digest: digest(bytes), skippedFiles, batches };
}
