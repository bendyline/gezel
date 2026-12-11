"""No callback may read the name an `except ... as name:` bound.

Python deletes that name when the except block ends. A lambda posted to the
main thread from inside the block runs later and raises NameError there, so
the panel never leaves the state it was in: `connect()` left it on
"Connecting to Gezel…" after every failed connection but one (1.26335).
"""

import ast
import os
import unittest

SOURCE = os.path.join(os.path.dirname(__file__), "..", "..", "src", "python", "pythonpath", "gezel")
CLOSURES = (ast.Lambda, ast.FunctionDef, ast.AsyncFunctionDef)


def closures_reading_except_names(tree):
    found = []
    for handler in ast.walk(tree):
        if not isinstance(handler, ast.ExceptHandler) or not handler.name:
            continue
        for node in ast.walk(handler):
            if isinstance(node, CLOSURES) and any(
                isinstance(name, ast.Name) and name.id == handler.name for name in ast.walk(node)
            ):
                found.append((node.lineno, handler.name))
    return found


class ExceptClosureTests(unittest.TestCase):
    def test_the_check_finds_a_closure_over_an_except_name(self):
        tree = ast.parse("try:\n    pass\nexcept Exception as err:\n    post(lambda: show(err))\n")
        self.assertEqual(closures_reading_except_names(tree), [(4, "err")])

    def test_a_message_bound_first_passes(self):
        tree = ast.parse(
            "try:\n    pass\nexcept Exception as err:\n    message = str(err)\n    post(lambda: show(message))\n"
        )
        self.assertEqual(closures_reading_except_names(tree), [])

    def test_no_extension_module_posts_a_closure_over_an_except_name(self):
        problems = []
        for name in sorted(os.listdir(SOURCE)):
            if not name.endswith(".py"):
                continue
            path = os.path.join(SOURCE, name)
            with open(path, encoding="utf-8") as handle:
                tree = ast.parse(handle.read(), path)
            problems += [f"{name}:{line} reads '{bound}'" for line, bound in closures_reading_except_names(tree)]
        self.assertEqual(problems, [])


if __name__ == "__main__":
    unittest.main()
