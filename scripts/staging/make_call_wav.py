"""통화 확인용 `call.wav` 를 Supertonic 3 으로 만든다. 음성 관문 이미지 안에서 돈다.

    docker build -f voice-gateway/Dockerfile -t pickle-voice-cpu .
    docker run --rm --network none -v "$PWD/scripts/staging:/out" --user "$(id -u):$(id -g)" \
        --entrypoint python pickle-voice-cpu /out/make_call_wav.py
"""

import os
import sys
import wave

import numpy as np

sys.path.insert(0, "/app/voice-gateway")
from pickle_voice.engines_cpu import SupertonicTts, to_pcm  # noqa: E402

TEXT = "지금 제 말이 잘 들리는지 알려 주세요."
# call.mjs 가 16kHz 모노 s16le 를 44바이트 헤더 뒤부터 읽는다.
RATE = 16_000

np.random.seed(0)
tts = SupertonicTts(os.environ["VOICE_TTS_MODEL"], 4)
tts.load()
pcm = b"".join(tts.stream(TEXT, "F1"))
audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32767
with wave.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "call.wav"), "wb") as out:
    out.setnchannels(1)
    out.setsampwidth(2)
    out.setframerate(RATE)
    out.writeframes(to_pcm(audio, tts.sample_rate, RATE))
