import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { callerMaySeeLocation } from './caller-location.js';
import type { ServiceContext } from './context.js';

function caller(auth: { appId: string; scopes: string[] } | undefined): Context {
  return { get: (key: string) => (key === 'auth' ? auth : undefined) } as unknown as Context;
}

function service(runsHere: boolean): ServiceContext {
  return {
    chat: { sessionRunsOnThisComputer: async () => runsHere },
  } as unknown as ServiceContext;
}

describe('callerMaySeeLocation', () => {
  it('lets the person’s own clients see where a photo was taken', async () => {
    for (const scopes of [['root'], ['ui', 'openai', 'knowledge'], ['product'], ['cli']]) {
      expect(
        await callerMaySeeLocation(service(false), caller({ appId: 'x', scopes })),
        scopes.join(','),
      ).toBe(true);
    }
  });

  it('asks whether the session’s model runs on this computer', async () => {
    // ChatManager decides: on-device engines yes, Ollama by its address, a
    // model server by its restriction switch, cloud providers no.
    const auth = { appId: 'session:s1', scopes: ['session'] };
    expect(await callerMaySeeLocation(service(true), caller(auth))).toBe(true);
    expect(await callerMaySeeLocation(service(false), caller(auth))).toBe(false);
  });

  it('withholds location from any other principal', async () => {
    for (const scopes of [['openai'], ['knowledge'], ['harness'], []]) {
      expect(
        await callerMaySeeLocation(service(false), caller({ appId: 'app', scopes })),
        scopes.join(',') || '(none)',
      ).toBe(false);
    }
    expect(await callerMaySeeLocation(service(false), caller(undefined))).toBe(false);
  });
});
