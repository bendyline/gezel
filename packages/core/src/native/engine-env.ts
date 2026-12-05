/**
 * llama.cpp reads its whole configuration surface from `LLAMA_*` variables:
 * every server flag as `LLAMA_ARG_<FLAG>` when argv does not set it, debug
 * switches (`LLAMA_SERVER_SLOTS_DEBUG`, `LLAMA_TRACE`), and its router's
 * child protocol (`LLAMA_SERVER_ROUTER_PORT`, `LLAMA_SERVER_CHILD_MODE`).
 * Gezel chooses every engine setting itself, on argv or in the launch's own
 * env, so an inherited `LLAMA_*` is never one Gezel asked for. The case that
 * matters: `LLAMA_ARG_TOOLS=all` in the daemon's environment turned on
 * llama-server's built-in file and shell tools (`exec_shell_command`) inside
 * Gezel's engine, outside its sandbox and tool policy.
 */
export function isInheritedEngineSetting(name: string): boolean {
  // Windows environment names are case-insensitive, so `llama_arg_tools`
  // reaches llama.cpp's getenv there too.
  return name.toUpperCase().startsWith('LLAMA_');
}

/** `env` without the `LLAMA_*` names llama.cpp would read as settings. */
export function withoutInheritedEngineSettings(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (!isInheritedEngineSetting(name)) out[name] = value;
  }
  return out;
}

/**
 * The environment a native engine runs with: the daemon's own, without
 * inherited engine settings, then whatever the launch sets itself (its API
 * key, PATH, ROCm routing). Every engine launch (`NativeEngineSupervisor`)
 * and the llama-server device probes build their env here; a probe that only
 * prints `--version` and exits cannot enable anything and is left alone.
 */
export function nativeEngineEnv(
  launchEnv?: Readonly<Record<string, string>>,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...withoutInheritedEngineSettings(inherited), ...(launchEnv ?? {}) };
}
