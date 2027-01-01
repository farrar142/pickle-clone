"""음성 게이트웨이 API. 소리와 글은 파일에도 로그에도 남기지 않는다."""

import asyncio
import hmac
import json
import logging
import re
from contextlib import contextmanager

from aiohttp import WSMsgType, web

from .models import LoadFailed, Models
from .numbers_ko import spell_numbers
from .partial import Dictation

log = logging.getLogger("pickle_voice")

STT_SAMPLE_RATE = 16_000
MAX_UTTERANCE_BYTES = STT_SAMPLE_RATE * 2 * 60
# 받아쓰기 하나의 상한. 실제 길이는 서버의 `DICTATION_MAX_SECONDS` 가 정한다.
MAX_DICTATION_BYTES = STT_SAMPLE_RATE * 2 * 600
MIN_UTTERANCE_BYTES = STT_SAMPLE_RATE * 2 // 10
MAX_TTS_CHARS = 1_000
_SESSION_ID = re.compile(r"[A-Za-z0-9_:-]{1,64}")
DICTATION_PREFIX = "dict:"
MAX_DICTATIONS = 2

MODELS = web.AppKey("models", Models)
SESSIONS = web.AppKey("sessions", object)


class Sessions:
    """통화 하나 = id 하나. 같은 id 의 인식 연결과 합성 요청은 자리 하나를 같이 쓴다."""

    def __init__(self, limit: int):
        self.limit = limit
        self._refs: dict[str, int] = {}

    def __len__(self) -> int:
        return len(self._refs)

    def acquire(self, session: str) -> bool:
        if session not in self._refs:
            if len(self._refs) >= self.limit:
                return False
            if session.startswith(DICTATION_PREFIX) and sum(k.startswith(DICTATION_PREFIX) for k in self._refs) >= MAX_DICTATIONS:
                return False
        self._refs[session] = self._refs.get(session, 0) + 1
        return True

    def release(self, session: str) -> None:
        self._refs[session] -= 1
        if not self._refs[session]:
            del self._refs[session]


@contextmanager
def _slot(models: Models, sessions: Sessions, session: str):
    """잡은 자리를 돌려주는 함수를 준다. 받는 쪽이 끝을 알기 전에 불러야 바로 이은 통화가 429 를 안 받는다."""
    held = [session]

    def free():
        if held:
            sessions.release(held.pop())
            models.touch()

    try:
        yield free
    finally:
        free()


def _error(status: int, code: str) -> web.Response:
    return web.json_response({"error": code}, status=status)


def create_app(models: Models, token: str, max_sessions: int, tick_seconds: float = 30) -> web.Application:
    if not token:
        raise ValueError("token required")
    expected = f"Bearer {token}".encode()

    @web.middleware
    async def authorize(request, handler):
        given = request.headers.get("Authorization", "").encode("utf-8", "surrogateescape")
        if not hmac.compare_digest(given, expected):
            return _error(401, "unauthorized")
        return await handler(request)

    app = web.Application(middlewares=[authorize], client_max_size=64 * 1024)
    app[MODELS] = models
    app[SESSIONS] = Sessions(max_sessions)
    app.router.add_get("/v1/health", health)
    app.router.add_post("/v1/load", load)
    app.router.add_get("/v1/stt", stt)
    app.router.add_post("/v1/tts", tts)

    async def keeper(app):
        async def tick():
            while True:
                await asyncio.sleep(tick_seconds)
                await models.unload_if_idle(len(app[SESSIONS]))

        task = asyncio.create_task(tick())
        yield
        task.cancel()
        models.close()

    app.cleanup_ctx.append(keeper)
    return app


def _status(app: web.Application) -> dict:
    models, sessions = app[MODELS], app[SESSIONS]
    tts_engine = models.engines["tts"]
    return {
        "models": dict(models.state),
        "dictationStream": True,
        "sessions": len(sessions),
        "maxSessions": sessions.limit,
        "voices": list(tts_engine.voices),
        "ttsSampleRate": tts_engine.sample_rate,
    }


async def health(request):
    return web.json_response(_status(request.app))


async def load(request):
    """인식을 올린다. `{"tts": true}` 면 합성도. 기다리지 않는다."""
    try:
        body = await request.json() if request.can_read_body else {}
        names = ["stt", "tts"] if body.get("tts") is True else ["stt"]
    except (ValueError, AttributeError):
        return _error(400, "bad_request")
    models = request.app[MODELS]
    for name in names:
        models.request(name)
    loaded = all(models.state[name] == "loaded" for name in names)
    return web.json_response(_status(request.app), status=200 if loaded else 202)


