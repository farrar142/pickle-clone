package kr.co.sandcorp.pickle.ui.peer

/** 피클끼리 대화 카드의 단추(`answerPeer`·`openPeer`). */
data class PeerCardActions(
    val onAnswer: (proposalId: String, version: Int, approve: Boolean) -> Unit = { _, _, _ -> },
    val onOpen: (errandId: String) -> Unit = {},
)

/** 다른 화면(연락처 탭·연락처 상세)이 「추가 대화」·용건 화면을 여는 자리. */
data class PeerNav(
    val openInbox: () -> Unit = {},
    val openErrand: (errandId: String) -> Unit = {},
)

val LocalPeerNav = androidx.compose.runtime.staticCompositionLocalOf { PeerNav() }
