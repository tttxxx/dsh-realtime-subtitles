#!/usr/bin/env python3
"""End-to-end smoke test of the capture + overlay path (macOS and Windows)."""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parent / "engine" / "engine.py"
BUILD = HERE.parent / "engine" / ".build"

WINDOWS = os.name == "nt"
MACOS = sys.platform == "darwin"

# The plugin keeps its own interpreter and models under $DSH_HOME; the same
# override the Host plugin honours points this script at another interpreter.
DSH_HOME = Path(os.environ.get("DSH_HOME") or Path.home() / ".dsh")
DATA = DSH_HOME / "realtime-subtitles"
MODELS = DATA / "faster-whisper"

SENTENCE = "The quick brown fox jumps over the lazy dog."

events = []


def venv_python():
    """The interpreter the plugin prepared: Scripts\\python.exe on Windows, bin/python elsewhere."""
    return DATA / "venv" / ("Scripts" if WINDOWS else "bin") / ("python.exe" if WINDOWS else "python")


def python_executable():
    return os.environ.get("DSH_REALTIME_PYTHON") or str(venv_python())


def engine_args():
    args = [
        python_executable(),
        "-u",
        str(ENGINE),
        "--lang",
        "en",
        "--asr-model-dir",
        str(MODELS / "base"),
        "--asr-draft-model-dir",
        str(MODELS / "tiny"),
    ]
    # macOS only: the CoreAudio tap captures the system output and the native
    # helper renders the click-through window. Windows captures through WASAPI
    # loopback and the engine draws its own Tk overlay.
    if MACOS:
        args += ["--tap-binary", str(BUILD / "mac-tap"), "--overlay-binary", str(BUILD / "mac-overlay")]
    return args


def speak_command():
    """A command that plays a sentence through the default output device."""
    if MACOS:
        return ["say", "-v", "Samantha", SENTENCE]
    if WINDOWS:
        script = (
            "Add-Type -AssemblyName System.Speech; "
            "(New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('%s')" % SENTENCE
        )
        return ["powershell", "-NoProfile", "-Command", script]
    return None


def speak():
    command = speak_command()
    if command:
        subprocess.Popen(command)


def screenshot():
    if MACOS:
        subprocess.run(["screencapture", "-x", "/tmp/overlay_shot.png"], check=False)
    else:
        print("no screenshot helper on this platform", flush=True)


def missing_paths():
    required = [Path(python_executable()), ENGINE, MODELS / "base", MODELS / "tiny"]
    if MACOS:
        required += [BUILD / "mac-tap", BUILD / "mac-overlay"]
    return [str(path) for path in required if not path.exists()]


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
    if not (MACOS or WINDOWS):
        print("This smoke test needs macOS or Windows.", flush=True)
        return 1
    missing = missing_paths()
    if missing:
        print("MISSING:", *missing, sep="\n  ", flush=True)
        print("Start the plugin once so it prepares the interpreter, the models and the helpers.", flush=True)
        return 1

    child = subprocess.Popen(
        engine_args(),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        bufsize=1,
        # The engine answers in JSON on stdout; keep that UTF-8 on a console
        # whose default code page is not.
        env={**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"},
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
    screenshot()

    # Now let the recogniser hear something.
    speak()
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
