"""CPU 인식(faster-whisper)·합성(Supertonic). 윈도우·리눅스의 컨테이너에서 돈다. import 는 올릴 때 한다."""

import gc
import re

# 말 끝 부호와 빈칸에서 나눈다. 문장마다 만들어 내면 첫 소리가 빨라진다.
_SENTENCE_END = re.compile(r"(?<=[.!?。…])\s+")


def sentences(text: str) -> list[str]:
    return [part for part in _SENTENCE_END.split(text.strip()) if part]


def to_pcm(audio, rate: int, target: int) -> bytes:
    """-1~1 의 소리를 `target` Hz 의 s16le 로 바꾼다. 높은 소리가 접히지 않게 주파수에서 잘라 낸다."""
    import numpy as np

    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    size = round(len(audio) * target / rate)
    if size and size != len(audio):
        audio = np.fft.irfft(np.fft.rfft(audio)[: size // 2 + 1], size) * (size / len(audio))
    return (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()


class FasterWhisperStt:
    def __init__(self, model: str, threads: int):
        self.model = model
        self.threads = threads
        self._loaded = None

    def load(self) -> None:
        from faster_whisper import WhisperModel

        self._loaded = WhisperModel(self.model, device="cpu", compute_type="int8", cpu_threads=self.threads)

    def unload(self) -> None:
        self._loaded = None
        gc.collect()

    def transcribe(self, pcm: bytes, lang: str) -> str:
        import numpy as np

        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        segments, _ = self._loaded.transcribe(
            audio, language=lang, beam_size=1, temperature=0.0, condition_on_previous_text=False
        )
        return "".join(segment.text for segment in segments)


class SupertonicTts:
    voices = ("F1",)
    sample_rate = 24_000

    def __init__(self, model: str, threads: int):
        self.model = model
        self.threads = threads
        self._loaded = None

    def load(self) -> None:
        from supertonic import TTS

        self._loaded = TTS(model_dir=self.model, auto_download=False, intra_op_num_threads=self.threads)

    def unload(self) -> None:
        self._loaded = None
        gc.collect()

    def stream(self, text: str, voice: str):
        style = self._loaded.get_voice_style(voice)
        for sentence in sentences(text):
            audio, _ = self._loaded.synthesize(sentence, style, lang="ko")
            yield to_pcm(audio, self._loaded.sample_rate, self.sample_rate)
