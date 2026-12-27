package app.pickleclone.storage

import app.pickleclone.protocol.SessionStore
import app.pickleclone.protocol.StoredSession
import platform.Foundation.NSUUID

/**
 * 세션을 파일에 두되 값은 모두 [SecretBox] 로 봉인해서 쓴다. 열 수 없는 값을 만나면 전부 지우고 로그아웃 상태로 시작한다.
 * Keychain 을 읽지 못해 [SecretBox] 가 던지면 지우지 않고 그대로 던진다.
 */
class IosSessionStore(
    private val file: FileStore,
    private val box: SecretBox,
) : SessionStore {
    constructor(storage: AppStorage) : this(storage.file(FILE), storage.box)

    private fun read(key: String): String? = file.get(key)?.let(box::open)

    private fun write(key: String, value: String?) = file.edit(mapOf(key to value?.let(box::seal)))

    override fun load(): StoredSession? {
        val raw = listOf(ACCESS, REFRESH, USER).map(file::get)
        if (raw.all { it == null }) return null
        val opened = raw.map { it?.let(box::open) }
        if (opened.any { it == null }) {
            file.clear()
            return null
        }
        return StoredSession(opened[0]!!, opened[1]!!, opened[2]!!)
    }

    override fun save(session: StoredSession) =
        file.edit(mapOf(ACCESS to box.seal(session.accessToken), REFRESH to box.seal(session.refreshToken), USER to box.seal(session.userId)))

    override fun clear() = file.edit(listOf(ACCESS, REFRESH, USER, READY, ARCHIVE, CHAT).associateWith { null })

    override fun trustToken(server: String): String? = read(TRUST + server)

    override fun setTrustToken(server: String, token: String) = write(TRUST + server, token)

    override fun pendingVerifier(): String? = read(VERIFIER)

    override fun setPendingVerifier(verifier: String?) = write(VERIFIER, verifier)

    override fun connectVerifier(): String? = read(CONNECT_VERIFIER)

    override fun setConnectVerifier(verifier: String?) = write(CONNECT_VERIFIER, verifier)

    override fun pendingContact(): String? = read(CONTACT)

    override fun setPendingContact(contactId: String?) = write(CONTACT, contactId)

    override fun pendingInvite(): String? = read(INVITE)

    override fun setPendingInvite(code: String?) = write(INVITE, code)

    override fun readyPickleName(): String? = read(READY)

    override fun setReadyPickleName(name: String?) = write(READY, name)

    override fun archiveCache(): String? = read(ARCHIVE)

    override fun setArchiveCache(json: String?) = write(ARCHIVE, json)

    override fun chatCache(): String? = read(CHAT)

    override fun setChatCache(json: String?) = write(CHAT, json)

    override fun bundleCache(): String? = read(BUNDLES)

    override fun setBundleCache(json: String?) = write(BUNDLES, json)

    override fun deviceId(): String = read(DEVICE) ?: NSUUID().UUIDString.lowercase().also { write(DEVICE, it) }

    private companion object {
        const val FILE = "pickle_session"
        const val ACCESS = "access"
        const val REFRESH = "refresh"
        const val USER = "user"
        const val TRUST = "trust:"
        const val VERIFIER = "verifier"
        const val CONNECT_VERIFIER = "connect_verifier"
        const val DEVICE = "device"
        const val READY = "ready_pickle"
        const val ARCHIVE = "archive_cache"
        const val CHAT = "chat_cache"
        const val BUNDLES = "bundle_cache"
        const val CONTACT = "pending_contact"
        const val INVITE = "pending_invite"
    }
}
