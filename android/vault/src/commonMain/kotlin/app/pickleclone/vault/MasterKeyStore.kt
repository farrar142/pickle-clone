package app.pickleclone.vault

/** MK 를 사용자 id 별로 둔다. 로그아웃해도 남고, 다른 계정은 그 키를 읽지 않는다. */
interface MasterKeyStore {
    /** 이 기기에 그 사용자의 키가 없거나 더는 풀 수 없으면 `null`. 받은 배열은 쓰고 `fill(0)` 한다. */
    fun load(userId: String): ByteArray?

    fun save(userId: String, masterKey: ByteArray)

    fun delete(userId: String)
}

/** 기기 밖으로 나가지 않는 키로 감싼다. `aad` 가 다르면 풀리지 않는다. */
interface KeyWrapper {
    fun wrap(plaintext: ByteArray, aad: ByteArray): ByteArray

    fun unwrap(wrapped: ByteArray, aad: ByteArray): ByteArray
}
