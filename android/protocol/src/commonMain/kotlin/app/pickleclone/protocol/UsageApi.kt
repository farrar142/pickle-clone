package app.pickleclone.protocol

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

// 타입은 서버의 `packages/protocol/src/usage.ts` 를 따른다(명세 21 §3).

/** `GET /v1/usage`. [result] 는 티켓을 쓴 답에만 있다(`used`·`unused`·`no_ticket`·`disabled`). */
@Serializable
data class UsageState(
    val enabled: Boolean = false,
    val percent: Int = 0,
    val resetAt: String = "",
    val exhausted: Boolean = false,
    val tickets: Int = 0,
    val auto: Boolean = false,
    val friends: Int? = null,
    val result: String? = null,
) {
    /** 새 일을 시작할 수 없다. 자동 사용을 켰고 티켓이 남았으면 시작할 때 서버가 쓴다. */
    val blocked: Boolean get() = enabled && exhausted && !(auto && tickets > 0)

    companion object {
        /** 친구가 이 수가 되면 티켓을 준다. */
        const val FRIENDS_GOAL = 3
    }
}

@Serializable
private data class TicketUseRequest(val key: String, val have: Int?)

@Serializable
private data class TicketAutoRequest(val auto: Boolean)

suspend fun PickleApi.usage(accessToken: String): ApiResult<UsageState> =
    get("v1/usage", accessToken) { WireJson.decodeFromString<UsageState>(it) }

/** 같은 [key] 로 다시 불러도 한 장만 준다. [have] 는 누른 화면이 본 장수라, 다른 기기가 먼저 썼으면 더 쓰지 않는다. */
suspend fun PickleApi.useTicket(accessToken: String, key: String, have: Int?): ApiResult<UsageState> =
    post("v1/usage/tickets/use", WireJson.encodeToString(TicketUseRequest(key, have)), accessToken) { WireJson.decodeFromString<UsageState>(it) }

suspend fun PickleApi.setTicketAuto(accessToken: String, auto: Boolean): ApiResult<UsageState> =
    put("v1/usage/auto", WireJson.encodeToString(TicketAutoRequest(auto)), accessToken) { WireJson.decodeFromString<UsageState>(it) }
