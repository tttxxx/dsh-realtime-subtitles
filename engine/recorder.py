#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Record the captured audio next to the subtitles.

Recording is off unless the engine is started with ``--record``.  The file is
the capture stream exactly as it arrives (48 kHz from the macOS CoreAudio tap,
16 kHz from the soundcard loopback), so an editor such as Audacity can clean it
up afterwards.  Every finalized subtitle becomes one label in the tab
separated text file Audacity imports as a label track.

The capture thread only converts samples and hands them to a writer thread, so
a slow disk never delays recognition.  A writer that falls ``max_lag_seconds``
or more behind the live edge stops the recording with a reported error instead
of dropping audio silently, and so does a failed write.  "Behind" is measured
in wall clock time: the age of the oldest audio still waiting in the queue.  A
producer that hands over more audio than real time (a burst) is not a slow
writer, so a burst alone never stops the recording.

The WAV header is patched about once a second and the file is renamed from
``<name>.part`` only when the session ends cleanly, so a killed process still
leaves a file that opens in an editor once it is renamed to ``.wav``.
"""

from __future__ import annotations

import os
import struct
import threading
import time
from collections import deque
from typing import Any, Callable

import numpy as np


HEADER_SIZE = 44
MAX_DATA_BYTES = 0xFFFFFFFF - 36  # the largest size a RIFF header can hold
CLOSE_TIMEOUT_SECONDS = 5.0
DEFAULT_MAX_LAG_SECONDS = 5.0
DEFAULT_PATCH_EVERY_SECONDS = 1.0


def wav_header(rate: int, data_bytes: int, channels: int = 1, bits: int = 16) -> bytes:
    """Return the 44 byte RIFF header of a PCM file holding ``data_bytes`` of audio."""
    block_align = channels * bits // 8
    return struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + data_bytes,
        b"WAVE",
        b"fmt ",
        16,
        1,
        channels,
        rate,
        rate * block_align,
        block_align,
        bits,
        b"data",
        data_bytes,
    )


def label_path_for(path: str) -> str:
    """The label file that belongs to a recording: the same name with ``.txt``."""
    return os.path.splitext(path)[0] + ".txt"


def to_pcm16(samples: Any) -> bytes:
    """Convert mono float PCM to little endian 16 bit PCM, clipping at full scale."""
    array = np.asarray(samples, dtype=np.float32)
    if array.ndim > 1:
        array = array[:, 0]
    array = array.reshape(-1)
    if array.size == 0:
        return b""
    return (np.clip(array, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


class SessionRecorder:
    """Write the capture stream to a WAV file and the subtitles to a label file."""

    def __init__(
        self,
        path: str,
        rate: int,
        *,
        labels_path: str | None = None,
        on_event: Callable[[dict[str, Any]], None] | None = None,
        max_lag_seconds: float = DEFAULT_MAX_LAG_SECONDS,
        patch_every_seconds: float = DEFAULT_PATCH_EVERY_SECONDS,
    ) -> None:
        self.path = os.path.abspath(path)
        self.part_path = self.path + ".part"
        self.labels_path = os.path.abspath(labels_path) if labels_path else label_path_for(self.path)
        self.rate = int(rate)
        self._on_event = on_event
        self._max_lag_seconds = max(0.0, float(max_lag_seconds))
        self._patch_every = max(0.0, float(patch_every_seconds))
        self._condition = threading.Condition()
        self._pending: deque[tuple[bytes, float]] = deque()
        self._finishing = False
        self._failed = False
        self._closed = False
        self._handle: Any = None
        self._thread: threading.Thread | None = None
        self._written = 0
        self._samples = 0
        self._label_lock = threading.Lock()
        self._label_handle: Any = None
        self._labels_closed = False
        self._labels_failed = False

    # ------------------------------------------------------------- lifecycle
    def open(self) -> bool:
        """Create the file and start the writer thread; False when it cannot."""
        for existing in (self.path, self.labels_path):
            if os.path.exists(existing):
                return self._fail(f"录音文件已存在：{existing}")
        try:
            directory = os.path.dirname(self.path)
            if directory:
                os.makedirs(directory, exist_ok=True)
            handle = open(self.part_path, "wb")
        except OSError as exc:
            return self._fail(f"无法创建录音文件：{exc}")
        try:
            handle.write(wav_header(self.rate, 0))
            handle.flush()
        except OSError as exc:
            handle.close()
            return self._fail(f"无法写入录音文件：{exc}")
        self._handle = handle
        self._thread = threading.Thread(target=self._run, name="recorder", daemon=True)
        self._thread.start()
        self._event("started", path=self.path, labels=self.labels_path, rate=self.rate)
        return True

    def close(self) -> None:
        """Finish the recording: drain what is queued, patch the header, rename the file."""
        with self._condition:
            if self._closed:
                return
            self._closed = True
            self._finishing = True
            self._condition.notify_all()
        with self._label_lock:
            self._labels_closed = True
            if self._label_handle is not None:
                try:
                    self._label_handle.close()
                except OSError:
                    pass
                self._label_handle = None
        thread = self._thread
        if thread is not None:
            thread.join(CLOSE_TIMEOUT_SECONDS)
            if thread.is_alive():
                self._event("error", message=f"录音收尾超时，文件保留为 {self.part_path}")
                return
        if self._failed:
            return  # the error was reported already and the partial file is kept
        if self._samples == 0:
            self._remove_part()
            return
        try:
            os.replace(self.part_path, self.path)
        except OSError as exc:
            self._event("error", message=f"无法保存录音文件：{exc}，文件保留为 {self.part_path}")
            return
        self._event(
            "stopped",
            path=self.path,
            labels=self.labels_path,
            rate=self.rate,
            seconds=round(self._samples / self.rate, 3),
        )

    # ----------------------------------------------------------------- audio
    def write(self, samples: Any) -> None:
        """Hand one block of mono float PCM to the writer.  Never blocks."""
        if self._handle is None:
            return
        data = to_pcm16(samples)
        if not data:
            return
        now = time.monotonic()
        problem = ""
        with self._condition:
            if self._failed or self._closed:
                return
            if self._samples * 2 + len(data) > MAX_DATA_BYTES:
                problem = "录音已超过 4 GB，已停止录音"
            else:
                self._pending.append((data, now))
                self._samples += len(data) // 2
                self._condition.notify()
                # How long the writer has been behind the live edge: the age of
                # the oldest audio still waiting in the queue.  A producer that
                # bursts ahead of real time queues a lot of audio without the
                # writer having fallen behind, so depth alone is not lag.
                lag = time.monotonic() - self._pending[0][1]
                if lag >= self._max_lag_seconds:
                    problem = f"录音写入落后超过 {lag:.0f} 秒，已停止录音"
        if problem:
            self._fail(problem)

    def _run(self) -> None:
        """Write queued audio; the only thread that touches the WAV file."""
        handle = self._handle
        last_patch = time.monotonic()
        try:
            while True:
                with self._condition:
                    while not self._pending and not self._finishing and not self._failed:
                        self._condition.wait()
                    if not self._pending and (self._finishing or self._failed):
                        break
                    data, queued_at = self._pending.popleft()
                    # The writer picked this audio up late: it is behind the live
                    # edge.  Catch it even when the producer went quiet.
                    if time.monotonic() - queued_at > self._max_lag_seconds:
                        self._fail(
                            f"录音写入落后超过 {time.monotonic() - queued_at:.0f} 秒，已停止录音"
                        )
                        break
                handle.write(data)
                self._written += len(data)
                now = time.monotonic()
                if now - last_patch >= self._patch_every:
                    last_patch = now
                    self._patch_header()
        except OSError as exc:
            self._fail(f"录音写入失败：{exc}")
        finally:
            try:
                self._patch_header()
            except OSError:
                pass
            try:
                handle.close()
            except OSError:
                pass

    def _patch_header(self) -> None:
        """Store the size written so far, so the file stays readable after a crash."""
        handle = self._handle
        handle.seek(4)
        handle.write(struct.pack("<I", 36 + self._written))
        handle.seek(40)
        handle.write(struct.pack("<I", self._written))
        handle.flush()
        handle.seek(0, os.SEEK_END)

    # ---------------------------------------------------------------- labels
    def label(self, start: float, end: float, text: str = "") -> None:
        """Add one label line: start and end in seconds, tab separated, as Audacity exports them."""
        if self._handle is None:
            return
        with self._label_lock:
            if self._labels_closed or self._labels_failed:
                return
            if self._label_handle is None:
                try:
                    self._label_handle = open(self.labels_path, "a", encoding="utf-8")
                except OSError as exc:
                    self._labels_failed = True
                    self._event("error", message=f"无法创建标签文件：{exc}", labelsOnly=True)
                    return
            start = max(0.0, float(start))
            end = max(start, float(end))
            clean = " ".join(str(text).split())
            line = f"{start:.6f}\t{end:.6f}\t{clean}\n" if clean else f"{start:.6f}\t{end:.6f}\n"
            try:
                self._label_handle.write(line)
                self._label_handle.flush()
            except OSError as exc:
                self._labels_failed = True
                self._event("error", message=f"无法写入标签文件：{exc}", labelsOnly=True)

    # ----------------------------------------------------------------- utils
    def _fail(self, message: str) -> bool:
        """Stop recording and report why; always False so callers can return it."""
        with self._condition:
            if self._failed:
                return False
            self._failed = True
            self._condition.notify_all()
        self._event("error", message=message)
        return False

    def _remove_part(self) -> None:
        try:
            os.remove(self.part_path)
        except OSError:
            pass

    def _event(self, state: str, **fields: Any) -> None:
        if self._on_event is None:
            return
        try:
            self._on_event({"type": "recorder", "state": state, **fields})
        except Exception:
            pass
