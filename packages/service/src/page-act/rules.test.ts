import { describe, expect, it } from 'vitest';
import {
  type ActingContext,
  type ActingRequest,
  type SiteRules,
  actingHosts,
  bodyPreview,
  classifyActingRequest,
  maskedUrl,
  siteRulesFor,
} from './rules.js';

const RULES: SiteRules = {
  hosts: ['social.test'],
  extraHosts: ['api.social.test'],
  requests: [
    { hosts: ['api.social.test'], pathPrefix: '/graphql', bodyContains: 'query ', verdict: 'read' },
    { hosts: ['social.test'], pathPrefix: '/metrics', verdict: 'drop' },
  ],
};

function req(over: Partial<ActingRequest> = {}): ActingRequest {
  return {
    method: 'GET',
    url: 'https://social.test/home',
    navigation: false,
    mainFrame: false,
    frameless: false,
    ...over,
  };
}

const idle: ActingContext = {
  hosts: actingHosts(['social.test'], ['cdn.social-assets.test'], [RULES]),
  actionInFlight: false,
  rules: [RULES],
};
const acting: ActingContext = { ...idle, actionInFlight: true };

describe('classifyActingRequest', () => {
  it('lets reads through and holds a change only while a gezel acts', () => {
    expect(classifyActingRequest(req(), idle).verdict).toBe('continue');
    const post = req({ method: 'POST', url: 'https://social.test/compose' });
    expect(classifyActingRequest(post, acting).verdict).toBe('hold');
    // A beacon or an autosave with nothing of the gezel's in flight is not asked about.
    expect(classifyActingRequest(post, idle).verdict).toBe('abort');
  });

  it('keeps the main frame on the connection’s hosts', () => {
    const away = req({ navigation: true, mainFrame: true, url: 'https://elsewhere.test/' });
    expect(classifyActingRequest(away, acting)).toMatchObject({ verdict: 'abort' });
    const learned = req({
      navigation: true,
      mainFrame: true,
      url: 'https://cdn.social-assets.test/x',
    });
    expect(classifyActingRequest(learned, acting).verdict).toBe('continue');
  });

  it('holds a link that acts, and refuses one with no action in flight', () => {
    const signOut = req({ navigation: true, mainFrame: true, url: 'https://social.test/logout' });
    expect(classifyActingRequest(signOut, acting).verdict).toBe('hold');
    expect(classifyActingRequest(signOut, idle).verdict).toBe('abort');
  });

  it('applies site rules, which must match host, path and body', () => {
    const query = req({
      method: 'POST',
      url: 'https://api.social.test/graphql',
      body: '{"q":"query Home { feed }"}',
    });
    expect(classifyActingRequest(query, idle).verdict).toBe('continue');
    const mutation = { ...query, body: '{"q":"mutation Post { create }"}' };
    expect(classifyActingRequest(mutation, acting).verdict).toBe('hold');
    const metrics = req({ method: 'POST', url: 'https://social.test/metrics/v1' });
    expect(classifyActingRequest(metrics, acting).verdict).toBe('abort');
  });

  it('refuses a change a worker sends, whatever is in flight', () => {
    const fromWorker = req({ method: 'POST', frameless: true });
    expect(classifyActingRequest(fromWorker, acting).verdict).toBe('abort');
  });

  it('finds rules by the connection’s hosts', () => {
    expect(siteRulesFor(['www.social.test'], [RULES])).toHaveLength(1);
    expect(siteRulesFor(['other.test'], [RULES])).toHaveLength(0);
    expect(idle.hosts).toEqual(['social.test', 'cdn.social-assets.test', 'api.social.test']);
  });
});

describe('what a held request shows', () => {
  it('masks secrets in forms, JSON and the address, and keeps ordinary fields', () => {
    expect(
      bodyPreview(
        'author=Ann&shipping=fast&password=hunter2&user_token=abc&code=123456&postal_code=1234AB',
        'application/x-www-form-urlencoded',
      ),
    ).toBe(
      'author: Ann\nshipping: fast\npassword: •••\nuser_token: •••\ncode: •••\npostal_code: 1234AB',
    );
    expect(
      bodyPreview('{"text":"hello","auth":{"apiKey":"k"},"cardNumber":"4111"}', 'application/json'),
    ).toBe('{\n  "text": "hello",\n  "auth": "•••",\n  "cardNumber": "•••"\n}');
    expect(maskedUrl('https://social.test/post?draft=1&csrf_token=zzz')).toBe(
      'https://social.test/post?draft=1&csrf_token=•••',
    );
    expect(bodyPreview('', 'text/plain')).toBeUndefined();
    expect(bodyPreview('x'.repeat(2000), 'text/plain')?.length).toBe(1501);
  });
});
