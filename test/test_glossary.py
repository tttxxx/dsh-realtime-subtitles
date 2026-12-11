#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""The Python term table has to behave exactly like the JavaScript one.

Both sides read the same fixture, so a rule that drifts apart on one side fails
a test instead of showing two different subtitles in the panel and the overlay.

Run it with::

    python3 -m unittest discover -s test -p 'test_*.py'
"""

import json
import os
import sys
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "engine"))

from glossary import Glossary, parse_glossary  # noqa: E402  (needs the path above)

FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "glossary-cases.json")


def load_fixture():
    with open(FIXTURE, "r", encoding="utf-8") as handle:
        return json.load(handle)


class GlossaryRuleTest(unittest.TestCase):
    """The forced replacement of a finished translation."""

    def test_apply_cases(self):
        for case in load_fixture()["apply"]:
            with self.subTest(case=case["name"]):
                glossary = Glossary(case["table"])
                self.assertEqual(glossary.apply(case["text"]), case["expected"])


class GlossaryParseTest(unittest.TestCase):
    """Reading the table and reporting the broken lines."""

    def test_parse_cases(self):
        for case in load_fixture()["parse"]:
            with self.subTest(case=case["name"]):
                terms, errors = parse_glossary(case["raw"])
                self.assertEqual(
                    [{"source": term["source"], "target": term["target"]} for term in terms],
                    case["terms"],
                )
                self.assertEqual(
                    [{"line": error["line"], "code": error["code"]} for error in errors],
                    case["errors"],
                )


class GlossaryPromptTest(unittest.TestCase):
    """The table that is handed to the model."""

    def test_prompt_json_is_not_escaped(self):
        glossary = Glossary("空洞骑士=空洞骑士\n")
        self.assertEqual(glossary.prompt_json(), '{"空洞骑士": "空洞骑士"}')

    def test_prompt_json_of_an_empty_table(self):
        self.assertEqual(Glossary("").prompt_json(), "{}")


class FakeOverlay:
    """The part of the overlay the control loop talks to."""

    def __init__(self):
        self.lines = []
        self.quit_called = False

    def show(self, translation, source):
        self.lines.append((translation, source))

    def set_visible(self, visible):
        pass

    def configure(self, font_size, position):
        pass

    def hide(self):
        pass

    def quit(self):
        self.quit_called = True


class EngineControlTest(unittest.TestCase):
    """The engine paints the overlay, so it applies the term table itself."""

    def run_commands(self, commands):
        import engine  # engine/engine.py, imported for its control loop

        instance = engine.Engine.__new__(engine.Engine)
        instance.glossary = Glossary()
        instance.overlay = FakeOverlay()
        instance.stop = threading.Event()

        original_stdin = sys.stdin
        sys.stdin = iter([json.dumps(command) + "\n" for command in commands])
        try:
            instance._read_stdin()
        finally:
            sys.stdin = original_stdin
        return instance.overlay

    def test_the_overlay_line_gets_the_term_table(self):
        overlay = self.run_commands([
            {"cmd": "glossary", "text": "Hollow Knight=空洞骑士\n"},
            {"cmd": "subtitle", "translation": "Hollow Knight 的世界", "source": "opens"},
        ])
        self.assertEqual(overlay.lines, [("空洞骑士 的世界", "opens")])

    def test_a_line_without_a_translation_stays_empty(self):
        overlay = self.run_commands([
            {"cmd": "subtitle", "translation": "", "source": "opens"},
        ])
        self.assertEqual(overlay.lines, [("", "opens")])

    def test_an_engine_without_a_table_shows_the_translation(self):
        overlay = self.run_commands([
            {"cmd": "subtitle", "translation": "Hollow Knight 的世界", "source": "opens"},
        ])
        self.assertEqual(overlay.lines, [("Hollow Knight 的世界", "opens")])


if __name__ == "__main__":
    unittest.main()
