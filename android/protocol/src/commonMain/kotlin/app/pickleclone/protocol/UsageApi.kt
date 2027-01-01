package app.pickleclone.protocol

import io.ktor.http.HttpMethod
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
    val halfTickets: Int = 0,
    /** 주·월·년 한도에 닿았으면 `week`·`month`·`year`. */
    val period: String? = null,
    /** 낸 후기 링크의 상태: `pending`·`granted`·`rejected`. */
    val review: String? = null,
) {
    /** 새 일을 시작할 수 없다. 자동 사용을 켰고 티켓이 남았으면 시작할 때 서버가 쓴다. 주·월·년 한도는 티켓으로 풀리지 않는다. */
    val blocked: Boolean get() = enabled && exhausted && !(period == null && auto && (tickets > 0 || halfTickets > 0))

    companion object {
        /** 친구가 이 수가 되면 티켓을 준다. */
        const val FRIENDS_GOAL = 3
    }
}

@Serializable
private data class TicketUseRequest(val key: String, val have: Int?, val kind: String)

/** `GET /v1/usage/shop`. */
@Serializable
data class TicketShop(val items: List<TicketPrice> = emptyList())

@Serializable
data class TicketPrice(val kind: String, val price: Int)

/** `POST /v1/usage/purchases`. [url] 이 있으면 거기서, [productId] 가 있으면 앱의 구매 창에서 결제를 마친다. */
@Serializable
data class TicketPurchase(val status: String = "", val url: String? = null, val id: String = "", val productId: String? = null)

@Serializable
private data class TicketPurchaseRequest(val kind: String, val key: String, val platform: String?)

@Serializable
private data class TicketReceiptRequest(val platform: String, val receipt: String, val productId: String)

/** 영수증 확인의 답. `paid`·`refunded` 면 구매를 끝낸다. */
@Serializable
data class TicketReceipt(val status: String = "", /** false 면 다른 계정의 주문이다. */ val mine: Boolean = true)

@Serializable
private data class ReviewRequest(val url: String)

@Serializable
private data class TicketAutoRequest(val auto: Boolean)

suspend fun PickleApi.usage(accessToken: String): ApiResult<UsageState> =
    get("v1/usage", accessToken) { WireJson.decodeFromString<UsageState>(it) }

/** 같은 [key] 로 다시 불러도 한 장만 준다. [have] 는 누른 화면이 본 장수라, 다른 기기가 먼저 썼으면 더 쓰지 않는다. */
suspend fun PickleApi.useTicket(accessToken: String, key: String, have: Int?, kind: String = "full"): ApiResult<UsageState> =
    post("v1/usage/tickets/use", WireJson.encodeToString(TicketUseRequest(key, have, kind)), accessToken) { WireJson.decodeFromString<UsageState>(it) }

suspend fun PickleApi.setTicketAuto(accessToken: String, auto: Boolean): ApiResult<UsageState> =
    put("v1/usage/auto", WireJson.encodeToString(TicketAutoRequest(auto)), accessToken) { WireJson.decodeFromString<UsageState>(it) }

/** 스토어 결제가 없는 서버는 404 다. */
suspend fun PickleApi.ticketShop(accessToken: String, platform: String? = null): ApiResult<TicketShop> {
    // 경로에 `?` 를 붙이면 경로의 글자로 부호화돼 404 가 된다.
    val url = endpoint("v1/usage/shop", query = if (platform == null) emptyMap() else mapOf("platform" to platform))
    return call(HttpMethod.Get, url, accessToken) { WireJson.decodeFromString<TicketShop>(it) }
}

/** 같은 [key] 로는 주문이 하나다. */
suspend fun PickleApi.buyTicket(accessToken: String, kind: String, key: String, platform: String? = null): ApiResult<TicketPurchase> =
    post("v1/usage/purchases", WireJson.encodeToString(TicketPurchaseRequest(kind, key, platform)), accessToken) { WireJson.decodeFromString<TicketPurchase>(it) }

suspend fun PickleApi.confirmTicket(accessToken: String, platform: String, receipt: String, productId: String): ApiResult<TicketReceipt> =
    post("v1/usage/purchases/receipt", WireJson.encodeToString(TicketReceiptRequest(platform, receipt, productId)), accessToken) { WireJson.decodeFromString<TicketReceipt>(it) }

suspend fun PickleApi.submitReview(accessToken: String, url: String): ApiResult<UsageState> =
    post("v1/usage/reviews", WireJson.encodeToString(ReviewRequest(url)), accessToken) { WireJson.decodeFromString<UsageState>(it) }
