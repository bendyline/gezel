import {
  CalculateInputSchema,
  type ComputedResult,
  GEZEL_TOOL_DESCRIPTIONS,
  RunSqlInputSchema,
  calculationFileReader,
  computedText,
  runSqlCall,
} from '@bendyline/gezel';
import type { GezelClient } from '@bendyline/gezel-client';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { errorResult } from './tool-contracts.js';

interface CalculationDependencies {
  server: McpServer;
  api: GezelClient;
  projectId: string;
  readWorkspaceFile(path: string): Promise<{ content: string }>;
  normalizeArtifactPath(path: string): string;
  /** A path in this task's own working folder, which lives in the artifacts drawer. */
  isTaskArtifactPath(path: string): boolean;
  toolIsAuthorized(name: string): boolean;
  unwrapApiError(error: unknown): string;
}

/** Loaded on first use: most sessions never calculate, and this brings an engine. */
const compute = () => import('@bendyline/gezel-script-runtime/compute');

export function registerCalculationTools({ server, ...deps }: CalculationDependencies): void {
  const plainly = async (work: Promise<string>) => {
    try {
      return await work;
    } catch (error) {
      throw new Error(deps.unwrapApiError(error));
    }
  };
  const readFile = calculationFileReader({
    readWorkspace: (path) => plainly(deps.readWorkspaceFile(path).then(({ content }) => content)),
    readArtifact: (path) =>
      plainly(
        deps.api
          .readProjectArtifactSlice(deps.projectId, deps.normalizeArtifactPath(path))
          .then((found) => {
            if (found.kind !== 'found' || found.fuzzy) throw new Error('not found');
            return found.content;
          }),
      ),
    isTaskArtifactPath: deps.isTaskArtifactPath,
    toolIsAuthorized: deps.toolIsAuthorized,
  });

  const answer = async (
    kind: 'calculate' | 'run_sql',
    work: Promise<ComputedResult>,
  ): Promise<CallToolResult> => {
    let result: ComputedResult;
    try {
      result = await work;
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : String(error));
    }
    const text = computedText(kind, result);
    return result.ok ? { content: [{ type: 'text', text }] } : errorResult(text);
  };

  server.tool(
    'calculate',
    GEZEL_TOOL_DESCRIPTIONS.calculate,
    CalculateInputSchema.shape,
    async ({ code }, extra) => {
      const { runCalculation } = await compute();
      return answer(
        'calculate',
        runCalculation(code, { readFile, ...(extra?.signal ? { signal: extra.signal } : {}) }),
      );
    },
  );

  server.tool(
    'run_sql',
    GEZEL_TOOL_DESCRIPTIONS.run_sql,
    RunSqlInputSchema.shape,
    async (call, extra) => {
      const { runSqlQuery } = await compute();
      return answer(
        'run_sql',
        runSqlCall({ sql: runSqlQuery }, call, {
          readFile,
          ...(extra?.signal ? { signal: extra.signal } : {}),
        }),
      );
    },
  );
}