async def stt(request):
    session = request.query.get("session", "")
    lang = request.query.get("lang", "ko")
    if not _SESSION_ID.fullmatch(session) or not re.fullmatch(r"[a-z]{2}", lang):
        return _error(400, "bad_request")
    models, sessions = request.app[MODELS], request.app[SESSIONS]
    if not sessions.acquire(session):
        return _error(429, "busy")
    with _slot(models, sessions, session) as free:
        # 닫기 응답은 자리를 돌려준 뒤에 직접 보낸다.
        ws = web.WebSocketResponse(heartbeat=30, max_msg_size=1024 * 1024, autoclose=False)
        await ws.prepare(request)
        try:
            await models.ensure("stt")
            await ws.send_json({"type": "ready"})
            if session.startswith(DICTATION_PREFIX) and request.query.get("partial") == "1":
                await Dictation(ws, models, session, lang, MAX_DICTATION_BYTES).run()
            else:
                await _transcribe_loop(ws, models, session, lang)
        except LoadFailed:
            await ws.send_json({"type": "error", "code": "model_unavailable"})
        except ConnectionError:
            pass
        free()
        await ws.close()
        return ws


async def _transcribe_loop(ws, models: Models, session: str, lang: str):
    audio = bytearray()
    # 받아쓰기는 긴 말을 통째로 받고, 통화의 말 하나는 마지막 60초다.
    limit = MAX_DICTATION_BYTES if session.startswith(DICTATION_PREFIX) else MAX_UTTERANCE_BYTES
    async for message in ws:
        if message.type == WSMsgType.BINARY:
            audio += message.data
            excess = len(audio) - limit
            if excess > 0:
                del audio[: excess + excess % 2]
            continue
        if message.type != WSMsgType.TEXT:
            continue
        try:
            kind = json.loads(message.data)["type"]
        except (ValueError, KeyError, TypeError):
            kind = None
        if kind == "reset":
            audio.clear()
        elif kind == "end":
            pcm = bytes(audio[: len(audio) - len(audio) % 2])
            audio.clear()
            text = ""
            no_speech = False
            if len(pcm) >= MIN_UTTERANCE_BYTES:
                started = models.clock()
                try:
                    await models.ensure("stt")
                    text = await models.run(models.engines["stt"].transcribe, pcm, lang)
                except Exception as error:
                    log.error("stt session=%s failed=%s", session, type(error).__name__)
                    await ws.send_json({"type": "error", "code": "stt_failed"})
                    continue
                no_speech, text = text is None, text or ""
                log.info(
                    "stt session=%s audio_ms=%d ms=%d no_speech=%d",
                    session,
                    len(pcm) * 1000 // (STT_SAMPLE_RATE * 2),
                    (models.clock() - started) * 1000,
                    no_speech,
                )
            final = {"type": "final", "text": text.strip()}
            if no_speech:
                final["noSpeech"] = True
            await ws.send_json(final)
        else:
            await ws.send_json({"type": "error", "code": "bad_message"})


async def tts(request):
    models, sessions = request.app[MODELS], request.app[SESSIONS]
    engine = models.engines["tts"]
    try:
        body = await request.json()
        session, text = body["session"], body["text"]
        voice = body.get("voice") or engine.voices[0]
        valid = bool(_SESSION_ID.fullmatch(session)) and 0 < len(text.strip()) and len(text) <= MAX_TTS_CHARS
    except (ValueError, KeyError, TypeError, AttributeError):
        valid = False
    if not valid or voice not in engine.voices:
        return _error(400, "bad_request")
    if not sessions.acquire(session):
        return _error(429, "busy")
    with _slot(models, sessions, session) as free:
        chunks = None
        try:
            started = models.clock()
            try:
                await models.ensure("tts")
                chunks = engine.stream(spell_numbers(text), voice)
                chunk = await models.run(next, chunks, None)
            except Exception as error:
                log.error("tts session=%s failed=%s", session, type(error).__name__)
                return _error(500, "tts_failed")
            log.info("tts session=%s first_ms=%d", session, (models.clock() - started) * 1000)

            response = web.StreamResponse(
                headers={"Content-Type": "audio/pcm", "X-Sample-Rate": str(engine.sample_rate)}
            )
            await response.prepare(request)
            try:
                while chunk is not None:
                    await response.write(chunk)
                    chunk = await models.run(next, chunks, None)
                free()
                await response.write_eof()
            except ConnectionError:
                pass  # 끼어들기: 받는 쪽이 끊으면 그만 만든다.
            except Exception as error:
                log.error("tts session=%s failed=%s", session, type(error).__name__)
                free()
                # 끝맺지 않고 끊어야 받는 쪽이 잘린 소리를 실패로 안다.
                if request.transport:
                    request.transport.close()
            return response
        finally:
            if chunks is not None:
                models.executor.submit(chunks.close)
