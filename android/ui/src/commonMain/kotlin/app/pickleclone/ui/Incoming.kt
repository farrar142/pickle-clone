package app.pickleclone.ui

import kotlinx.coroutines.flow.StateFlow
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.protocol.PickSource

/** 앱 밖에서 들어온 것: `pickle://` 주소, 다른 앱의 공유, 기본 어시스턴트(명세 21 §16.30). */
sealed interface Incoming {
    data object Chat : Incoming

    /** 누른 사람에게 물은 뒤에 건다. */
    data object Call : Incoming

    data object Account : Incoming

    /** 입력칸과 첨부에 채운다. 보내는 것은 사용자가 누른다. */
    class Draft(val text: String, val files: List<PickSource> = emptyList()) : Incoming
}

class IncomingUi(val pending: StateFlow<Incoming?>, val consumed: (Incoming) -> Unit)

val LocalIncoming = staticCompositionLocalOf<IncomingUi?> { null }
