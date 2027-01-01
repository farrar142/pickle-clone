package app.pickleclone.vault

import app.pickleclone.storage.AppStorage
import app.pickleclone.storage.FileStore
import app.pickleclone.storage.GenericPassword
import kotlin.io.encoding.Base64

/**
 * 보관함 MK 를 Keychain 의 봉인 키로 감싸 사용자 id 별로 둔다. 파일은 백업에서 빠지고 앱을 지우면 함께 지워진다.
 * 사용자 id 를 AAD 로 묶어, 다른 계정 자리에 옮긴 값은 열지 않는다. MK 평문은 바이트 배열로만 다룬다.
 */
class IosMasterKeyStore(private val file: FileStore, private val wrapper: KeyWrapper) : MasterKeyStore {
    constructor(storage: AppStorage) : this(storage.file("pickle_vault_keys"), ChaChaKeyWrapper(storage::boxKey))

    override fun load(userId: String): ByteArray? {
        val stored = file.get(userId) ?: return null
        return try {
            wrapper.unwrap(Base64.decode(stored), aad(userId))
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: VaultCryptoException) {
            null
        }
    }

    override fun holdsOnlyOthers(userId: String): Boolean = file.get(userId) == null && !file.isEmpty()

    override fun save(userId: String, masterKey: ByteArray) {
        require(userId.isNotEmpty() && masterKey.size == AccountKeys.MASTER_KEY_BYTES)
        file.edit(mapOf(userId to Base64.encode(wrapper.wrap(masterKey, aad(userId)))))
    }

    override fun delete(userId: String) = file.edit(mapOf(userId to null))

    private fun aad(userId: String): ByteArray = "pickle.vault.v1.master-key\n$userId".encodeToByteArray()
}

/** iCloud Keychain 의 키 사본. 늘 종단 간 암호화된다. */
class ICloudBlockStore : BlockStore {
    private fun item(key: String) = GenericPassword(SYNC_SERVICE, key, synced = true)

    override fun get(key: String): ByteArray? = item(key).read()

    override fun put(key: String, bytes: ByteArray, cloud: Boolean) = if (cloud) item(key).write(bytes) else item(key).delete()

    override fun remove(key: String) = item(key).delete()

    override fun isEndToEndEncrypted() = true

    private companion object {
        const val SYNC_SERVICE = "app.pickleclone.vault.sync"
    }
}

/** 다시 로그인하러 브라우저에 다녀오는 사이 앱이 죽어도 이어 가게 디스크에 둔다. 비밀은 없다. */
class IosPendingKeyStore(private val file: FileStore) : PendingKeyStore {
    constructor(storage: AppStorage) : this(storage.file("pickle_vault_ui"))

    override var pending: PendingKey?
        get() {
            val (userId, at, receive) = file.getAll(listOf(USER, AT, RECEIVE))
            return userId?.let { PendingKey(it, at?.toLongOrNull() ?: 0, receive == "true") }
        }
        set(value) = file.edit(mapOf(USER to value?.userId, AT to value?.atMs?.toString(), RECEIVE to value?.receive?.toString()))

    private companion object {
        const val USER = "userId"
        const val AT = "atMs"
        const val RECEIVE = "receive"
    }
}
