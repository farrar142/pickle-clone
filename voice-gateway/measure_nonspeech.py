"""실제 모델로 말이 아닌 소리와 말을 재는 스크립트(1분 안). 소리는 여기서 만든 것과 말소리 합성만 쓴다.

mac:        VOICE_STT_MODEL=<모델 폴더> .venv/bin/python measure_nonspeech.py
컨테이너:   docker run --rm --entrypoint python <이미지> measure_nonspeech.py
"""

import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

from pickle_voice.__main__ import engines
from pickle_voice.speech import SileroDetector, SpeechGate, measure

RATE = 16_000
SECONDS = 1.6
rng = np.random.default_rng(7)
t = np.arange(int(SECONDS * RATE)) / RATE


def scaled(x, peak):
    return x / max(np.abs(x).max(), 1e-9) * peak


def bursts(every, length, peak, decay):
    x = np.zeros(len(t))
    n = int(length * RATE)
    for start in np.arange(0.1, SECONDS - length, every):
        at = int(start * RATE)
        x[at : at + n] += rng.standard_normal(n) * peak * np.exp(-np.arange(n) / (decay * RATE))
    return x


def rumble(peak):
    x = np.cumsum(rng.standard_normal(len(t)))
    return scaled(x - np.convolve(x, np.ones(800) / 800, "same"), peak)


def harmonics(base, peak, tremolo=0.0):
    x = sum(np.sin(2 * np.pi * base * k * t) / k for k in range(1, 8))
    return scaled(x * (1 - tremolo * (0.5 + 0.5 * np.sin(2 * np.pi * 4 * t))), peak)


NOISE = {
    "무음": np.zeros(len(t)),
    "센 백색 소음": rng.standard_normal(len(t)) * 0.2,
    "약한 백색 소음": rng.standard_normal(len(t)) * 0.01,
    "웅웅거림": rumble(0.4),
    "60Hz 험": 0.3 * np.sin(2 * np.pi * 60 * t),
    "박수": bursts(0.5, 0.08, 0.6, 0.015),
    "숨소리": np.convolve(rng.standard_normal(len(t)), np.ones(6) / 6, "same")
    * np.clip(np.sin(2 * np.pi * 0.6 * t), 0, 1) ** 2
    * 0.2,
    "사이렌": 0.3 * np.sin(2 * np.pi * np.cumsum(900 + 350 * np.sin(2 * np.pi * 0.8 * t)) / RATE),
    "타자": bursts(0.17, 0.03, 0.3, 0.004),
    "기침": bursts(0.8, 0.3, 0.4, 0.08),
    "엔진": harmonics(45, 0.3, 0.3),
}
# VAD 가 말로 듣는 소리. 결과만 보이고 판정하지 않는다.
LIMITS = {"화음": harmonics(220, 0.3), "말 비슷한 울림": harmonics(140, 0.3, 0.9)}
SPEECH = ("네", "응", "어", "아니", "감사합니다", "여보세요", "내일 오후 세 시에 치과 예약 좀 잡아 줘")


def say(text, folder):
    path = Path(folder) / "say.wav"
    subprocess.run(["say", "-v", "Yuna", "-o", str(path), f"--data-format=LEI16@{RATE}", text], check=True)
    data = path.read_bytes()
    return np.frombuffer(data[data.index(b"data") + 8 :], "<i2").astype(float) / 32768


def synthesized(tts, text):
    started = time.monotonic()
    chunks = tts.stream(text, tts.voices[0])
    first = next(chunks)
    first_ms = (time.monotonic() - started) * 1000
    pcm = first + b"".join(chunks)
    total_ms = (time.monotonic() - started) * 1000
    x = np.frombuffer(pcm, "<i2").astype(float) / 32768
    print(f"합성 「{text}」 첫 소리 {first_ms:.0f}ms, 전체 {total_ms:.0f}ms, 소리 {len(x) / tts.sample_rate:.1f}초")
    return np.interp(np.arange(len(x) * RATE // tts.sample_rate) * tts.sample_rate / RATE, np.arange(len(x)), x)


def main():
    cpu = os.environ.get("VOICE_ENGINE") == "cpu"
    engine, tts = engines(os.environ)
    detector = SileroDetector()
    if cpu:
        tts.load()
    gate = SpeechGate(engine, lambda: detector)
    gate.load()
    failed = 0

    def row(name, audio, expect_blank):
        nonlocal failed
        pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
        run, voiced_ms = measure(detector(pcm))
        started = time.monotonic()
        raw = engine.transcribe(pcm, "ko").strip()
        stt_ms = (time.monotonic() - started) * 1000
        out = gate.transcribe(pcm, "ko")
        blank = not (out or "").strip()
        ok = expect_blank is None or blank == expect_blank
        failed += not ok
        verdict = "" if ok else "  실패"
        print(f"| {name} | {raw[:24]} | {'(버림)' if out is None else out.strip()[:24]} | {run} | {voiced_ms} | {stt_ms:.0f} |{verdict}")

    print("| 소리 | 전 | 후 | 이어진 창 | 말소리 ms | 인식 ms |")
    print("|---|---|---|---|---|---|")
    for name, audio in NOISE.items():
        row(name, audio, True)
    for name, audio in LIMITS.items():
        row(name, audio, None)
    with tempfile.TemporaryDirectory() as folder:
        for text in SPEECH:
            x = synthesized(tts, text) if cpu else say(text, folder)
            noise = rng.standard_normal(len(x))
            noise *= np.sqrt(np.mean(x**2) / np.mean(noise**2)) * 10 ** (-10 / 20)
            row(f"말 「{text}」", x, False)
            row(f"말 「{text}」+백색 -10dB", x + noise, False)
    sys.exit(1 if failed else 0)


main()
