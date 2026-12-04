import type { HostToolExecutor } from '@bendyline/gezel/local-loop';
import type { SessionOpts } from './types.js';
/** The executor a provider's session runs tools through; the contract lives in core. */
export type ToolExecutor = HostToolExecutor;
export type ToolExecutorFactory = (
  options: SessionOpts,
  logPrefix: string,
) => Promise<ToolExecutor>;
export async function createToolExecutor(
  options: SessionOpts,
  logPrefix: string,
): Promise<ToolExecutor> {
  if (options.toolExecutorFactory) return options.toolExecutorFactory(options, logPrefix);
  if (options.mcpServer || options.extraMcpServers?.length)
    throw new Error('MCP tools require a host tool executor');
  return {
    isEmpty: () => true,
    getOpenAITools: () => [],
    hasTool: () => false,
    hasCallableRestriction: () => false,
    isRestrictedFromCalling: () => false,
    callTool: async () => {
      throw new Error('No host tools are installed');
    },
    callToolRich: async () => {
      throw new Error('No host tools are installed');
    },
    stop: async () => {},
  };
}
