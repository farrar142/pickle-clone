import logging
import os
import sys

from aiohttp import web

from .app import create_app
from .models import Models
from .speech import SpeechGate


def engines(env):
    """`VOICE_ENGINE`: `mlx`(Apple silicon, 비었을 때) 또는 `cpu`(컨테이너)."""
    if env.get("VOICE_ENGINE") == "cpu":
        from .engines_cpu import FasterWhisperStt, SupertonicTts

        threads = int(env.get("VOICE_CPU_THREADS") or 4)
        return FasterWhisperStt(env.get("VOICE_STT_MODEL") or "small", threads), SupertonicTts(env["VOICE_TTS_MODEL"], threads)
    from .engines import QwenTts, WhisperStt

    return (
        WhisperStt(env.get("VOICE_STT_MODEL") or "mlx-community/whisper-large-v3-turbo"),
        QwenTts(env.get("VOICE_TTS_MODEL") or "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-8bit"),
    )


def main() -> None:
    env = os.environ
    token = env.get("VOICE_API_TOKEN", "")
    if not token:
        sys.exit("VOICE_API_TOKEN 이 필요하다")
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("pickle_voice").setLevel(logging.INFO)

    stt, tts = engines(env)
    models = Models(
        {"stt": SpeechGate(stt), "tts": tts},
        idle_seconds=float(env.get("VOICE_IDLE_UNLOAD_SECONDS") or 600),
    )
    web.run_app(
        create_app(models, token, int(env.get("VOICE_MAX_SESSIONS") or 1)),
        host=env.get("VOICE_HOST") or "127.0.0.1",
        port=int(env.get("VOICE_PORT") or 11437),
        access_log=None,
        handler_cancellation=True,
        shutdown_timeout=5,
    )


if __name__ == "__main__":
    main()
