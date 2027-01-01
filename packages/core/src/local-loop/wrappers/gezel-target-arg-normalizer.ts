import { isGezelMcp } from '../gezel-mcp.js';
import type { McpServerSpec } from '../mcp-spec.js';
import type { McpToolWrapper } from '../mcp-wrapper-types.js';

/**
 * `message_gezel` and `ask_gezel` advertise one required target, `gezel`,
 * so a grammar-constrained engine writes it before the long body. Models
 * still reach for `gezelId`, which the tools used to accept as an alias;
 * move it to `gezel` before validation rather than fail the call.
 */
const TARGET_TOOLS = new Set(['message_gezel', 'ask_gezel']);

export const GezelTargetArgNormalizer: McpToolWrapper = {
  id: 'gezel-target-arg-normalizer',
  matches(spec: McpServerSpec): boolean {
    return isGezelMcp(spec);
  },
  async preProcess(toolName, args) {
    if (!TARGET_TOOLS.has(toolName) || !('gezelId' in args)) return { kind: 'allow' };
    const next = { ...args };
    const named = typeof next.gezel === 'string' && next.gezel.trim() !== '';
    if (!named && typeof next.gezelId === 'string') next.gezel = next.gezelId;
    delete next.gezelId;
    return { kind: 'allow', args: next };
  },
};
