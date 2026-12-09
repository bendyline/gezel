/**
 * Fetch squisq's PDF fonts from the daemon instead of shipping them in dist/ui.
 *
 * `@bendyline/squisq-formats` embeds fonts in the PDFs it exports (DejaVu,
 * Noto Emoji, Noto Sans SC/KR, Font Awesome; about 20 MB) and loads them with
 * `new URL('./fonts/<name>', import.meta.url)`. Left alone, Vite emits a
 * second copy of every one into dist/ui/assets. The daemon that serves this
 * UI already installs squisq-formats for its own conversions, fonts included,
 * and serves them at `/squisq-fonts/` (packages/service/src/http/static-ui.ts),
 * so this build points the loader there. Without it the installer carried the
 * fonts three times: in the app's dist/ui, in the service bundle's dist/ui,
 * and in the service bundle's squisq-formats.
 *
 * The phone app builds its own bundle with no daemon behind it, and the VS
 * Code chat bundle loads from the extension; neither uses this plugin.
 *
 * Two checks keep the arrangement honest. The UI and the service must resolve
 * the same squisq-formats version, or the UI could ask for a font the daemon
 * does not have. And the build fails if a squisq font is emitted anyway, which
 * means squisq changed how it names them and this rewrite no longer applies.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { type Connect, type Plugin, normalizePath } from 'vite';

/** Must equal `SQUISQ_FONTS_PATH` in packages/service/src/http/static-ui.ts. */
export const SQUISQ_FONTS_PATH = '/squisq-fonts';

const FONT_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.(?:ttf|otf)$/;
const FONT_URL =
  /new\s+URL\(\s*(["'`])\.\/fonts\/([A-Za-z0-9][A-Za-z0-9_.-]*\.(?:ttf|otf))\1\s*,\s*import\.meta\.url\s*\)/g;
const BASE_NAME = '__gezelSquisqFontBase';

interface SquisqFormats {
  distDir: string;
  fontsDir: string;
  version: string;
}

function resolveSquisqFormats(packageDir: string): SquisqFormats {
  const entry = createRequire(join(packageDir, 'package.json')).resolve(
    '@bendyline/squisq-formats',
  );
  const distDir = dirname(entry);
  const manifest = JSON.parse(readFileSync(resolve(distDir, '..', 'package.json'), 'utf8')) as {
    version: string;
  };
  return { distDir, fontsDir: join(distDir, 'fonts'), version: manifest.version };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function squisqDaemonFontsPlugin(uiRoot: string): Plugin {
  let formats: SquisqFormats | undefined;
  let fonts: string[] = [];

  const serve: Connect.NextHandleFunction = (req, res, next) => {
    const pathname = req.url?.split('?', 1)[0] ?? '';
    if (!formats || !pathname.startsWith(`${SQUISQ_FONTS_PATH}/`)) return next();
    const name = pathname.slice(SQUISQ_FONTS_PATH.length + 1);
    if (!fonts.includes(name)) return next();
    res.setHeader('Content-Type', name.endsWith('.otf') ? 'font/otf' : 'font/ttf');
    res.end(readFileSync(join(formats.fontsDir, name)));
  };

  return {
    name: 'gezel-squisq-daemon-fonts',
    // A dev server resolves the fonts from node_modules on its own, so only a
    // build (and `vite preview` of one) needs the daemon's route.
    apply: (_config, env) => env.command === 'build' || env.isPreview === true,
    // Before Vite's own `new URL(…, import.meta.url)` handling emits the files.
    enforce: 'pre',
    configResolved() {
      formats = resolveSquisqFormats(uiRoot);
      if (!existsSync(formats.fontsDir)) {
        throw new Error(
          `@bendyline/squisq-formats ${formats.version} has no dist/fonts; update packages/ui/scripts/vite-squisq-fonts.ts for how it ships its PDF fonts now.`,
        );
      }
      fonts = readdirSync(formats.fontsDir).filter((name) => FONT_FILE.test(name));
      const servicePackage = resolve(uiRoot, '..', 'service');
      const served = resolveSquisqFormats(servicePackage);
      if (served.version !== formats.version) {
        throw new Error(
          `the UI builds against @bendyline/squisq-formats ${formats.version} but the service serves the PDF fonts of ${served.version}. Pin the same version in packages/ui/package.json and packages/service/package.json.`,
        );
      }
    },
    transform(code, id) {
      if (!formats || !normalizePath(id).startsWith(`${normalizePath(formats.distDir)}/`))
        return null;
      if (!code.includes('./fonts/')) return null;
      let rewritten = 0;
      const out = code.replace(FONT_URL, (_match, _quote, name: string) => {
        if (!fonts.includes(name)) {
          this.error(`squisq-formats asks for ./fonts/${name}, which its dist/fonts does not hold`);
        }
        rewritten += 1;
        // A variable base, so Vite's asset handling (which matches only the
        // literal `import.meta.url`) leaves the URL to resolve at run time.
        return `new URL(${JSON.stringify(`${SQUISQ_FONTS_PATH}/${name}`)}, ${BASE_NAME})`;
      });
      if (rewritten === 0) return null;
      // On the first line, so every line of the module keeps its number.
      return { code: `const ${BASE_NAME} = import.meta.url; ${out}`, map: null };
    },
    generateBundle(_options, bundle) {
      const emitted = Object.keys(bundle).filter((fileName) => {
        const base = fileName.split('/').pop() ?? fileName;
        return fonts.some((font) => {
          const dot = font.lastIndexOf('.');
          const stem = escapeRegExp(font.slice(0, dot));
          const ext = escapeRegExp(font.slice(dot));
          return new RegExp(`^${stem}(?:-[A-Za-z0-9_-]+)?${ext}$`).test(base);
        });
      });
      if (emitted.length > 0) {
        this.error(
          `squisq-formats' PDF fonts were emitted into the UI build (${emitted.join(', ')}); the daemon serves them at ${SQUISQ_FONTS_PATH}/. squisq has changed how it loads them: update packages/ui/scripts/vite-squisq-fonts.ts.`,
        );
      }
    },
    configurePreviewServer(server) {
      server.middlewares.use(serve);
    },
  };
}
