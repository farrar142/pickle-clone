"""말이 아닌 소리를 빈 글로 돌리는 받아쓰기 규칙. 엔진이 무엇이든 그 앞뒤에 건다(명세 07 §4).

whisper 의 no_speech_prob·avg_logprob 는 소음에서 지어낸 글과 진짜 말을 가르지 못해 쓰지 않는다. 소리를 Silero VAD 로 따로 본다.
"""

import logging
import re
from pathlib import Path

log = logging.getLogger("pickle_voice")

VAD_MODEL = Path(__file__).resolve().parents[2] / "server/apps/worker/assets/silero_vad.onnx"
WINDOW = 512
WINDOW_MS = 32
SPEECH_PROB = 0.5
# 서버(3창)보다 느슨하게 둔다: 서버가 말로 자른 소리를 여기서 버리지 않는다.
MIN_SPEECH_RUN = 2
# 아래 문장은 말소리가 이보다 짧으면 지어낸 것으로 본다(합성 음성의 「감사합니다」는 736ms 이상).
MIN_PHRASE_VOICED_MS = 500
# 지어낸 문장을 버릴 때 말소리가 이보다 짧으면 소음, 길면 못 알아들은 말이다.
MIN_WORD_VOICED_MS = 192


def _bare(text: str) -> str:
    return re.sub(r"[\W_]+", "", text)


# whisper 가 소음에 지어내는 문장. 실제로도 하는 말이라 글만 보고 버리지 않는다.
INVENTED = frozenset(
    map(
        _bare,
        (
            "감사합니다",
            "시청해 주셔서 감사합니다",
            "다음 영상에서 만나요",
            "다음 시간에 만나요",
            "구독과 좋아요 부탁드립니다",
            "와우 와우 와우",
        ),
    )
)


def measure(probs) -> tuple[int, int]:
    """창마다의 말소리 확률 → (가장 길게 이어진 말소리 창 수, 말소리였던 ms)."""
    run = longest = voiced = 0
    for prob in probs:
        if prob >= SPEECH_PROB:
            run += 1
            voiced += 1
            longest = max(longest, run)
        else:
            run = 0
    return longest, voiced * WINDOW_MS


def has_speech(longest_run: int) -> bool:
    return longest_run >= MIN_SPEECH_RUN


def is_invented(text: str, voiced_ms: int) -> bool:
    return voiced_ms < MIN_PHRASE_VOICED_MS and _bare(text) in INVENTED


class SileroDetector:
    """PCM16 mono 16kHz → 창(32ms)마다의 말소리 확률. 말 하나마다 새 상태로 본다."""

    # 앞뒤 침묵이 없으면 짧은 말의 확률이 오르지 않는다.
    PAD = 10 * WINDOW

    def __init__(self, path: Path = VAD_MODEL):
        import numpy as np
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = options.inter_op_num_threads = 1
        self._session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
        self._np = np

    def __call__(self, pcm: bytes) -> list[float]:
        np = self._np
        pad = np.zeros(self.PAD, np.float32)
        audio = np.concatenate([pad, np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0, pad])
        state = np.zeros((2, 1, 128), np.float32)
        context = np.zeros(64, np.float32)
        rate = np.array(16_000, np.int64)
        probs = []
        for at in range(0, len(audio) - WINDOW + 1, WINDOW):
            window = np.concatenate([context, audio[at : at + WINDOW]])
            context = window[-64:]
            out, state = self._session.run(None, {"input": window[None], "state": state, "sr": rate})
            probs.append(float(out[0, 0]))
        return probs


class SpeechGate:
    """받아쓰기 엔진을 감싼다. 말이 아니면 `transcribe` 가 None 이다."""

    def __init__(self, engine, load_detector=SileroDetector):
        self.engine = engine
        self._load_detector = load_detector
        self._detect = None

    def load(self) -> None:
        self.engine.load()
        try:
            self._detect = self._load_detector()
        except Exception as error:
            # 판정기가 없어도 받아쓰기는 계속한다.
            log.warning("load detector failed=%s", type(error).__name__)

    def unload(self) -> None:
        self._detect = None
        self.engine.unload()

    def transcribe(self, pcm: bytes, lang: str) -> str | None:
        if self._detect is None:
            return self.engine.transcribe(pcm, lang)
        longest, voiced_ms = measure(self._detect(pcm))
        if not has_speech(longest):
            return None
        text = self.engine.transcribe(pcm, lang)
        if not is_invented(text, voiced_ms):
            return text
        return None if voiced_ms < MIN_WORD_VOICED_MS else ""
