"""Offer the extension's document tools, while the panel is open, to the one
gezel it talks to in the project and only in the panel's own chat thread,
through the daemon's app-tool relay (ADR 0013). Offering them to the gezel's
every session put a live document writer in its other chats too, the
Meester's front-door chat and background work among them. Calls arrive on a
background thread; `run_on_main` executes each handler where UNO document
calls are safe.

The registration also carries the document as the chat's `subject`, which
makes the panel's threads conversations about this document: the daemon
names it in the prompt, narrows the tools to the document's plus a small
core, and reads the selection at the start of each turn. Without it a
Librarian asked for an essay listed folders and asked where the file
should live."""

from __future__ import annotations

import json
import threading
import time
import urllib.parse

from .client import HttpError


class Relay:
    def __init__(
        self,
        http,
        token,
        project_id,
        label,
        tools,
        run_on_main,
        on_status=None,
        sleep=time.sleep,
        gezel_id=None,
        surface_id=None,
        subject=None,
    ):
        """`tools` is a list of {name, description, inputSchema, timeoutMs?, handler};
        `subject` is the document as AppSubjectSchema describes it, and needs
        `surface_id`."""
        self.http = http
        self.token = token
        self.project_id = project_id
        self.gezel_id = gezel_id
        self.surface_id = surface_id
        self.subject = subject if surface_id else None
        self._connected = threading.Event()
        self.label = label
        self._tools = {t["name"]: t for t in tools}
        self._run_on_main = run_on_main
        self._on_status = on_status or (lambda status: None)
        self._sleep = sleep
        self._stop = threading.Event()
        self._relay_id = None
        self._thread = None
        self._lock = threading.Lock()

    # ── wire ────────────────────────────────────────────────────────────
    def _open(self):
        body = {"label": self.label[:80]} if self.label else {}
        opened = self.http.request_json("POST", "/api/app-tools/relays", body, token=self.token)
        return opened["relayId"]

    def _publish(self, relay_id):
        definitions = []
        for tool in self._tools.values():
            d = {"name": tool["name"], "description": tool["description"], "inputSchema": tool["inputSchema"]}
            if tool.get("timeoutMs"):
                d["timeoutMs"] = tool["timeoutMs"]
            definitions.append(d)
        self.http.request_json(
            "PUT",
            f"/api/app-tools/relays/{urllib.parse.quote(relay_id)}/tools",
            {
                "projectId": self.project_id,
                **({"gezelIds": [self.gezel_id]} if self.gezel_id else {}),
                **({"surfaceId": self.surface_id} if self.surface_id else {}),
                **({"subject": self.subject} if self.subject else {}),
                "tools": definitions,
            },
            token=self.token,
        )

    def _answer(self, relay_id, call):
        tool = self._tools.get(call.get("tool"))
        if tool is None:
            result = {"ok": False, "error": f'this panel no longer offers "{call.get("tool")}"'}
        else:
            try:
                output = self._run_on_main(lambda: tool["handler"](call.get("arguments") or {}))
                result = {"ok": True, "content": output if isinstance(output, str) else json.dumps(output)}
            except Exception as err:  # noqa: BLE001 - an ordinary tool failure
                result = {"ok": False, "error": str(err)[:3900] or "The tool failed."}
        try:
            self.http.request_json(
                "POST",
                f"/api/app-tools/relays/{urllib.parse.quote(relay_id)}/calls/{urllib.parse.quote(call['callId'])}/result",
                result,
                token=self.token,
            )
        except HttpError as err:
            if err.status != 404:  # 404: the daemon gave up waiting
                raise

    # ── lifecycle ───────────────────────────────────────────────────────
    def start(self):
        self._thread = threading.Thread(target=self._pump, name="gezel-relay", daemon=True)
        self._thread.start()

    def _pump(self):
        backoff = 0.5
        while not self._stop.is_set():
            try:
                with self._lock:
                    if not self._relay_id:
                        self._relay_id = self._open()
                        self._publish(self._relay_id)
                relay_id = self._relay_id
                self._connected.set()
                self._on_status("connected")
                backoff = 0.5
                path = f"/api/app-tools/relays/{urllib.parse.quote(relay_id)}/events"
                for data in self.http.events(path, token=self.token, timeout=60, stop=self._stop):
                    if not data:
                        continue
                    try:
                        event = json.loads(data)
                    except ValueError:
                        continue
                    if event.get("type") == "tool_call":
                        threading.Thread(target=self._answer, args=(relay_id, event), daemon=True).start()
                    elif event.get("type") == "closed":
                        self._relay_id = None
                        break
            except HttpError as err:
                if err.status == 404:
                    self._relay_id = None
                    continue
                if err.status == 401:
                    self._on_status("unauthorized")
                    return
            except Exception:  # noqa: BLE001 - reconnect with backoff
                pass
            if self._stop.is_set():
                break
            self._connected.clear()
            self._on_status("reconnecting")
            self._sleep(backoff)
            backoff = min(backoff * 2, 8.0)
        self._connected.clear()
        self._on_status("closed")

    def wait_connected(self, timeout):
        """True once the tools are registered (or already were) within `timeout` seconds."""
        return self._connected.wait(timeout)

    def update(self, tools, subject=None):
        """Re-publish the tools, and the subject when given (edits switched,
        or the document saved under a new name)."""
        self._tools = {t["name"]: t for t in tools}
        if subject is not None and self.surface_id:
            self.subject = subject
        with self._lock:
            if self._relay_id:
                self._publish(self._relay_id)

    def set_gezel(self, gezel_id):
        """Hand the tools to the gezel the panel now talks to."""
        self.gezel_id = gezel_id
        with self._lock:
            if self._relay_id:
                self._publish(self._relay_id)

    def stop(self):
        self._stop.set()
        relay_id = self._relay_id
        self._relay_id = None
        if relay_id:
            try:
                self.http.request_json(
                    "DELETE", f"/api/app-tools/relays/{urllib.parse.quote(relay_id)}", token=self.token, timeout=5
                )
            except Exception:  # noqa: BLE001 - the daemon's grace window cleans up
                pass
