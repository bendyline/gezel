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

/** The built-in that shows the model a picture from the project. */
export const IMAGE_INSPECTION_TOOL = 'read_image_as_base64';

/**
 * `opts` for a session whose model cannot see images: the picture reader is
 * neither offered nor callable, and the tool server is told it is not
 * authorized, so no other tool's reply sends the model to it. Every local loop
 * already refuses the call; a model that only learns that from the refusal has
 * spent a step on it, and `read_file` used to answer a PNG by saying its
 * bytes were of no use, which was untrue for a model that could look.
 */
export function withoutImageInspection(opts: SessionOpts): SessionOpts {
  const deny = new Set(opts.toolNamePolicy?.deny ?? []);
  deny.add(IMAGE_INSPECTION_TOOL);
  const authorized = opts.mcpServer?.env.GEZEL_MCP_AUTHORIZED_TOOLS;
  return {
    ...opts,
    ...(opts.toolAllowlist
      ? {
          toolAllowlist: new Set(
            [...opts.toolAllowlist].filter((name) => name !== IMAGE_INSPECTION_TOOL),
          ),
        }
      : {}),
    toolNamePolicy: { ...opts.toolNamePolicy, deny },
    ...(opts.mcpServer && authorized !== undefined
      ? {
          mcpServer: {
            ...opts.mcpServer,
            env: {
              ...opts.mcpServer.env,
              GEZEL_MCP_AUTHORIZED_TOOLS: authorized
                .split(',')
                .filter((name) => name !== IMAGE_INSPECTION_TOOL)
                .join(','),
            },
          },
        }
      : {}),
  };
}
