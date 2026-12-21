import { describe, expect, it } from 'vitest';
import * as advanced from './advanced.js';
import * as browser from './browser.js';
import * as host from './host.js';
import * as root from './index.js';

/**
 * The public surface, pinned.
 *
 * Consumers pin this SDK by exact version, so an export that appears or
 * disappears without anyone noticing is a contract change nobody reviewed.
 * Updating these lists is the deliberate act; the diff is the review.
 *
 * Type-only exports do not appear here — they carry no runtime value — so the
 * lists are shorter than the entry points read.
 */
const shared = [
  'abortableDelay',
  'createEmbedding',
  'createHttpModelManager',
  'createModelManager',
  'describeModel',
  'interleaveKnowledgeCandidates',
  'knowledgeContext',
  'notify',
  'sdkError',
  'selectModel',
  'withKnowledgeContext',
];

describe('published surface', () => {
  it('root entry', () => {
    expect(Object.keys(root).sort()).toEqual(
      [
        'GezelApp',
        'GezelSdkError',
        'GezelTurnError',
        'ImagesClient',
        'KnowledgeClient',
        'authorize',
        'authorizeLocal',
        'authorizeLocalOwner',
        'connect',
        'connectLocal',
        'createPatientFetch',
        'createTrustingFetch',
        'detectGezel',
        'registerAppTools',
        'requestScopes',
        'runTurn',
        'scopeNeedsVerificationCode',
        ...shared,
      ].sort(),
    );
  });

  it('browser entry stays free of anything that needs Node', () => {
    // A browser app supplies its own baseUrl and token: discovery, consent and
    // hosting all need the filesystem and are deliberately absent here. App
    // tools need only fetch and streams, so a token-holding renderer gets them.
    expect(Object.keys(browser).sort()).toEqual(
      [
        'GezelApp',
        'GezelSdkError',
        'GezelTurnError',
        'ImagesClient',
        'KnowledgeClient',
        'registerAppTools',
        'runTurn',
        ...shared,
      ].sort(),
    );
  });

  it('host entry', () => {
    expect(Object.keys(host).sort()).toEqual(
      [
        'Gezel',
        'GezelApp',
        'GezelChat',
        'GezelProject',
        'GezelSdkError',
        'GezelTurnError',
        'connectOrHost',
        'hostedGezelHome',
        'readAiActivity',
        'registerAppTools',
        'createDesktopEmbedding',
        'connectDesktopEmbedding',
        'createGezelLink',
        'createLinkedEmbedding',
        ...shared,
      ].sort(),
    );
  });

  it('advanced entry carries only the escape hatch', () => {
    expect(Object.keys(advanced).sort()).toEqual(['unsafeProductClient']);
  });
});
