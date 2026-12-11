#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Session recording: a WAV of the capture stream plus an Audacity label file.

Recording must never get in the way of recognition, so these tests cover what
would go wrong quietly: a file an editor cannot open, a label file Audacity
cannot read, labels that point at the wrong part of the recording, and a slow
or failing disk dropping audio without saying so.
"""

import os
import shutil
import sys
import tempfile
import threading
import time
import types
import unittest
import wave
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "engine"))

import engine  # noqa: E402
import recorder  # noqa: E402

try:
    import numpy as np
except Exception:  # pragma: no cover - reported by the import guard below
    np = None


def tone(samples, rate, frequency=440.0, amplitude=0.5):
    """A float32 sine, loud enough for the energy VAD to call it speech."""
    t = np.arange(samples, dtype=np.float32) / rate
    return (amplitude * np.sin(2 * np.pi * frequency * t)).astype(np.float32)


def silence(samples):
    return np.zeros(samples, dtype=np.float32)


class RecorderTestCase(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.path = os.path.join(self.dir, "session.wav")
        self.events = []

    def make_recorder(self, path=None, **kwargs):
        kwargs.setdefault("on_event", self.events.append)
        return recorder.SessionRecorder(path or self.path, 48000, **kwargs)

    def errors(self):
        return [event for event in self.events if event["state"] == "error"]

    def frames_in(self, path):
        try:
            with wave.open(path, "rb") as wav:
                return wav.getnframes()
        except (OSError, wave.Error):
            return -1

    def wait_for(self, predicate, what):
        deadline = time.time() + 3.0
        while time.time() < deadline:
            if predicate():
                return
            time.sleep(0.01)
        self.fail(f"timed out waiting for {what}")


@unittest.skipIf(np is None, "numpy is not installed")
class PcmTest(RecorderTestCase):
    def test_samples_become_little_endian_int16_with_clipping(self):
        samples = np.array([0.0, 0.5, -0.5, 2.0, -2.0], dtype=np.float32)
        self.assertEqual(
            recorder.to_pcm16(samples),
            np.array([0, 16383, -16383, 32767, -32767], dtype="<i2").tobytes(),
        )

    def test_a_stereo_block_is_recorded_as_its_first_channel(self):
        left = np.array([0.25, -0.25], dtype=np.float32)
        right = np.array([0.9, -0.9], dtype=np.float32)
        self.assertEqual(
            recorder.to_pcm16(np.stack((left, right), axis=1)),
            recorder.to_pcm16(left),
        )

    def test_the_label_file_sits_next_to_the_recording(self):
        self.assertEqual(recorder.label_path_for("/tmp/meeting.wav"), "/tmp/meeting.txt")
        self.assertEqual(recorder.label_path_for("/tmp/meeting"), "/tmp/meeting.txt")


@unittest.skipIf(np is None, "numpy is not installed")
class WavFileTest(RecorderTestCase):
    def test_the_file_is_the_stream_at_the_source_rate(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        data = tone(24000, 48000)  # half a second at the tap's rate
        for start in range(0, len(data), 4800):
            session.write(data[start:start + 4800])
        session.close()

        with wave.open(self.path, "rb") as wav:
            self.assertEqual(wav.getnchannels(), 1)
            self.assertEqual(wav.getsampwidth(), 2)
            self.assertEqual(wav.getframerate(), 48000)
            self.assertEqual(wav.getnframes(), len(data))
            expected = (np.clip(data, -1.0, 1.0) * 32767.0).astype("<i2")
            self.assertTrue(
                np.array_equal(np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2"), expected)
            )

    def test_the_file_appears_only_when_the_session_ends(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        session.write(tone(4800, 48000))
        self.assertFalse(os.path.exists(self.path))
        self.assertTrue(os.path.exists(session.part_path))

        session.close()
        self.assertTrue(os.path.exists(self.path))
        self.assertFalse(os.path.exists(session.part_path))

    def test_a_killed_session_still_leaves_a_readable_wav(self):
        session = self.make_recorder(patch_every_seconds=0)
        self.assertTrue(session.open())
        data = tone(24000, 48000)
        session.write(data)
        self.wait_for(lambda: self.frames_in(session.part_path) == len(data), "the header to catch up")

        # What the file looks like when the process is killed instead of closed.
        with wave.open(session.part_path, "rb") as wav:
            self.assertEqual(wav.getframerate(), 48000)
            self.assertEqual(wav.getnframes(), len(data))

        session.close()
        self.assertEqual(self.frames_in(self.path), len(data))

    def test_nothing_is_left_behind_when_no_audio_arrived(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        session.close()
        self.assertFalse(os.path.exists(self.path))
        self.assertFalse(os.path.exists(session.part_path))
        self.assertFalse(os.path.exists(session.labels_path))

    def test_the_recording_is_announced_with_its_duration(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        session.write(tone(48000, 48000))
        session.close()
        self.assertEqual([event["state"] for event in self.events], ["started", "stopped"])
        self.assertEqual(self.events[0]["path"], self.path)
        self.assertEqual(self.events[0]["labels"], session.labels_path)
        self.assertEqual(self.events[0]["rate"], 48000)
        self.assertAlmostEqual(self.events[1]["seconds"], 1.0)

    def test_closing_twice_changes_nothing(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        session.write(tone(4800, 48000))
        session.close()
        session.close()
        self.assertEqual([event["state"] for event in self.events], ["started", "stopped"])

    def test_an_existing_file_is_never_overwritten(self):
        with open(self.path, "w", encoding="utf-8") as handle:
            handle.write("keep me")
        session = self.make_recorder()
        self.assertFalse(session.open())
        with open(self.path, encoding="utf-8") as handle:
            self.assertEqual(handle.read(), "keep me")
        self.assertEqual(len(self.errors()), 1)
        self.assertIn("已存在", self.errors()[0]["message"])

    def test_an_existing_label_file_also_blocks_a_new_recording(self):
        with open(recorder.label_path_for(self.path), "w", encoding="utf-8") as handle:
            handle.write("old labels")
        session = self.make_recorder()
        self.assertFalse(session.open())
        self.assertFalse(os.path.exists(session.part_path))
        self.assertEqual(len(self.errors()), 1)

    def test_a_path_that_cannot_be_created_is_reported(self):
        blocker = os.path.join(self.dir, "blocker")
        open(blocker, "w").close()
        session = self.make_recorder(os.path.join(blocker, "session.wav"))
        self.assertFalse(session.open())
        self.assertEqual(len(self.errors()), 1)
        self.assertIn("无法创建录音文件", self.errors()[0]["message"])

    def test_the_parent_directory_is_created(self):
        session = self.make_recorder(os.path.join(self.dir, "recordings", "2026", "session.wav"))
        self.assertTrue(session.open())
        session.write(tone(4800, 48000))
        session.close()
        self.assertTrue(os.path.exists(session.path))


@unittest.skipIf(np is None, "numpy is not installed")
class WriteFailureTest(RecorderTestCase):
    def test_a_writer_that_falls_behind_stops_recording(self):
        session = self.make_recorder(max_lag_seconds=0)
        self.assertTrue(session.open())
        session.write(tone(4800, 48000))
        self.assertEqual(len(self.errors()), 1)
        self.assertIn("落后", self.errors()[0]["message"])

        # The audio is dropped from here on, and said so exactly once.
        session.write(tone(4800, 48000))
        session.close()
        self.assertEqual(len(self.errors()), 1)
        self.assertFalse(os.path.exists(self.path))
        self.assertTrue(os.path.exists(session.part_path))

    def test_a_failed_write_stops_recording_and_keeps_the_partial_file(self):
        class FullDisk:
            """A file whose writes fail the way a full disk does."""

            def __init__(self):
                self.writes = 0

            def write(self, data):
                self.writes += 1
                if self.writes > 1:  # the header goes through, the audio does not
                    raise OSError(28, "No space left on device")
                return len(data)

            def flush(self):
                pass

            def seek(self, offset, whence=0):
                pass

            def close(self):
                pass

        session = self.make_recorder()
        with mock.patch("recorder.open", return_value=FullDisk()):
            self.assertTrue(session.open())
            session.write(tone(4800, 48000))
            self.wait_for(lambda: bool(self.errors()), "the failed write to be noticed")
            session.close()

        self.assertEqual(len(self.errors()), 1)
        self.assertIn("录音写入失败", self.errors()[0]["message"])
        self.assertIn("No space left on device", self.errors()[0]["message"])
        self.assertFalse(os.path.exists(self.path))

    def test_recording_never_blocks_the_caller(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        started = time.monotonic()
        for _ in range(200):  # 20 seconds of audio
            session.write(tone(48000, 48000))
        elapsed = time.monotonic() - started
        session.close()
        self.assertLess(elapsed, 2.0)
        self.assertEqual(self.frames_in(self.path), 200 * 48000)


@unittest.skipIf(np is None, "numpy is not installed")
class LabelFileTest(RecorderTestCase):
    def read_labels(self):
        with open(recorder.label_path_for(self.path), encoding="utf-8") as handle:
            return handle.read()

    def test_each_final_subtitle_becomes_one_label(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        self.assertFalse(os.path.exists(session.labels_path))
        session.label(1.0, 2.5, "hello world")
        session.label(3.0, 4.0, "  line one\nline\ttwo  ")
        session.close()
        self.assertEqual(
            self.read_labels(),
            "1.000000\t2.500000\thello world\n3.000000\t4.000000\tline one line two\n",
        )

    def test_a_label_without_text_has_two_columns(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        session.label(0.5, 0.75)
        session.close()
        self.assertEqual(self.read_labels(), "0.500000\t0.750000\n")

    def test_a_label_never_starts_before_the_recording(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        session.label(-0.2, 0.3, "early")
        session.label(0.4, 0.1, "inverted")
        session.close()
        self.assertEqual(
            self.read_labels(),
            "0.000000\t0.300000\tearly\n0.400000\t0.400000\tinverted\n",
        )

    def test_labels_after_the_session_are_dropped(self):
        session = self.make_recorder()
        self.assertTrue(session.open())
        session.write(tone(4800, 48000))
        session.label(0.0, 0.1, "kept")
        session.close()
        session.label(0.2, 0.3, "late")
        self.assertEqual(self.read_labels(), "0.000000\t0.100000\tkept\n")

    def test_a_label_file_that_cannot_be_created_does_not_stop_the_recording(self):
        blocker = os.path.join(self.dir, "blocker")
        open(blocker, "w").close()
        session = self.make_recorder(labels_path=os.path.join(blocker, "labels.txt"))
        self.assertTrue(session.open())
        session.write(tone(4800, 48000))
        session.label(0.0, 0.1, "hello")
        session.label(0.2, 0.3, "again")
        session.close()

        self.assertEqual(self.frames_in(self.path), 4800)
        self.assertEqual(len(self.errors()), 1)
        self.assertIn("无法创建标签文件", self.errors()[0]["message"])
        # Only the labels are gone; the audio is still being recorded.
        self.assertTrue(self.errors()[0]["labelsOnly"])


@unittest.skipIf(np is None, "numpy is not installed")
class EngineLabelTest(unittest.TestCase):
    def engine_with_recorder(self):
        labels = []
        instance = engine.Engine.__new__(engine.Engine)
        instance.recorder = types.SimpleNamespace(label=lambda *args: labels.append(args))
        return instance, labels

    def test_a_final_subtitle_is_timed_against_the_recording(self):
        instance, labels = self.engine_with_recorder()
        instance._record_final({"audioStartS": 11.6, "audioEndS": 12.5, "durationMs": 900}, "hello")
        self.assertEqual(labels, [(11.6, 12.5, "hello")])

    def test_a_chunk_without_a_position_is_skipped(self):
        instance, labels = self.engine_with_recorder()
        instance._record_final({"durationMs": 900}, "hello")
        self.assertEqual(labels, [])

    def test_nothing_is_written_when_recording_is_off(self):
        instance, labels = self.engine_with_recorder()
        instance.recorder = None
        instance._record_final({"audioStartS": 0.0, "audioEndS": 1.0}, "hello")
        self.assertEqual(labels, [])


@unittest.skipIf(np is None, "numpy is not installed")
class CaptureTeeTest(unittest.TestCase):
    def test_the_tap_feeds_the_source_rate_stream_to_the_recorder(self):
        raw = tone(48000, 48000)  # one second as the tap delivers it

        class FakeStdout:
            def __init__(self, data):
                self.data = data
                self.pos = 0

            def read1(self, size):
                chunk = self.data[self.pos:self.pos + size]
                self.pos += size
                return chunk

        class FakeProcess:
            def __init__(self, data):
                self.stdout = FakeStdout(data)

        seen = []
        capture = engine.MacTapCapture("/bin/true", raw_sink=seen.append)
        capture.rate = 48000
        capture.process = FakeProcess(raw.astype("<f4").tobytes())
        capture.stop_event = threading.Event()

        blocks = list(capture.blocks())

        self.assertTrue(np.array_equal(np.concatenate(seen), raw))
        self.assertEqual(blocks[0].shape, (engine.BLOCK_FRAMES, 1))

    def test_chunks_carry_where_their_audio_sits_in_the_stream(self):
        # 4.5 s of speech followed by silence.  Every 100 ms block keeps three
        # 30 ms frames and drops its last 160 samples, so the first segment's
        # 117 frames are 3.51 s of audio spread over 3.89 s of the recording:
        # the label has to use the frame positions, not the audio's own length.
        blocks = [tone(1600, 16000) for _ in range(45)] + [silence(1600) for _ in range(15)]
        events = []
        instance = engine.Engine.__new__(engine.Engine)
        instance.stop = threading.Event()
        instance.speaking = False
        instance.stats = {"blocks": 0, "speechChunks": 0, "lastError": None}
        instance.asr_worker = None
        instance.recorder = None
        instance.args = types.SimpleNamespace(lang="zh")
        instance._open_capture = lambda: ("fake", iter(blocks))

        with mock.patch.object(engine, "webrtcvad", None), mock.patch.object(engine, "emit", events.append):
            instance._capture_loop()

        finals = [event for event in events if event.get("type") == "chunk" and event.get("final")]
        self.assertEqual(len(finals), 2)
        self.assertAlmostEqual(finals[0]["audioStartS"], 0.0, places=3)
        self.assertAlmostEqual(finals[0]["audioEndS"], 3.89, places=3)
        self.assertEqual(finals[0]["durationMs"], 3510)
        # The next segment starts with the last ten frames pushed, which reach back
        # into the first segment, so its label begins inside the first label,
        # exactly where its audio does.
        self.assertAlmostEqual(finals[1]["audioStartS"], 3.63, places=3)
        self.assertAlmostEqual(finals[1]["audioEndS"], 4.59, places=3)

    def test_the_next_segment_starts_where_its_audio_starts(self):
        blocks = [tone(1600, 16000) for _ in range(5)] + [silence(1600) for _ in range(15)]
        events = []
        instance = engine.Engine.__new__(engine.Engine)
        instance.stop = threading.Event()
        instance.speaking = False
        instance.stats = {"blocks": 0, "speechChunks": 0, "lastError": None}
        instance.asr_worker = None
        instance.recorder = None
        instance.args = types.SimpleNamespace(lang="zh")
        instance._open_capture = lambda: ("fake", iter(blocks))

        with mock.patch.object(engine, "webrtcvad", None), mock.patch.object(engine, "emit", events.append):
            instance._capture_loop()

        finals = [event for event in events if event.get("type") == "chunk" and event.get("final")]
        self.assertEqual(len(finals), 1)
        # Five blocks of tone, then silence ends the segment and the six silent
        # frames the recogniser never saw are trimmed: the label ends where the
        # kept audio ends (0.59 s), not where the segment was closed (0.79 s).
        self.assertAlmostEqual(finals[0]["audioStartS"], 0.0, places=3)
        self.assertAlmostEqual(finals[0]["audioEndS"], 0.59, places=3)


if __name__ == "__main__":
    unittest.main()
