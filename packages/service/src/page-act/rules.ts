/**
 * Which requests a page may send while a gezel acts on a signed-in site, and
 * how a held request is shown to the person. Pure; the acting worker applies
 * it to every request and the daemon to every question it asks. Contract:
 * docs/website-connector.md "Acting", decision: ADR 0037.
 *
 * Site rules are a security boundary: a `read` rule lets a non-GET request
 * leave without asking. They live in code, never in catalog content.
 */

import { linkRefusal, sameSite } from '@bendyline/gezel/base';

export type ActingVerdict = 'continue' | 'hold' | 'abort';

/** A kind of non-GET request a site sends that does not need the person. */
export interface SiteRequestRule {
  /** Methods it covers; every method other than GET, HEAD and OPTIONS when absent. */
  methods?: readonly string[];
  /** The request's host is one of these (ignoring `www.`). */
  hosts: readonly string[];
  /** The request's path starts with this. */
  pathPrefix: string;
  /** The rule applies only when the body contains this text. */
  bodyContains?: string;
  /** `read`: sends nothing the person would call a change. `drop`: noise, aborted. */
  verdict: 'read' | 'drop';
}

export interface SiteRules {
  /** The site these rules are for. */
  hosts: readonly string[];
  /** Hosts its pages need beyond its own (an API host, its sign-on service). */
  extraHosts?: readonly string[];
  requests: readonly SiteRequestRule[];
  /** Its pages need WebSockets to work. */
  webSockets?: boolean;
}

/**
 * The rules this build ships. A site gets rules only after its requests were
 * measured; until then every changing request while a gezel acts is a
 * question for the person.
 */
export const SITE_REQUEST_RULES: readonly SiteRules[] = [];

/** The rules that apply to a connection with these hosts. */
export function siteRulesFor(
  hosts: readonly string[],
  registry: readonly SiteRules[] = SITE_REQUEST_RULES,
): SiteRules[] {
  return registry.filter((rules) =>
    rules.hosts.some((ruleHost) => hosts.some((h) => sameSite(h, { host: ruleHost }))),
  );
}

/** Every host an acting session may reach: the connection's, learned, and the rules'. */
export function actingHosts(
  connectionHosts: readonly string[],
  learnedHosts: readonly string[],
  rules: readonly SiteRules[],
): string[] {
  const all = new Set<string>();
  for (const h of [
    ...connectionHosts,
    ...learnedHosts,
    ...rules.flatMap((r) => [...r.hosts, ...(r.extraHosts ?? [])]),
  ]) {
    const host = h.trim().toLowerCase();
    if (host) all.add(host);
  }
  return [...all];
}

export interface ActingRequest {
  method: string;
  url: string;
  /** It navigates a frame (a link, a form submit, a redirect). */
  navigation: boolean;
  mainFrame: boolean;
  /** It has no frame: a worker sent it. */
  frameless: boolean;
  body?: string | null;
}

