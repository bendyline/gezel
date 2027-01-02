import { describe, expect, it } from 'vitest';
import {
  findUrlsInText,
  linkRefusal,
  normalizePageUrl,
  redactPageUrl,
  scopeOfUrl,
  siteScopeFor,
  unlinkFileNames,
} from './url.js';

describe('normalizePageUrl', () => {
  it('drops the fragment and tracking parameters and sorts the rest', () => {
    expect(normalizePageUrl('https://Example.com/a?utm_source=x&b=2&a=1#top')).toBe(
      'https://example.com/a?a=1&b=2',
    );
    expect(normalizePageUrl('https://example.com')).toBe('https://example.com/');
  });

  it('refuses what is not an http(s) page, and addresses with credentials', () => {
    expect(normalizePageUrl('javascript:alert(1)')).toBeNull();
    expect(normalizePageUrl('file:///etc/passwd')).toBeNull();
    expect(normalizePageUrl('https://me:pw@example.com/')).toBeNull();
    expect(normalizePageUrl('not a url')).toBeNull();
  });

  it('resolves relative links against a base', () => {
    expect(normalizePageUrl('../b', 'https://example.com/docs/a/x')).toBe(
      'https://example.com/docs/b',
    );
  });
});

describe('site scopes', () => {
  it('takes the folder of the start address', () => {
    expect(siteScopeFor('https://site.test/docs/intro')?.pathPrefix).toBe('/docs/');
    expect(siteScopeFor('https://site.test/docs/')?.pathPrefix).toBe('/docs/');
    expect(siteScopeFor('https://site.test')?.pathPrefix).toBe('/');
  });

  it('keeps links inside the site and folder, ignoring www', () => {
    const scopes = [siteScopeFor('https://www.site.test/docs/')!];
    expect(scopeOfUrl('https://site.test/docs/a', scopes)).not.toBeNull();
    expect(scopeOfUrl('https://site.test/docs', scopes)).not.toBeNull();
    expect(scopeOfUrl('https://site.test/blog/a', scopes)).toBeNull();
    expect(scopeOfUrl('https://other.test/docs/a', scopes)).toBeNull();
    expect(scopeOfUrl('https://site.test:8443/docs/a', scopes)).toBeNull();
  });

  it('lets an http site upgrade to https but never the reverse', () => {
    expect(scopeOfUrl('https://site.test/a', [siteScopeFor('http://site.test/')!])).not.toBeNull();
    expect(scopeOfUrl('http://site.test/a', [siteScopeFor('https://site.test/')!])).toBeNull();
  });
});

describe('linkRefusal', () => {
  it('never follows sign-out, cart or editor links, nor files', () => {
    expect(linkRefusal('https://s.test/logout')).toBe('action');
    expect(linkRefusal('https://s.test/account/sign-out')).toBe('action');
    expect(linkRefusal('https://s.test/cart')).toBe('action');
    expect(linkRefusal('https://s.test/wiki/Page?action=edit')).toBe('action');
    expect(linkRefusal('https://s.test/report.pdf')).toBe('not-a-page');
    expect(linkRefusal('https://s.test/login')).toBe('account');
  });

  it('never follows a link carrying a credential-like parameter', () => {
    expect(linkRefusal('https://s.test/unsubscribe-later?token=abc')).toBe('secret');
    expect(linkRefusal('https://s.test/page?sig=abc')).toBe('secret');
  });

  it('follows ordinary pages anonymously, and is stricter signed in', () => {
    expect(linkRefusal('https://s.test/archive/2024')).toBeNull();
    expect(linkRefusal('https://s.test/report-2024')).toBeNull();
    expect(linkRefusal('https://s.test/items/7/delete')).toBeNull();
    expect(linkRefusal('https://s.test/items/7/delete', { signedIn: true })).toBe('action');
    expect(linkRefusal('https://s.test/settings?mode=disable', { signedIn: true })).toBe('action');
  });

  it('applies the person’s exclude patterns', () => {
    expect(linkRefusal('https://s.test/blog/a', { exclude: ['/blog/'] })).toBe('excluded');
    expect(linkRefusal('https://s.test/docs/a?page=2', { exclude: ['?page='] })).toBe('excluded');
    expect(linkRefusal('https://s.test/tag/x', { exclude: ['/tag/*'] })).toBe('excluded');
    expect(linkRefusal('https://s.test/docs/a', { exclude: ['/blog/'] })).toBeNull();
  });
});

