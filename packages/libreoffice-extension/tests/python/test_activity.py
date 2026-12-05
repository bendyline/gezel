import unittest

import _path  # noqa: F401
from gezel.activity import (
    Transcript,
    activity_for_event,
    answer_for_choice,
    busy_line,
    question_text,
    tool_done,
    tool_running,
)


class ActivityTests(unittest.TestCase):
    def test_tool_lines_read_as_plain_words(self):
        self.assertEqual(tool_done("doc_insert_text"), "Added text to the document")
        self.assertEqual(tool_running("office_read_selection"), "reading your selection")
        self.assertEqual(tool_done("list_dir"), "Used list dir")
        self.assertEqual(tool_done("read_file", path="C:\\notes\\plan.md"), "Read a file: plan.md")
        self.assertEqual(
            tool_done("sheet_write_range", success=False, error="The range is 2x2\n but the values are 3x3."),
            "Wrote cells (did not work: The range is 2x2 but the values are 3x3.)",
        )

    def test_activity_follows_the_engine(self):
        self.assertEqual(activity_for_event({"type": "queued", "aheadOf": 1}), "waiting for another chat to finish")
        self.assertEqual(
            activity_for_event({"type": "engine_phase", "phase": "prefill", "progress": 0.37}),
            "reading your message (37%)",
        )
        self.assertEqual(activity_for_event({"type": "engine_phase", "phase": "loading_model"}), "loading the model")
        self.assertEqual(
            activity_for_event({"type": "engine_phase", "phase": "generating", "hold": "behind"}),
            "waiting for another chat to finish",
        )
        self.assertEqual(activity_for_event({"type": "tool_args_delta", "name": "doc_insert_text", "content": "{"}),
                         "writing in the document")
        self.assertEqual(activity_for_event({"type": "delta", "content": "x"}), "writing")
        self.assertIsNone(activity_for_event({"type": "turn_stats"}))

    def test_the_busy_line_moves_and_counts_once_it_is_slow(self):
        self.assertEqual(busy_line("Ida", "thinking", 2, 0), "Ida is thinking.")
        self.assertEqual(busy_line("Ida", "thinking", 2, 2), "Ida is thinking...")
        self.assertEqual(busy_line("Ida", "reading your message", 42.7, 1), "Ida is reading your message..  42s")

    def test_questions(self):
        question = {"id": "q", "prompt": "Which part?", "choices": ["Intro", "Ending"]}
        self.assertEqual(question_text(question), "Which part?\n  1. Intro\n  2. Ending")
        self.assertEqual(answer_for_choice(question, "2"), "Ending")
        self.assertEqual(answer_for_choice(question, "3"), "3")
        self.assertEqual(answer_for_choice(question, "the intro, please"), "the intro, please")


class TranscriptTests(unittest.TestCase):
    def test_a_turn_streams_with_tool_lines(self):
        t = Transcript()
        t.user("Add an essay about AI")
        t.start_reply("Ida")
        self.assertEqual(t.render(), "You: Add an essay about AI\n\nIda: …\n")
        t.tool(tool_done("office_read_selection"))
        t.tool(tool_done("doc_insert_text"))
        t.delta("I added the essay ")
        t.delta("at the cursor.")
        t.complete("I added the essay at the cursor.")
        t.end_reply()
        self.assertEqual(
            t.render(),
            "You: Add an essay about AI\n\nIda:\n  · Read your selection\n  · Added text to the document\n"
            "I added the essay at the cursor.\n",
        )

    def test_the_committed_message_replaces_streamed_markup(self):
        t = Transcript()
        t.start_reply("Ida")
        t.delta('Done. <tool_call>{"name": "doc_insert_text"}</tool_call>')
        t.tool(tool_done("doc_insert_text"))
        t.complete("Done.")
        t.end_reply()
        self.assertEqual(t.render(), "Ida:\n  · Added text to the document\nDone.\n")

    def test_a_second_message_in_a_turn_keeps_the_first(self):
        t = Transcript()
        t.start_reply("Ida")
        t.delta("First.")
        t.complete("First.")
        t.delta(" Second.")
        t.complete("Second.")
        t.end_reply()
        self.assertEqual(t.render(), "Ida: First. Second.\n")

    def test_stops_errors_and_notes(self):
        t = Transcript()
        t.start_reply("Ida")
        t.note("The document is not connected yet.")
        t.delta("Partial")
        t.end_reply("Stopped.")
        self.assertEqual(t.render(), "(The document is not connected yet.)\n\nIda: Partial\n\n(Stopped.)\n")
        t = Transcript()
        t.start_reply("Ida")
        t.end_reply("Something went wrong: engine crashed")
        self.assertEqual(t.render(), "(Something went wrong: engine crashed)\n")

    def test_history_and_questions(self):
        t = Transcript()
        t.history("Ida", [("user", "Hi"), ("assistant", "Hello.")], earlier=True)
        t.question("Ida", "Which part?\n  1. Intro")
        self.assertEqual(
            t.render(),
            "(Earlier messages are in Gezel.)\n\nYou: Hi\n\nIda: Hello.\n\n"
            "Ida asks:\nWhich part?\n  1. Intro\n(Type your answer below.)\n",
        )


if __name__ == "__main__":
    unittest.main()
