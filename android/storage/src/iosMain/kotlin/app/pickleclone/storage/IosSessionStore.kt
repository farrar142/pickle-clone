package app.pickleclone.storage

import app.pickleclone.protocol.SessionStore
import app.pickleclone.protocol.StoredSession
import platform.Foundation.NSUUID

/**
 * 세션을 파일에 두되 값은 모두 [SecretBox] 로 봉인해서 쓴다. 열 수 없는 값을 만나면 전부 지우고 로그아웃 상태로 시작한다.
 * Keychain 을 읽지 못해 [SecretBox] 가 던지면 지우지 않고 그대로 던진다.
 *
 * 자주 바뀌는 토큰과 큰 캐시는 다른 파일이다. 세션을 쓰지 못하면 던지고, 캐시를 쓰지 못하면 캐시 파일을 버린다.
 */
class IosSessionStore(
    private val file: FileStore,
    private val cache: FileStore,
    private val box: SecretBox,
) : SessionStore {
    constructor(storage: AppStorage) : this(storage.file(FILE), storage.file(CACHE_FILE), storage.box)

    private fun read(key: String): String? = file.get(key)?.let(box::open)

    private fun write(key: String, value: String?) = file.edit(mapOf(key to value?.let(box::seal)))

    private fun readCache(key: String): String? = cache.get(key)?.let(box::open)

    private fun writeCache(changes: () -> Map<String, String?>) {
        runCatching { cache.edit(changes()) }.onFailure { cache.drop() }
    }

    private fun writeCache(key: String, value: String?) = writeCache { mapOf(key to value?.let(box::seal)) }

    override fun load(): StoredSession? {
        val raw = file.getAll(listOf(ACCESS, REFRESH, USER))
        if (raw.all { it == null }) return null
        val opened = raw.map { it?.let(box::open) }
        if (opened.any { it == null }) {
            file.clear()
            cache.drop()
            return null
        }
        return StoredSession(opened[0]!!, opened[1]!!, opened[2]!!)
    }

    override fun save(session: StoredSession) =
        file.edit(mapOf(ACCESS to box.seal(session.accessToken), REFRESH to box.seal(session.refreshToken), USER to box.seal(session.userId)))

    override fun signedInBefore(): Boolean = file.get(SIGNED_IN) != null

    override fun clear() {
        if (file.get(ACCESS) != null) file.edit(mapOf(SIGNED_IN to "1"))
        writeCache { listOf(ARCHIVE, CHAT, DRAFT, READ_SEQ).associateWith { null } }
        file.edit(listOf(ACCESS, REFRESH, USER, READY, LOOK, NAVER_SETUP).associateWith { null })
    }

    override fun signedOutBy(): String? = read(SIGNED_OUT_BY)

    override fun setSignedOutBy(code: String?) = write(SIGNED_OUT_BY, code)

    override fun wipe() {
        val device = deviceId()
        cache.drop()
        file.clear()
        write(DEVICE, device)
    }

    override fun trustToken(server: String): String? = read(TRUST + server)

    override fun setTrustToken(server: String, token: String) = write(TRUST + server, token)

    override fun pendingVerifier(): String? = read(VERIFIER)

    override fun setPendingVerifier(verifier: String?) = write(VERIFIER, verifier)

    override fun connectVerifier(): String? = read(CONNECT_VERIFIER)

    override fun setConnectVerifier(verifier: String?) = write(CONNECT_VERIFIER, verifier)

    override fun naverSetup(): String? = read(NAVER_SETUP)

    override fun setNaverSetup(value: String?) = write(NAVER_SETUP, value)

    override fun pendingContact(): String? = read(CONTACT)

    override fun setPendingContact(contactId: String?) = write(CONTACT, contactId)

    override fun waitlistToken(): String? = read(WAITLIST)

    override fun setWaitlistToken(token: String?) = write(WAITLIST, token)

    override fun pendingInvite(): String? = read(INVITE)

    override fun setPendingInvite(code: String?) = write(INVITE, code)

    override fun readyPickleName(): String? = read(READY)

    override fun setReadyPickleName(name: String?) = write(READY, name)

    override fun pickleLookCache(): String? = read(LOOK)

    override fun setPickleLookCache(json: String?) = write(LOOK, json)

    override fun archiveCache(): String? = readCache(ARCHIVE)

    override fun setArchiveCache(json: String?) = writeCache(ARCHIVE, json)

    override fun chatCache(): String? = readCache(CHAT)

    override fun setChatCache(json: String?) = writeCache(CHAT, json)

    override fun chatDraft(): String? = readCache(DRAFT)

    override fun setChatDraft(text: String?) = writeCache(DRAFT, text)

    override fun chatReadSeq(): String? = readCache(READ_SEQ)

    override fun setChatReadSeq(seq: String?) = writeCache(READ_SEQ, seq)

    override fun bundleCache(): String? = readCache(BUNDLES)

    override fun setBundleCache(json: String?) = writeCache(BUNDLES, json)

    override fun deviceId(): String = read(DEVICE) ?: NSUUID().UUIDString.lowercase().also { write(DEVICE, it) }

    private companion object {
        const val FILE = "pickle_session"
        const val CACHE_FILE = "pickle_cache"
        const val SIGNED_IN = "signed_in_before"
        const val ACCESS = "access"
        const val REFRESH = "refresh"
        const val USER = "user"
        const val TRUST = "trust:"
        const val VERIFIER = "verifier"
        const val CONNECT_VERIFIER = "connect_verifier"
        const val NAVER_SETUP = "naver_setup"
        const val DEVICE = "device"
        const val READY = "ready_pickle"
        const val SIGNED_OUT_BY = "signed_out_by"
        const val LOOK = "pickle_look"
        const val ARCHIVE = "archive_cache"
        const val CHAT = "chat_cache"
        const val BUNDLES = "bundle_cache"
        const val DRAFT = "chat_draft"
        const val READ_SEQ = "chat_read_seq"
        const val CONTACT = "pending_contact"
        const val WAITLIST = "waitlist_token"
        const val INVITE = "pending_invite"
    }
}
