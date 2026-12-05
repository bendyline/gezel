import json
import threading
import unittest

import _path  # noqa: F401
from gezel.chat import SURFACE_HEADER, ChatThread
from gezel.client import HttpError
from gezel.relay import Relay
from gezel.toolspec import MAX_CELLS, ToolInputError, document_subject, markdown_blocks, tools_for


class FakeWriter:
    def __init__(self):
        self.inserted = []

    def selection_text(self):
        return "picked"

    def read_selection(self):
        return "Hello", [("Hello", "Default")]

    def read_paragraphs(self):
        return [(f"Paragraph {i} " + "x" * 400, "Default") for i in range(10)]

    def search(self, query, match_case, max_results):
        return 2, [("plan", "The plan is simple.")]

    def insert(self, text, where, markdown):
        self.inserted.append((text, where, markdown))

    def replace_selection(self, text, markdown):
        self.inserted.append((text, "selection", markdown))


class FakeCalc:
    def __init__(self, rows=2, cols=2):
        self.size = {"sheet": "Sheet1", "address": "$Sheet1.$A$1:$B$2", "rowCount": rows, "columnCount": cols}
        self.read_calls = 0
        self.writes = []

    def selection_text(self):
        return "1\t2"

    def list_sheets(self):
        return [{"name": "Sheet1", "visible": True, "usedRange": "A1:B2", "tables": []}]

    def measure(self, sheet, address):
        return dict(self.size)

    def read(self, sheet, address, formulas):
        self.read_calls += 1
        return {**self.size, "values": [[1, 2], [3, 4]]}

    def list_tables(self):
        return []

    def read_table(self, name, max_rows):
        return {"name": name, "rows": []}

    def write(self, sheet, address, values, formulas):
        self.writes.append((sheet, address, values, formulas))
        return "$Sheet1.$A$1:$B$2"


def describe():
    return {"host": "Writer", "title": "a.odt", "path": "/a.odt", "projectId": "p", "projectName": "P",
            "projectReadOnly": True, "editsEnabled": True}


def call(tools, name, args=None):
    tool = next(t for t in tools if t["name"] == name)
    return json.loads(tool["handler"](args or {}))


class ToolspecTests(unittest.TestCase):
    def test_same_names_as_the_office_pane(self):
        names = {t["name"] for t in tools_for("writer", True, describe, lambda: "", FakeWriter())}
        self.assertEqual(
            names,
            {"office_describe_document", "office_read_selection", "doc_read_selection", "doc_read", "doc_search",
             "doc_insert_text", "doc_replace_selection"},
        )
        for kind, adapter in (("writer", FakeWriter()), ("calc", FakeCalc())):
            for tool in tools_for(kind, True, describe, lambda: "", adapter):
                self.assertRegex(tool["name"], r"^[a-z][a-z0-9_]{1,63}$")
                self.assertEqual(tool["inputSchema"]["type"], "object")

    def test_edits_off_withdraws_write_tools(self):
        names = {t["name"] for t in tools_for("writer", False, describe, lambda: "", FakeWriter())}
        self.assertNotIn("doc_insert_text", names)
        self.assertNotIn("doc_replace_selection", names)
        calc = {t["name"] for t in tools_for("calc", False, describe, lambda: "", FakeCalc())}
        self.assertNotIn("sheet_write_range", calc)

    def test_writer_pagination_and_insert(self):
        writer = FakeWriter()
        tools = tools_for("writer", True, describe, lambda: "sel", writer)
        first = call(tools, "doc_read", {"maxChars": 1000})
        self.assertEqual([p["index"] for p in first["paragraphs"]], [0, 1])
        self.assertEqual(first["nextStart"], 2)
        call(tools, "doc_insert_text", {"text": "# Hi", "format": "markdown", "where": "end"})
        self.assertEqual(writer.inserted[-1], ("# Hi", "end", True))
        self.assertEqual(call(tools, "office_read_selection"), {"isEmpty": False, "text": "sel", "truncated": False})
        with self.assertRaises(ToolInputError):
            call(tools, "doc_insert_text", {"text": "x", "where": "middle"})

    def test_calc_cap_and_validation(self):
        big = FakeCalc(rows=1000, cols=26)
        tools = tools_for("calc", True, describe, lambda: "", big)
        self.assertTrue(call(tools, "sheet_read_range", {"address": "A1:Z1000"})["tooLarge"])
        self.assertEqual(big.read_calls, 0)
        calc = FakeCalc()
        tools = tools_for("calc", True, describe, lambda: "", calc)
        call(tools, "sheet_write_range", {"address": "A1", "values": [["a", None], [1, True]]})
        self.assertEqual(calc.writes[-1][2], [["a", ""], [1, True]])
        with self.assertRaises(ToolInputError):
            call(tools, "sheet_write_range", {"address": "A1", "values": [[1, 2], [3]]})
        with self.assertRaises(ToolInputError):
            call(tools, "sheet_write_range", {"address": "A1", "values": [[1]] * (MAX_CELLS + 1)})

    def test_markdown_blocks(self):
        self.assertEqual(
            markdown_blocks("# Title\n\nSome **bold** text\n\n- one\n- two\n1. first"),
            [("Title", "heading1"), ("Some bold text", "paragraph"), ("one", "bullet"), ("two", "bullet"),
             ("first", "numbered")],
        )


