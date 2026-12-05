/**
 * How every contained browser starts: the capture worker's, a person's
 * window, and the acting worker's (page-act/). One owner, so the rules that
 * keep a page from reaching the person's network (UDP closed by the seeded
 * profile, QUIC off, DNS only through the proxy) cannot drift between them.
 * Measured on Chrome for Testing 151 (docs/website-connector.md "Capture").
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';

/** Profile preferences every contained browser starts from. */
export const SEEDED_PREFERENCES = {
  webrtc: {
    ip_handling_policy: 'disable_non_proxied_udp',
    multiple_routes_enabled: false,
    nonproxied_udp_enabled: false,
  },
  credentials_enable_service: false,
  profile: { password_manager_enabled: false },
  autofill: { enabled: false, profile_enabled: false, credit_card_enabled: false },
  safebrowsing: { enabled: false },
  translate: { enabled: false },
  download: { prompt_for_download: false },
} as const;

export const LAUNCH_ARGS = [
  '--disable-quic',
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
  '--dns-prefetch-disable',
  '--disable-sync',
  '--no-pings',
  '--disable-component-update',
  '--disable-domain-reliability',
  '--disable-background-networking',
  '--js-flags=--max-old-space-size=1024',
];

/** Write the seeded preferences into a fresh profile, before the browser starts. */
export function seedProfile(profileDir: string): void {
  mkdirSync(join(profileDir, 'Default'), { recursive: true });
  writeFileSync(join(profileDir, 'Default', 'Preferences'), JSON.stringify(SEEDED_PREFERENCES));
}

/**
 * Confirm the renderers run sandboxed, where Chromium can say so. True when
 * confirmed, false when it reports a renderer outside the sandbox, null where
 * the page does not exist (macOS) — the launch itself asked for the sandbox.
 */
export async function verifySandbox(
  ctx: BrowserContext,
  openPage: (ctx: BrowserContext) => Promise<Page>,
): Promise<boolean | null> {
  if (process.platform !== 'win32' && process.platform !== 'linux') return null;
  const page = await openPage(ctx);
  try {
    await page.goto('chrome://sandbox', { timeout: 10_000 });
    const text = await page.locator('body').innerText({ timeout: 5_000 });
    const rendererRows = text.split('\n').filter((l) => /\bRenderer\b/.test(l));
    if (rendererRows.length === 0) return null;
    return !rendererRows.some((l) => /not sandboxed/i.test(l));
  } catch {
    return null;
  } finally {
    await page.close().catch(() => {});
  }
}
