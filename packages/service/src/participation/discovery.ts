import { createHash } from 'node:crypto';
import {
  type SocialCandidate,
  type SocialRule,
  admitSocialLookout,
  projectAllowsUnattendedWork,
} from '@bendyline/gezel';
import type { AdapterDeps, ConnectorBindingRef } from '../connectors/types.js';
import { reconcileParticipation } from './page.js';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** An explicit manual handoff. No titles, query strings with secrets, scores or metrics. */
export function manualReference(
  bindingId: string,
  type: string,
  fields: Record<string, string>,
  now: Date,
) {
  const at = fields.date ?? fields.updatedAt;
  if (
    !at ||
    !fields.url ||
    fields.url.length > 1400 ||
    at.length > 100 ||
    !Number.isFinite(Date.parse(at))
  )
    return;
  try {
    const url = new URL(fields.url);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    if (type === 'youtube-videos') {
      if (!/^[\w-]{11}$/.test(fields.video_id ?? '')) return;
      url.href = `https://www.youtube.com/watch?v=${fields.video_id}`;
    } else if (type === 'rss-feed' || type === 'github-pulls') {
      if (url.search) return;
      url.hash = '';
    } else return;
    if (url.href.length > 1500) return;
    return {
      bindingId,
      url: url.href,
      at,
      expires: new Date(now.getTime() + 86400000).toISOString(),
    };
  } catch {
    return;
  }
}
function object(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}
export function discoveryResults(provider: SocialRule['provider'], raw: unknown) {
  const data = object(raw);
  const blue = provider === 'bluesky-posts';
  const posts = blue ? data.posts : data.data;
  const meta = object(data.meta);
  if (!Array.isArray(posts) && !(!blue && meta.result_count === 0))
    throw Error('Unexpected search response');
  const rows: SocialCandidate[] = [];
  for (const item of (Array.isArray(posts) ? posts : []).slice(0, 25)) {
    const post = object(item);
    if (blue) {
      const uri = str(post.uri);
      const parts = /^at:\/\/(did:[\w.:%-]+)\/app\.bsky\.feed\.post\/([\w.~-]+)$/.exec(uri);
      if (!parts || uri.length > 300) continue;
      const record = object(post.record);
      rows.push({
        id: uri,
        at: str(record.createdAt),
        text: str(record.text),
        url: `https://bsky.app/profile/${parts[1]}/post/${parts[2]}`,
      });
    } else {
      const id = str(post.id);
      const first = Array.isArray(post.edit_history_tweet_ids)
        ? str(post.edit_history_tweet_ids[0])
        : id;
      if (!/^\d{1,25}$/.test(id) || !/^\d{1,25}$/.test(first)) continue;
      rows.push({
        id: `x:${first}`,
        url: `https://x.com/i/status/${id}`,
        at: str(post.created_at),
        text: str(post.text),
      });
    }
  }
  return {
    rows,
    next: str(blue ? data.cursor : meta.next_token),
    high: blue ? '' : str(meta.newest_id),
  };
}

/** Called only by an authenticated native sync. One bounded page per due pass.
 * Do not put third-party search results in the connector's ordinary corpus. */
