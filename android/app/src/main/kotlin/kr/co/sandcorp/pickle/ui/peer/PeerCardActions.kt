package kr.co.sandcorp.pickle.ui.peer

/** 피클끼리 대화 카드의 단추(`answerPeer`·`openPeer`). */
data class PeerCardActions(
    val onAnswer: (proposalId: String, version: Int, approve: Boolean) -> Unit = { _, _, _ -> },
    val onOpen: (errandId: String) -> Unit = {},
)
