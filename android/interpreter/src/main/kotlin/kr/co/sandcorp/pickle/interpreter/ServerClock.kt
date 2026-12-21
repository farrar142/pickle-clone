package kr.co.sandcorp.pickle.interpreter

import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * `now` 보정: hello 의 serverTime 과 그때 폰 시계의 차이만큼 폰의 지금을 밀어 서버 시각으로 맞춘다.
 * now = deviceNow + (serverTime - deviceAtHello)
 */
class ServerClock(serverTime: Instant, deviceAtHello: Instant) {
    private val offset: Duration = Duration.between(deviceAtHello, serverTime)

    fun now(deviceNow: Instant): Instant = deviceNow.plus(offset)

    /** 식의 `now` 에 넣는 밀리초가 붙은 ISO 8601 UTC. */
    fun nowString(deviceNow: Instant): String = FORMAT.format(now(deviceNow))

    companion object {
        private val FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)

        fun parse(serverTime: String, deviceAtHello: String) = ServerClock(Instant.parse(serverTime), Instant.parse(deviceAtHello))
    }
}