export interface ActingContext {
  /** Hosts the session may reach ({@link actingHosts}). */
  hosts: readonly string[];
  /** A gezel's click, typing or navigation is still settling. */
  actionInFlight: boolean;
  rules: readonly SiteRules[];
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function onHosts(host: string, hosts: readonly string[]): boolean {
  return hosts.some((h) => sameSite(host, { host: h }));
}

function ruleFor(req: ActingRequest, rules: readonly SiteRules[]): SiteRequestRule | null {
  const host = hostOf(req.url);
  if (!host) return null;
  const method = req.method.toUpperCase();
  const path = new URL(req.url).pathname;
  for (const site of rules) {
    for (const rule of site.requests) {
      if (rule.methods && !rule.methods.map((m) => m.toUpperCase()).includes(method)) continue;
      if (!onHosts(host, rule.hosts)) continue;
      if (!path.startsWith(rule.pathPrefix)) continue;
      if (rule.bodyContains !== undefined && !(req.body ?? '').includes(rule.bodyContains))
        continue;
      return rule;
    }
  }
  return null;
}

/**
 * What happens to one request a page makes while a gezel acts:
 *
 * | Request | Outcome |
 * |---|---|
 * | Main-frame navigation off the session's hosts | abort |
 * | Navigation to a link that acts (sign out, delete, a secret in the address) | hold, or abort with no action in flight |
 * | GET, HEAD, OPTIONS | continue |
 * | Anything else from a worker | abort |
 * | Anything else a rule reads or drops | continue / abort |
 * | Anything else while a gezel action settles | hold |
 * | Anything else (beacons, autosave) | abort |
 */
export function classifyActingRequest(
  req: ActingRequest,
  ctx: ActingContext,
): { verdict: ActingVerdict; reason: string } {
  const host = hostOf(req.url);
  if (!host) return { verdict: 'abort', reason: 'not a web address' };
  const method = req.method.toUpperCase();
  if (req.navigation && req.mainFrame && !onHosts(host, ctx.hosts)) {
    return { verdict: 'abort', reason: `${host} is not one of this connection's sites` };
  }
  if (req.navigation && READ_METHODS.has(method)) {
    const refusal = linkRefusal(req.url, { signedIn: true });
    if (refusal === 'account' || refusal === 'action' || refusal === 'secret') {
      return ctx.actionInFlight
        ? { verdict: 'hold', reason: 'the link looks like it does something' }
        : { verdict: 'abort', reason: 'a link that acts, with no action of the gezel’s' };
    }
  }
  if (READ_METHODS.has(method)) return { verdict: 'continue', reason: 'reads' };
  if (req.frameless) return { verdict: 'abort', reason: 'sent by a worker' };
  const rule = ruleFor(req, ctx.rules);
  if (rule?.verdict === 'read')
    return { verdict: 'continue', reason: 'the site rule says it reads' };
  if (rule?.verdict === 'drop') return { verdict: 'abort', reason: 'the site rule drops it' };
  if (ctx.actionInFlight) return { verdict: 'hold', reason: `${method} could change something` };
  return { verdict: 'abort', reason: `${method} with no action of the gezel’s` };
}

/** Words in a field name whose value is never shown: passwords, tokens, card numbers. */
const SECRET_WORDS = new Set([
  'password',
  'passwd',
  'pass',
  'pwd',
  'passcode',
  'secret',
  'token',
  'auth',
  'authorization',
  'session',
  'sessionid',
  'sid',
  'csrf',
  'xsrf',
  'otp',
  'pin',
  'card',
  'cardnumber',
  'cvv',
  'cvc',
  'ssn',
  'iban',
  'signature',
  'sig',
  'key',
  'apikey',
  'cookie',
]);

/** A field name's words: `userPassword`, `user_password` and `user-password` all say password. */
function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function isSecretKey(key: string): boolean {
  const words = keyWords(key);
  // A field called just "code" is a sign-in or confirmation code; a postal
  // or country code is not.
  if (words.length === 1 && words[0] === 'code') return true;
  return words.some((w) => SECRET_WORDS.has(w) || w.includes('password') || w.includes('token'));
}

const MASK = '•••';
const MAX_PREVIEW = 1_500;

/** The address with query values that look secret masked. */
export function maskedUrl(url: string): string {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) {
      if (isSecretKey(key)) u.searchParams.set(key, MASK);
    }
    try {
      return decodeURI(u.href);
    } catch {
      return u.href;
    }
  } catch {
    return url.slice(0, 300);
  }
}

function maskJson(value: unknown, depth = 0): unknown {
  if (depth > 12) return MASK;
  if (Array.isArray(value)) return value.map((v) => maskJson(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) ? MASK : maskJson(v, depth + 1);
    }
    return out;
  }
  return value;
}

function clip(text: string): string {
  return text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}…` : text;
}

/**
 * The body as the person sees it: form fields as `name: value` lines, JSON
 * indented, with values that look secret masked, and at most 1,500
 * characters. Undefined when there is no body.
 */
export function bodyPreview(
  body: string | null | undefined,
  contentType: string | undefined,
): string | undefined {
  if (body === null || body === undefined || body === '') return undefined;
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('multipart/')) return 'A form with attached files.';
  if (type.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(body);
    const lines = [...params].map(([k, v]) => `${k}: ${isSecretKey(k) ? MASK : v}`);
    return clip(lines.join('\n'));
  }
  if (type.includes('json') || /^\s*[[{]/.test(body)) {
    try {
      return clip(JSON.stringify(maskJson(JSON.parse(body)), null, 2));
    } catch {
      /* not JSON after all */
    }
  }
  return clip(body);
}
