import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const hookPath = fileURLToPath(new URL('../installer/nsis-hooks.nsh', import.meta.url));
const hook = readFileSync(hookPath, 'utf8');
// The service environment contract (GEZEL_SYSTEM_SCOPE, temp/profile
// redirects) is compiled into the first-party service host rather than
// configured by the installer — the security assertions cross-check its
// source so the two halves cannot drift apart silently.
const serviceHostPath = fileURLToPath(
  new URL('../../../native/helpers/service-host/src/main.cpp', import.meta.url),
);
const serviceHost = readFileSync(serviceHostPath, 'utf8');

function position(needle: string): number {
  const index = hook.indexOf(needle);
  expect(index, `missing installer security directive: ${needle}`).toBeGreaterThanOrEqual(0);
  return index;
}

const dataRootSweep = '!insertmacro SanitizeDescendantsKeepingSealedTree "${GEZEL_DATA_DIR}"';

function commandLine(containing: string): string {
  const line = hook.split(/\r?\n/).find((candidate) => candidate.includes(containing));
  expect(line, `missing installer command containing: ${containing}`).toBeDefined();
  return line!;
}

describe('Windows machine-service installer security', () => {
  it('keeps private state closed while exposing runtime and read-only assets', () => {
    expect(hook).toContain('/setowner "*S-1-5-32-544"');
    expect(hook).toContain(dataRootSweep);

    const rootAcl = commandLine('"${GEZEL_DATA_DIR}" /inheritance:r');
    const [rootGrant = '', rootRemove = ''] = rootAcl.split('/remove:g');
    expect(rootGrant).toContain('*S-1-5-18:(OI)(CI)(F)'); // SYSTEM
    expect(rootGrant).toContain('*S-1-5-32-544:(OI)(CI)(F)'); // Administrators
    expect(rootGrant).not.toContain('S-1-5-32-545'); // BUILTIN\Users
    expect(rootGrant).not.toContain('S-1-5-11'); // Authenticated Users
    expect(rootGrant).not.toContain('S-1-1-0'); // Everyone
    expect(rootRemove).toContain('*S-1-5-32-545');
    expect(rootRemove).toContain('*S-1-5-11');
    expect(rootRemove).toContain('*S-1-1-0');
    expect(rootRemove).toContain('*S-1-5-19'); // generic LocalService
    expect(rootAcl).toContain('/L');

    const traverseAcl = commandLine('"${GEZEL_DATA_DIR}" /grant:r "*S-1-5-32-545:(X)"');
    expect(traverseAcl).not.toContain('(OI)');
    expect(traverseAcl).not.toContain('(CI)');
    expect(traverseAcl).not.toMatch(/S-1-5-32-545:\([^)]*[RWMF][^)]*\)/);
    expect(traverseAcl).toContain('/L');

    const runtimeAcl = commandLine('"${GEZEL_DATA_DIR}\\runtime" /inheritance:r');
    const [runtimeGrant = '', runtimeRemove = ''] = runtimeAcl.split('/remove:g');
    expect(runtimeGrant).toContain('*S-1-5-18:(OI)(CI)(F)');
    expect(runtimeGrant).toContain('*S-1-5-32-544:(OI)(CI)(F)');
    expect(runtimeGrant).toContain('*S-1-5-32-545:(OI)(CI)(RX)');
    expect(runtimeGrant).not.toMatch(/S-1-5-32-545:[^"]*[WMF]/);
    expect(runtimeRemove).toContain('*S-1-5-11');
    expect(runtimeRemove).toContain('*S-1-1-0');

    const assetsAcl = commandLine('"${GEZEL_DATA_DIR}\\assets" /inheritance:r');
    const [assetsGrant = '', assetsRemove = ''] = assetsAcl.split('/remove:g');
    expect(assetsGrant).toContain('*S-1-5-18:(OI)(CI)(F)');
    expect(assetsGrant).toContain('*S-1-5-32-544:(OI)(CI)(F)');
    expect(assetsGrant).toContain('*S-1-5-32-545:(OI)(CI)(RX)');
    expect(assetsGrant).not.toMatch(/S-1-5-32-545:[^"]*[WMF]/);
    expect(assetsRemove).toContain('*S-1-5-11');
    expect(assetsRemove).toContain('*S-1-1-0');

    // The protected runtime directory does not inherit the service SID from
    // the parent; the asset boundary also has an explicit DACL.
    expect(hook.match(/GrantServiceSid "[^"]+" "\(OI\)\(CI\)\(M\)/g)).toEqual([
      'GrantServiceSid "${GEZEL_DATA_DIR}" "(OI)(CI)(M)',
      'GrantServiceSid "${GEZEL_DATA_DIR}\\runtime" "(OI)(CI)(M)',
      'GrantServiceSid "${GEZEL_DATA_DIR}\\assets" "(OI)(CI)(M)',
    ]);
  });

  // Regression: on Windows 11 build 28000 an upgrade, which deletes and
  // re-creates GezelService, left NT SERVICE\GezelService unresolvable.
  // icacls looks every trustee up, even one written as *S-1-5-80-..., so all
  // four grants failed with 1332 and the installer removed the service.
  it('grants the service SID without an account lookup', () => {
    expect(hook).not.toMatch(/NT SERVICE\\\$\{GEZEL_SERVICE_NAME\}:/);
    expect(hook).not.toMatch(/icacls[^\n]*\*S-1-5-80-/);
    const macroStart = position('!macro GrantServiceSid PATH GRANT');
    const macro = hook.slice(macroStart, hook.indexOf('!macroend', macroStart));
    expect(macro).toContain(
      `nsExec::ExecToLog '"\${GEZEL_ACL_TOOL}" grant-service-sid -Path "\${PATH}"`,
    );
    expect(macro).toContain('-Service ${GEZEL_SERVICE_NAME}');
    expect(macro).toContain('!insertmacro PopAclToolExit');
    expect(hook.match(/!insertmacro GrantServiceSid /g)).toHaveLength(4);
  });

  // Regression: an AllSigned execution policy refuses unsigned scripts whatever
  // -ExecutionPolicy says, and Constrained Language Mode refuses Add-Type and
  // .NET calls, so managed machines never got the machine engine while the
  // permission work was PowerShell. It is a compiled, signed helper now.
  it('secures the data tree without PowerShell and fails closed when the helper never starts', () => {
    expect(hook).toContain(
      '!define GEZEL_ACL_TOOL "$INSTDIR\\resources\\installer-security\\gezel-acl.exe"',
    );
    expect(hook).not.toMatch(/powershell\.exe[^\n]*-File/i);
    expect(hook).not.toMatch(/\.ps1\b/);

    // nsExec pushes "error" when Windows never started the helper (missing, or
    // refused by App Control). LogicLib's `!=` compares strings, so that reads
    // as a failure; `<>` compares integers, and "error" would read as 0.
    const popStart = position('!macro PopAclToolExit');
    const pop = hook.slice(popStart, hook.indexOf('!macroend', popStart));
    expect(pop).toContain('Pop $0');
    expect(pop).toContain('${If} $0 == "error"');
    expect(hook.match(/!insertmacro PopAclToolExit/g)).toHaveLength(3);
    expect(
      hook.match(/!insertmacro GrantServiceSid [^\n]*\r?\n\s*\$\{If\} \$0 != 0\r?\n/g),
    ).toHaveLength(4);
    expect(hook).not.toMatch(/\$\{If\} \$0 <> 0/);
  });

  // Regression: v1.26219.44 granted the service SID only (M) on the asset
  // store. Modify does not include WRITE_DAC, so gezeld's `icacls <model>
  // /reset` — the step that re-inherits a moved bundle into the public
  // read-only ACL, i.e. the whole point of sharing models across accounts —
  // failed with "Access is denied" on every model SanitizeDescendants had just
  // re-owned to Administrators. The daemon crash-looped on SCM 1066.
  it('lets the broker re-inherit model bundles without opening the asset boundary', () => {
    const assetsGrant = commandLine('GrantServiceSid "${GEZEL_DATA_DIR}\\assets"');
    const specs = (assetsGrant.match(/"([^"]*)"\s*$/)?.[1] ?? '').split(';');

    // Modify on the container: create and delete bundles under assets\models.
    // FullControl on DESCENDANTS ONLY, so the broker holds the WRITE_DAC that
    // `icacls /reset` requires on each bundle. (IO) keeps it off the container.
    expect(specs).toEqual(['(OI)(CI)(M)', '(OI)(CI)(IO)(F)']);

    // The inherit-only marker is what stops a compromised daemon from
    // rewriting the `assets` DACL itself and handing users write access.
    for (const spec of specs.filter((candidate) => candidate.endsWith('(F)'))) {
      expect(spec).toContain('(IO)');
    }

    // Users keep read-only inheritance — the sharing contract is unchanged.
    expect(commandLine('"${GEZEL_DATA_DIR}\\assets" /inheritance:r')).toContain(
      '*S-1-5-32-545:(OI)(CI)(RX)',
    );
  });

  // Regression: the installer wrote MachineServiceInstalled = 1 as soon as
  // `sc create` succeeded, so a service that registered and then failed to run
  // reported healthy. machineServiceMissing() only fires on a positive 0, which
  // made a crash-looping broker completely invisible — including on the silent
  // auto-update path, where NSIS shows no dialog at all.
  it('records the breadcrumb from the service START outcome, not registration', () => {
    const start = position('sc.exe" start ${GEZEL_SERVICE_NAME}');
    const success = position(
      'WriteRegDWORD SHELL_CONTEXT "${GEZEL_STATE_REGISTRY_KEY}" "MachineServiceInstalled" 1',
    );
    expect(start).toBeLessThan(success);

    // Both failure modes must reach the SkipNssm branch that writes 0: the
    // launch call itself failing, and the service dying during startup (which
    // `sc start` cannot report, because it returns before RUNNING).
    const startBlock = hook.slice(start, success);
    expect(startBlock).toContain('Goto SkipNssm');
    expect(startBlock).toContain('find.exe" "RUNNING"');
    expect(startBlock.match(/Goto SkipNssm/g)?.length ?? 0).toBeGreaterThanOrEqual(2);

    expect(hook).toContain(
      'WriteRegDWORD SHELL_CONTEXT "${GEZEL_STATE_REGISTRY_KEY}" "MachineServiceInstalled" 0',
    );
  });

  // Regression: RUNNING is reported by gezel-service-host as soon as it spawns
  // gezeld, and the host keeps restarting a failing daemon for ~11 s before it
  // reports STOPPED. A daemon that could not bind 127.0.0.1:6228 therefore
  // passed the RUNNING check and the install recorded a working engine.
  it('records the engine only once its daemon is serving, not when the host reports RUNNING', () => {
    const success = position(
      'WriteRegDWORD SHELL_CONTEXT "${GEZEL_STATE_REGISTRY_KEY}" "MachineServiceInstalled" 1',
    );
    // customInstall's own start, not the abort-rollback macro's earlier one.
    const start = hook.lastIndexOf('sc.exe" start ${GEZEL_SERVICE_NAME}', success);
    expect(start).toBeGreaterThan(position('!macro customInstall'));
    const block = hook.slice(start, success);
    const running = block.indexOf('find.exe" "RUNNING"');
    const ready = block.indexOf('${FileExists} "${GEZEL_DATA_DIR}\\runtime\\port"');
    expect(running, 'the RUNNING wait must stay').toBeGreaterThanOrEqual(0);
    expect(ready, 'success must wait for gezeld to publish runtime\\port').toBeGreaterThan(running);

    // The wait fails as soon as the service leaves RUNNING, and is bounded.
    const wait = block.slice(ready);
    expect(wait).toContain('find.exe" "RUNNING"');
    expect(wait).toContain('${GEZEL_SERVICE_READY_POLL_SECONDS}');
    expect(wait).toContain('${IfNot} ${FileExists} "${GEZEL_DATA_DIR}\\runtime\\port"');
    expect(wait).toContain('Goto SkipNssm');

    // A port file left by an earlier daemon must not pass for this one.
    expect(position('!insertmacro ClearGezelRuntime')).toBeLessThan(start);

    // gezeld writes the port only after its main listener is bound, in both
    // the machine-engine role and the legacy full-product role.
    for (const [source, bind] of [
      ['../../service/src/engine-service.ts', 'await listenLoopback('],
      ['../../service/src/product-service.ts', 'await bindMainListener('],
    ] as const) {
      const code = readFileSync(fileURLToPath(new URL(source, import.meta.url)), 'utf8');
      const listen = code.indexOf(bind);
      const publish = code.indexOf('await writeRuntime(');
      expect(listen, `${source} must bind its main listener`).toBeGreaterThanOrEqual(0);
      expect(publish, `${source} must publish runtime after binding`).toBeGreaterThan(listen);
    }
  });

  it('publishes migrated product data through a separate shared ACL boundary', () => {
    expect(hook).toContain('migrate-legacy-shared.js');
    expect(hook).toContain('--source="${GEZEL_DATA_DIR}" --dest="${GEZEL_SHARED_DIR}"');

    const sharedRoot = commandLine('"${GEZEL_SHARED_DIR}" /inheritance:r');
    expect(sharedRoot).toContain('*S-1-5-32-545:(RX)');
    expect(sharedRoot).not.toContain('*S-1-5-32-545:(OI)(CI)(M)');

    const marker = commandLine('"${GEZEL_SHARED_DIR}\\.gezel-machine-shared-v1.json"');
    expect(marker).toContain('*S-1-5-32-545:(R)');
    expect(marker).not.toContain('*S-1-5-32-545:(M)');

    for (const scope of ['projects', 'gezels']) {
      const acl = commandLine(`"\${GEZEL_SHARED_DIR}\\${scope}" /inheritance:r`);
      expect(acl).toContain('*S-1-5-32-545:(OI)(CI)(M)');
      expect(acl).not.toContain('NT SERVICE\\${GEZEL_SERVICE_NAME}');
    }
    expect(hook).not.toContain('GrantServiceSid "${GEZEL_SHARED_DIR}');

    expect(position('!insertmacro RemoveGezelService')).toBeLessThan(
      position('Migrating legacy machine-wide projects and gezels'),
    );
    expect(position('Migrating legacy machine-wide projects and gezels')).toBeLessThan(
      position('sc.exe" create ${GEZEL_SERVICE_NAME}'),
    );
  });

  it('runs elevated maintenance through bundled Node rather than Electron', () => {
    const customInstallStart = position('!macro customInstall');
    const customInstallEnd = hook.indexOf('!macroend', customInstallStart);
    const customInstall = hook.slice(customInstallStart, customInstallEnd);

    expect(hook).toContain(
      '!define GEZEL_INTERPRETER "$INSTDIR\\resources\\app.asar.unpacked\\dist\\node-bundle\\node.exe"',
    );
    expect(customInstall).toContain('${IfNot} ${FileExists} "${GEZEL_INTERPRETER}"');
    expect(customInstall).toContain(
      'nsExec::ExecToLog \'"${GEZEL_INTERPRETER}" "${GEZEL_MIGRATE_SHARED_CLI}"',
    );
    expect(customInstall).toContain(
      'nsExec::ExecToLog \'"${GEZEL_INTERPRETER}" "${GEZEL_EXTRACT_CLI}"',
    );
    expect(customInstall).not.toContain('SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE"');
    expect(customInstall).not.toContain('"$INSTDIR\\Gezel.exe"');
  });

  it('applies every load-bearing ACL to the container itself, not by recursion', () => {
    // A recursive icacls pass fails as a unit — one MAX_PATH entry inside a
    // preserved GEZEL_HOME (uv venvs, cloned repos, sandbox node_modules) is
    // enough. No control that gates the install may depend on /T; each one
    // names the container, whose (OI)(CI) ACEs then propagate.
    for (const gate of [
      '"${GEZEL_DATA_DIR}" /inheritance:r',
      '"${GEZEL_DATA_DIR}" /grant:r "*S-1-5-32-545:(X)"',
      '"${GEZEL_DATA_DIR}\\runtime" /inheritance:r',
      '"${GEZEL_DATA_DIR}\\assets" /inheritance:r',
      'GrantServiceSid "${GEZEL_DATA_DIR}" ',
      'GrantServiceSid "${GEZEL_DATA_DIR}\\runtime"',
      'GrantServiceSid "${GEZEL_DATA_DIR}\\assets"',
      '"${GEZEL_SERVICE_TREE}" /inheritance:r',
      'GrantServiceSid "${GEZEL_SERVICE_TREE}"',
    ]) {
      expect(commandLine(gate), `${gate} must not recurse`).not.toContain('/T');
    }

    // Ownership is the other gate. icacls alone cannot take ownership of a
    // directory whose DACL withholds WRITE_OWNER (it never enables
    // SeTakeOwnershipPrivilege), so the fallback is load-bearing.
    const ownership = hook.slice(
      position('!macro TakeTrustedOwnership'),
      hook.indexOf('!macroend', position('!macro TakeTrustedOwnership')),
    );
    expect(ownership).toContain('/setowner "*S-1-5-32-544"');
    expect(ownership).toContain('takeown.exe" /F "${PATH}" /A');
    expect(ownership).toContain('Goto ${FAILURE_LABEL}');
    expect(hook).toContain('!insertmacro TakeTrustedOwnership "${GEZEL_DATA_DIR}\\runtime"');
  });

  it('repairs descendants through handles and refuses an incomplete repair', () => {
    const macro = (name: string) =>
      hook.slice(
        position(`!macro ${name} `),
        hook.indexOf('!macroend', position(`!macro ${name} `)),
      );
    const repair = macro('RepairTreeAcl');
    expect(repair).toContain(
      `nsExec::ExecToLog '"\${GEZEL_ACL_TOOL}" reset-tree-acl -Root "\${PATH}"\${HELPER_ARGS}'`,
    );
    expect(repair).toContain('${IfNot} ${FileExists} "${GEZEL_ACL_TOOL}"');
    expect(repair).toContain('!insertmacro PopAclToolExit');
    expect(repair).toContain('${If} $0 != 0');
    expect(repair).toContain('Goto ${FAILURE_LABEL}');
    expect(repair).not.toContain('icacls.exe');
    expect(repair).not.toContain('takeown.exe');
    expect(macro('SanitizeDescendants')).toContain(
      '!insertmacro RepairTreeAcl "${PATH}" "${SUBJECT}" "" ${FAILURE_LABEL}',
    );

    // Repair establishes a private tree; publication widens its inheritance
    // only after the entire handle-based walk succeeds.
    for (const [sweep, container] of [
      [dataRootSweep, '"${GEZEL_DATA_DIR}"'],
      [
        '!insertmacro SanitizeDescendants "${GEZEL_DATA_DIR}\\assets"',
        '"${GEZEL_DATA_DIR}\\assets"',
      ],
    ] as const) {
      expect(position(sweep)).toBeLessThan(position(`${container} /inheritance:r`));
    }
  });

  // Re-securing the previous service tree was six of an upgrade's nine
  // minutes (Windows on ARM, 2026-10-24), spent on ~48k entries the extractor
  // replaced a minute later. A tree still sealed as PublishServiceTree left it
  // can only have been changed by an administrator, so the data-root repair
  // leaves it out, deciding on the helper's own pinned handles.
  it('leaves a still-sealed, attested service tree out of the upgrade repair', () => {
    expect(hook).toContain('!define GEZEL_SERVICE_TREE "${GEZEL_DATA_DIR}\\service"');
    // The data root holds two trust zones besides its private tree: the shared
    // tree every local account writes, and the published service code. A hard
    // link may not join names across them, and only in the shared tree, which
    // every account writes anyway, may a file keep a name outside the data
    // root (ResetTreeAcl.cs KeepsOutsideName).
    expect(hook).toContain(
      `${dataRootSweep} "existing machine-service data" "service" "shared,service" "shared" SkipNssm`,
    );
    // pnpm links a machine-shared project's packages from the account's own
    // store; refusing them dropped GezelService on upgrade (1.26299.99).
    expect(hook).toContain(
      '!insertmacro SanitizeDescendantsWithZones "${GEZEL_SHARED_DIR}" "machine-shared product" "projects,gezels" "projects,gezels" SkipNssm',
    );
    expect(hook.match(/!insertmacro SanitizeDescendantsKeepingSealedTree /g)).toHaveLength(1);

    // The old uninstaller an upgrade runs deletes the whole state key before
    // customInstall, so the attestation is read in customInit, from the same
    // 64-bit HKLM view PublishServiceTree writes and the app reads.
    const initStart = position('!macro customInit');
    const init = hook.slice(initStart, hook.indexOf('!macroend', initStart));
    const read = init.indexOf(
      'ReadRegStr $GezelPublishedTreeSha HKLM "${GEZEL_STATE_REGISTRY_KEY}" "${GEZEL_PUBLISHED_TREE_VALUE}"',
    );
    expect(read).toBeGreaterThan(init.indexOf('SetRegView 64'));
    expect(init.indexOf('SetRegView 64')).toBeGreaterThanOrEqual(0);
    const uninstallStart = position('!macro customUnInstall');
    const uninstall = hook.slice(uninstallStart, hook.indexOf('!macroend', uninstallStart));
    expect(uninstall).toContain('DeleteRegKey SHELL_CONTEXT "${GEZEL_STATE_REGISTRY_KEY}"');

    // No attestation, no exception: the plain repair runs. Either way the
    // zones go with it, or an in-zone link would refuse the whole upgrade.
    const keeping = hook.slice(
      position('!macro SanitizeDescendantsKeepingSealedTree '),
      hook.indexOf('!macroend', position('!macro SanitizeDescendantsKeepingSealedTree ')),
    );
    const noRecord = keeping.indexOf('${If} $GezelPublishedTreeSha == ""');
    const otherwise = keeping.indexOf('${Else}');
    expect(noRecord).toBeGreaterThanOrEqual(0);
    expect(keeping.slice(noRecord, otherwise)).toContain(
      `!insertmacro RepairTreeAcl "\${PATH}" "\${SUBJECT}" ' -SeparateZones "\${ZONES}" -OpenZones "\${OPEN}"' \${FAILURE_LABEL}`,
    );
    expect(keeping.slice(otherwise)).toContain(
      `' -SeparateZones "\${ZONES}" -OpenZones "\${OPEN}" -KeepSealedChild "\${TREE}" -SealedSha "$GezelPublishedTreeSha"'`,
    );
  });

  it("removes only Gezel's own Office registrations, and never on upgrade", () => {
    const uninstallStart = position('!macro customUnInstall');
    const uninstall = hook.slice(uninstallStart, hook.indexOf('!macroend', uninstallStart));
    const office = uninstall.indexOf("'HKCU:\\Software\\Microsoft\\Office\\16.0\\WEF\\Developer'");
    const guard = uninstall.lastIndexOf('${ifNot} ${isUpdated}', office);
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(office).toBeGreaterThan(guard);
    const block = uninstall.slice(guard, uninstall.indexOf('${EndIf}\n  ${EndIf}', guard));
    // Values are removed only when they point into Gezel's manifests folder,
    // and only the Gezel CA leaves the user's (not the machine's) Root store.
    expect(block).toContain("-like '*\\.gezel\\integrations\\office\\manifests\\*'");
    expect(block).toContain('Cert:\\CurrentUser\\Root');
    // By common name on a self-issued cert: Windows prints the Subject RDNs
    // last-first ("O=Gezel, CN=…"), so a Subject prefix match never fired.
    expect(block).toContain("GetNameInfo('SimpleName', $$false) -like 'Gezel Office Local CA*'");
    expect(block).toContain('$$_.Subject -eq $$_.Issuer');
    expect(block).not.toContain("-like 'CN=Gezel Office Local CA*'");
    expect(block).not.toContain('LocalMachine');
    // NSIS needs `$$` for a literal PowerShell `$`.
    expect(block).not.toMatch(/[^$]\$k\b/);
  });

  // An uninstall left the 35,000-file service tree behind and deleted the
  // attestation that lets an install skip it, so reinstalling secured every one
  // of those files again (11 minutes of 15) before replacing them all.
  it('removes the service tree on a real uninstall, never on upgrade', () => {
    const uninstallStart = position('!macro customUnInstall');
    const uninstall = hook.slice(uninstallStart, hook.indexOf('!macroend', uninstallStart));
    const removals = uninstall.match(/!insertmacro RemoveCodeTree "[^"]*"/g);
    expect(removals).toEqual([
      '!insertmacro RemoveCodeTree "service"',
      '!insertmacro RemoveCodeTree "service.previous"',
    ]);

    // Code only: the models, shared projects, logs and config beside it stay.
    const first = uninstall.indexOf('!insertmacro RemoveCodeTree');
    const guard = uninstall.lastIndexOf('${ifNot} ${isUpdated}', first);
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(uninstall.slice(guard, first)).not.toContain('${EndIf}');
    expect(uninstall.lastIndexOf('!insertmacro RemoveCodeTree')).toBeLessThan(
      uninstall.indexOf('${EndIf}', guard),
    );

    // Only once the service is gone and the root checked, and before the
    // attestation is withdrawn with the rest of the state key.
    const stillRegistered = uninstall.indexOf('Goto SkipUninstallRuntimeCleanup');
    expect(uninstall.indexOf('!insertmacro RemoveGezelService')).toBeLessThan(stillRegistered);
    expect(stillRegistered).toBeLessThan(first);
    expect(uninstall.indexOf('!insertmacro RejectReparsePoint "${GEZEL_DATA_DIR}" ')).toBeLessThan(
      first,
    );
    expect(first).toBeLessThan(uninstall.indexOf('DeleteRegKey SHELL_CONTEXT'));

    // Through the handle-based helper, below the data root only, and best
    // effort: a daemon another account still runs holds its native addons.
    const macroStart = position('!macro RemoveCodeTree CHILD');
    const macro = hook.slice(macroStart, hook.indexOf('!macroend', macroStart));
    expect(macro).toContain(
      `nsExec::ExecToLog '"\${GEZEL_ACL_TOOL}" remove-tree -Root "\${GEZEL_DATA_DIR}" -Child "\${CHILD}"'`,
    );
    expect(macro).not.toContain('Goto');
    expect(macro).not.toContain('MessageBox');
    const code = hook.split(/\r?\n/).filter((line) => !line.trim().startsWith(';'));
    expect(code.filter((line) => /\bRMDir\b/.test(line))).toEqual([]);
    expect(hook.match(/!insertmacro RemoveCodeTree/g)).toHaveLength(2);
  });

  // electron-builder hides the details list and runs an interactive install
  // under SetDetailsPrint none, so nothing in customInstall reached the person:
  // an install that spent 11 minutes securing folders looked hung.
  it('names each long step on the line above the progress bar, in plain words', () => {
    const macroStart = position('!macro GezelStatus TEXT');
    const macro = hook.slice(macroStart, hook.indexOf('!macroend', macroStart));
    const textOnly = macro.indexOf('SetDetailsPrint textonly');
    const print = macro.indexOf('DetailPrint "${TEXT}"');
    expect(textOnly).toBeGreaterThanOrEqual(0);
    expect(print).toBeGreaterThan(textOnly);
    expect(macro.indexOf('SetDetailsPrint lastused')).toBeGreaterThan(print);
    // Nothing else may change the mode and leave it changed.
    expect(hook.match(/^\s*SetDetailsPrint\s/gm)).toHaveLength(2);

    const statuses = [...hook.matchAll(/!insertmacro GezelStatus "([^"]*)"/g)];
    for (const [, text = ''] of statuses) {
      expect(text).toMatch(/\.\.\.$/);
      expect(text).not.toMatch(/[\\$]|GezelService|ACL|reparse|bundle/i);
    }

    // The step each one announces follows it, with no other status between.
    const customInstallStart = position('!macro customInstall');
    const customInstall = hook.slice(
      customInstallStart,
      hook.indexOf('!macroend', customInstallStart),
    );
    for (const step of [
      '!insertmacro RemoveGezelService',
      dataRootSweep,
      '--dest="${GEZEL_SERVICE_TREE}" --force',
      '!insertmacro PublishServiceTree',
      'sc.exe" start ${GEZEL_SERVICE_NAME}',
    ]) {
      const at = customInstall.indexOf(step);
      expect(at, `customInstall is missing: ${step}`).toBeGreaterThanOrEqual(0);
      const status = customInstall.lastIndexOf('!insertmacro GezelStatus', at);
      expect(status, `no status before: ${step}`).toBeGreaterThanOrEqual(0);
      expect(
        customInstall.slice(status, at).split('\n').length,
        `the status before ${step} belongs to an earlier step`,
      ).toBeLessThanOrEqual(3);
    }
  });

  it('re-publishes preserved shared models for standalone use during uninstall', () => {
    const uninstallStart = position('!macro customUnInstall');
    const uninstall = hook.slice(uninstallStart, hook.indexOf('!macroend', uninstallStart));
    const removeService = uninstall.indexOf('!insertmacro RemoveGezelService');
    const sanitizeAssets = uninstall.indexOf(
      '!insertmacro SanitizeDescendants "${GEZEL_DATA_DIR}\\assets"',
    );
    const publicAcl = uninstall.indexOf('"${GEZEL_DATA_DIR}\\assets" /inheritance:r /grant:r');

    expect(removeService).toBeGreaterThanOrEqual(0);
    expect(sanitizeAssets).toBeGreaterThan(removeService);
    expect(publicAcl).toBeGreaterThan(sanitizeAssets);
    expect(uninstall.slice(publicAcl)).toContain('*S-1-5-32-545:(OI)(CI)(RX)');
    expect(uninstall.slice(publicAcl)).not.toMatch(/S-1-5-32-545:[^\n]*\([^)]+[WMF][^)]*\)/);
    expect(uninstall).not.toContain('RMDir /r "${GEZEL_DATA_DIR}\\assets"');
    expect(uninstall).not.toContain('Delete "${GEZEL_DATA_DIR}\\assets');
  });

  it('registers born-disabled LocalService and assigns the service SID before startup', () => {
    // One atomic sc.exe create: disabled AND LocalService AND a quoted
    // ImagePath from birth — no transient LocalSystem or enabled window.
    const createLine = commandLine('sc.exe" create ${GEZEL_SERVICE_NAME}');
    expect(createLine).toContain('start= disabled');
    expect(createLine).toContain('obj= "NT AUTHORITY\\LocalService"');
    expect(createLine).toContain('binPath= "\\"$INSTDIR\\gezel-service-host.exe\\" run"');

    const create = position('sc.exe" create ${GEZEL_SERVICE_NAME}');
    const restrictedSid = position('sidtype ${GEZEL_SERVICE_NAME} unrestricted');
    const restrictedPrivileges = position('privs ${GEZEL_SERVICE_NAME} SeChangeNotifyPrivilege');
    const firstServiceSidAcl = position('GrantServiceSid "${GEZEL_DATA_DIR}" "(OI)(CI)(M)"');
    const enableAutostart = position('config ${GEZEL_SERVICE_NAME} start= auto');
    const start = hook.indexOf('sc.exe" start ${GEZEL_SERVICE_NAME}', enableAutostart);
    expect(start, 'missing post-registration service start').toBeGreaterThanOrEqual(0);

    expect(create).toBeLessThan(restrictedSid);
    expect(restrictedSid).toBeLessThan(restrictedPrivileges);
    expect(restrictedPrivileges).toBeLessThan(firstServiceSidAcl);
    expect(firstServiceSidAcl).toBeLessThan(enableAutostart);
    expect(enableAutostart).toBeLessThan(start);
    expect(hook).not.toMatch(/obj=\s+"(?:NT AUTHORITY\\)?LocalSystem"/i);
    // The installer must never invoke a general-purpose service wrapper.
    expect(hook).not.toMatch(/nsExec[^\n]*nssm/i);
  });

  // `restricted` makes the service token write-restricted, and libuv creates a
  // named pipe per piped stdio handle before every CreateProcess. That pipe
  // creation is a write the restricted SID list denies, so the daemon can
  // spawn nothing at all: local engines, GPU probes, the stdio MCP server,
  // sandboxed scripts, pnpm installs and git every one of them `spawn EPERM`.
  // Shipped in v1.26215.31 — the first release whose installer actually
  // registered the service on a fresh install, so the first release anyone
  // ran it under. `unrestricted` keeps the per-service SID (every ACL below
  // grants it) without write-restricting the token.
  it('never write-restricts the service token', () => {
    expect(hook).toContain('sidtype ${GEZEL_SERVICE_NAME} unrestricted');
    expect(hook).not.toMatch(/sidtype \$\{GEZEL_SERVICE_NAME\}\s+restricted/);
    // `none` would drop the SID entirely, and the private home grants the
    // generic LocalService account nothing — the daemon would lose its own
    // GEZEL_HOME rather than merely its children.
    expect(hook).not.toMatch(/sidtype \$\{GEZEL_SERVICE_NAME\}\s+none/);
  });

  it('compiles the service environment contract into the service host', () => {
    expect(serviceHost).toContain('L"GEZEL_SYSTEM_SCOPE", L"1"');
    expect(serviceHost).toContain('L"GEZEL_SERVICE_ROLE", L"machine-engine"');
    expect(serviceHost).toContain('L"GEZEL_PORT", L"6228"');
    expect(serviceHost).toContain('L"GEZEL_SHARED_ASSETS_DIR", home + L"\\\\assets"');
    expect(serviceHost).toContain('L"ELECTRON_RUN_AS_NODE", L"1"');
    expect(serviceHost).toContain('{L"TEMP", home + L"\\\\tmp"}');
    expect(serviceHost).toContain('{L"TMP", home + L"\\\\tmp"}');
    expect(serviceHost).not.toContain('L"GEZEL_UI_DIR"');
    expect(serviceHost).toContain('{L"TMPDIR", home + L"\\\\tmp"}');
    expect(serviceHost).toContain('{L"APPDATA", home + L"\\\\appdata"}');
    expect(serviceHost).toContain('{L"LOCALAPPDATA", home + L"\\\\localappdata"}');
    expect(serviceHost).toContain('{L"USERPROFILE", home}');
    expect(serviceHost).toContain('L"C:\\\\ProgramData\\\\Gezel"');
    expect(serviceHost).toContain('dist\\\\pnpm-bundle\\\\bin\\\\pnpm.mjs');
    expect(serviceHost).not.toContain('dist\\\\pnpm-bundle\\\\pnpm.exe');
  });

  it('fails closed if any load-bearing identity control fails', () => {
    // sc create failure leaves nothing registered — skip is enough.
    const createBlock = hook.slice(
      position('sc.exe" create ${GEZEL_SERVICE_NAME}'),
      position('sidtype ${GEZEL_SERVICE_NAME} unrestricted'),
    );
    expect(createBlock).toContain('Goto SkipNssm');

    const sidTypeBlock = hook.slice(
      position('sidtype ${GEZEL_SERVICE_NAME} unrestricted'),
      position('privs ${GEZEL_SERVICE_NAME} SeChangeNotifyPrivilege'),
    );
    expect(sidTypeBlock).toContain('!insertmacro RemoveGezelService');
    expect(sidTypeBlock).toContain('Goto SkipNssm');

    const privilegesBlock = hook.slice(
      position('privs ${GEZEL_SERVICE_NAME} SeChangeNotifyPrivilege'),
      position('GrantServiceSid "${GEZEL_DATA_DIR}" "(OI)(CI)(M)"'),
    );
    expect(privilegesBlock).toContain('!insertmacro RemoveGezelService');
    expect(privilegesBlock).toContain('Goto SkipNssm');

    const enableBlock = hook.slice(
      position('config ${GEZEL_SERVICE_NAME} start= auto'),
      hook.indexOf(
        'sc.exe" start ${GEZEL_SERVICE_NAME}',
        position('config ${GEZEL_SERVICE_NAME} start= auto'),
      ),
    );
    expect(enableBlock).toContain('!insertmacro RemoveGezelService');
    expect(enableBlock).toContain('Goto SkipNssm');
  });

  it('invalidates legacy runtime credentials before reinstalling', () => {
    const clear = position('!insertmacro ClearGezelRuntime');
    const install = position('create ${GEZEL_SERVICE_NAME}');
    expect(clear).toBeLessThan(install);
    const installBody = hook.slice(
      position('!macro customInstall'),
      hook.indexOf('!macroend', install),
    );
    const rootChecks = [
      ...installBody.matchAll(
        /!insertmacro RejectReparsePoint "\$\{GEZEL_DATA_DIR\}" "Gezel data directory"/g,
      ),
    ];
    expect(rootChecks).toHaveLength(2);
    const secondRootCheck = installBody.lastIndexOf(
      '!insertmacro RejectReparsePoint "${GEZEL_DATA_DIR}" "Gezel data directory"',
    );
    const runtimeCheck = installBody.indexOf(
      '!insertmacro RejectReparsePoint "${GEZEL_DATA_DIR}\\runtime"',
    );
    const cleanup = installBody.indexOf('!insertmacro ClearGezelRuntime');
    expect(secondRootCheck).toBeLessThan(runtimeCheck);
    expect(runtimeCheck).toBeLessThan(cleanup);
    expect(hook).toContain('Delete "${GEZEL_DATA_DIR}\\runtime\\auth-token"');
    expect(hook).toContain('Delete "${GEZEL_DATA_DIR}\\runtime\\web-ui-token"');
    expect(hook).toContain('Delete "${GEZEL_DATA_DIR}\\runtime\\service-role"');
  });

  it('waits for an old registration to disappear before replacing it', () => {
    const removeStart = position('!macro RemoveGezelService');
    const removeMacro = hook.slice(removeStart, hook.indexOf('!macroend', removeStart));
    expect(removeMacro).toContain('config ${GEZEL_SERVICE_NAME} start= disabled');
    expect(removeMacro).toContain('delete ${GEZEL_SERVICE_NAME}');
    expect(removeMacro).toContain('query ${GEZEL_SERVICE_NAME}');
    expect(removeMacro).toContain('${If} $9 == 1060');
    expect(removeMacro).toContain('${If} $8 >= 30');
    expect(removeMacro).toContain('Sleep 1000');
    const firstQuery = removeMacro.indexOf('query ${GEZEL_SERVICE_NAME}');
    const missingServiceGate = removeMacro.indexOf('${If} $9 != 1060');
    // The stop must be confirmed before delete: deleting a service whose
    // stop is still in flight marks it delete-pending until reboot.
    const stopInRemove = removeMacro.indexOf('stop ${GEZEL_SERVICE_NAME}');
    const waitInRemove = removeMacro.indexOf('!insertmacro WaitGezelServiceStopped');
    const deleteInRemove = removeMacro.indexOf('delete ${GEZEL_SERVICE_NAME}');
    const finalQuery = removeMacro.lastIndexOf('query ${GEZEL_SERVICE_NAME}');
    // A nonexistent service leaves $9=1060 and skips every stop/delete wait.
    expect(firstQuery).toBeGreaterThanOrEqual(0);
    expect(missingServiceGate).toBeGreaterThan(firstQuery);
    expect(stopInRemove).toBeGreaterThan(missingServiceGate);
    expect(waitInRemove).toBeGreaterThan(stopInRemove);
    expect(deleteInRemove).toBeGreaterThan(waitInRemove);
    expect(finalQuery).toBeGreaterThan(deleteInRemove);

    const installBody = hook.slice(position('!macro customInstall'));
    const absenceGate = installBody.indexOf('${If} $9 != 1060');
    const replacement = installBody.indexOf('create ${GEZEL_SERVICE_NAME}');
    expect(absenceGate).toBeGreaterThanOrEqual(0);
    expect(absenceGate).toBeLessThan(replacement);
  });

  it('stops only after assisted-install confirmation while preserving silent upgrades', () => {
    // .onInit runs before the welcome/license pages. An unconditional stop
    // there strands a healthy broker if the user cancels. Interactive setup
    // instead wires the stop to the InstFiles PRE callback — after acceptance,
    // but before electron-builder closes processes or replaces files.
    const initStart = position('!macro customInit');
    const initMacro = hook.slice(initStart, hook.indexOf('!macroend', initStart));
    expect(initMacro).toContain('${If} ${Silent}');
    expect(initMacro).toContain('!insertmacro StopGezelServiceForInstall');
    expect(initMacro).not.toContain('stop ${GEZEL_SERVICE_NAME}');

    const pageStart = position('!macro customPageAfterChangeDir');
    const pageMacro = hook.slice(pageStart, hook.indexOf('!macroend', pageStart));
    expect(pageMacro).toContain('!define MUI_PAGE_CUSTOMFUNCTION_PRE GezelBeforeInstall');
    const preStart = position('Function GezelBeforeInstall');
    const preFunction = hook.slice(preStart, hook.indexOf('FunctionEnd', preStart));
    expect(preFunction).toContain('!insertmacro StopGezelServiceForInstall');
    const installerOnlyGuard = hook.lastIndexOf('!ifndef BUILD_UNINSTALLER', pageStart);
    const installerOnlyEnd = hook.indexOf('!endif', preStart);
    expect(installerOnlyGuard).toBeGreaterThanOrEqual(0);
    expect(installerOnlyGuard).toBeLessThan(pageStart);
    expect(installerOnlyEnd).toBeGreaterThan(preStart);

    const stopStart = position('!macro StopGezelServiceForInstall');
    const stopMacro = hook.slice(stopStart, hook.indexOf('!macroend', stopStart));
    const guard = stopMacro.indexOf('query ${GEZEL_SERVICE_NAME}');
    const stop = stopMacro.indexOf('stop ${GEZEL_SERVICE_NAME}');
    const wait = stopMacro.indexOf('!insertmacro WaitGezelServiceStopped');
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(stop).toBeGreaterThan(guard);
    expect(wait).toBeGreaterThan(stop);
    expect(stopMacro).toContain('StrCpy $GezelServiceStoppedForInstall 1');

    // If the user aborts after the InstFiles transition but before the old
    // registration is removed, restore only that intact registration. The
    // rollback must never recreate a deleted or quarantined service.
    const restartStart = position('!macro RestartGezelServiceAfterAbortedInstall');
    const restartMacro = hook.slice(restartStart, hook.indexOf('!macroend', restartStart));
    expect(restartMacro).toContain('query ${GEZEL_SERVICE_NAME}');
    expect(restartMacro).toContain('start ${GEZEL_SERVICE_NAME}');
    expect(restartMacro).not.toContain('create ${GEZEL_SERVICE_NAME}');
    expect(hook).toContain('!define MUI_CUSTOMFUNCTION_ABORT GezelOnUserAbort');
    expect(hook).not.toContain('Function .onUserAbort');
    for (const callback of ['Function GezelOnUserAbort', 'Function .onInstFailed']) {
      const callbackStart = position(callback);
      const callbackBody = hook.slice(callbackStart, hook.indexOf('FunctionEnd', callbackStart));
      expect(callbackBody).toContain('!insertmacro RestartGezelServiceAfterAbortedInstall');
    }
    // The wait itself is bounded — a wedged service must not hang setup — but
    // it must outlast the service host's graceful + forced-stop ladder. The
    // v1.26233.55 uninstall smoke exposed the old 10s/10s tie: NSIS reached
    // `sc delete` while the host was still STOP_PENDING.
    const waitStart = position('!macro WaitGezelServiceStopped');
    const waitMacro = hook.slice(waitStart, hook.indexOf('!macroend', waitStart));
    const attempts = Number(/!define GEZEL_SERVICE_STOP_POLL_ATTEMPTS (\d+)/.exec(hook)?.[1]);
    const intervalMs = Number(/!define GEZEL_SERVICE_STOP_POLL_INTERVAL_MS (\d+)/.exec(hook)?.[1]);
    const graceMs = Number(/constexpr unsigned long kGraceMs = (\d+);/.exec(serviceHost)?.[1]);
    const postKillMs = Number(
      /constexpr unsigned long kPostKillWaitMs = (\d+);/.exec(serviceHost)?.[1],
    );
    expect(attempts).toBeGreaterThan(0);
    expect(intervalMs).toBeGreaterThan(0);
    expect(graceMs).toBeGreaterThan(0);
    expect(postKillMs).toBeGreaterThan(0);
    expect((attempts - 1) * intervalMs).toBeGreaterThanOrEqual(graceMs + postKillMs + 5_000);
    expect(waitMacro).toContain('${If} $8 >= ${GEZEL_SERVICE_STOP_POLL_ATTEMPTS}');
    expect(waitMacro).toContain('Sleep ${GEZEL_SERVICE_STOP_POLL_INTERVAL_MS}');
    expect(waitMacro).toContain('"STOPPED"');
  });

  it('excludes the session-0 service daemon from desktop app shutdown checks', () => {
    const checkStart = position('!macro customCheckAppRunning');
    const check = hook.slice(checkStart, hook.indexOf('!macroend', checkStart));
    const findStart = position('!macro FindGezelDesktopApp RETURN');
    const find = hook.slice(findStart, hook.indexOf('!macroend', findStart));

    // electron-builder 26's default PowerShell branch checks every process
    // below $INSTDIR. The service host also launches gezel.exe as its session-0
    // daemon, so both the query and the close operations must ignore session 0.
    expect(find).toContain(
      'tasklist /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FI "SESSION ne 0"',
    );
    expect(check).toContain('!insertmacro FindGezelDesktopApp $R0');
    const taskkillLines = check.split(/\r?\n/).filter((line) => line.includes('taskkill.exe'));
    expect(taskkillLines).toHaveLength(2);
    expect(taskkillLines[0]).toContain(
      'taskkill.exe" /IM "${APP_EXECUTABLE_FILENAME}" /FI "SESSION ne 0"',
    );
    expect(taskkillLines[1]).toContain(
      'taskkill.exe" /F /IM "${APP_EXECUTABLE_FILENAME}" /FI "SESSION ne 0"',
    );
    expect(check).not.toContain('_CHECK_APP_RUNNING');
  });

  it('keeps restricted-service temporary files below the private root', () => {
    // The installer still creates + reparse-guards the redirect targets;
    // the env vars pointing the service at them are compiled into the
    // service host (asserted above).
    expect(hook).toContain('CreateDirectory "${GEZEL_DATA_DIR}\\tmp"');
    expect(hook).toContain(
      '!insertmacro RejectReparsePoint "${GEZEL_DATA_DIR}\\tmp" "Gezel temporary directory"',
    );
    expect(hook).toContain('CreateDirectory "${GEZEL_DATA_DIR}\\appdata"');
    expect(hook).toContain('CreateDirectory "${GEZEL_DATA_DIR}\\localappdata"');
    expect(hook).not.toMatch(/S-1-5-32-545:\(OI\)\(CI\).*tmp/i);
  });

  it('rejects reparse-point redirection before elevated extraction', () => {
    expect(hook).toContain('GetFileAttributesW');
    expect(hook).toContain('${If} $1 != 2');
    expect(hook).toContain('${AndIf} $1 != 3');
    expect(hook).toContain('IntOp $1 $0 & 0x400');
    expect(hook).toContain(
      '!insertmacro RejectReparsePoint "${GEZEL_DATA_DIR}" "Gezel data directory"',
    );
    expect(hook).toContain(
      '!insertmacro RejectReparsePoint "${GEZEL_DATA_DIR}\\runtime" "Gezel runtime directory"',
    );
    expect(hook).toContain(
      '!insertmacro RejectReparsePoint "${GEZEL_SERVICE_TREE}" "Gezel service tree"',
    );
    expect(hook).toContain(
      '!insertmacro RejectReparseDescendants "${GEZEL_SERVICE_TREE}" "Gezel service tree"',
    );
    expect(hook).toContain(
      '!insertmacro RejectReparseDescendants "${GEZEL_DATA_DIR}\\assets" "Gezel shared asset store"',
    );
    expect(position('RejectReparsePoint "${GEZEL_SERVICE_TREE}"')).toBeLessThan(
      position('--dest="${GEZEL_SERVICE_TREE}" --force'),
    );
  });

  // Audit of 1.26275.85, F01: the published service tree inherited the data
  // root's (OI)(CI)(M) grant to the service SID. The broker, which parses
  // untrusted model files, could therefore rewrite code that every account's
  // daemon runs with that person's credentials, and a repair install
  // re-attested the edited tree because its sentinel still matched.
  it('keeps the shared service tree writable by SYSTEM and Administrators only', () => {
    const treeAcl = commandLine('"${GEZEL_SERVICE_TREE}" /inheritance:r');
    expect(treeAcl).toContain('*S-1-5-18:(OI)(CI)(F)');
    expect(treeAcl).toContain('*S-1-5-32-544:(OI)(CI)(F)');
    expect(treeAcl).toContain('*S-1-5-32-545:(OI)(CI)(RX)');
    expect(treeAcl).not.toMatch(/S-1-5-32-545:[^"]*[WMF]/);
    expect(treeAcl).not.toContain('NT SERVICE');
    expect(treeAcl).toContain('/L');

    // The broker runs its code but never writes it.
    const brokerGrants = hook
      .split(/\r?\n/)
      .filter((line) => line.includes('GrantServiceSid "${GEZEL_SERVICE_TREE}"'));
    expect(brokerGrants).toHaveLength(1);
    expect(brokerGrants[0]).toContain('GrantServiceSid "${GEZEL_SERVICE_TREE}" "(OI)(CI)(RX)"');

    // Publishing: the protected DACL comes before the attestation, and a
    // failure skips the attestation rather than recording an open tree.
    const publishStart = position('!macro PublishServiceTree');
    const publish = hook.slice(publishStart, hook.indexOf('!macroend', publishStart));
    const protect = publish.indexOf('"${GEZEL_SERVICE_TREE}" /inheritance:r');
    const attest = publish.indexOf('WriteRegStr SHELL_CONTEXT');
    expect(protect).toBeGreaterThanOrEqual(0);
    expect(protect).toBeLessThan(attest);
    expect(publish.slice(protect, attest)).toContain('Goto GezelTreeUnpublished');

    // In customInstall: extract, protect, register, then grant the data root
    // and the broker's read access, failing closed like the other SID grants.
    const customInstallStart = position('!macro customInstall');
    const customInstall = hook.slice(
      customInstallStart,
      hook.indexOf('!macroend', customInstallStart),
    );
    const at = (needle: string) => {
      const index = customInstall.indexOf(needle);
      expect(index, `customInstall is missing: ${needle}`).toBeGreaterThanOrEqual(0);
      return index;
    };
    const extract = at('--dest="${GEZEL_SERVICE_TREE}" --force');
    const published = at('!insertmacro PublishServiceTree');
    const sidType = at('sidtype ${GEZEL_SERVICE_NAME} unrestricted');
    const rootGrant = at('GrantServiceSid "${GEZEL_DATA_DIR}" ');
    const brokerRead = at('GrantServiceSid "${GEZEL_SERVICE_TREE}"');
    const autostart = at('config ${GEZEL_SERVICE_NAME} start= auto');
    expect(extract).toBeLessThan(published);
    expect(published).toBeLessThan(sidType);
    expect(published).toBeLessThan(rootGrant);
    expect(sidType).toBeLessThan(brokerRead);
    expect(brokerRead).toBeLessThan(autostart);
    const brokerReadBlock = customInstall.slice(
      brokerRead,
      customInstall.indexOf('${EndIf}', brokerRead),
    );
    expect(brokerReadBlock).toContain('!insertmacro RemoveGezelService');
    expect(brokerReadBlock).toContain('Goto SkipNssm');
  });

  it('never lets the extractor keep an existing service tree on its sentinel', () => {
    const sentinelStart = position('!macro InvalidateTreeSentinel');
    const sentinel = hook.slice(sentinelStart, hook.indexOf('!macroend', sentinelStart));
    expect(sentinel).toContain('Delete "${TREE}\\.gezel-bundle.sha256"');
    expect(sentinel).toContain('Goto ${FAILURE_LABEL}');

    const extract = position('--dest="${GEZEL_SERVICE_TREE}" --force');
    for (const tree of ['"${GEZEL_SERVICE_TREE}"', '"${GEZEL_SERVICE_TREE}.previous"']) {
      const invalidate = position(`!insertmacro InvalidateTreeSentinel ${tree} SkipNssm`);
      expect(invalidate).toBeLessThan(extract);
    }
    // The backup is a directory the broker could create, so it gets the same
    // no-follow check as the tree before anything is deleted through it.
    expect(
      position('!insertmacro RejectReparsePoint "${GEZEL_SERVICE_TREE}.previous"'),
    ).toBeLessThan(
      position('!insertmacro InvalidateTreeSentinel "${GEZEL_SERVICE_TREE}.previous"'),
    );
    expect(position('RejectReparseDescendants "${GEZEL_SERVICE_TREE}"')).toBeLessThan(
      position('!insertmacro InvalidateTreeSentinel "${GEZEL_SERVICE_TREE}"'),
    );
  });

  it('rejects descendant asset-store reparse points before recursive ACL work and startup', () => {
    const assetGuard =
      '!insertmacro RejectReparseDescendants "${GEZEL_DATA_DIR}\\assets" "Gezel shared asset store"';
    const guards = [
      ...hook.matchAll(new RegExp(assetGuard.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')),
    ].map((match) => match.index ?? -1);

    // Install preflight, pre-start recheck, and uninstall permission repair.
    expect(guards).toHaveLength(3);
    expect(guards[0]).toBeLessThan(
      position('!insertmacro SanitizeDescendants "${GEZEL_DATA_DIR}\\assets"'),
    );
    expect(guards[1]).toBeGreaterThan(position('(OI)(CI)(IO)(F)"'));
    expect(guards[1]).toBeLessThan(position('config ${GEZEL_SERVICE_NAME} start= auto'));

    const uninstallStart = position('!macro customUnInstall');
    const uninstall = hook.slice(uninstallStart, hook.indexOf('!macroend', uninstallStart));
    expect(uninstall.indexOf(assetGuard)).toBeLessThan(
      uninstall.indexOf('!insertmacro SanitizeDescendants "${GEZEL_DATA_DIR}\\assets"'),
    );
  });

  it('closes the private tree before link cleanup and preserves shared links', () => {
    expect(position(dataRootSweep)).toBeLessThan(
      position('!insertmacro NeutralizeReparseDescendants "${GEZEL_DATA_DIR}"'),
    );
    expect(hook).not.toContain('!insertmacro RejectReparseDescendants "${GEZEL_DATA_DIR}" ');
    expect(hook).not.toContain('!insertmacro RejectReparseDescendants "${GEZEL_SHARED_DIR}" ');
    expect(hook).toContain(
      '!insertmacro NeutralizeReparseDescendants "${GEZEL_DATA_DIR}" "Gezel machine-service data" SkipNssm "${GEZEL_SHARED_DIR}"',
    );
    expect(hook).not.toMatch(/!insertmacro NeutralizeReparseDescendants "\$\{GEZEL_SHARED_DIR}"/);
  });

  it('removes unsafe links through bundled Node, never inside the user-writable tree', () => {
    expect(hook).toContain(
      '!define GEZEL_REPARSE_CLI "$INSTDIR\\resources\\app.asar.unpacked\\dist\\neutralize-reparse-points.js"',
    );

    // The removing macro: refuse to sweep without the helper, run fix with
    // --no-remove-under so it never deletes in the shared tree, then re-check.
    const start = position(
      '!macro NeutralizeReparseDescendants PATH DESCRIPTION FAILURE_LABEL PROTECT',
    );
    const macro = hook.slice(start, hook.indexOf('!macroend', start));
    const missing = macro.indexOf('${IfNot} ${FileExists} "${GEZEL_REPARSE_CLI}"');
    const fix = macro.indexOf(
      `nsExec::ExecToLog '"\${GEZEL_INTERPRETER}" "\${GEZEL_REPARSE_CLI}" --root="\${PATH}" --no-remove-under="\${PROTECT}"'`,
    );
    const check = macro.indexOf(
      `nsExec::ExecToLog '"\${GEZEL_INTERPRETER}" "\${GEZEL_REPARSE_CLI}" --root="\${PATH}" --check'`,
    );
    expect(missing, 'a build without the helper must not sweep unguarded').toBeGreaterThanOrEqual(
      0,
    );
    expect(fix, 'the removing pass must pass --no-remove-under').toBeGreaterThan(missing);
    expect(check, 'a read-only pass must follow the removing one').toBeGreaterThan(fix);
    expect(macro.slice(missing, fix)).toContain('Goto ${FAILURE_LABEL}');
    // LogicLib's == and != compare strings, so nsExec's "error" and "timeout"
    // results fail closed exactly like a non-zero exit code.
    expect(macro.slice(fix, check)).toContain('${If} $0 == 0');
    const verdict = macro.slice(check);
    expect(verdict).toContain('${If} $0 != 0');
    expect(verdict).toContain('Goto ${FAILURE_LABEL}');
    expect(macro).not.toMatch(/\b(?:RMDir|Delete)\b/);
    expect(macro).not.toContain('SetRegView');

    // The check-only macro for the world-writable tree never passes a fix run.
    const checkStart = position(
      '!macro AssertReparseDescendantsClean PATH DESCRIPTION FAILURE_LABEL',
    );
    const checkMacro = hook.slice(checkStart, hook.indexOf('!macroend', checkStart));
    expect(checkMacro).toContain(
      `nsExec::ExecToLog '"\${GEZEL_INTERPRETER}" "\${GEZEL_REPARSE_CLI}" --root="\${PATH}" --check'`,
    );
    // No run WITHOUT --check: it must never delete in a user-writable tree.
    expect(checkMacro).not.toMatch(/--root="\$\{PATH}"'(?![^\n]*--check)/);
    expect(checkMacro).not.toContain('--no-remove-under');
    expect(checkMacro).toContain('${If} $0 != 0');
    expect(checkMacro).toContain('Goto ${FAILURE_LABEL}');
    expect(checkMacro).not.toMatch(/\b(?:RMDir|Delete)\b/);
  });

  it('never restores path-based recursive ACL repair, including on uninstall', () => {
    const commands = hook.split(/\r?\n/).filter((line) => line.includes('nsExec::'));
    for (const command of commands) {
      if (command.includes('icacls.exe') || command.includes('takeown.exe')) {
        expect(command).not.toMatch(/\s\/(?:T|R)\b/i);
      }
    }
    const sweeps = [...hook.matchAll(/!insertmacro SanitizeDescendants[^\r\n]+/g)];
    expect(sweeps.length, 'expected SanitizeDescendants call sites').toBeGreaterThanOrEqual(4);
    for (const sweep of sweeps) {
      expect(sweep[0]).toMatch(/ (?:SkipNssm|SkipUninstallRuntimeCleanup)$/);
    }
  });

  it('captures the reparse-check last error atomically with the call', () => {
    // A standalone GetLastError() System::Call reads a leftover code, because
    // the plugin's marshalling clobbers the thread's last error in between.
    // That aborted the machine-service install on every fresh Windows device:
    // the not-yet-created service tree took the -1 branch and saw a stale
    // ERROR_FILE_EXISTS (80) instead of ERROR_PATH_NOT_FOUND.
    expect(hook).toContain('System::Call \'kernel32::GetFileAttributesW(w "${PATH}") i .r0 ?e\'');
    expect(hook).not.toMatch(/System::Call\s+'kernel32::GetLastError/);
    expect(position('Pop $1')).toBeLessThan(position('${If} $0 == -1'));
  });

  it('restores the registry view to the baseline, never a hardcoded one', () => {
    // electron-builder's onInit/un.onInit select the 64-bit view for this
    // x64-only build, and its own uninstall-registry cleanup (DeleteRegKey on
    // the Add/Remove and install keys) runs AFTER customUnInstall. A bracket
    // that "restored" SetRegView 32 therefore left that cleanup deleting
    // nonexistent Wow6432Node keys — every full uninstall orphaned the
    // "gezel" Add/Remove Programs entry and its stale install keys. Restores
    // must be `lastused` so the hooks hand back whatever view they were
    // entered under.
    const views = hook.match(/^\s*SetRegView\s+(\S+)\s*$/gm) ?? [];
    expect(views.length).toBeGreaterThan(0);
    for (const view of views) {
      expect(view.trim()).toMatch(/^SetRegView (64|lastused)$/);
    }
    // Brackets must stay balanced: every explicit view switch is followed by
    // exactly one lastused restore before the next switch.
    const sequence = views.map((line) => line.trim().split(/\s+/)[1]);
    let open = false;
    for (const view of sequence) {
      if (view === 'lastused') {
        expect(open, 'SetRegView lastused without a preceding SetRegView 64').toBe(true);
        open = false;
      } else {
        expect(open, 'nested SetRegView 64 — lastused only restores one level').toBe(false);
        open = true;
      }
    }
    expect(open, 'unbalanced SetRegView bracket at end of hooks').toBe(false);
    // Seven brackets: the tree attestation (read in customInit, withdraw,
    // record), the VC++ probe, both install-state breadcrumb writes, and the
    // uninstall removing that key. Deliberately exact, so a new one gets a
    // deliberate look at the restore rule above.
    expect(sequence.filter((view) => view === '64')).toHaveLength(7);
  });
});
