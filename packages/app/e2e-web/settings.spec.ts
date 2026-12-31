import { execFile } from 'node:child_process';
import { mkdir, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { GezelClient } from '@bendyline/gezel-client';

/**
 * Settings — a tour of the section nav. One element-clip per meaningful section
 * panel (provider managers live inside their section panels, so clipping the
 * section covers them).
 */
import { openSettingsSection } from '../e2e/helpers/settings-nav.js';
import { expect, test } from './fixtures/test.js';
import { settle } from './helpers/determinism.js';
import { gotoHome, openAreaView } from './helpers/nav.js';
import { shot } from './helpers/shot.js';

const SECTIONS = [
  {
    id: 'general',
    name: 'general',
    desc: 'Settings — General (theme, engagement, window behavior)',
  },
  {
    id: 'team',
    name: 'team',
    desc: 'Settings — Your team (meester / klerk / boekwachter pickers)',
  },
  {
    id: 'folders',
    name: 'folders',
    desc: 'Settings — Folders (workspace / documents / artifacts)',
  },
  {
    id: 'defaults',
    name: 'ai-defaults',
    desc: 'Settings — Artificial intelligence (default provider + model)',
  },
  { id: 'anthropic', name: 'provider-anthropic', desc: 'Settings — Anthropic Claude provider' },
  { id: 'openai', name: 'provider-openai', desc: 'Settings — OpenAI provider' },
  { id: 'openRouter', name: 'provider-openrouter', desc: 'Settings — OpenRouter, signed out' },
  { id: 'ollama', name: 'provider-ollama', desc: 'Settings — Ollama provider / model manager' },
  { id: 'securityCompliance', name: 'security', desc: 'Settings — Security & compliance levels' },
  { id: 'about', name: 'about', desc: 'Settings — About / diagnostics' },
];

test.describe('settings', () => {
  test('section tour', async ({ page, daemon }) => {
    const client = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
    // API-key providers stay hidden until configured. The web fixture already
    // configures the mock OpenAI provider; add Anthropic for this tour. Ollama
    // is a developer area, shown once an install points at a server; this is
    // its default address.
    await client.updateConfig({
      anthropicApiKey: 'sk-ant-e2e-anthropic',
      ollamaBaseUrl: 'http://localhost:11434',
    });

    try {
      await gotoHome(page);
      await openAreaView(page, 'settings');

      for (const s of SECTIONS) {
        // Your team, Folders and the provider pages sit in folded groups.
        await openSettingsSection(page, s.id);
        const panel = page.getByTestId(`settings-section-${s.id}`);
        await expect(panel).toBeVisible();
        // The section wrapper exists before its lazy provider panel mounts.
        await expect(panel.getByRole('heading').first()).toBeVisible();
        await settle(page);
        // The panel scrolls, never the window: an unanchored absolute child
        // once grew the document and shoved the navigation rail sideways.
        expect(
          await page.evaluate(() => {
            const root = document.scrollingElement ?? document.documentElement;
            return root.scrollHeight - root.clientHeight;
          }),
          `${s.id} scrolls the window`,
        ).toBeLessThanOrEqual(1);
        await shot(page, s.name, {
          area: 'settings',
          clip: panel,
          selector: `[data-testid=settings-section-${s.id}]`,
          description: s.desc,
        });
      }
    } finally {
      await client.updateConfig({
        anthropicApiKey: '',
        ollamaBaseUrl: '',
      });
    }
  });

  test('DwarfStar appears in the header engine pill', async ({ page, daemon }) => {
    const client = new GezelClient({ baseUrl: daemon.baseURL, token: daemon.token });
    const legacyId = 'deepseek-v4-flash-284b-q2';
    const legacyDir = join(daemon.home, 'engines', 'ds4', 'models', legacyId);
    await mkdir(legacyDir, { recursive: true });
    // Sparse file: realistic disk-size metadata without writing 81 GiB during
    // the screenshot run. This manifest is the pre-current shape found on an
    // upgraded install: identifiable, but deliberately not safe to run.
    const legacyWeights = join(legacyDir, 'legacy.gguf');
    await writeFile(legacyWeights, '');
    // NTFS allocates the extended range unless the file is explicitly sparse.
    if (process.platform === 'win32') {
      await promisify(execFile)('fsutil', ['sparse', 'setflag', legacyWeights]);
    }
    await truncate(legacyWeights, 81 * 1024 ** 3);
    await writeFile(
      join(legacyDir, 'manifest.json'),
      JSON.stringify({
        id: legacyId,
        engine: 'ds4',
        filename: 'legacy.gguf',
        huggingfaceRepo: 'antirez/deepseek-v4-gguf',
        revision: 'legacy-revision',
        sha256: 'a'.repeat(64),
        approxSizeBytes: 81 * 1024 ** 3,
        quantization: 'IQ2_XXS',
      }),
    );
    await client.updateConfig({ provider: 'ds4' });
    try {
      // The home workshop waits for a usable chat model before it mounts. This
      // fixture intentionally has no 80+ GiB DS4 weights installed, but the
      // global header (and therefore the engine pill) is still fully usable.
      await page.goto('/');
      const pill = page.locator('.engine-pill-root');
      await expect(pill.getByRole('button', { name: /DwarfStar/i })).toBeVisible();
      await settle(page);
      await shot(page, 'engine-pill-ds4', {
        area: 'shell',
        clip: pill,
        selector: '.engine-pill-root',
        description: 'Header — DwarfStar on-device engine status pill',
      });

      // Windows has no native DS4 build, but an already-selected DS4 provider
      // may point at an external server. Its settings must remain reachable.
      await openAreaView(page, 'settings');
      await openSettingsSection(page, 'ds4');
      const panel = page.getByTestId('settings-section-ds4');
      await expect(panel).toBeVisible();
      await settle(page);
      await shot(page, 'provider-ds4', {
        area: 'settings',
        clip: panel,
        selector: '[data-testid=settings-section-ds4]',
        description: 'Settings — DeepSeek V4 / ds4 model manager and device-fit guidance',
      });
    } finally {
      await client.deleteDs4Model(legacyId).catch(() => {});
      await client.updateConfig({ provider: 'openai' });
    }
  });
});
