"""Gezel as a Harbor installed agent.

Harbor (https://github.com/harbor-framework/harbor) runs a benchmark task in a
container, installs an agent inside it, runs the agent once on the task's
instruction, then grades the container. This adapter installs Gezel from a
self-contained Linux bundle (build-bundle.mjs: Node plus an npm install of the
Gezel CLI), and runs one headless request:

    gezel run --unattended --allow-edits --server <server_url> --model <model> \
        [--effort <level>] [--context-window <tokens>] [--images | --no-images] \
        --trajectory <logs>/trajectory.json -

The model is reached only through `server_url`, an OpenAI-compatible endpoint
(the Harness Leaderboard's in-sandbox meter, or any server you run). Its key,
when it needs one, travels in the agent environment as GEZEL_SERVER_KEY, never
on the command line. The run leaves an ATIF trajectory behind (Gezel writes it
while it works, so a run cut off by the task timeout still has one).

Usage, from the repository root:

    node evals/harbor/build-bundle.mjs          # once per change to Gezel
    harbor run -d terminal-bench@2.0 -l 2 \
        -a evals.harbor.gezel_agent:GezelAgent \
        -m qwen4-35b-a3b-q4 \
        --ak server_url=http://host.docker.internal:8091/v1 \
        --ak context_window=262144 --ak server_type=llama-cpp

See README.md beside this file.
"""

from __future__ import annotations

import asyncio
import json
import os
import platform
import shlex
from pathlib import Path
from typing import Any, override

from pydantic import Field

from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.options import InstalledAgentOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from harbor.models.trajectories import Trajectory

HERE = Path(__file__).resolve().parent
GEZEL_ROOT = "/opt/gezel"
NODE = f"{GEZEL_ROOT}/node/bin/node"
CLI = f"{GEZEL_ROOT}/cli/node_modules/@bendyline/gezel-cli/dist/bin/gezel.js"
RUN_PID = f"{GEZEL_ROOT}/run.pid"
# Seconds Gezel gets to stop its commands and write its trajectory once the
# task's time is up, before it is killed.
STOP_GRACE_SEC = 15
KEY_ENV = "GEZEL_SERVER_KEY"
TRAJECTORY = "trajectory.json"


def _copy_logs(home: str, logs: str) -> str:
    """Shell that copies Gezel's service logs out with the trial.

    After a timeout both the run's own shell (Harbor ends only the `docker
    exec` client, so that shell sees Gezel exit) and the stop step copy them.
    Copying the folder's contents keeps the second copy from nesting inside
    the first as `gezel-logs/logs/`.
    """
    return f"mkdir -p {logs}/gezel-logs && cp -r {home}/logs/. {logs}/gezel-logs/ 2>/dev/null"


def bundle_path(arch: str) -> Path:
    """The bundle build-bundle.mjs made for this container architecture (x64 or arm64)."""
    override_path = os.environ.get("GEZEL_HARBOR_BUNDLE")
    if override_path:
        return Path(override_path)
    return HERE / ".cache" / f"gezel-linux-{arch}.tar.gz"