describe('redactPageUrl', () => {
  it('hides credentials and secret parameter values', () => {
    expect(redactPageUrl('https://u:p@s.test/a?token=abc&q=1#x')).toBe(
      'https://s.test/a?token=%E2%80%A6&q=1',
    );
    expect(redactPageUrl('nope')).toBe('(address)');
  });
});

describe('unlinkFileNames', () => {
  it('turns a linked file name back into the word that was typed', () => {
    expect(
      unlinkFileNames(
        'Merge [tea-notes.md](http://tea-notes.md) into [list.md](http://list.md), like [example.com](http://example.com)',
      ),
    ).toBe('Merge tea-notes.md into list.md, like [example.com](http://example.com)');
  });

  it('leaves images, chosen labels and plain text alone', () => {
    for (const text of [
      '![a.md](http://a.md)',
      '[my notes](http://tea-notes.md)',
      '[tea-notes.md](notes/tea-notes.md)',
      'tea-notes.md',
    ]) {
      expect(unlinkFileNames(text)).toBe(text);
    }
  });
});

describe('findUrlsInText', () => {
  it('finds addresses in a message, trims punctuation and keeps balanced parentheses', () => {
    expect(
      findUrlsInText(
        'Read https://example.com/docs/intro. Also (see https://en.wikipedia.org/wiki/Guild_(organization)) and www.python.org!',
      ),
    ).toEqual([
      'https://example.com/docs/intro',
      'https://en.wikipedia.org/wiki/Guild_(organization)',
      'https://www.python.org/',
    ]);
  });

  it('ignores hosts with no dot and duplicates', () => {
    expect(findUrlsInText('http://intranet/x https://a.test/ https://a.test/#frag')).toEqual([
      'https://a.test/',
    ]);
  });

  // The chat composer stores every address it autolinks as a markdown link.
  it('reads the target of a markdown link, as the composer stores a typed address', () => {
    expect(
      findUrlsInText(
        'Can you summarize [https://example.com](https://example.com) in two short sentences? Also [https://www.iana.org/help/example-domains](https://www.iana.org/help/example-domains) please.',
      ),
    ).toEqual(['https://example.com/', 'https://www.iana.org/help/example-domains']);
  });

  it('follows the target, not the label, and keeps parentheses inside the target', () => {
    expect(
      findUrlsInText(
        'See [the guild article](https://en.wikipedia.org/wiki/Guild_(organization) "Guilds") and [www.a.test](https://b.test/page).',
      ),
    ).toEqual(['https://en.wikipedia.org/wiki/Guild_(organization)', 'https://b.test/page']);
  });

  // The editor links any bare word that could be a site. Send then fetched
  // `http://tea-notes.md`, a stranger's address, for a file the person named.
  it.each([
    'Update [tea-notes.md](http://tea-notes.md) please',
    'Fix [main.rs](http://main.rs), then run [build.sh](http://build.sh).',
    'See [README.md#setup](http://README.md#setup)',
    'In docs/[my\\_notes.md](http://my_notes.md)',
    'Open [**photos.zip**](http://photos.zip) and [clip.mov](http://clip.mov)',
  ])('takes a linked file name for a file, not an address: %s', (text) => {
    expect(findUrlsInText(text)).toEqual([]);
  });

  it('still finds a site whose ending is also a file ending, when it is written as one', () => {
    expect(
      findUrlsInText(
        [
          '[https://hackmd.md](https://hackmd.md)',
          '[www.point.md](http://www.point.md)',
          '[docs.rs/serde](http://docs.rs/serde)',
          '[abc.com.py](http://abc.com.py)',
          '[the notes](http://tea-notes.md)',
          'https://bun.sh',
        ].join(' '),
      ),
    ).toEqual([
      'https://hackmd.md/',
      'http://www.point.md/',
      'http://docs.rs/serde',
      'http://abc.com.py/',
      'http://tea-notes.md/',
      'https://bun.sh/',
    ]);
  });

  it('keeps offering bare sites with an ordinary ending', () => {
    expect(
      findUrlsInText('[example.com](http://example.com) [allegro.pl](http://allegro.pl)'),
    ).toEqual(['http://example.com/', 'http://allegro.pl/']);
  });

  it('skips markdown images and finds angle-bracket autolinks', () => {
    expect(
      findUrlsInText('![chart](https://img.test/chart.png) <https://docs.test/start> done'),
    ).toEqual(['https://docs.test/start']);
  });

  it('stays linear on long unclosed link syntax', () => {
    const text = `[x](https://a.test/${' '.repeat(50_000)}`;
    const started = performance.now();
    expect(findUrlsInText(text)).toEqual(['https://a.test/']);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
