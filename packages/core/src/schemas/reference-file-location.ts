import { z } from 'zod';

// Its own file so Electron's main process can validate the request without loading every API schema.

/**
 * Resolve a file shown in the References pane to its canonical path on the
 * daemon host. The desktop shell consumes this response directly so the
 * renderer never needs to construct or receive host filesystem paths.
 */
export const ReferenceFileLocationRequestSchema = z.object({
  kind: z.enum(['artifact', 'document', 'workspace']),
  path: z.string().min(1).max(4096),
});
export type ReferenceFileLocationRequest = z.infer<typeof ReferenceFileLocationRequestSchema>;

export const ReferenceFileLocationResponseSchema = z.object({
  path: z.string().min(1),
});
export type ReferenceFileLocationResponse = z.infer<typeof ReferenceFileLocationResponseSchema>;
