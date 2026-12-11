/**
 * The pnpm an npm install of the CLI carries.
 *
 * The desktop supervisor hands the daemon a pinned pnpm through
 * `GEZEL_PNPM_PATH`; an npm install has no supervisor, so the CLI depends on
 * the same pnpm package and the daemon adopts it (`adoptPackagedPnpm`).
 * Without it the first-start toolset install needed pnpm on PATH and, on a
 * computer with only Node and npm, failed without telling anyone (2026-12-05
 * ship audit). One pin for both, so the two installs run the same pnpm.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT, readManifest } from './_packages';

function desktopPnpmVersion(): string {
  const source = readFileSync(resolve(REPO_ROOT, 'packages/app/src/pnpm-version.ts'), 'utf8');
  const version = /PNPM_VERSION\s*=\s*'([^']+)'/.exec(source)?.[1];
  if (!version) throw new Error('PNPM_VERSION not found in packages/app/src/pnpm-version.ts');
  return version;
}

describe('the pnpm the CLI carries', () => {
  it("pins the desktop app's pnpm exactly", () => {
    expect(readManifest('cli').dependencies?.pnpm).toBe(desktopPnpmVersion());
  });

  it('stays off the service, whose library consumers never install toolsets this way', () => {
    const service = readManifest('service');
    expect(service.dependencies?.pnpm).toBeUndefined();
    expect(service.optionalDependencies?.pnpm).toBeUndefined();
  });
});
