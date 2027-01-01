/** C0 and C1 control characters (U+0000–U+001F, U+007F–U+009F). */
export function hasControlCharacters(value: string): boolean {
  for (const ch of value) {
    const cp = ch.codePointAt(0) as number;
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true;
  }
  return false;
}
