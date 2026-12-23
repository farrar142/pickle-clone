import logging
import os
import sys

from aiohttp import web

from .app import create_app
from .engines import QwenTts, WhisperStt
from .models import Models
from .speech import SpeechGate


def main() -> None:
    env = os.environ
    token = env.get("VOICE_API_TOKEN", "")
    if not token:
        sys.exit("VOICE_API_TOKEN 이 필요하다")
    logging.basicConfig(level=logging.WARNING, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("pickle_voice").setLevel(logging.INFO)

    models = Models(
        {
            "stt": SpeechGate(WhisperStt(env.get("VOICE_STT_MODEL") or "mlx-community/whisper-large-v3-turbo")),
            "tts": QwenTts(env.get("VOICE_TTS_MODEL") or "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-8bit"),
        },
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


main()
