"""mlx 인식·합성. mac(Apple silicon)에서만 돈다. import 는 올릴 때 한다."""

import gc

CACHE_LIMIT_BYTES = 512 * 1024 * 1024


def _release() -> None:
    import mlx.core as mx

    gc.collect()
    mx.clear_cache()


class WhisperStt:
    def __init__(self, model: str):
        self.model = model

    def load(self) -> None:
        import mlx.core as mx
        from mlx_whisper.transcribe import ModelHolder

        mx.set_cache_limit(CACHE_LIMIT_BYTES)
        ModelHolder.get_model(self.model, mx.float16)

    def unload(self) -> None:
        from mlx_whisper.transcribe import ModelHolder

        ModelHolder.model = None
        ModelHolder.model_path = None
        _release()

    def transcribe(self, pcm: bytes, lang: str) -> str:
        import mlx_whisper
        import numpy as np

        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        return mlx_whisper.transcribe(
            audio,
            path_or_hf_repo=self.model,
            language=lang,
            temperature=0.0,
            condition_on_previous_text=False,
            verbose=None,
        )["text"]


class QwenTts:
    voices = ("sohee",)  # 9개 가운데 한국어 원어민 하나
    sample_rate = 24_000

    def __init__(self, model: str):
        self.model = model
        self._loaded = None

    def load(self) -> None:
        import mlx.core as mx
        from mlx_audio.tts.utils import load_model

        mx.set_cache_limit(CACHE_LIMIT_BYTES)
        self._loaded = load_model(self.model)
        if self._loaded.sample_rate != self.sample_rate:
            raise ValueError("unexpected sample rate")

    def unload(self) -> None:
        self._loaded = None
        _release()

    def stream(self, text: str, voice: str):
        import numpy as np

        for part in self._loaded.generate_custom_voice(
            text, speaker=voice, language="korean", stream=True, streaming_interval=0.4
        ):
            audio = np.clip(np.array(part.audio, dtype=np.float32).reshape(-1), -1.0, 1.0)
            yield (audio * 32767).astype("<i2").tobytes()