class GezelOptions(InstalledAgentOptions):
    # Not Harbor's `base_url`, which belongs to its own provider routing: Gezel
    # takes the endpoint as it is and adds it as a model server.
    server_url: str | None = Field(
        default=None, description="The model's OpenAI-compatible endpoint, such as http://host:8080/v1."
    )
    context_window: int | None = Field(
        default=None, gt=0, description="The model's context window on server_url, in tokens."
    )
    server_type: str | None = Field(
        default=None,
        description=(
            "What server_url is: generic (the default), llama-cpp, lm-studio or vllm. "
            "Gezel then sends the sampling settings that server understands."
        ),
    )
    images: bool | None = Field(
        default=None,
        description=(
            "Whether the model on server_url takes images. Unset follows the server's own "
            "model list (a llama.cpp server started with its vision projector says so); set "
            "it for a server that does not report it, such as a metering proxy."
        ),
    )
    home: str = Field(
        default="/tmp/gezel-home",
        description="GEZEL_HOME inside the container: fresh for every trial.",
    )
    security_level: str = Field(
        default="free",
        description="Security level for the fresh home. Unrestricted (free) gives Gezel its shell.",
    )
    time_limit_sec: int | None = Field(
        default=None,
        gt=0,
        description=(
            "Pass `gezel run --time-limit`: Gezel tells the model how long it has and stops "
            "itself at the limit. Unset by default: whether a harness may tell the model the "
            "task's time limit is the benchmark's rule, not Gezel's. Set it a little under "
            "the task's own limit so Gezel stops first."
        ),
    )
    force_behaviors: str | None = Field(
        default=None,
        description=(
            "GEZEL_FORCE_BEHAVIORS for the run: comma-separated model-profile behaviors to turn "
            "on, for an A/B arm (for example turn.unattended-verify)."
        ),
    )
    remove_behaviors: str | None = Field(
        default=None,
        description="GEZEL_REMOVE_BEHAVIORS for the run: behaviors to turn off, for an A/B arm.",
    )