class FakeHttp:
    def __init__(self):
        self.calls = []
        self.headers = {}
        self.events_frames = []
        self.results = []

    def request_json(self, method, path, body=None, token=None, timeout=30.0, headers=None):
        self.calls.append((method, path, body))
        self.headers[path] = headers
        if path == "/api/app-tools/relays":
            return {"relayId": "r1"}
        if path == "/api/sessions":
            return {"id": "s1"}
        if path.endswith("/result"):
            self.results.append(body)
        return {}

    def events(self, path, token=None, timeout=90.0, stop=None):
        for frame in self.events_frames:
            yield frame
        stop.wait(2)


class RelayTests(unittest.TestCase):
    def test_answers_a_tool_call_on_the_main_thread(self):
        http = FakeHttp()
        http.events_frames = [json.dumps({"type": "tool_call", "callId": "c1", "tool": "echo", "arguments": {"x": 1}})]
        ran_on = []

        def run_on_main(fn):
            ran_on.append(threading.current_thread().name)
            return fn()

        tool = {"name": "echo", "description": "d", "inputSchema": {"type": "object"}, "handler": lambda a: json.dumps(a)}
        relay = Relay(http, "t", "p1", "Writer: a.odt", [tool], run_on_main, sleep=lambda _s: None)
        relay.start()
        for _ in range(100):
            if http.results:
                break
            threading.Event().wait(0.02)
        relay.stop()
        self.assertEqual(http.results[0], {"ok": True, "content": '{"x": 1}'})
        self.assertTrue(ran_on)
        published = next(c for c in http.calls if c[0] == "PUT")
        self.assertEqual(published[2]["projectId"], "p1")
        self.assertEqual(published[2]["tools"][0]["name"], "echo")
        self.assertTrue(any(c[0] == "DELETE" for c in http.calls))

    def test_a_failing_handler_is_an_ordinary_tool_failure(self):
        http = FakeHttp()
        http.events_frames = [json.dumps({"type": "tool_call", "callId": "c2", "tool": "boom", "arguments": {}})]

        def boom(_args):
            raise ToolInputError('"x" is required.')

        tool = {"name": "boom", "description": "d", "inputSchema": {"type": "object"}, "handler": boom}
        relay = Relay(http, "t", "p1", "x", [tool], lambda fn: fn(), sleep=lambda _s: None)
        relay.start()
        for _ in range(100):
            if http.results:
                break
            threading.Event().wait(0.02)
        relay.stop()
        self.assertEqual(http.results[0], {"ok": False, "error": '"x" is required.'})

    def test_unauthorized_stops_the_relay(self):
        class Refusing(FakeHttp):
            def request_json(self, method, path, body=None, token=None, timeout=30.0, headers=None):
                raise HttpError(401, {"error": "unauthorized"})

        statuses = []
        relay = Relay(Refusing(), "t", "p", "x", [], lambda fn: fn(), on_status=statuses.append, sleep=lambda _s: None)
        relay.start()
        relay._thread.join(2)
        self.assertEqual(statuses[-1], "unauthorized")

    def test_offers_the_tools_to_the_chosen_gezel_only(self):
        http = FakeHttp()
        tool = {"name": "echo", "description": "d", "inputSchema": {"type": "object"}, "handler": lambda a: ""}
        relay = Relay(
            http, "t", "p1", "x", [tool], lambda fn: fn(), sleep=lambda _s: None, gezel_id="lead", surface_id="panel1234"
        )
        relay.start()
        for _ in range(100):
            if any(c[0] == "PUT" for c in http.calls):
                break
            threading.Event().wait(0.02)
        relay.set_gezel("writer")
        relay.stop()
        published = [c[2] for c in http.calls if c[0] == "PUT"]
        self.assertEqual(published[0]["gezelIds"], ["lead"])
        self.assertEqual(published[-1]["gezelIds"], ["writer"])
        # Only in the panel's own thread, across a change of gezel too.
        self.assertTrue(all(p["surfaceId"] == "panel1234" for p in published))


    def test_registers_the_document_as_the_chat_subject(self):
        http = FakeHttp()
        tool = {"name": "echo", "description": "d", "inputSchema": {"type": "object"}, "handler": lambda a: ""}
        subject = document_subject("writer", "C:\\Docs\\Plan.odt", True)
        relay = Relay(
            http, "t", "p1", "x", [tool], lambda fn: fn(), sleep=lambda _s: None, surface_id="panel1234", subject=subject
        )
        relay.start()
        self.assertTrue(relay.wait_connected(2))
        relay.update([tool], document_subject("writer", "C:\\Docs\\Plan.odt", False))
        relay.stop()
        published = [c[2] for c in http.calls if c[0] == "PUT"]
        self.assertEqual(
            published[0]["subject"],
            {
                "kind": "document",
                "app": "Writer",
                "title": "Plan.odt",
                "path": "C:\\Docs\\Plan.odt",
                "focus": "item",
                "editable": True,
                "stateTool": "office_read_selection",
            },
        )
        self.assertFalse(published[-1]["subject"]["editable"])

    def test_a_subject_needs_a_surface(self):
        http = FakeHttp()
        tool = {"name": "echo", "description": "d", "inputSchema": {"type": "object"}, "handler": lambda a: ""}
        relay = Relay(http, "t", "p1", "x", [tool], lambda fn: fn(), sleep=lambda _s: None,
                      subject=document_subject("calc", None, True))
        relay.start()
        relay.wait_connected(2)
        relay.stop()
        published = next(c[2] for c in http.calls if c[0] == "PUT")
        self.assertNotIn("subject", published)


