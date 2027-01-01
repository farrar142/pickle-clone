import asyncio
import logging

import pytest
from aiohttp import ClientPayloadError, WSServerHandshakeError, web
from aiohttp.test_utils import TestClient, TestServer

from pickle_voice.app import create_app
from pickle_voice.models import Models

TOKEN = "test-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
SECOND = b"\x01\x00" * 16_000


class FakeStt:
    def __init__(self):
        self.loads = self.unloads = 0
        self.heard = []
        self.fail = False

    def load(self):
        if self.fail:
            raise RuntimeError("비밀 경로")
        self.loads += 1

    def unload(self):
        self.unloads += 1

    def transcribe(self, pcm, lang):
        self.heard.append(len(pcm))
        return " 받아 적은 비밀 "


class FakeTts:
    voices = ("sohee",)
    sample_rate = 24_000

    def __init__(self):
        self.loads = self.unloads = 0
        self.spoken = []
        self.fail_after = None

    def load(self):
        self.loads += 1

    def unload(self):
        self.unloads += 1

    def stream(self, text, voice):
        self.spoken.append(text)
        for i in range(3):
            if i == self.fail_after:
                raise RuntimeError(text)
            yield bytes([i, 0])


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


class Gateway:
    def __init__(self, max_sessions=1):
        self.stt, self.tts, self.clock = FakeStt(), FakeTts(), Clock()
        self.models = Models({"stt": self.stt, "tts": self.tts}, idle_seconds=600, clock=self.clock)
        self.app = create_app(self.models, TOKEN, max_sessions)

    async def health(self):
        return await (await self.client.get("/v1/health", headers=AUTH)).json()

    def listen(self, session="call-1"):
        return self.client.ws_connect(f"/v1/stt?session={session}", headers=AUTH)

    def say(self, text, session="call-1", **extra):
        return self.client.post("/v1/tts", json={"session": session, "text": text, **extra}, headers=AUTH)


def run(scenario, **options):
    async def main():
        gateway = Gateway(**options)
        async with TestClient(TestServer(gateway.app)) as client:
            gateway.client = client
            await asyncio.wait_for(scenario(gateway), 5)

    asyncio.run(main())


def test_every_route_needs_the_token():
    async def scenario(g):
        for method, path in [("GET", "/v1/health"), ("POST", "/v1/load"), ("POST", "/v1/tts"), ("GET", "/v1/stt")]:
            for headers in ({}, {"Authorization": "Bearer nope"}):
                assert (await g.client.request(method, path, headers=headers)).status == 401

    run(scenario)


def test_load_starts_recognition_only_unless_asked_for_synthesis():
    async def scenario(g):
        assert (await g.health())["models"] == {"stt": "unloaded", "tts": "unloaded"}
        assert (await g.client.post("/v1/load", headers=AUTH)).status == 202
        await g.models.ensure("stt")
        assert (await g.health())["models"] == {"stt": "loaded", "tts": "unloaded"}
        assert (await g.client.post("/v1/load", headers=AUTH)).status == 200
        await g.client.post("/v1/load", json={"tts": True}, headers=AUTH)
        await g.models.ensure("tts")
        assert (g.stt.loads, g.tts.loads) == (1, 1)

    run(scenario)


def test_stt_transcribes_each_utterance_once_on_end():
    async def scenario(g):
        async with g.listen() as ws:
            assert await ws.receive_json() == {"type": "ready"}
            await ws.send_bytes(SECOND)
            await ws.send_bytes(SECOND)
            await ws.send_json({"type": "end"})
            assert await ws.receive_json() == {"type": "final", "text": "받아 적은 비밀"}
            await ws.send_bytes(SECOND)
            await ws.send_json({"type": "reset"})
            await ws.send_json({"type": "end"})
            assert await ws.receive_json() == {"type": "final", "text": ""}
            await ws.send_str("x")
            assert await ws.receive_json() == {"type": "error", "code": "bad_message"}
        assert g.stt.heard == [2 * len(SECOND)]

    run(scenario)


def test_load_failure_is_reported_and_retried():
    async def scenario(g):
        g.stt.fail = True
        async with g.listen() as ws:
            assert await ws.receive_json() == {"type": "error", "code": "model_unavailable"}
        assert (await g.health())["models"]["stt"] == "failed"
        g.stt.fail = False
        async with g.listen() as ws:
            assert await ws.receive_json() == {"type": "ready"}

    run(scenario)


def test_tts_streams_pcm_with_numbers_spelled_out():
    async def scenario(g):
        response = await g.say("010 번호예요")
        assert response.status == 200
        assert response.headers["X-Sample-Rate"] == "24000"
        assert await response.read() == b"\x00\x00\x01\x00\x02\x00"
        assert g.tts.spoken == ["공일공 번호예요"]
        assert g.tts.loads == 1

    run(scenario)


def test_tts_rejects_bad_input():
    async def scenario(g):
        for body in [{}, {"session": "a", "text": " "}, {"session": "a b", "text": "네"}, {"session": "a", "text": "가" * 1001}]:
            assert (await g.client.post("/v1/tts", json=body, headers=AUTH)).status == 400
        assert (await g.say("네", voice="other")).status == 400

    run(scenario)


def test_tts_failure_is_an_error_status_or_a_broken_stream():
    async def scenario(g):
        g.tts.fail_after = 0
        assert (await g.say("네")).status == 500
        g.tts.fail_after = 1
        response = await g.say("네")
        with pytest.raises(ClientPayloadError):
            await response.read()
        assert (await g.health())["sessions"] == 0

    run(scenario)


