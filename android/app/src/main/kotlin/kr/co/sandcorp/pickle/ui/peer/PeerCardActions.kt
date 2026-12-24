package kr.co.sandcorp.pickle.ui.peer

/** 피클끼리 대화 카드의 단추(`answerPeer`·`openPeer`). */
data class PeerCardActions(
    /** `appointment` 는 약속 확인인지(부탁이면 false), `name` 은 거절이 가는 상대. */
    val onAnswer: (proposalId: String, version: Int, approve: Boolean, appointment: Boolean, name: String) -> Unit = { _, _, _, _, _ -> },
    val onOpen: (errandId: String) -> Unit = {},
    /** 답을 보내는 중인 확인. 그 단추는 다시 눌리지 않는다. */
    val answering: Set<String> = emptySet(),
)