export async function discover(
  deps: AdapterDeps,
  binding: ConnectorBindingRef,
  account: string,
  label: string,
  now: Date,
  fetchPage: (rule: SocialRule, limit: number) => Promise<unknown>,
) {
  const { projectId, store } = deps;
  const provider = binding.type;
  if (
    !deps.participation ||
    !projectId ||
    !account ||
    !['x-posts', 'bluesky-posts'].includes(provider) ||
    deps.signal?.aborted
  )
    return;
  const stamp = now.toISOString();
  const rule = await store.participation(projectId, (state, project) => {
    const live = project.connectors?.find((b) => b.id === binding.id && b.type === provider);
    if (!live || live.disabled || project.archived || !projectAllowsUnattendedWork(project)) return;
    reconcileParticipation(state, project, now);
    state.identities = state.identities.filter((i) => i.bindingId !== binding.id);
    state.identities.push({
      bindingId: binding.id,
      account,
      label,
      provider: provider === 'x-posts' ? 'x-posts' : 'bluesky-posts',
    });
    const r = state.rules.find((r) => r.bindingId === binding.id);
    if (!r?.enabled || !state.profile?.topics.trim() || !state.profile.experience.trim()) return;
    if (r.account !== account) {
      r.enabled = false;
      r.held = 'Account changed. Verify it before resuming.';
      state.opportunities = state.opportunities.filter((o) => o.bindingId !== binding.id);
      return;
    }
    if (provider === 'x-posts' && live.config.allowParticipationSearch !== true) {
      r.held = 'Allow paid search in Connections first.';
      return;
    }
    if (r.lastAttempt && now.getTime() - Date.parse(r.lastAttempt) < r.hours * 3600000) return;
    r.lastAttempt = stamp;
    r.held = 'Search incomplete';
    return { ...r };
  });
  if (!rule) return;
  const save = (
    apply: (r: SocialRule, state: import('@bendyline/gezel').ParticipationState) => void,
  ) =>
    store.participation(projectId, (state, project) => {
      const current = state.rules.find((r) => r.bindingId === binding.id);
      if (
        !current?.enabled ||
        project.archived ||
        !projectAllowsUnattendedWork(project) ||
        current.account !== account ||
        current.lastAttempt !== stamp ||
        current.query !== rule.query ||
        !project.connectors?.some(
          (b) =>
            b.id === binding.id &&
            b.type === provider &&
            !b.disabled &&
            (provider !== 'x-posts' || b.config.allowParticipationSearch === true),
        ) ||
        deps.signal?.aborted
      )
        return false;
      apply(current, state);
      return true;
    });
  const keys = [
    ['account', account],
    ['project', projectId],
    ['rule', projectId, binding.id, rule.query],
  ].map((parts) =>
    createHash('sha256')
      .update(JSON.stringify([provider, ...parts]))
      .digest('hex'),
  );
  const budget = await store.reserveDiscovery(keys, now, rule.daily, rule.monthly);
  if (!budget) {
    await save((r) => {
      r.held = 'Daily or monthly read limit reached.';
    });
    return;
  }
  const { limit, ...counters } = budget;
  if (!(await save((r) => Object.assign(r, counters)))) return;
  try {
    const result = discoveryResults(rule.provider, await fetchPage(rule, limit));
    let admitted = 0;
    const saved = await save((r, state) => {
      r.count = admitSocialLookout(state, r, result.rows, now);
      admitted = r.count;
      r.high = r.high || (provider === 'bluesky-posts' ? stamp : result.high || r.since);
      r.next = result.next;
      r.pages++;
      if (result.next) {
        r.held = 'Partial search. More results remain.';
        if (r.pages >= 5 || result.next === rule.next) {
          r.enabled = false;
          r.held = 'Incomplete search. Narrow your query.';
        }
      } else {
        r.since = r.high;
        r.pages = 0;
        delete r.high;
        delete r.held;
        r.lastSuccess = stamp;
      }
    });
    // Never announce the initial backfill. Later passes send at most one digest.
    if (saved && rule.lastSuccess && admitted > 0)
      deps.onSocial?.({ projectId, bindingId: binding.id, passId: stamp, count: admitted });
  } catch (error) {
    const status = Number(object(error).status);
    await save((r) => {
      r.held =
        status === 402
          ? 'Credits exhausted. Check X before resuming.'
          : status === 401
            ? 'Reconnect this account.'
            : status === 403
              ? 'Search access denied.'
              : status === 429
                ? 'Rate limit reached.'
                : 'Search unavailable. Will try again later.';
      if ([400, 401, 402, 403].includes(status)) r.enabled = false;
    });
  }
}

export function xSearchUrl(rule: SocialRule, limit: number) {
  const url = new URL('https://api.x.com/2/tweets/search/recent');
  url.searchParams.set('query', rule.query);
  url.searchParams.set('max_results', String(limit));
  url.searchParams.set('tweet.fields', 'created_at,edit_history_tweet_ids');
  if (rule.since && /^\d+$/.test(rule.since)) url.searchParams.set('since_id', rule.since);
  if (rule.next) url.searchParams.set('next_token', rule.next);
  return url.href;
}
