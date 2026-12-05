"""What the panel says while a gezel works, and the transcript it shows.
Pure: the panel feeds chat events in and puts the rendered text on screen,
so all of this is unit-tested without LibreOffice."""

from __future__ import annotations

# (while it runs, once it ran). Tools a document chat holds: the document's
# own (see toolspec) and the small core the daemon keeps beside them.
TOOL_LABELS = {
    "office_describe_document": ("looking at the document", "Looked at the document"),
    "office_read_selection": ("reading your selection", "Read your selection"),
    "doc_read_selection": ("reading your selection", "Read your selection"),
    "doc_read": ("reading the document", "Read the document"),
    "doc_search": ("searching the document", "Searched the document"),
    "doc_insert_text": ("writing in the document", "Added text to the document"),
    "doc_replace_selection": ("rewriting your selection", "Replaced your selection"),
    "sheet_list": ("looking at the sheets", "Looked at the sheets"),
    "sheet_read_selection": ("reading your selection", "Read your selection"),
    "sheet_read_range": ("reading cells", "Read cells"),
    "sheet_describe_table": ("looking at the tables", "Looked at the tables"),
    "sheet_write_range": ("writing cells", "Wrote cells"),
    "slides_list": ("looking at the slides", "Looked at the slides"),
    "slide_read": ("reading a slide", "Read a slide"),
    "slide_insert": ("adding a slide", "Added a slide"),
    "search": ("searching", "Searched"),
    "search_memory": ("checking what it remembers", "Checked its memories"),
    "save_memory": ("saving a memory", "Saved a memory"),
    "read_document": ("reading a document", "Read a document"),
    "read_file": ("reading a file", "Read a file"),
    "web_search": ("searching the web", "Searched the web"),
    "fetch_url": ("opening a web page", "Opened a web page"),
    "wikipedia_search": ("searching Wikipedia", "Searched Wikipedia"),
    "wikipedia_read": ("reading Wikipedia", "Read a Wikipedia article"),
    "ask_user_question": ("writing a question for you", "Asked you a question"),
}

ERROR_CHARS = 140


def _plain(name):
    return (name or "a tool").replace("_", " ")


def tool_running(name):
    known = TOOL_LABELS.get(name)
    return known[0] if known else f"using {_plain(name)}"


def tool_done(name, success=True, error=None, path=None):
    known = TOOL_LABELS.get(name)
    label = known[1] if known else f"Used {_plain(name)}"
    if path:
        label += f": {path.replace(chr(92), '/').split('/')[-1]}"
    if success:
        return label
    reason = " ".join((error or "").split())
    if len(reason) > ERROR_CHARS:
        reason = reason[: ERROR_CHARS - 1] + "…"
    return f"{label} (did not work{': ' + reason if reason else ''})"


def activity_for_event(event):
    """What the gezel is doing now, in a few words, or None to keep the
    current line. Read as "<name> is <activity>"."""
    kind = event.get("type")
    if kind == "delta":
        return "writing"
    if kind in ("reasoning_delta", "heartbeat", "tool"):
        return "thinking"
    if kind == "tool_args_delta":
        return tool_running(event.get("name")) if event.get("name") else None
    if kind == "queued":
        return "waiting for another chat to finish"
    if kind == "engine_phase":
        if event.get("hold"):
            return "waiting for another chat to finish"
        phase = event.get("phase")
        progress = event.get("progress")
        percent = f" ({round(progress * 100)}%)" if isinstance(progress, (int, float)) and 0 < progress < 1 else ""
        if phase in ("starting", "loading_model"):
            return "loading the model" + percent
        if phase == "prefill":
            return "reading your message" + percent
        if phase == "generating":
            return "writing"
    return None


def busy_line(name, activity, elapsed_seconds, tick):
    """The status line while a turn runs: an ellipsis that moves, so the
    panel never looks stuck, and the elapsed time once it is long enough to
    wonder about."""
    dots = "." * (tick % 3 + 1)
    elapsed = f"  {int(elapsed_seconds)}s" if elapsed_seconds >= 10 else ""
    return f"{name} is {activity}{dots}{elapsed}"


