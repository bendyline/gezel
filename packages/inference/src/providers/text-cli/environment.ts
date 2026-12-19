import { delimiter, dirname } from 'node:path';

/**
 * Variables that a program needs to run at all: where things are, the language,
 * and how to reach the internet. Everything else is dropped, the app's and
 * Gezel's own variables and the person's other keys among them.
 */
const COMMON = new Set([
  // Where things are.
  ...['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP'],
  ...['USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA'],
  ...[
    'SYSTEMROOT',
    'SYSTEMDRIVE',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    'PROGRAMDATA',
    'ALLUSERSPROFILE',
  ],
  ...['PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'PUBLIC'],
  ...['OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'],
  ...['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR'],
  // The key store of a Linux desktop.
  'DBUS_SESSION_BUS_ADDRESS',
  ...['LANG', 'LC_ALL', 'LC_CTYPE', 'TZ'],
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'],
  ...['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'],
]);

export function textCliEnvironment(
  program: string,
  signInVariables: readonly string[],
  folders: readonly string[],
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const wanted = new Set([...COMMON, ...signInVariables]);
  const env: Record<string, string> = {};
  let path = '';
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined || !wanted.has(name.toUpperCase())) continue;
    if (name.toUpperCase() === 'PATH') path = value;
    else env[name] = value;
  }
  // One that npm installed on a Mac is a script for a Node that stands beside it.
  env.PATH = [...new Set([...path.split(delimiter), dirname(program), ...folders])]
    .filter(Boolean)
    .join(delimiter);
  return env;
}
