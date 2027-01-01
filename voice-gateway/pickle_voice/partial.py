"""받아쓰기의 중간 글. 소리와 글은 이 연결의 메모리에만 두고 로그에는 길이와 걸린 시간만 남긴다."""

import asyncio
import json
import logging
from array import array

from aiohttp import WSMsgType

log = logging.getLogger("pickle_voice")

SECOND = 16_000 * 2
# 다시 받아 적는 길이. 넘친 앞부분은 확정해 두고 다시 적지 않는다.
WINDOW_BYTES = SECOND * 30
MIN_BYTES = SECOND // 10
FRAME_BYTES = SECOND // 10


def quiet_cut(pcm: bytes) -> int:
    """창의 마지막 5초에서 가장 조용한 0.1초의 끝. 낱말 가운데를 덜 자른다."""

    def loudness(at: int) -> int:
        return sum(map(abs, array("h", pcm[at : at + FRAME_BYTES])))

    return min(range(WINDOW_BYTES - SECOND * 5, WINDOW_BYTES, FRAME_BYTES), key=loudness) + FRAME_BYTES


class Dictation:
    def __init__(self, ws, models, session: str, lang: str, max_bytes: int):
        self.ws, self.models, self.session, self.lang = ws, models, session, lang
        self.room = max_bytes
        self.audio = bytearray()  # 확정하지 않은 뒷부분
        self.committed: list[str] = []
        self.fresh = 0
        self.task: asyncio.Task | None = None

    async def run(self) -> None:
        try:
            async for message in self.ws:
                if message.type == WSMsgType.BINARY:
                    self._take(message.data)
                elif message.type == WSMsgType.TEXT and not await self._command(message.data):
                    await self.ws.send_json({"type": "error", "code": "bad_message"})
        finally:
            if self.task:
                self.task.cancel()

    def _take(self, data: bytes) -> None:
        data = data[: self.room]
        self.room -= len(data)
        self.audio += data
        self.fresh += len(data)
        # 새 소리가 1초 모일 때마다. 앞의 것을 만드는 중이거나 통화 차례가 기다리면 건너뛴다.
        if self.fresh >= SECOND and (self.task is None or self.task.done()) and not self.models.busy:
            self.fresh = 0
            self.task = asyncio.create_task(self._partial())

    async def _command(self, data: str) -> bool:
        try:
            kind = json.loads(data)["type"]
        except (ValueError, KeyError, TypeError):
            return False
        if kind != "end":
            return False
        if self.task:
            await self.task
        try:
            text = await self._text(background=False)
        except Exception as error:
            log.error("stt session=%s failed=%s", self.session, type(error).__name__)
            await self.ws.send_json({"type": "error", "code": "stt_failed"})
            return True
        final = {"type": "final", "text": text or ""}
        if text is None:
            final.update(text="", noSpeech=True)
        await self.ws.send_json(final)
        self.audio.clear()
        self.committed.clear()
        return True

    async def _partial(self) -> None:
        try:
            text = await self._text(background=True)
            if text:
                await self.ws.send_json({"type": "partial", "text": text})
        except ConnectionError:
            pass
        except Exception as error:
            log.error("stt session=%s partial_failed=%s", self.session, type(error).__name__)

    async def _transcribe(self, pcm: bytes, background: bool) -> str | None:
        await self.models.ensure("stt")
        started = self.models.clock()
        text = await self.models.run(self.models.engines["stt"].transcribe, pcm, self.lang, background=background)
        log.info("stt session=%s audio_ms=%d ms=%d", self.session, len(pcm) * 1000 // SECOND, (self.models.clock() - started) * 1000)
        return None if text is None else text.strip()

    async def _text(self, background: bool) -> str | None:
        """확정한 앞부분 + 지금의 뒷부분. 통째로 말이 아니면 None."""
        while len(self.audio) > WINDOW_BYTES:
            cut = quiet_cut(bytes(self.audio[:WINDOW_BYTES]))
            done = await self._transcribe(bytes(self.audio[:cut]), background)
            if done:
                self.committed.append(done)
            del self.audio[:cut]
        tail = bytes(self.audio[: len(self.audio) - len(self.audio) % 2])
        last = await self._transcribe(tail, background) if len(tail) >= MIN_BYTES else ""
        if last is None and not self.committed:
            return None
        return " ".join([*self.committed, *([last] if last else [])])
