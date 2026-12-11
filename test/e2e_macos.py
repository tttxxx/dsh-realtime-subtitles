#!/usr/bin/env python3
"""End-to-end smoke test of the macOS capture + overlay path."""
import json
import os
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ENGINE = os.path.join(HERE, "..", "engine", "engine.py")
BUILD = os.path.join(HERE, "..", "engine", ".build")
PYTHON = os.path.expanduser("~/.dsh/realtime-subtitles/venv/bin/python")
MODELS = os.path.expanduser("~/.dsh/realtime-subtitles/faster-whisper")

events = []


def reader(stream):
    for line in stream:
        line = line.strip()
        if not line:
            continue
        try:
            events.append(json.loads(line))
        except Exception:
            print("STDERR:", line, flush=True)


def wait_for(kind, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        for event in events:
            if event.get("type") == kind:
                return event
        time.sleep(0.2)
    return None


def main():
    args = [
        PYTHON,
        "-u",
        ENGINE,
        "--lang",
        "en",
        "--tap-binary",
        os.path.join(BUILD, "mac-tap"),
        "--overlay-binary",
        os.path.join(BUILD, "mac-overlay"),
        "--asr-model-dir",
        os.path.join(MODELS, "base"),
        "--asr-draft-model-dir",
        os.path.join(MODELS, "tiny"),
    ]
    child = subprocess.Popen(
        args,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        bufsize=1,
    )
    threading.Thread(target=reader, args=(child.stdout,), daemon=True).start()
    threading.Thread(target=reader, args=(child.stderr,), daemon=True).start()

    ready = wait_for("ready", 90)
    print("READY:", json.dumps(ready, ensure_ascii=False) if ready else "TIMEOUT", flush=True)
    if not ready:
        child.kill()
        return 1

    child.stdin.write(json.dumps({"cmd": "overlay", "visible": True, "fontSize": 34, "position": "bottom", "opacity": 0.9}) + "\n")
    child.stdin.flush()

    # A manual subtitle proves the overlay path independently of the recogniser.
    child.stdin.write(json.dumps({"cmd": "subtitle", "translation": "你好，世界 This is a test", "source": "Hello world"}) + "\n")
    child.stdin.flush()
    time.sleep(2.0)
    print("OVERLAY SHOWN, screenshotting", flush=True)
    subprocess.run(["screencapture", "-x", "/tmp/overlay_shot.png"], check=False)

    # Now let the recogniser hear something.
    subprocess.Popen(["say", "-v", "Samantha", "The quick brown fox jumps over the lazy dog."])
    deadline = time.time() + 60
    found = None
    while time.time() < deadline:
        for event in events:
            if event.get("type") == "subtitle":
                found = event
                break
        if found:
            break
        time.sleep(0.5)
    print("SUBTITLE:", json.dumps(found, ensure_ascii=False) if found else "TIMEOUT", flush=True)

    child.stdin.write(json.dumps({"cmd": "quit"}) + "\n")
    child.stdin.flush()
    try:
        child.wait(timeout=10)
    except Exception:
        child.kill()
    print("ALL EVENTS:", json.dumps(events, ensure_ascii=False)[:4000], flush=True)
    return 0 if found else 2


if __name__ == "__main__":
    sys.exit(main())
