import { MODEL_SERVER_ID_PATTERN, type ModelServer } from './schemas/model-servers.js';

/**
 * Ids and addresses for model servers (the `openai-compatible` provider).
 *
 * A model is written `<serverId>/<modelId>`. The split is on the first `/`
 * only: the rest is the server's own id verbatim, and servers use slashes and
 * colons freely (`ghost-local/qwen3.8:27b`, `Qwen/Qwen3-30B-A3B`).
 */

export interface ModelServerModelRef {
  serverId: string;
  modelId: string;
}

export function joinModelServerModelId(serverId: string, modelId: string): string {
  return `${serverId}/${modelId}`;
}

/** Null when the id names no server, or no model after it. */
export function splitModelServerModelId(id: string | undefined): ModelServerModelRef | null {
  if (!id) return null;
  const slash = id.indexOf('/');
  if (slash <= 0 || slash === id.length - 1) return null;
  const serverId = id.slice(0, slash);
  if (!MODEL_SERVER_ID_PATTERN.test(serverId)) return null;
  return { serverId, modelId: id.slice(slash + 1) };
}

/**
 * The text a catalog lookup should match: what follows the last `/`, which is
 * where servers put the model's own name (`qwen3.8:27b` in
 * `ghost/ghost-local/qwen3.8:27b`).
 */
export function modelServerCatalogLookupId(modelId: string): string {
  const slash = modelId.lastIndexOf('/');
  return slash >= 0 ? modelId.slice(slash + 1) : modelId;
}

/** A new server's id, made from its name and unique among `taken`. */
export function modelServerIdFromName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base =
    name
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28)
      .replace(/-+$/g, '') || 'server';
  if (!used.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
  throw new Error('no free model server id');
}

/**
 * The API root a person gave, tidied: no trailing slash, no query or hash.
 * Throws on anything that is not an http(s) address, or one carrying
 * credentials (the key goes in a header, never the address).
 */
export function normalizeModelServerBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('A model server address starts with http:// or https://.');
  }
  if (url.username || url.password) {
    throw new Error('Put the API key in its own field, not in the address.');
  }
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

/** Whether two addresses reach the same server (scheme, host and port). */
export function sameModelServerOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** Whether an address names this computer. */
export function isLoopbackAddress(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const host = new URL(raw.includes('://') ? raw : `http://${raw}`).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '[::1]' ||
      /^127(?:\.\d{1,3}){3}$/.test(host)
    );
  } catch {
    return false;
  }
}

/**
 * "Restrict personal or cloud data from being sent to this server." The
 * person's choice when they made one; otherwise off only for a server on this
 * computer. A missing or unreadable address is restricted.
 */
export function modelServerRestrictsPersonalData(
  server: Pick<ModelServer, 'baseUrl' | 'restrictPersonalData'> | undefined,
): boolean {
  if (!server) return true;
  if (server.restrictPersonalData !== undefined) return server.restrictPersonalData;
  return !isLoopbackAddress(server.baseUrl);
}

/** Whether the server is on this computer, which the strictest security level allows. */
export function modelServerIsOnThisComputer(
  server: Pick<ModelServer, 'baseUrl'> | undefined,
): boolean {
  return isLoopbackAddress(server?.baseUrl);
}
