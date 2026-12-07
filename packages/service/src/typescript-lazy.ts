import { createRequire } from 'node:module';
import type ts from 'typescript';

const require = createRequire(import.meta.url);
let loaded: typeof ts | undefined;

/**
 * The TypeScript compiler, loaded the first time something compiles or parses
 * a script. Imported at startup it added about 30 MB to every daemon, and
 * most daemons never compile one (docs/footprint.md). The tool server keeps
 * the same loader in packages/mcp/src/typescript-lazy.ts.
 */
export function typescript(): typeof ts {
  loaded ??= require('typescript') as typeof ts;
  return loaded;
}
