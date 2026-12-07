import type { ZodType } from 'zod';

/**
 * The schemas the client parses with, taken from the module by name. A bundler
 * keeps every export of a namespace it cannot follow, and the UI bundles this
 * file: holding the whole module put every export of core's browser entry in
 * the UI's startup chunk (initial JS 0.94 MB gzip against a 0.78 MB cap).
 * Add a schema here before reading it through `wireSchema`.
 */
function importWireSchemas() {
  return import('@bendyline/gezel/schemas').then(
    ({
      AppToolRelayEventSchema,
      AudioModelPullEventSchema,
      AudioSynthesizeEventSchema,
      ChatEventEnvelopeSchema,
      ChatEventSchema,
      CopilotLoginEventSchema,
      GezmodelBundleManifestSchema,
      ImageModelPullEventSchema,
      KnowledgeInstallEventSchema,
      MlxRuntimeStatusSchema,
      NativeEngineResolveEventSchema,
      RecognitionPullEventSchema,
      SystemBootstrapStatusSchema,
      SystemToolsetInstallEventSchema,
      TerminalEventEnvelopeSchema,
      VideoModelPullEventSchema,
    }) => ({
      AppToolRelayEventSchema,
      AudioModelPullEventSchema,
      AudioSynthesizeEventSchema,
      ChatEventEnvelopeSchema,
      ChatEventSchema,
      CopilotLoginEventSchema,
      GezmodelBundleManifestSchema,
      ImageModelPullEventSchema,
      KnowledgeInstallEventSchema,
      MlxRuntimeStatusSchema,
      NativeEngineResolveEventSchema,
      RecognitionPullEventSchema,
      SystemBootstrapStatusSchema,
      SystemToolsetInstallEventSchema,
      TerminalEventEnvelopeSchema,
      VideoModelPullEventSchema,
    }),
  );
}

type WireSchemas = Awaited<ReturnType<typeof importWireSchemas>>;

let wireSchemas: Promise<WireSchemas> | null = null;

/**
 * The wire schemas, loaded once on first use. Building them costs about 33 MB
 * of heap, which the CLI, the app SDK and Electron's main process paid at
 * startup when the client imported them statically, although most of them
 * never parse a stream (docs/footprint.md). A stream starts this load beside
 * its request, so the schemas are usually ready before the first event.
 */
export function loadWireSchemas(): Promise<WireSchemas> {
  wireSchemas ??= importWireSchemas();
  return wireSchemas;
}

/**
 * What the SSE helpers parse with: a Zod schema, or anything with the same
 * `safeParse` shape (the loose envelope reader in sse-loose.ts).
 */
export interface SseParser<T> {
  safeParse(json: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: ReadonlyArray<{ path: PropertyKey[]; message: string }> };
      };
}

/** A parser the SSE helpers accept: the parser itself, or a loader for it. */
export type SchemaSource<T> = SseParser<T> | (() => Promise<SseParser<T>>);

/** A loader for one wire schema, for the SSE helpers and `consumeSseJson`. */
export function wireSchema<T>(
  pick: (schemas: WireSchemas) => ZodType<T>,
): () => Promise<ZodType<T>> {
  return () => loadWireSchemas().then(pick);
}

export function resolveSchemaSource<T>(source: SchemaSource<T>): Promise<SseParser<T>> {
  return typeof source === 'function' ? source() : Promise.resolve(source);
}