class SubjectTests(unittest.TestCase):
    def test_an_unsaved_document_has_no_path(self):
        subject = document_subject("impress", None, False)
        self.assertEqual(subject["kind"], "presentation")
        self.assertEqual(subject["title"], "Untitled document")
        self.assertNotIn("path", subject)

    def test_the_selection_tool_says_when_the_document_is_empty(self):
        class EmptyWriter(FakeWriter):
            def is_empty(self):
                return True

        tools = tools_for("writer", True, describe, lambda: "", EmptyWriter())
        self.assertEqual(
            call(tools, "office_read_selection"),
            {"isEmpty": True, "text": "", "truncated": False, "documentIsEmpty": True},
        )
        # With something selected it does not ask.
        tools = tools_for("writer", True, describe, lambda: "words", EmptyWriter())
        self.assertNotIn("documentIsEmpty", call(tools, "office_read_selection"))
        # Calc never answers it.
        tools = tools_for("calc", True, describe, lambda: "", FakeCalc())
        self.assertNotIn("documentIsEmpty", call(tools, "office_read_selection"))

    def test_a_failing_emptiness_check_leaves_the_field_out(self):
        class BrokenWriter(FakeWriter):
            def is_empty(self):
                raise RuntimeError("UNO went away")

        tools = tools_for("writer", True, describe, lambda: "", BrokenWriter())
        self.assertNotIn("documentIsEmpty", call(tools, "office_read_selection"))


class ChatThreadTests(unittest.TestCase):
    def run_turn(self, frames, **kwargs):
        http = FakeHttp()
        http.events_frames = [json.dumps(f) for f in frames]
        seen, ended = [], []
        chat = ChatThread(http, "t", "p1", "lead", "panel1234", **kwargs)
        worker = chat.send("Hello", seen.append, lambda outcome, error: ended.append((outcome, error)))
        worker.join(5)
        chat.close()
        return http, seen, ended

    def test_sends_with_the_panel_surface(self):
        http, seen, ended = self.run_turn([{"type": "delta", "content": "Hi"}, {"type": "done"}])
        self.assertEqual(ended, [("done", None)])
        self.assertEqual([e["type"] for e in seen], ["delta", "done"])
        self.assertEqual(http.headers["/api/sessions/s1/send"], {SURFACE_HEADER: "panel1234"})

    def test_an_error_and_a_stop_end_the_turn_at_done(self):
        _http, _seen, ended = self.run_turn([{"type": "error", "error": "engine crashed"}, {"type": "done"}])
        self.assertEqual(ended, [("error", "engine crashed")])
        _http, _seen, ended = self.run_turn([{"type": "cancelled"}, {"type": "done"}])
        self.assertEqual(ended, [("cancelled", None)])

    def test_continues_an_earlier_thread(self):
        http, _seen, _ended = self.run_turn([{"type": "done"}], session_id="old")
        self.assertFalse(any(c[1] == "/api/sessions" for c in http.calls))
        self.assertIn("/api/sessions/old/send", http.headers)

    def test_waits_for_before_send(self):
        http = FakeHttp()
        http.events_frames = [json.dumps({"type": "done"})]
        order = []
        original = http.request_json

        def record(method, path, *args, **kwargs):
            order.append(path)
            return original(method, path, *args, **kwargs)

        http.request_json = record
        chat = ChatThread(http, "t", "p1", "lead", "panel1234")
        chat.send("Hello", lambda _e: None, lambda *_a: None, before_send=lambda: order.append("before")).join(5)
        self.assertEqual(order[-2:], ["before", "/api/sessions/s1/send"])

    def test_stop_and_skip_a_question(self):
        http = FakeHttp()
        chat = ChatThread(http, "t", "p1", "lead", "panel1234", session_id="s9")
        chat.cancel()
        chat.skip_question("q1")
        self.assertIn(("POST", "/api/sessions/s9/cancel", {}), http.calls)
        self.assertIn(("POST", "/api/questions/q1/answer", {"silentSkip": True}), http.calls)


if __name__ == "__main__":
    unittest.main()
