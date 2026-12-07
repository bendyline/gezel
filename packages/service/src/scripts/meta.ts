import { readFile } from 'node:fs/promises';
import { parseScriptMeta } from './script-runtime-lazy.js';

export { parseScriptMeta };

export async function readScriptMeta(scriptPath: string) {
  return parseScriptMeta(await readFile(scriptPath, 'utf8'), scriptPath);
}
