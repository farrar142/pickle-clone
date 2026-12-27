package app.pickleclone.vault

import app.pickleclone.storage.AppStorage
import app.pickleclone.storage.FileStore
import app.pickleclone.storage.SecretBox
import kotlin.io.encoding.Base64

/**
 * 보관함 MK 를 Keychain 의 봉인 키로 감싸 사용자 id 별로 둔다. 파일은 백업에서 빠지고 앱을 지우면 함께 지워진다.
 * 봉인한 값 안에 사용자 id 를 넣어, 다른 계정 자리에 옮긴 값은 열지 않는다.
 */
class IosMasterKeyStore(private val file: FileStore, private val box: SecretBox) : MasterKeyStore {
    constructor(storage: AppStorage) : this(storage.file("pickle_vault_keys"), storage.box)

    override fun load(userId: String): ByteArray? {
        val opened = file.get(userId)?.let(box::open) ?: return null
        if (opened.substringBeforeLast(SEPARATOR) != userId) return null
        return runCatching { Base64.decode(opened.substringAfterLast(SEPARATOR)) }.getOrNull()
            ?.takeIf { it.size == AccountKeys.MASTER_KEY_BYTES }
    }

    override fun save(userId: String, masterKey: ByteArray) =
        file.edit(mapOf(userId to box.seal("$userId$SEPARATOR${Base64.encode(masterKey)}")))

    override fun delete(userId: String) = file.edit(mapOf(userId to null))

    private companion object {
        const val SEPARATOR = '\n'
    }
}

/** 다시 로그인하러 브라우저에 다녀오는 사이 앱이 죽어도 이어 가게 디스크에 둔다. 비밀은 없다. */
class IosPendingKeyStore(private val file: FileStore) : PendingKeyStore {
    constructor(storage: AppStorage) : this(storage.file("pickle_vault_ui"))

    override var pending: PendingKey?
        get() {
            val (userId, at) = file.getAll(listOf(USER, AT))
            return userId?.let { PendingKey(it, at?.toLongOrNull() ?: 0) }
        }
        set(value) = file.edit(mapOf(USER to value?.userId, AT to value?.atMs?.toString()))

    private companion object {
        const val USER = "userId"
        const val AT = "atMs"
    }
}
