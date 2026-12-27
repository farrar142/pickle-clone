package app.pickleclone.vault

import kotlin.concurrent.Volatile

enum class VaultError {
    Network,
    /** 서버·노드가 거절했거나 답을 확인하지 못했다. */
    Failed,
    /** 이 기기의 키를 만들거나 읽지 못했다. 다시 해 볼 수 있다. */
    Device,
    /** 이 기기의 키가 없거나 서버의 키와 다르다. */
    NoKey,
    /** 키를 바꾸려면 다시 로그인해야 한다. */
    Reauth,
    /** 사용자가 넣은 값이 저장할 수 있는 꼴이 아니다. */
    Invalid,
    /** 접근이 꺼져 있다. 켜고 다시 한다. */
    AccessOff,
    /** 번호와 유효기간이 같은 카드를 이미 저장했다. */
    CardExists,
    /** 입력 카드의 답을 보냈으나 카드가 먼저 닫혀 있었다. */
    NotApplied,
}

/** 서버 키와 이 기기 키를 맞춰 본 것(명세 §2 「키 설정 화면」). */
enum class KeyState { NoServerKey, Mismatch, Ready }

sealed interface VaultResult<out T> {
    data class Ok<T>(val value: T) : VaultResult<T>

    data class Failed(val error: VaultError) : VaultResult<Nothing>
}

/** 연결에 실어 보내는 암호화 기록과 그 서명. */
class SealedConnection(val record: VaultRecord, val bind: String)

/** 「새 키 만들기」를 확인한 사람. 다시 로그인하고 돌아오면 이어서 만든다. */
data class PendingKey(val userId: String, val atMs: Long)

/** 키를 만들면 무엇을 지키게 되는가. */
enum class SetupSubject { LOGIN, CARD, SECRET }

/** 입력칸에서 받은 카드. 로그·오류 글에 값이 나오지 않는다. */
class CardInput(val number: String, val expiry: String, val cvc: String, val holder: String) {
    override fun toString(): String = "CardInput"
}

interface PendingKeyStore {
    var pending: PendingKey?
}

class MemoryPendingKeyStore : PendingKeyStore {
    @Volatile override var pending: PendingKey? = null
}

/** 확인한 지 이 시간이 지나면 잊는다: 로그인을 그만둔 사람의 키를 뒤늦게 바꾸지 않는다. */
const val PENDING_KEY_MS = 10 * 60_000L
