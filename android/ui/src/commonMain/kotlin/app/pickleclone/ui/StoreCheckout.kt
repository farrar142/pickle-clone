package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf

/** 앱 스토어의 구매 창(티켓 단건 결제). 안드로이드는 Play 결제, 아이폰은 Swift 의 StoreKit 이다. */
interface StoreCheckout {
    /** 서버에 알리는 플랫폼. `android` 또는 `ios`. */
    val platform: String

    /** 구매 창을 열고 주문 id 를 실어 보낸다. 취소·실패·결제 대기면 [done] 에 null. */
    fun buy(productId: String, orderId: String, done: (StoreBought?) -> Unit)

    /** 결제됐지만 아직 끝내지 않은 구매(앱이 꺼진 사이 등). */
    fun unfinished(done: (List<StoreBought>) -> Unit)

    /** 서버가 확인한 구매를 끝낸다(소모). */
    fun finish(receipt: String)
}

/** [receipt] 는 서버가 스토어에 물어볼 값이다. */
data class StoreBought(val receipt: String, val productId: String)

val LocalStoreCheckout = staticCompositionLocalOf<StoreCheckout?> { null }
