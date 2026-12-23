package kr.co.sandcorp.pickle.call

enum class TransportEvent {
    /** 음성 에이전트가 방에 있다. */
    AgentJoined,
    Reconnecting,
    Reconnected,
    Disconnected,
    /** 오디오 포커스를 잃었다(일반 전화). */
    FocusLost,
}

/** 통화 하나의 소리 연결. 통화마다 새로 만든다. */
interface CallTransport {
    /** 방에 들어가 마이크를 켠다(연습 전화의 전송은 끈 채로). 못 들어가면 던진다. [onEvent] 는 아무 스레드에서나 부른다. */
    suspend fun connect(url: String, token: String, onEvent: (TransportEvent) -> Unit)

    suspend fun setMuted(muted: Boolean)

    fun setSpeaker(on: Boolean)

    /** 여러 번 불러도 된다. */
    fun close()
}
