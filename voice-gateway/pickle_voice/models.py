"""모델 올리기·내리기. 모델을 만지는 일은 모두 한 스레드에서 돈다(mlx)."""

import asyncio
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Callable

log = logging.getLogger("pickle_voice")


class LoadFailed(Exception):
    pass


class Models:
    def __init__(self, engines: dict, idle_seconds: float, clock: Callable[[], float] = time.monotonic):
        self.engines = engines  # 이름 → load()/unload() 가 있는 것
        self.idle_seconds = idle_seconds
        self.clock = clock
        self.state = {name: "unloaded" for name in engines}
        self._loading: dict[str, asyncio.Task] = {}
        self._last_used = clock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx")
        self._waiting = 0

    @property
    def busy(self) -> bool:
        """뒤로 미루면 안 되는 일이 돌거나 기다린다."""
        return self._waiting > 0

    async def run(self, fn, *args, background: bool = False):
        """`background` 는 건너뛰어도 되는 일(받아쓰기의 중간 글)이다."""
        self._waiting += not background
        try:
            return await asyncio.get_running_loop().run_in_executor(self.executor, fn, *args)
        finally:
            self._waiting -= not background

    def touch(self) -> None:
        self._last_used = self.clock()

    def request(self, name: str) -> None:
        """올리기를 시작만 한다."""
        self.touch()
        if self.state[name] not in ("loaded", "loading"):
            self.state[name] = "loading"
            self._loading[name] = asyncio.create_task(self._load(name))

    async def ensure(self, name: str) -> None:
        self.request(name)
        if self.state[name] == "loading":
            # 기다리던 요청이 끊겨도 올리기는 계속한다.
            await asyncio.shield(self._loading[name])
        if self.state[name] != "loaded":
            raise LoadFailed(name)

    async def _load(self, name: str) -> None:
        started = self.clock()
        try:
            await self.run(self.engines[name].load)
        except Exception as error:
            self.state[name] = "failed"
            log.error("load model=%s failed=%s", name, type(error).__name__)
            return
        self.state[name] = "loaded"
        self.touch()
        log.info("load model=%s ms=%d", name, (self.clock() - started) * 1000)

    async def unload_if_idle(self, sessions: int) -> list[str]:
        if sessions or self.clock() - self._last_used < self.idle_seconds:
            return []
        names = [name for name, state in self.state.items() if state == "loaded"]
        # 먼저 표시한다: 그 뒤에 온 올리기는 같은 스레드에서 내리기 다음에 돈다.
        for name in names:
            self.state[name] = "unloaded"
        for name in names:
            await self.run(self.engines[name].unload)
            log.info("unload model=%s", name)
        return names

    def close(self) -> None:
        self.executor.shutdown(wait=False, cancel_futures=True)
