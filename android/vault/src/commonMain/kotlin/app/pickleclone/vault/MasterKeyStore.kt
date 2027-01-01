package app.pickleclone.vault

/** MK 를 사용자 id 별로 둔다. 로그아웃해도 남고, 다른 계정은 그 키를 읽지 않는다. */
interface MasterKeyStore {
    /** 이 기기에 그 사용자의 키가 없거나 더는 풀 수 없으면 `null`. 받은 배열은 쓰고 `fill(0)` 한다. */
    fun load(userId: String): ByteArray?

    fun save(userId: String, masterKey: ByteArray)

    fun delete(userId: String)

    /** 이 기기에 그 사용자의 키는 없고 다른 계정의 키만 있다. */
    fun holdsOnlyOthers(userId: String): Boolean = false

    /** 사본을 같은 계정의 기기들이 함께 쓰는가. 다른 기기에서 만든 키가 늦게 올 수 있다. */
    val synced: Boolean get() = false

    /** 함께 쓰는 사본. [load] 의 키가 서버의 것과 다를 때 본다. */
    fun syncedCopy(userId: String): ByteArray? = null

    /** 이 기기의 키가 서버의 키임을 확인했다. 함께 쓰는 사본은 이때 둔다. */
    fun confirm(userId: String) {}
}

/** 기기 밖으로 나가지 않는 키로 감싼다. `aad` 가 다르면 풀리지 않는다. */
interface KeyWrapper {
    fun wrap(plaintext: ByteArray, aad: ByteArray): ByteArray

    fun unwrap(wrapped: ByteArray, aad: ByteArray): ByteArray
}
