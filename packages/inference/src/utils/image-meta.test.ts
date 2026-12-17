import { describe, expect, it } from 'vitest';
import { readImageMeta, withoutPngTextChunks } from './image-meta.js';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A chunk with a zero CRC: the stripper drops or keeps chunks whole and never reads one. */
function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}

function ihdr(width: number, height: number): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  return chunk('IHDR', data);
}

/** iTXt: keyword, NUL, compression flag and method, empty language and translated keyword, text. */
function itxt(keyword: string, text: string): Buffer {
  return chunk('iTXt', Buffer.from(`${keyword}\0\0\0\0\0${text}`, 'latin1'));
}

function png(...chunks: Buffer[]): Buffer {
  return Buffer.concat([SIGNATURE, ihdr(64, 32), ...chunks, chunk('IEND', Buffer.alloc(0))]);
}

describe('withoutPngTextChunks', () => {
  it('drops the engine program and keeps the prompt the index reads', () => {
    const idat = chunk('IDAT', Buffer.from([1, 2, 3]));
    const params = itxt('parameters', 'a lamp\nSeed: 42');
    const out = withoutPngTextChunks(
      png(itxt('dgl', 'model_path = "/Users/someone/.gezel/engines/x.gguf"'), params, idat),
      ['dgl'],
    );
    expect(out).toEqual(png(params, idat));
    expect(out.includes('/Users/someone')).toBe(false);
    expect(readImageMeta(out)).toEqual({ format: 'png', width: 64, height: 32 });
  });

  it('drops a tEXt chunk by keyword too', () => {
    const text = chunk('tEXt', Buffer.from('dgl\0program', 'latin1'));
    expect(withoutPngTextChunks(png(text), ['dgl'])).toEqual(png());
  });

  it('returns the very same buffer when nothing matches', () => {
    const original = png(itxt('parameters', 'a lamp'));
    expect(withoutPngTextChunks(original, ['dgl'])).toBe(original);
  });

  it('leaves anything that is not a whole PNG alone', () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(withoutPngTextChunks(jpeg, ['dgl'])).toBe(jpeg);
    const truncated = png(itxt('dgl', 'x')).subarray(0, 40);
    expect(withoutPngTextChunks(truncated, ['dgl'])).toBe(truncated);
    const noEnd = Buffer.concat([SIGNATURE, ihdr(1, 1), itxt('dgl', 'x')]);
    expect(withoutPngTextChunks(noEnd, ['dgl'])).toBe(noEnd);
  });
});