def test_sessions_over_the_limit_get_429():
    async def scenario(g):
        async with g.listen("call-1") as ws:
            await ws.receive_json()
            with pytest.raises(WSServerHandshakeError) as refused:
                await g.listen("call-2")
            assert refused.value.status == 429
            assert (await g.say("네", session="call-2")).status == 429
            # 같은 통화의 합성은 자리를 더 쓰지 않는다.
            same = await g.say("네", session="call-1")
            assert same.status == 200
            await same.read()  # 본문을 다 받기 전에는 합성도 call-1 자리를 쥐고 있다.
        async with g.listen("call-2") as ws:
            assert await ws.receive_json() == {"type": "ready"}

    run(scenario)


def test_dictation_takes_at_most_two_slots():
    async def scenario(g):
        async with g.listen("dict:1") as one, g.listen("dict:2") as two:
            await one.receive_json()
            await two.receive_json()
            with pytest.raises(WSServerHandshakeError) as refused:
                await g.listen("dict:3")
            assert refused.value.status == 429
            # 남은 자리는 통화가 쓴다.
            async with g.listen("call-1") as call:
                assert await call.receive_json() == {"type": "ready"}

    run(scenario, max_sessions=4)


def test_the_slot_is_free_once_the_client_sees_the_call_end(monkeypatch):
    close = web.WebSocketResponse.close
    hold = []

    async def slow_close(self, **kwargs):
        # 닫기 응답은 나갔는데 처리기가 아직 안 끝난 상태를 붙잡아 둔다.
        closed = await close(self, **kwargs)
        try:
            await hold[0].wait()
        except asyncio.CancelledError:
            await hold[0].wait()
            raise
        return closed

    monkeypatch.setattr(web.WebSocketResponse, "close", slow_close)

    async def scenario(g):
        hold.append(asyncio.Event())
        async with g.listen("call-1") as ws:
            await ws.receive_json()
        async with g.listen("call-2") as ws:
            assert await ws.receive_json() == {"type": "ready"}
            hold[0].set()

    run(scenario)


def test_models_unload_ten_minutes_after_the_last_call():
    async def scenario(g):
        async with g.listen() as ws:
            await ws.receive_json()
            await (await g.say("네")).read()
            g.clock.now = 10_000
            assert await g.models.unload_if_idle(1) == []
        # 마지막 통화가 끝난 때부터 센다.
        g.clock.now += 599
        assert await g.models.unload_if_idle(0) == []
        g.clock.now += 1
        assert await g.models.unload_if_idle(0) == ["stt", "tts"]
        assert (g.stt.unloads, g.tts.unloads) == (1, 1)
        async with g.listen() as ws:
            assert await ws.receive_json() == {"type": "ready"}
        assert g.stt.loads == 2

    run(scenario)


def test_logs_carry_no_speech(caplog):
    caplog.set_level(logging.DEBUG)

    async def scenario(g):
        async with g.listen() as ws:
            await ws.receive_json()
            await ws.send_bytes(SECOND)
            await ws.send_json({"type": "end"})
            await ws.receive_json()
        await (await g.say("말할 비밀")).read()
        g.tts.fail_after = 0
        await g.say("말할 비밀")

    run(scenario)
    assert "stt session=call-1" in caplog.text
    assert "비밀" not in caplog.text
    assert TOKEN not in caplog.text


def test_stt_marks_sound_that_is_not_speech():
    async def scenario(g):
        g.stt.transcribe = lambda pcm, lang: None
        async with g.listen() as ws:
            await ws.receive_json()
            await ws.send_bytes(SECOND)
            await ws.send_json({"type": "end"})
            assert await ws.receive_json() == {"type": "final", "text": "", "noSpeech": True}

    run(scenario)


def test_dictation_sends_partial_text_and_commits_what_is_older_than_30_seconds(caplog):
    async def scenario(g):
        g.stt.transcribe = lambda pcm, lang: g.stt.heard.append(len(pcm)) or f"{len(pcm) // len(SECOND)}초"
        async with g.listen("dict:p&partial=1") as ws:
            assert await ws.receive_json() == {"type": "ready"}
            await ws.send_bytes(SECOND)
            assert await ws.receive_json() == {"type": "partial", "text": "1초"}
            await ws.send_bytes(SECOND * 30)
            partial = await ws.receive_json()
            await ws.send_json({"type": "end"})
            final = await ws.receive_json()
        # 30초를 넘긴 앞부분은 한 번만 적고, 어느 것도 30초를 넘지 않는다.
        assert max(g.stt.heard) <= len(SECOND) * 30
        assert partial["type"] == "partial" and len(partial["text"].split()) == 2
        assert final == {"type": "final", "text": partial["text"]}

    with caplog.at_level(logging.INFO, logger="pickle_voice"):
        run(scenario)
    assert "초" not in caplog.text


def test_health_says_dictation_can_stream_and_calls_get_no_partials():
    async def scenario(g):
        assert (await g.health())["dictationStream"] is True
        async with g.listen("call-1&partial=1") as ws:
            await ws.receive_json()
            await ws.send_bytes(SECOND * 2)
            await ws.send_json({"type": "end"})
            assert (await ws.receive_json())["type"] == "final"

    run(scenario)
