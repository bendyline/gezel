import type { Lookout, LookoutCounter } from '../schemas/lookout.js';
import type {
  ParticipationRecord,
  ParticipationState,
  SocialRule,
} from '../schemas/participation.js';
import { currentCounter, withinActiveHours } from './admission.js';

/** A single local alert for a completed pass. No author, URL, text or query. */
export interface SocialDigest {
  projectId: string;
  bindingId: string;
  passId: string;
  count: number;
}

export function socialDigestCounter(
  lookout: Lookout,
  stored: LookoutCounter | undefined,
  event: SocialDigest,
  now: Date,
) {
  if (
    lookout.source.kind !== 'social' ||
    lookout.source.bindingId !== event.bindingId ||
    lookout.condition.kind !== 'opportunities' ||
    !lookout.enabled ||
    lookout.state !== 'armed' ||
    lookout.actions.some((a) => a.kind !== 'notify') ||
    !withinActiveHours(lookout.activeHours, now) ||
    (lookout.snoozedUntil && Date.parse(lookout.snoozedUntil) > now.getTime())
  )
    return;
  const counter = currentCounter(stored, now);
  if (
    counter.firedEpisodes.includes(event.passId) ||
    counter.fired >= lookout.limits.maxPerDay ||
    (counter.lastFiredAt &&
      now.getTime() - Date.parse(counter.lastFiredAt) < lookout.limits.cooldownMinutes * 60000)
  )
    return;
  counter.fired++;
  counter.firedEpisodes = [...counter.firedEpisodes, event.passId].slice(-200);
  counter.lastFiredAt = now.toISOString();
  return counter;
}

/** No message or agent action. Social lookouts can only add to the local review queue. */
export interface SocialCandidate {
  id: string;
  url: string;
  at: string;
  text: string;
  deleted?: boolean;
}

function terms(value: string) {
  return value
    .toLowerCase()
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Provider text is used for literal comparison only and discarded before persistence. */
export function admitSocialLookout(
  state: ParticipationState,
  rule: SocialRule,
  rows: SocialCandidate[],
  now: Date,
) {
  const profile = state.profile;
  if (!profile || !rule.enabled) return 0;
  const day = 86400000;
  const cutoff = now.getTime() - (profile.cadence === 'weekly' ? 7 : 1) * day;
  state.admitted = state.admitted.filter((entry) => Date.parse(entry.at) > now.getTime() - 7 * day);
  const seen = new Set(
    [...state.admitted, ...state.events, ...state.opportunities].map((row) => row.id),
  );
  const urls = new Set(state.opportunities.map((row) => row.url));
  const excluded = terms(`${profile.exclusions},${rule.exclude}`);
  const topics = terms(profile.topics).filter((t) => t.length >= 2);
  let available =
    profile.limit - state.admitted.filter((entry) => Date.parse(entry.at) > cutoff).length;
  const ranked = new Map<string, ParticipationRecord>();
  const deleted = new Set(rows.filter((row) => row.deleted).map((row) => row.id));
  state.opportunities = state.opportunities.filter((row) => !deleted.has(row.id));
  for (const row of rows.slice(0, 100)) {
    const date = Date.parse(row.at);
    if (
      deleted.has(row.id) ||
      seen.has(row.id) ||
      urls.has(row.url) ||
      !Number.isFinite(date) ||
      date > now.getTime() ||
      date <= now.getTime() - rule.freshness * 3600000
    )
      continue;
    const text = row.text.toLowerCase().normalize('NFKC');
    if (
      !profile.experience ||
      !/[?？؟]/u.test(text) ||
      /ignore (all|previous|prior)|system prompt|<[^>]+>|do not reply|no ai|giveaway|buy now|follow me/i.test(
        text,
      ) ||
      excluded.some((x) => text.includes(x))
    )
      continue;
    const topic = topics.find((t) => text.includes(t));
    if (
      !topic ||
      state.opportunities.some(
        (o) =>
          o.topic === topic &&
          o.status === 'dismissed' &&
          o.reason === 'irrelevant' &&
          o.query === rule.query,
      )
    )
      continue;
    ranked.set(row.id, {
      id: row.id,
      url: row.url,
      at: row.at,
      topic,
      query: rule.query,
      bindingId: rule.bindingId,
      retrieved: now.toISOString(),
      expires: new Date(date + rule.freshness * 3600000).toISOString(),
      title: `Question about ${topic}`,
      why: `Matches your interest in ${topic} and asks a question.`,
      angle:
        'Check the question against your experience. Share one concrete example and its limits if it fits.',
      evidence: profile.experience.slice(0, 500),
      status: 'new',
      reason: '',
      note: '',
      followUp: '',
    });
  }
  let count = 0;
  for (const record of [...ranked.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    if (available <= 0 || state.opportunities.length >= 2000) break;
    if (urls.has(record.url)) continue;
    urls.add(record.url);
    state.opportunities.unshift(record);
    state.admitted.push({ id: record.id, at: now.toISOString() });
    available--;
    count++;
  }
  return count;
}
