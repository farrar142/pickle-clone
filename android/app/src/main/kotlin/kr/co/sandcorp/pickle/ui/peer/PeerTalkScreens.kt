package kr.co.sandcorp.pickle.ui.peer

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import kr.co.sandcorp.pickle.protocol.ApiResult

/**
 * 연락처 탭에서 여는 대화 화면. 「앱 대화」(#426)가 채워 `LocalPeerTalkScreens` 로 넣는다.
 * 비어 있으면 그 줄은 눌리지 않는다. 화면은 탭 막대 위의 자리를 다 쓰고 뒤로 가기는 `onBack` 이다.
 */
class PeerTalkScreens(
    /** 추가 대화. */
    val inbox: (@Composable (onBack: () -> Unit) -> Unit)? = null,
    /** 용건. */
    val errand: (@Composable (errandId: String, onBack: () -> Unit) -> Unit)? = null,
    /** 추가 대화에 와 있는 용건 ID. */
    val requests: (suspend () -> ApiResult<List<String>>)? = null,
)

val LocalPeerTalkScreens = staticCompositionLocalOf { PeerTalkScreens() }
