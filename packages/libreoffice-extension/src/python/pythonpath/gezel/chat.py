"""One chat thread with one gezel in one project. Each turn's events arrive
as callbacks on a worker thread; callers marshal UI work to the main thread
themselves."""

from __future__ import annotations

import json
import threading
import urllib.parse

# Mirrors APP_TOOL_SURFACE_HEADER in core's schemas/app-tools.ts. The daemon
# offers the panel's document tools only to a thread whose latest message
# carried the panel's surface id.
SURFACE_HEADER = "x-gezel-app-surface"


class ChatThread:
    """`session_id` continues an existing thread; without one, the first send
    creates it."""

    def __init__(self, http, token, project_id, gezel_id, surface_id=None, session_id=None):
        self.http = http
        self.token = token
        self.project_id = project_id
        self.gezel_id = gezel_id
        self.surface_id = surface_id
        self.session_id = session_id
        self._stop = threading.Event()

    def _ensure_session(self):
        if self.session_id:
            return self.session_id
        created = self.http.request_json(
            "POST", "/api/sessions", {"gezelId": self.gezel_id, "projectId": self.project_id}, token=self.token
        )
        self.session_id = created["id"]
        return self.session_id

    def send(self, message, on_event, on_end, before_send=None):
        """Start a turn. `on_event(event)` sees every chat event; `on_end(outcome,
        error)` runs once, with outcome `done`, `cancelled` or `error`.
        `before_send` runs on the worker first (the panel waits there for its
        document tools to be registered). Returns the worker thread."""

        def work():
            outcome = {"value": "done", "error": None}
            try:
                session_id = self._ensure_session()
                events_path = f"/events/chat?session={urllib.parse.quote(session_id)}"
                ready = threading.Event()
                failure = []

                def reader():
                    try:
                        stream = self.http.events(events_path, token=self.token, stop=self._stop)
                        ready.set()
                        for data in stream:
                            if not data:
                                continue
                            try:
                                event = json.loads(data)
                            except ValueError:
                                continue
                            kind = event.get("type")
                            if kind == "error":
                                outcome["value"], outcome["error"] = "error", event.get("error") or "The turn failed."
                            elif kind == "cancelled":
                                outcome["value"] = "cancelled"
                            on_event(event)
                            # The daemon follows every error and cancel with `done`.
                            if kind == "done":
                                return
                    except Exception as err:  # noqa: BLE001 - surfaced to the panel
                        failure.append(err)
                        ready.set()

                listener = threading.Thread(target=reader, name="gezel-chat-events", daemon=True)
                listener.start()
                ready.wait(15)
                if failure:
                    raise failure[0]
                if before_send is not None:
                    before_send()
                self.http.request_json(
                    "POST",
                    f"/api/sessions/{urllib.parse.quote(session_id)}/send",
                    {"message": message},
                    token=self.token,
                    headers={SURFACE_HEADER: self.surface_id} if self.surface_id else None,
                )
                listener.join()
                if failure and not self._stop.is_set():
                    raise failure[0]
            except Exception as err:  # noqa: BLE001 - an HttpError or a dropped connection
                outcome["value"], outcome["error"] = "error", str(err) or "The turn failed."
            on_end(outcome["value"], outcome["error"])

        thread = threading.Thread(target=work, name="gezel-chat-send", daemon=True)
        thread.start()
        return thread

    def cancel(self):
        """Stop the running turn. The stream then carries `cancelled` and `done`."""
        if not self.session_id:
            return
        try:
            self.http.request_json(
                "POST", f"/api/sessions/{urllib.parse.quote(self.session_id)}/cancel", {}, token=self.token
            )
        except Exception:  # noqa: BLE001 - the turn may have ended on its own
            pass

    def skip_question(self, question_id):
        """Close a question the gezel asked without starting a turn: the
        person's next message answers it in the thread instead."""
        try:
            self.http.request_json(
                "POST",
                f"/api/questions/{urllib.parse.quote(question_id)}/answer",
                {"silentSkip": True},
                token=self.token,
            )
        except Exception:  # noqa: BLE001 - answered elsewhere, or gone
            pass

    def close(self):
        self._stop.set()
