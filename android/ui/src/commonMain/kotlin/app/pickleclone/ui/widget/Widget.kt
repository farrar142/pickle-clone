package app.pickleclone.ui.widget

import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.protocol.PickleLook
import app.pickleclone.ui.elapsedMillis
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** 위젯이 읽는 사본. 이름·모습·그림뿐이다. [png] 가 null 이면 위젯의 기본 그림이다. */
interface WidgetSnapshot {
    fun write(name: String, look: PickleLook?, png: ByteArray?)

    /** 로그아웃·계정 삭제. 위젯은 기본 모습과 「피클」이 된다. */
    fun clear()
}

/** 홈 화면에 위젯을 고정하는 요청. */
interface WidgetPin {
    /** false 면 손으로 추가하는 법을 알린다. */
    val supported: Boolean
    fun request()
}

enum class WidgetOpen { Chat, Call }

class WidgetRequest(val open: WidgetOpen, val at: Long)

/** 위젯에서 누른 것. 하나만 두고 새것이 덮는다. 누른 지 [WIDGET_TTL_MS] 가 지나면 버린다. */
class WidgetRequests(private val now: () -> Long = { elapsedMillis() }) {
    private val _pending = MutableStateFlow<WidgetRequest?>(null)
    val pending: StateFlow<WidgetRequest?> = _pending

    fun put(open: WidgetOpen) {
        _pending.value = WidgetRequest(open, now())
    }

    /** 한 번만 쓴다. 덮였거나 늦었으면 null. */
    fun take(request: WidgetRequest): WidgetOpen? {
        if (!_pending.compareAndSet(request, null)) return null
        return request.open.takeIf { now() - request.at <= WIDGET_TTL_MS }
    }

    fun clear() {
        _pending.value = null
    }
}

const val WIDGET_TTL_MS = 30_000L

val LocalWidgetRequests = staticCompositionLocalOf<WidgetRequests?> { null }

/** null 이면 위젯이 없는 플랫폼·빌드다. */
val LocalWidgetPin = staticCompositionLocalOf<WidgetPin?> { null }