def question_text(question):
    lines = [question.get("prompt", "").strip()]
    for i, choice in enumerate(question.get("choices") or []):
        lines.append(f"  {i + 1}. {choice}")
    return "\n".join(line for line in lines if line)


def answer_for_choice(question, text):
    """A reply of just a choice's number means that choice."""
    choices = question.get("choices") or []
    stripped = text.strip().rstrip(".")
    if stripped.isdigit() and 1 <= int(stripped) <= len(choices):
        return choices[int(stripped) - 1]
    return text


class Transcript:
    """The conversation as the panel shows it. A reply streams in as text
    and tool lines; when its message is committed, text the daemon cleaned
    up (salvaged tool-call markup, say) is replaced by the final version."""

    def __init__(self):
        self.entries = []

    def clear(self):
        self.entries = []

    def note(self, text):
        """A line from the panel. One added mid-turn goes above the reply
        streaming in, so the reply stays in one piece."""
        entry = {"kind": "note", "text": text}
        live = self._reply()
        if live is None:
            self.entries.append(entry)
        else:
            self.entries.insert(next(i for i, e in enumerate(self.entries) if e is live), entry)

    def user(self, text):
        self.entries.append({"kind": "user", "text": text})

    def history(self, name, messages, earlier):
        if earlier:
            self.note("Earlier messages are in Gezel.")
        for role, text in messages:
            if role == "user":
                self.user(text)
            else:
                self.entries.append({"kind": "reply", "name": name, "parts": [["text", text]], "mark": 1})

    def start_reply(self, name):
        self.entries.append({"kind": "reply", "name": name, "parts": [], "mark": 0, "live": True})

    def _reply(self):
        """The reply streaming now: a note added meanwhile does not end it."""
        for entry in reversed(self.entries):
            if entry["kind"] == "reply" and entry.get("live"):
                return entry
        return None

    def delta(self, text):
        reply = self._reply()
        if reply is None or not text:
            return
        parts = reply["parts"]
        if len(parts) > reply["mark"] and parts[-1][0] == "text":
            parts[-1][1] += text
        else:
            parts.append(["text", text])

    def tool(self, label):
        reply = self._reply()
        if reply is not None:
            reply["parts"].append(["tool", label])

    def complete(self, content):
        reply = self._reply()
        if reply is None:
            return
        segment = reply["parts"][reply["mark"] :]
        streamed = "".join(text for kind, text in segment if kind == "text")
        final = (content or "").strip()
        if final and final != streamed.strip():
            tools = [part for part in segment if part[0] == "tool"]
            reply["parts"][reply["mark"] :] = [*tools, ["text", final]]
        reply["mark"] = len(reply["parts"])

    def end_reply(self, note=None):
        """Close the streaming reply; an empty one leaves no line behind."""
        for entry in reversed(self.entries):
            if entry["kind"] == "reply" and entry.get("live"):
                entry["live"] = False
                if not entry["parts"]:
                    self.entries = [e for e in self.entries if e is not entry]
                break
        if note:
            self.note(note)

    def question(self, name, text):
        self.entries.append({"kind": "question", "name": name, "text": text})

    def render(self):
        blocks = []
        for entry in self.entries:
            kind = entry["kind"]
            if kind == "user":
                blocks.append(f"You: {entry['text']}")
            elif kind == "note":
                blocks.append(f"({entry['text']})")
            elif kind == "question":
                blocks.append(f"{entry['name']} asks:\n{entry['text']}\n(Type your answer below.)")
            elif kind == "reply":
                lines = []
                text_line = ""
                for part_kind, value in entry["parts"]:
                    if part_kind == "tool":
                        if text_line.strip():
                            lines.append(text_line.strip())
                        text_line = ""
                        lines.append(f"  · {value}")
                    else:
                        text_line += value
                if text_line.strip():
                    lines.append(text_line.strip())
                if not lines:
                    blocks.append(f"{entry['name']}: …" if entry.get("live") else f"{entry['name']}:")
                elif lines[0].startswith("  ·"):
                    blocks.append(f"{entry['name']}:\n" + "\n".join(lines))
                else:
                    blocks.append(f"{entry['name']}: " + "\n".join(lines))
        return "\n\n".join(blocks) + ("\n" if blocks else "")
