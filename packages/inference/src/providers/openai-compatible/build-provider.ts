import type { ModelServer } from '@bendyline/gezel';
import { patientFetch } from '../patient-fetch.js';
import { ModelServerConnection } from './provider.js';
import { createModelServerFetch } from './server-fetch.js';

/**
 * Build the connection for one model server.
 *
 * Chat requests go out through `patientFetch()`: a self-hosted server loading
 * a model, or prefilling a long prompt on a slow card, can take far longer
 * than undici's five minutes before its first byte, and the session already
 * owns the real deadline. A confirmed self-signed certificate swaps in the
 * pinned fetch, which has no undici deadlines either. Listings and Test set
 * their own short timeouts.
 */
export function buildModelServerConnection(opts: {
  server: ModelServer;
  apiKey?: string | undefined;
  onLearnedContextWindow?: (modelId: string, contextWindow: number) => void;
  /** Test seam for what requests go out through. */
  baseFetch?: typeof fetch;
}): ModelServerConnection {
  const fetchImpl = createModelServerFetch({
    serverName: opts.server.name,
    baseUrl: opts.server.baseUrl,
    apiKey: opts.apiKey,
    certificatePem: opts.server.tlsCertificate?.pem,
    baseFetch: opts.baseFetch ?? patientFetch(),
  });
  return new ModelServerConnection({
    server: opts.server,
    fetchImpl,
    ...(opts.onLearnedContextWindow ? { onLearnedContextWindow: opts.onLearnedContextWindow } : {}),
  });
}
