#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""The term table: read it, and force it onto a finished translation.

The table is a plain text file, one pair per line::

    Hollow Knight=空洞骑士
    猫=猫咪
    # a comment

The rules are the same as the ones the Host plugin applies to the Web panel
(`glossary.js`), so both sides turn the same translation into the same line:

* the longest term wins, so ``Hollow Knight`` beats ``Hollow``;
* an ASCII term only matches on word boundaries, so ``AI`` does not hit
  ``AIGC``;
* a Chinese or Japanese term matches as a plain substring;
* a target that contains its own source (``猫`` -> ``猫咪``) is protected, so
  applying the table twice does not turn ``猫咪`` into ``猫咪咪``;
* the whole table is applied in a single pass, so two terms can never chain
  into each other.

This module has no third-party dependency on purpose: the engine runs on a
bare Python install and the table must be readable before any model is loaded.

Use it as a command line tool to check a table file::

    python3 engine/glossary.py glossary.txt
"""

from __future__ import annotations

import json
import re
import sys
from typing import Any

# Refuse absurd tables instead of building a giant regular expression.
MAX_TERMS = 500

# Characters that count as a word character for the ASCII boundary rule.
ASCII_WORD = "[A-Za-z0-9_]"

_LINE_SPLIT = re.compile(r"\r?\n")


def parse_glossary(raw: str) -> tuple[list[dict[str, str]], list[dict[str, Any]]]:
    """Parse a table.

    A malformed line never silently disappears: it is reported with its line
    number so the panel can point at it.  A repeated source wins with the last
    line, which keeps editing the table top-to-bottom predictable.

    Returns ``(terms, errors)``; both are empty for an empty table.
    """
    terms: dict[str, str] = {}
    errors: list[dict[str, Any]] = []
    for index, line in enumerate(_LINE_SPLIT.split(str(raw or ""))):
        trimmed = line.strip()
        if not trimmed or trimmed.startswith("#"):
            continue
        separator = trimmed.find("=")
        if separator < 0:
            errors.append({
                "line": index + 1,
                "code": "missing-separator",
                "message": "缺少 “=”，应写成 原词=译名",
            })
            continue
        source = trimmed[:separator].strip()
        target = trimmed[separator + 1:].strip()
        if not source:
            errors.append({"line": index + 1, "code": "missing-source", "message": "缺少原词"})
            continue
        if not target:
            errors.append({"line": index + 1, "code": "missing-target", "message": "缺少译名"})
            continue
        if source not in terms and len(terms) >= MAX_TERMS:
            errors.append({
                "line": index + 1,
                "code": "too-many",
                "message": f"术语太多（上限 {MAX_TERMS} 条）",
            })
            continue
        terms[source] = target
    return (
        [{"source": source, "target": target} for source, target in terms.items()],
        errors,
    )


def _is_ascii(term: str) -> bool:
    """True for terms written in ASCII, i.e. the ones with word boundaries."""
    return all("\x20" <= char <= "\x7e" for char in term)


def _compile(terms: list[dict[str, str]]) -> tuple[re.Pattern[str], list[str]] | None:
    """Build the matcher and the replacement of every term.

    Longer terms come first and the whole table becomes one pattern, so a
    replacement is never re-scanned.
    """
    entries: list[tuple[str, str, bool]] = []
    for term in terms or []:
        source = str((term or {}).get("source") or "")
        target = str((term or {}).get("target") or "")
        if not source or not target:
            continue
        entries.append((source, target, False))
        if source in target:
            # The target contains its own source (猫 -> 猫咪): protect an
            # already correct wording, otherwise it would grow into 猫咪咪.
            entries.append((target, target, True))
    if not entries:
        return None
    # Longest first; a protection entry wins a tie.
    entries.sort(key=lambda entry: (-len(entry[0]), 0 if entry[2] else 1))
    parts: list[str] = []
    replacements: list[str] = []
    for pattern, replacement, identity in entries:
        # Every alternative gets its own group, so the callback knows which
        # term was hit.
        body = "(" + re.escape(pattern) + ")"
        if not identity and _is_ascii(pattern):
            body = f"(?<!{ASCII_WORD}){body}(?!{ASCII_WORD})"
        parts.append(body)
        replacements.append(replacement)
    return re.compile("|".join(parts)), replacements


def apply_glossary(text: str, terms: list[dict[str, str]]) -> str:
    """Force the term table onto a finished translation."""
    if not text:
        return text
    compiled = _compile(terms)
    if compiled is None:
        return text
    pattern, replacements = compiled

    def replace(match: re.Match[str]) -> str:
        index = match.lastindex or 0
        if 1 <= index <= len(replacements):
            return replacements[index - 1]
        return match.group(0)

    return pattern.sub(replace, text)


def glossary_prompt_json(terms: list[dict[str, str]]) -> str:
    """The term table as JSON, ready to be handed to the model."""
    table = {}
    for term in terms or []:
        source = str((term or {}).get("source") or "")
        target = str((term or {}).get("target") or "")
        if not source or not target:
            continue
        table[source] = target
    return json.dumps(table, ensure_ascii=False)


class Glossary:
    """The term table of the running engine."""

    def __init__(self, raw: str = "") -> None:
        self.raw = ""
        self.terms: list[dict[str, str]] = []
        self.errors: list[dict[str, Any]] = []
        self.load(raw)

    def load(self, raw: str) -> None:
        """Replace the table; the invalid lines are kept as errors."""
        self.raw = str(raw or "")
        self.terms, self.errors = parse_glossary(self.raw)

    def apply(self, text: str) -> str:
        """Force the table onto a translation."""
        return apply_glossary(text, self.terms)

    def prompt_json(self) -> str:
        """The table as JSON, for the translation prompt."""
        return glossary_prompt_json(self.terms)


def main(argv: list[str]) -> int:
    """Check a table file and print what the engine would make of it."""
    if len(argv) != 1:
        print("用法：python3 engine/glossary.py <术语表文件>", file=sys.stderr)
        return 2
    try:
        with open(argv[0], "r", encoding="utf-8") as handle:
            raw = handle.read()
    except OSError as exc:
        print(f"无法读取术语表：{exc}", file=sys.stderr)
        return 2
    terms, errors = parse_glossary(raw)
    for error in errors:
        print(f"第 {error['line']} 行：{error['message']}", file=sys.stderr)
    print(glossary_prompt_json(terms))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