class GezelAgent(BaseInstalledAgent):
    """Gezel's own tool loop and prompts, unchanged: the adapter only installs it,
    points it at the endpoint, and keeps the run headless (unattended)."""

    capabilities = AgentCapabilities(reasoning_effort=True)
    options_model = GezelOptions
    options: GezelOptions

    @staticmethod
    @override
    def name() -> str:
        return "gezel"

    @override
    def get_version_command(self) -> str | None:
        return f"{NODE} {CLI} --version"

    @override
    def parse_version(self, stdout: str) -> str:
        return stdout.strip().splitlines()[-1].strip() if stdout.strip() else stdout

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        arch_result = await self.exec_as_root(environment, command="uname -m")
        machine = (getattr(arch_result, "stdout", "") or "").strip() or platform.machine()
        arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64", "arm64": "arm64"}.get(machine)
        if arch is None:
            raise RuntimeError(f"Gezel has no Linux bundle for {machine}")
        bundle = bundle_path(arch)
        if not bundle.is_file():
            raise RuntimeError(f"{bundle} is missing: run node evals/harbor/build-bundle.mjs --arch {arch}")
        await self.exec_as_root(environment, command=f"mkdir -p {GEZEL_ROOT}")
        await environment.upload_file(bundle, "/tmp/gezel-bundle.tar.gz")
        await self.exec_as_root(
            environment,
            timeout_sec=600,
            command=(
                "set -eu; "
                f"tar -xzf /tmp/gezel-bundle.tar.gz -C {GEZEL_ROOT} && rm /tmp/gezel-bundle.tar.gz && "
                f"test -x {NODE} && test -f {CLI}"
            ),
        )
        if environment.default_user is not None:
            await self.exec_as_root(
                environment, command=f"chown -R {shlex.quote(str(environment.default_user))} {GEZEL_ROOT}"
            )
        await self.exec_as_agent(environment, command=f"{NODE} {CLI} --version")

    def _run_flags(self) -> list[str]:
        server_url = self.options.server_url
        if not server_url:
            raise ValueError("GezelAgent needs server_url: --ak server_url=http://host:port/v1")
        if not self.model_name:
            raise ValueError("GezelAgent needs a model: -m <the id the server serves>")
        flags = ["--unattended", "--allow-edits", "--server", server_url, "--model", self.model_name]
        if self.options.reasoning_effort:
            flags += ["--effort", self.options.reasoning_effort]
        if self.options.context_window:
            flags += ["--context-window", str(self.options.context_window)]
        if self.options.server_type:
            flags += ["--server-type", self.options.server_type]
        if self.options.images is not None:
            flags += ["--images" if self.options.images else "--no-images"]
        if self.options.time_limit_sec:
            flags += ["--time-limit", f"{self.options.time_limit_sec}s"]
        return flags

    @override
    @with_prompt_template
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        (self.logs_dir / "gezel-instruction.txt").write_text(instruction)
        await self._upload_config_text(
            environment,
            content=instruction,
            remote_path=f"{GEZEL_ROOT}/instruction.txt",
            filename="instruction.txt",
        )
        logs = self.environment_logs_dir.as_posix()
        flags = [*self._run_flags(), "--trajectory", f"{logs}/{TRAJECTORY}", "-"]
        env = {
            "GEZEL_HOME": self.options.home,
            "GEZEL_UNATTENDED": "1",
            "GEZEL_INITIAL_SECURITY_LEVEL": self.options.security_level,
            # No keychain, machine service or shared folders in a task container.
            "GEZEL_SECRETS_BACKEND": "file",
            "GEZEL_DISABLE_MACHINE_ENGINE": "1",
            "GEZEL_DISABLE_MACHINE_SHARED": "1",
            KEY_ENV: self._get_env(KEY_ENV) or "",
            # An A/B arm's behaviors, the same switches the in-repo eval harness uses.
            **({"GEZEL_FORCE_BEHAVIORS": self.options.force_behaviors} if self.options.force_behaviors else {}),
            **({"GEZEL_REMOVE_BEHAVIORS": self.options.remove_behaviors} if self.options.remove_behaviors else {}),
        }
        home = shlex.quote(self.options.home)
        copy_logs = _copy_logs(home, logs)
        try:
            await self.exec_as_agent(
                environment,
                env=env,
                command=(
                    f"rm -rf {home}; "
                    f"{NODE} {CLI} run {' '.join(shlex.quote(flag) for flag in flags)} "
                    f"< {GEZEL_ROOT}/instruction.txt > {logs}/gezel-reply.txt 2> {logs}/gezel-stderr.txt & "
                    f"echo $! > {RUN_PID}; wait $!; "
                    # The service log is the only record of why a tool failed, and
                    # the container goes away with the trial.
                    f"status=$?; {copy_logs}; exit $status"
                ),
            )
        except asyncio.CancelledError:
            await self._stop_run(environment, home, logs)
            raise

    async def _stop_run(self, environment: BaseEnvironment, home: str, logs: str) -> None:
        """Stop Gezel when the task's time is up.

        Harbor's timeout ends only the `docker exec` client: the run inside the
        container keeps going, into grading. A timed-out run's `apt-get` held
        the dpkg lock while polyglot-c-py was graded, so the grader could not
        install its own tools (2026-12-08). SIGTERM lets Gezel stop the
        commands it is running and write its trajectory; a background server a
        finished command left behind keeps running, as at the end of any run.
        """
        try:
            await self.exec_as_agent(
                environment,
                timeout_sec=STOP_GRACE_SEC + 15,
                command=(
                    f"pid=$(cat {RUN_PID} 2>/dev/null) || exit 0; "
                    "kill -TERM $pid 2>/dev/null || exit 0; "
                    f"i=0; while [ $i -lt {STOP_GRACE_SEC} ] && kill -0 $pid 2>/dev/null; do sleep 1; i=$((i+1)); done; "
                    "kill -KILL $pid 2>/dev/null; "
                    f"{_copy_logs(home, logs)}; exit 0"
                ),
            )
        except Exception:
            self.logger.exception("Could not stop Gezel after the timeout")

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        path = self.logs_dir / TRAJECTORY
        if not path.is_file():
            self.logger.warning("Gezel left no %s", TRAJECTORY)
            return
        try:
            data: dict[str, Any] = json.loads(path.read_text())
            trajectory = Trajectory.model_validate(data)
        except Exception:
            self.logger.exception("Gezel's %s did not validate as ATIF", TRAJECTORY)
            return
        metrics = trajectory.final_metrics
        if metrics:
            context.n_input_tokens = metrics.total_prompt_tokens or 0
            context.n_output_tokens = metrics.total_completion_tokens or 0
            context.n_cache_tokens = metrics.total_cached_tokens or 0
