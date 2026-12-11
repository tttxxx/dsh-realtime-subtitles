#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""The macOS capture and overlay backends.

macOS cannot use soundcard's loopback devices and cannot make a Tk window
click-through, so the engine talks to two small Swift helpers instead.  The
tests cover the parts that can go wrong silently: a resampler that drifts out
of sync, a helper that answers with the wrong header, and an overlay command
that is issued before the helper is up.

Run it with::

    python3 -m unittest discover -s test -p 'test_*.py'
"""

import json
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "engine"))

import engine  # noqa: E402  (engine/engine.py)

try:
    import numpy as np
except Exception:  # pragma: no cover - the venv always has numpy
    np = None


def tone(samples, rate, frequency=440.0, amplitude=0.5):
    import numpy

    step = numpy.pi * 2 * frequency / rate
    return (amplitude * numpy.sin(step * numpy.arange(samples))).astype(numpy.float32)


@unittest.skipIf(np is None, "numpy is unavailable")
@unittest.skipIf(engine.av is None, "PyAV is unavailable")
class MonoResamplerTest(unittest.TestCase):
    """The CoreAudio tap runs at 48 kHz, the recogniser wants 16 kHz."""

    # The resampler holds back the filter's own delay, so the output trails the
    # input by exactly 16 samples (1 ms) no matter how the stream is chopped up.
    DELAY_SAMPLES = 16

    def test_the_length_follows_the_ratio(self):
        resampler = engine.MonoResampler(48000, 16000)
        out = resampler.process(tone(48000, 48000))
        self.assertEqual(out.size, 16000 - self.DELAY_SAMPLES)

    def test_the_tone_survives_the_conversion(self):
        resampler = engine.MonoResampler(48000, 16000)
        out = resampler.process(tone(48000, 48000))
        window = out * np.hanning(out.size)
        spectrum = np.abs(np.fft.rfft(window))
        peak = float(np.fft.rfftfreq(out.size, 1 / 16000)[int(np.argmax(spectrum))])
        self.assertAlmostEqual(peak, 440.0, delta=3.0)

    def test_chunked_input_matches_a_single_call(self):
        """The tap arrives in small reads; the result must not drift."""
        whole = engine.MonoResampler(48000, 16000).process(tone(48000, 48000))

        chunked = engine.MonoResampler(48000, 16000)
        pieces = []
        signal = tone(48000, 48000)
        for start in range(0, signal.size, 1024):
            pieces.append(chunked.process(signal[start:start + 1024]))
        out = np.concatenate(pieces)

        self.assertEqual(out.size, whole.size)
        self.assertLess(float(np.abs(out - whole).max()), 1e-4)

    def test_a_long_stream_does_not_drift(self):
        """Ten seconds in, the output still tracks the input exactly."""
        resampler = engine.MonoResampler(48000, 16000)
        signal = tone(480000, 48000)
        produced = 0
        for start in range(0, signal.size, 1024):
            produced += resampler.process(signal[start:start + 1024]).size
        self.assertEqual(produced, signal.size // 3 - self.DELAY_SAMPLES)


class MacTapCaptureTest(unittest.TestCase):
    """The header tells the engine what the stream really is."""

    def header(self, magic=b"RSTP", rate=48000, channels=1):
        import struct

        return struct.pack("<4sII", magic, rate, channels)

    def test_a_correct_header_is_understood(self):
        self.assertEqual(engine.MacTapCapture.parse_header(self.header()), (48000, 1))

    def test_a_wrong_magic_is_rejected(self):
        with self.assertRaises(RuntimeError):
            engine.MacTapCapture.parse_header(self.header(magic=b"XXXX"))

    def test_a_truncated_header_is_rejected(self):
        with self.assertRaises(RuntimeError):
            engine.MacTapCapture.parse_header(b"RST")


class MacOverlayTest(unittest.TestCase):
    """The overlay helper is a separate process, so commands can arrive early."""

    def make(self):
        return engine.MacOverlay("/nonexistent/mac-overlay", 30, 0.9, "bottom")

    def test_a_hidden_overlay_remembers_the_line_without_pushing_it(self):
        overlay = self.make()
        overlay.show("hello", "world")
        self.assertEqual(overlay._pending, [])
        self.assertEqual(overlay._last, ("hello", "world"))

    def test_a_visible_overlay_pushes_the_line(self):
        overlay = self.make()
        overlay.visible = True
        overlay.show("hello", "world")
        self.assertEqual(overlay._pending[-1]["cmd"], "show")
        self.assertEqual(overlay._pending[-1]["translation"], "hello")

    def test_the_visible_flag_replays_the_last_line(self):
        overlay = self.make()
        overlay.show("hello", "world")
        overlay.set_visible(True)
        commands = [command["cmd"] for command in overlay._pending]
        self.assertIn("show", commands)

    def test_hiding_pushes_a_hide_command(self):
        overlay = self.make()
        overlay.set_visible(False)
        self.assertEqual(overlay._pending[-1]["cmd"], "hide")

    def test_opacity_is_clamped_and_forwarded(self):
        overlay = self.make()
        overlay.opacity = 5.0
        self.assertEqual(overlay.opacity, 1.0)
        self.assertEqual(overlay._pending[-1]["cmd"], "configure")

    def test_the_font_size_stays_inside_the_legible_range(self):
        overlay = self.make()
        overlay.configure(font_size=400)
        self.assertEqual(overlay.font_size, 72)
        overlay.configure(font_size=2)
        self.assertEqual(overlay.font_size, 14)

    def test_the_commands_are_json_lines(self):
        overlay = self.make()
        overlay.set_visible(True)
        for command in overlay._pending:
            json.dumps(command)


class OverlayBackendTest(unittest.TestCase):
    """The engine picks the native overlay on macOS and Tk everywhere else."""

    def make_args(self, overlay_binary=""):
        class Args:
            font_size = 30
            opacity = 0.9
            position = "bottom"

        args = Args()
        args.overlay_binary = overlay_binary
        return args

    def test_macos_uses_the_native_helper(self):
        instance = engine.Engine.__new__(engine.Engine)
        instance.args = self.make_args(__file__)
        if sys.platform != "darwin":
            self.assertIsInstance(instance._make_overlay(), engine.Overlay)
            return
        self.assertIsInstance(instance._make_overlay(), engine.MacOverlay)

    def test_a_missing_helper_falls_back_to_tk(self):
        instance = engine.Engine.__new__(engine.Engine)
        instance.args = self.make_args("/nonexistent/mac-overlay")
        self.assertIsInstance(instance._make_overlay(), engine.Overlay)


if __name__ == "__main__":
    unittest.main()
