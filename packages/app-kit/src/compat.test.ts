import type { EmbeddingConnection, GezelApp } from '@bendyline/gezel-app-sdk/browser';
import type { DesktopEmbeddingConnection } from '@bendyline/gezel-app-sdk/host';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { KitConnection } from './host/kit-host.js';
import type { ReadAiActivity } from './port/activity.js';

/**
 * The kit takes the SDK's connections as they are, with no adapter: an app
 * returns `connectDesktopEmbedding(...)` from its connector, or on a phone
 * `connectEmbeddingRuntime(...)` marked hosted. These are checked by `tsc`;
 * the kit itself never imports the SDK.
 */
describe('compatibility with the Gezel app SDK', () => {
  it('accepts a desktop embedding connection as a kit connection', () => {
    expectTypeOf<DesktopEmbeddingConnection>().toExtend<KitConnection>();
    expect(true).toBe(true);
  });

  it('accepts a phone embedding connection, marked hosted, as a kit connection', () => {
    expectTypeOf<EmbeddingConnection & { readonly mode: 'hosted' }>().toExtend<KitConnection>();
    expect(true).toBe(true);
  });

  it("shows the SDK's account of an app's models as it stands", () => {
    expectTypeOf<GezelApp['activity']>().toExtend<ReadAiActivity>();
    expect(true).toBe(true);
  });
});
