/**
 * Compile the Windows installer's permission helper (installer/windows/*.cs)
 * into gezel-acl.exe.
 *
 * The compiler is the C# compiler that .NET Framework 4.8 ships inside every
 * supported Windows, the same one PowerShell's Add-Type used when the
 * installer compiled this code during the install. Building it here instead
 * lets the release Authenticode-sign it with the rest of the payload, and
 * leaves no PowerShell in the install path for a Group Policy execution
 * policy or App Control's Constrained Language Mode to refuse.
 *
 * The helper carries a Windows version resource built from the app's own
 * version and the copyright in electron-builder.yml, so Explorer, App Control
 * event logs and a support conversation can tell which release a copy came
 * from. The release job stamps packages/app/package.json before packaging.
 *
 * Usage: node scripts/build-installer-security.cjs [outFile]
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HELPER_NAME = 'gezel-acl.exe';
const SOURCE_DIR = path.join(__dirname, '..', 'installer', 'windows');
const SOURCES = ['GezelAcl.cs', 'ResetTreeAcl.cs', 'GrantServiceSid.cs', 'RemoveTree.cs'];
const DEFAULT_OUT_FILE = path.join(__dirname, '..', 'dist', 'installer-security', HELPER_NAME);
const APP_DIR = path.join(__dirname, '..');

function appVersion() {
  return JSON.parse(fs.readFileSync(path.join(APP_DIR, 'package.json'), 'utf8')).version;
}

function appCopyright() {
  const config = fs.readFileSync(path.join(APP_DIR, 'electron-builder.yml'), 'utf8');
  const match = /^copyright:\s*(.+?)\s*$/m.exec(config);
  if (!match) throw new Error('[installer-security] electron-builder.yml has no copyright line');
  return match[1];
}

function csharpString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The build-time half of the helper's version resource: the version and the
 * copyright. Its title, description, company and product are fixed and live
 * in GezelAcl.cs. Windows file versions are four numbers of at most 65535
 * each, so 1.26335.115 becomes 1.26335.115.0; the full version is the
 * product version.
 */
function versionAttributesSource(version, copyright) {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version));
  if (!parts || parts.slice(1).some((part) => Number(part) > 65534)) {
    throw new Error(
      `[installer-security] cannot express version ${JSON.stringify(version)} as a Windows file version`,
    );
  }
  const fileVersion = `${parts[1]}.${parts[2]}.${parts[3]}.0`;
  return [
    'using System.Reflection;',
    `[assembly: AssemblyCopyright(${csharpString(copyright)})]`,
    `[assembly: AssemblyVersion(${csharpString(fileVersion)})]`,
    `[assembly: AssemblyFileVersion(${csharpString(fileVersion)})]`,
    `[assembly: AssemblyInformationalVersion(${csharpString(version)})]`,
    '',
  ].join('\n');
}

function findCompiler(env = process.env) {
  const windows = env.SystemRoot || env.windir || env.WINDIR || 'C:\\Windows';
  for (const framework of ['Framework64', 'Framework']) {
    const csc = path.join(windows, 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe');
    if (fs.existsSync(csc)) return csc;
  }
  return null;
}

function compileInstallerSecurity(outFile = DEFAULT_OUT_FILE, options = {}) {
  if (process.platform !== 'win32') {
    throw new Error(
      `[installer-security] ${HELPER_NAME} is compiled with the Windows .NET Framework compiler; package Windows targets on Windows`,
    );
  }
  const csc = findCompiler();
  if (!csc) {
    throw new Error(
      '[installer-security] the .NET Framework 4 C# compiler (csc.exe) was not found',
    );
  }
  const attributes = versionAttributesSource(
    options.version ?? appVersion(),
    options.copyright ?? appCopyright(),
  );
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.rmSync(outFile, { force: true });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'gezel-acl-version-'));
  let result;
  try {
    const versionSource = path.join(scratch, 'GezelAclVersion.cs');
    fs.writeFileSync(versionSource, attributes, 'utf8');
    result = spawnSync(
      csc,
      [
        '-nologo',
        '-target:exe',
        '-platform:anycpu',
        '-optimize+',
        // The copyright line carries a non-ASCII sign; csc otherwise reads a
        // BOM-less source in the build machine's ANSI code page.
        '-codepage:65001',
        `-out:${outFile}`,
        ...SOURCES.map((source) => path.join(SOURCE_DIR, source)),
        versionSource,
      ],
      { encoding: 'utf8', windowsHide: true },
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (result.error) throw result.error;
  if (result.status !== 0 || !fs.existsSync(outFile)) {
    throw new Error(
      `[installer-security] csc exited ${result.status}:\n${result.stdout ?? ''}${result.stderr ?? ''}`,
    );
  }
  return outFile;
}

module.exports = {
  HELPER_NAME,
  DEFAULT_OUT_FILE,
  SOURCES,
  findCompiler,
  versionAttributesSource,
  compileInstallerSecurity,
};

if (require.main === module) {
  const built = compileInstallerSecurity(process.argv[2] ?? DEFAULT_OUT_FILE);
  console.log(`[installer-security] built ${built}`);
}
