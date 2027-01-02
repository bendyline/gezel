import { type GezelConfig, securityPolicyForLevel } from '@bendyline/gezel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, status } from '../../connectors/testing/fake-http.js';
import { MemorySecretStore } from '../../secrets/memory-store.js';
import {
  FREE_REQUESTS_BUCKET,
  KEY_LIMIT_BUCKET,
  OPENROUTER_KEY,
  OpenRouterAccount,
  nextOpenRouterReset,
} from './account.js';
import { OpenRouterSignIn, OpenRouterSignInError } from './sign-in.js';
import { FAKE_KEY, FakeOpenRouter } from './testing/fake-openrouter.js';

const SUPER_LOCKDOWN = securityPolicyForLevel('super-lockdown');
const API = 'https://openrouter.ai/api/v1';
const RETURN_TO = 'http://localhost:51234/callback';

afterEach(() => vi.useRealTimers());

function setup(config: Partial<GezelConfig> = {}) {
  const fake = new FakeOpenRouter();
  const secrets = new MemorySecretStore();
  const onKeyChange = vi.fn(async () => {});
  let now = Date.UTC(2026, 11, 29, 12);
  const account = new OpenRouterAccount({
    secrets,
    readConfig: async () => config as GezelConfig,
    onKeyChange,
    baseFetch: fake.fetch,
    now: () => now,
  });
  const signIn = new OpenRouterSignIn({ account, baseFetch: fake.fetch, now: () => now });
  return {
    fake,
    secrets,
    account,
    signIn,
    onKeyChange,
    config,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

describe('signing in to OpenRouter', () => {
  it('comes back to the app’s own listener and stores the key it is given', async () => {
    const { fake, signIn, secrets, onKeyChange, account } = setup();
    const started = signIn.start({ redirectUri: RETURN_TO, limitUsd: 10 });
    const url = new URL(started.authorizeUrl);
    expect(started.mode).toBe('return');
    expect(url.origin + url.pathname).toBe('https://openrouter.ai/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      callback_url: RETURN_TO,
      code_challenge_method: 'S256',
      key_label: 'Gezel',
      limit: '10',
    });
    const { code, state } = fake.approve(started.authorizeUrl);
    await signIn.complete({ signInId: started.signInId, code, state: state! });
    expect(await secrets.get(OPENROUTER_KEY)).toBe(FAKE_KEY);
    expect(onKeyChange).toHaveBeenCalledTimes(1);
    // Nothing the page sees carries the key.
    expect(JSON.stringify([started, await account.status()])).not.toContain(FAKE_KEY);
  });

  it('takes a code the person pasted where nothing can listen', async () => {
    const { fake, signIn, secrets } = setup();
    const started = signIn.start({});
    expect(started.mode).toBe('code');
    expect(new URL(started.authorizeUrl).searchParams.has('callback_url')).toBe(false);
    const { code } = fake.approve(started.authorizeUrl);
    await signIn.complete({ signInId: started.signInId, code: ` ${code} ` });
    expect(await secrets.get(OPENROUTER_KEY)).toBe(FAKE_KEY);
  });

  // OpenRouter shows a key once and the code is spent: a dropped connection
  // right after the exchange lost the key and left it live on the account.
  it('keeps the key it was given when checking it fails, and says so', async () => {
    for (const fail of [
      () => {
        throw new TypeError('fetch failed');
      },
      () => status(503, { error: { message: 'down' } }),
    ]) {
      const { fake, signIn, secrets, account, onKeyChange } = setup();
      const started = signIn.start({});
      const { code } = fake.approve(started.authorizeUrl);
      fake.http.failNext({ url: `${API}/key` }, fail, 10);
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      const done = signIn.complete({ signInId: started.signInId, code });
      await vi.runAllTimersAsync();
      await done;
      vi.useRealTimers();
      expect(await secrets.get(OPENROUTER_KEY)).toBe(FAKE_KEY);
      expect(onKeyChange).toHaveBeenCalledTimes(1);
      const now = await account.status();
      expect(now).toMatchObject({ connected: true, needsStart: true });
      expect(now.error?.message).toBeTruthy();
      expect(now.key).toBeUndefined();
    }
  });

  it('asks for no key at Super Lockdown, and lets the code be used once that changes', async () => {
    const { fake, signIn, secrets, config } = setup();
    const started = signIn.start({});
    const { code } = fake.approve(started.authorizeUrl);
    config.securityPolicy = SUPER_LOCKDOWN;
    await expect(signIn.complete({ signInId: started.signInId, code })).rejects.toThrow();
    expect(fake.http.calls).toEqual([]);
    config.securityPolicy = undefined;
    await signIn.complete({ signInId: started.signInId, code });
    expect(await secrets.get(OPENROUTER_KEY)).toBe(FAKE_KEY);
  });

  it('ignores an answer it did not ask for', async () => {
    const { fake, signIn, secrets } = setup();
    for (const wrong of ['someone-elses', undefined]) {
      const started = signIn.start({ redirectUri: RETURN_TO });
      const { code } = fake.approve(started.authorizeUrl);
      await expect(
        signIn.complete({
          signInId: started.signInId,
          code,
          ...(wrong ? { state: wrong } : {}),
        }),
      ).rejects.toBeInstanceOf(OpenRouterSignInError);
      // The sign-in is over: the right state cannot follow a wrong one.
      await expect(
        signIn.complete({
          signInId: started.signInId,
          code,
          state: new URL(started.authorizeUrl).searchParams.get('state')!,
        }),
      ).rejects.toMatchObject({ status: 409 });
    }
    expect(await secrets.get(OPENROUTER_KEY)).toBeNull();
    expect(fake.http.calls).toEqual([]);
  });

  it('sends a code nowhere but this computer', () => {
    const { signIn } = setup();
    for (const redirectUri of [
      'https://evil.test/callback',
      'http://localhost.evil.test:1/callback',
      'http://user:pass@localhost:51234/callback',
      'http://localhost/callback',
      'not a url',
    ]) {
      expect(() => signIn.start({ redirectUri }), redirectUri).toThrow(OpenRouterSignInError);
    }
  });

  it('says what to do about a wrong or late code', async () => {
    const { signIn, pass, secrets } = setup();
    const wrong = signIn.start({});
    await expect(signIn.complete({ signInId: wrong.signInId, code: 'nope' })).rejects.toThrow(
      /did not accept that code/,
    );
    const late = signIn.start({});
    pass(31 * 60_000);
    await expect(signIn.complete({ signInId: late.signInId, code: 'x' })).rejects.toThrow(
      /took too long/,
    );
    expect(await secrets.get(OPENROUTER_KEY)).toBeNull();
  });
});

describe('the saved key', () => {
  it('is checked before it is kept', async () => {
    const { account, secrets, onKeyChange } = setup();
    await expect(account.saveKey('sk-or-v1-wrong')).rejects.toMatchObject({ kind: 'key_refused' });
    expect(await secrets.get(OPENROUTER_KEY)).toBeNull();
    expect(onKeyChange).not.toHaveBeenCalled();
    await account.saveKey(FAKE_KEY);
    expect(await secrets.get(OPENROUTER_KEY)).toBe(FAKE_KEY);
  });

  it('shows what it has spent and what its limit leaves', async () => {
    const { account } = setup();
    expect(await account.status()).toMatchObject({ connected: false, needsStart: false });
    await account.saveKey(FAKE_KEY);
    expect(await account.status()).toMatchObject({
      connected: true,
      needsStart: true,
      key: { spentToday: 0.42, spentThisMonth: 2.5, limit: 10, limitRemaining: 7.5 },
      links: { keys: expect.stringMatching(/^https:\/\/openrouter\.ai\/keys\/[0-9a-f]{64}$/) },
    });
    expect(await account.quotaBuckets()).toEqual([
      expect.objectContaining({
        name: KEY_LIMIT_BUCKET,
        limit: 10,
        used: 2.5,
        remainingPercent: 75,
        resetDate: '2027-01-01T00:00:00.000Z',
      }),
    ]);
  });

  it('counts free requests instead for someone on free models', async () => {
    const { account } = setup({ openrouter: { start: 'free' } });
    await account.saveKey(FAKE_KEY);
    expect(await account.quotaBuckets()).toEqual([
      expect.objectContaining({ name: FREE_REQUESTS_BUCKET, limit: 1000, remaining: 997 }),
    ]);
  });

  it('is asked about at most once a minute, unless the person asks', async () => {
    const { account, fake, pass } = setup();
    await account.saveKey(FAKE_KEY);
    const asked = () => fake.http.calls.length;
    await Promise.all([account.status(), account.quotaBuckets(), account.keyStatus()]);
    expect(asked()).toBe(1);
    await account.status({ fresh: true });
    expect(asked()).toBe(2);
    pass(61_000);
    await account.status();
    expect(asked()).toBe(3);
  });

  it('keeps the last figures on screen beside the reason they are old', async () => {
    const { account, fake } = setup();
    await account.saveKey(FAKE_KEY);
    fake.http.failNext({ url: `${API}/key` }, () => status(500, { error: { message: 'x' } }), 5);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const reading = account.status({ fresh: true });
    await vi.runAllTimersAsync();
    expect(await reading).toMatchObject({
      connected: true,
      key: { spentToday: 0.42 },
      error: { kind: 'unavailable' },
    });
  });

  it('answers for the new key, not one still being asked about', async () => {
    const { account, fake, secrets } = setup();
    const other = `${FAKE_KEY.slice(0, -1)}1`;
    fake.keys.add(other);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.http.on('GET', `${API}/key`, async (req) => {
      if (req.bearer === FAKE_KEY) await held;
      return json({ data: { usage_daily: req.bearer === FAKE_KEY ? 1 : 2 } });
    });
    await secrets.set(OPENROUTER_KEY, FAKE_KEY);
    const old = account.keyStatus();
    await secrets.set(OPENROUTER_KEY, other);
    expect(await account.keyStatus()).toMatchObject({ spentToday: 2 });
    release();
    await old;
    expect(await account.keyStatus()).toMatchObject({ spentToday: 2 });
  });

  it('asks nothing while the security level keeps everything here', async () => {
    const { account, fake, secrets } = setup({ securityPolicy: SUPER_LOCKDOWN });
    await secrets.set(OPENROUTER_KEY, FAKE_KEY);
    const { error } = await account.status();
    if (!error) throw new Error('expected the security level to be named');
    expect(error.message).toContain('security level');
    expect(fake.http.calls).toEqual([]);
  });
});

describe('when an allowance starts over', () => {
  it.each([
    ['daily', '2026-12-30T00:00:00.000Z'],
    // A Tuesday, so next Monday.
    ['weekly', '2027-01-04T00:00:00.000Z'],
    ['monthly', '2027-01-01T00:00:00.000Z'],
    [null, undefined],
  ])('%s', (period, expected) => {
    expect(nextOpenRouterReset(period, new Date('2026-12-29T18:00:00Z'))).toBe(expected);
  });

  it('gives a Monday the whole week', () => {
    expect(nextOpenRouterReset('weekly', new Date('2027-01-04T00:00:01Z'))).toBe(
      '2027-01-11T00:00:00.000Z',
    );
  });
});
