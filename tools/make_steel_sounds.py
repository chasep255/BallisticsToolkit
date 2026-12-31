#!/usr/bin/env python3
"""Bullets hitting hanging steel, for the steel sim. Usage: python3 tools/make_steel_sounds.py   (numpy, scipy, ffmpeg)

Plates rung at their real tones sound like a xylophone, and a rack of them plays a tune. So
nothing here has a note: a hit is the smack and the lead going to pieces, then a rough
clatter with some high metal in it. Bigger plates are deeper and last longer.

Writes web/audio/steel_hits.mp3: one slot of SLOT seconds per hit, sizes in order, VARIANTS of each,
then VARIANTS of a bullet hitting dirt.
Keep SIZES, VARIANTS and SLOT the same as in web/steel-sim/AudioManager.js.
"""
import os
import subprocess
import tempfile
import numpy as np
from scipy import signal
from scipy.io import wavfile

SR = 44100
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web', 'audio', 'steel_hits.mp3')
SIZES = (2, 3, 4, 6, 8, 12, 16, 24, 40)  # inches
VARIANTS = 3
LENGTH = 1.1  # s
SLOT = 1.25   # s
LEAD = 0.05   # s of silence before each hit


def band(x, lo, hi, order=2):
    return signal.sosfilt(signal.butter(order, [lo, hi], 'band', fs=SR, output='sos'), x)


def unit(x):
    return x / np.abs(x).max()


def hit(size, seed):
    r = np.random.default_rng(seed)
    d = LENGTH
    n = int(SR * d)
    t = np.arange(n) / SR
    big = np.clip(np.log2(size / 8), -1.6, 1.8)
    # Clatter: narrow bands of noise packed closer than an ear can separate, each fading on its own
    lo, hi = 330 * 2 ** (-0.25 * big), 9500
    count = 54
    centre = 2300 * 2 ** (-0.35 * big)
    clatter = np.zeros(n)
    for f in np.exp(np.linspace(np.log(lo), np.log(hi), count) + r.uniform(-0.5, 0.5, count) * np.log(hi / lo) / count):
        wide = max(28, f * r.uniform(0.022, 0.05))
        x = signal.lfilter(*signal.butter(1, [max(60, f - wide / 2), f + wide / 2], 'band', fs=SR), r.standard_normal(n))
        x /= np.sqrt((x ** 2).mean())
        tau = 0.95 * (0.075 + 0.022 * big) * (1600 / (f + 700)) ** 0.55 * r.uniform(0.7, 1.3)
        clatter += np.exp(-0.5 * (np.log2(f / centre) / 1.35) ** 2) * r.uniform(0.65, 1.25) * x * (np.exp(-t / tau) + 0.10 * np.exp(-t / (tau * 3.2)))
    clatter *= np.minimum(1, t / 0.0008)
    # Metal: a crowd of high, wavering partials with no pattern to them, none low enough to be a note
    metal = np.zeros(n)
    for f in np.exp(r.uniform(np.log(1500), np.log(8200), 64)):
        waver = np.cumsum(r.standard_normal(n // 64 + 2))
        waver = np.interp(np.arange(n) / 64, np.arange(len(waver)), waver) * 0.16
        tau = 0.95 * r.uniform(0.05, 0.20) * (1 + 0.25 * big) * (2500 / f) ** 0.35
        metal += r.uniform(0.6, 1) * np.sin(2 * np.pi * f * t + waver + r.uniform(0, 6.28)) * np.exp(-t / tau)
    metal = np.tanh(2.2 * unit(metal))
    smack = band(r.standard_normal(n), 900, 11000) * np.exp(-t / 0.0035)
    splat = band(r.standard_normal(n), 1800, 8500) * np.exp(-t / 0.016)
    knock = band(r.standard_normal(n), 140 * 2 ** (-0.3 * big), 620 * 2 ** (-0.3 * big)) * np.exp(-t / (0.016 + 0.004 * big))
    x = 0.60 * unit(unit(clatter) + 0.6 * unit(metal)) + 1.0 * unit(smack) + 0.45 * unit(splat) + 0.55 * unit(knock)
    # Slack chain catching the plate again
    for _ in range(r.integers(4, 8)):
        i = int(r.uniform(0.06, 0.4) * SR)
        c = np.zeros(n)
        c[i:] = band(r.standard_normal(n - i), 1500, 7000) * np.exp(-t[:n - i] / r.uniform(0.002, 0.007))
        x += unit(c) * r.uniform(0.012, 0.045)
    # Berm and hillside: a few smeared returns, no hall
    wet = np.zeros(n)
    for at, g in ((0.031, 0.20), (0.058, 0.13), (0.117, 0.09), (0.21, 0.06)):
        k = int(at * r.uniform(0.9, 1.1) * SR)
        smear = r.standard_normal(500) * np.hanning(500)
        smear /= np.sqrt((smear ** 2).sum())
        wet[k:] += g * signal.fftconvolve(x, smear)[:n - k]
    x = x + signal.sosfilt(signal.butter(1, 1800, 'low', fs=SR, output='sos'), wet)
    x = np.tanh(1.5 * unit(x))
    x *= np.minimum(1, t / 0.0002) * np.minimum(1, (d - t) / 0.08)
    return unit(x) * 0.88


def dirt(seed):
    r = np.random.default_rng(seed)
    t = np.arange(int(SR * 0.5)) / SR
    x = band(r.standard_normal(len(t)), 120, 2600) * np.exp(-t / 0.07) + 0.18 * band(r.standard_normal(len(t)), 2500, 9000) * np.exp(-t / 0.18)
    x *= np.minimum(1, (0.5 - t) / 0.08)
    return x / np.abs(x).max() * 0.8


def measure(x):
    """Seconds to fall 30 dB, and the share of energy in the five strongest tones, which should be small."""
    e = np.cumsum(x[::-1] ** 2)[::-1]
    x = signal.sosfilt(signal.butter(4, 400, 'high', fs=SR, output='sos'), x)   # the thump is not a tone
    fall = np.argmax(e < e[0] * 1e-3) / SR
    s = np.abs(np.fft.rfft(x[int(0.02 * SR):] * np.hanning(len(x) - int(0.02 * SR)), 1 << 17)) ** 2
    total, top = s.sum(), 0.0
    w = int(12 * (1 << 17) / SR)
    for _ in range(5):
        k = s.argmax()
        top += s[max(0, k - w):k + w].sum()
        s[max(0, k - w):k + w] = 0
    return fall, top / total


if __name__ == '__main__':
    strip = np.zeros(int(SR * SLOT * (len(SIZES) + 1) * VARIANTS))
    for i, size in enumerate(SIZES):
        m = []
        for v in range(VARIANTS):
            x = hit(size, size * 100 + v + 1)
            m.append(measure(x))
            at = int(((i * VARIANTS + v) * SLOT + LEAD) * SR)
            strip[at:at + len(x)] = x
        print(f'{size:3d} in: falls 30 dB in {np.mean([a for a, _ in m]):.2f} s, five strongest tones hold {100 * np.mean([b for _, b in m]):.0f}% of the ring')
    for v in range(VARIANTS):
        x = dirt(v + 1)
        at = int(((len(SIZES) * VARIANTS + v) * SLOT + LEAD) * SR)
        strip[at:at + len(x)] = x
    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, 'hits.wav')
        wavfile.write(wav, SR, (strip * 32767).astype(np.int16))
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', wav, '-ac', '1', '-b:a', '112k', '-map_metadata', '-1', OUT], check=True)
    print(f'{os.path.getsize(OUT) // 1024} KB')
