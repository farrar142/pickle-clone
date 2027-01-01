package app.pickleclone.storage

import android.content.Context
import android.content.SharedPreferences
import app.pickleclone.protocol.SessionStore
import app.pickleclone.protocol.StoredSession
import java.util.UUID

/**
 * 세션을 앱 전용 SharedPreferences 에 두되 값은 모두 [SecretBox] 로 봉인해서 쓴다.
 * 파일은 백업·기기 간 이전에서도 뺀다(`data_extraction_rules.xml`). 옮겨져도 Keystore 키는 따라오지 않아 열 수 없고,
 * 열 수 없는 값을 만나면 전부 지우고 로그아웃 상태로 시작한다.
 */
class SharedPrefsSessionStore(
    private val prefs: SharedPreferences,
    private val box: SecretBox,
) : SessionStore {
    constructor(context: Context, box: SecretBox = keystoreBox()) :
        this(context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE), box)

    private fun read(key: String): String? = prefs.getString(key, null)?.let { box.open(it) }

    private fun SharedPreferences.Editor.write(key: String, value: String) = putString(key, box.seal(value))

    override fun load(): StoredSession? {
        val raw = listOf(ACCESS, REFRESH, USER).map { prefs.getString(it, null) }
        if (raw.all { it == null }) return null
        val opened = raw.map { it?.let(box::open) }
        if (opened.any { it == null }) {
            prefs.edit().clear().apply()
            return null
        }
        return StoredSession(opened[0]!!, opened[1]!!, opened[2]!!)
    }

    override fun save(session: StoredSession) {
        prefs.edit()
            .write(ACCESS, session.accessToken)
            .write(REFRESH, session.refreshToken)
            .write(USER, session.userId)
            .apply()
    }

    override fun signedInBefore(): Boolean = prefs.getBoolean(SIGNED_IN, false)

    override fun clear() {
        if (prefs.contains(ACCESS)) prefs.edit().putBoolean(SIGNED_IN, true).apply()
        prefs.edit().remove(ACCESS).remove(REFRESH).remove(USER).remove(READY).remove(ARCHIVE).remove(CHAT).remove(LOOK).remove(DRAFT).remove(READ_SEQ).remove(NAVER_SETUP).apply()
    }

    override fun signedOutBy(): String? = read(SIGNED_OUT_BY)

    override fun setSignedOutBy(code: String?) {
        prefs.edit().apply { if (code == null) remove(SIGNED_OUT_BY) else write(SIGNED_OUT_BY, code) }.apply()
    }

    override fun wipe() {
        val device = deviceId()
        prefs.edit().clear().apply()
        prefs.edit().write(DEVICE, device).apply()
    }

    override fun trustToken(server: String): String? = read(TRUST + server)

    override fun setTrustToken(server: String, token: String) {
        prefs.edit().write(TRUST + server, token).apply()
    }

    override fun pendingVerifier(): String? = read(VERIFIER)

    override fun setPendingVerifier(verifier: String?) {
        prefs.edit().apply { if (verifier == null) remove(VERIFIER) else write(VERIFIER, verifier) }.apply()
    }

    override fun connectVerifier(): String? = read(CONNECT_VERIFIER)

    override fun setConnectVerifier(verifier: String?) {
        prefs.edit().apply { if (verifier == null) remove(CONNECT_VERIFIER) else write(CONNECT_VERIFIER, verifier) }.apply()
    }

    override fun naverSetup(): String? = read(NAVER_SETUP)

    override fun setNaverSetup(value: String?) {
        prefs.edit().apply { if (value == null) remove(NAVER_SETUP) else write(NAVER_SETUP, value) }.apply()
    }

    override fun pendingContact(): String? = read(CONTACT)

    override fun setPendingContact(contactId: String?) {
        prefs.edit().apply { if (contactId == null) remove(CONTACT) else write(CONTACT, contactId) }.apply()
    }

    override fun waitlistToken(): String? = read(WAITLIST)

    override fun setWaitlistToken(token: String?) {
        prefs.edit().apply { if (token == null) remove(WAITLIST) else write(WAITLIST, token) }.apply()
    }

    override fun pendingInvite(): String? = read(INVITE)

    override fun setPendingInvite(code: String?) {
        prefs.edit().apply { if (code == null) remove(INVITE) else write(INVITE, code) }.apply()
    }

    override fun readyPickleName(): String? = read(READY)

    override fun setReadyPickleName(name: String?) {
        prefs.edit().apply { if (name == null) remove(READY) else write(READY, name) }.apply()
    }

    override fun pickleLookCache(): String? = read(LOOK)

    override fun setPickleLookCache(json: String?) {
        prefs.edit().apply { if (json == null) remove(LOOK) else write(LOOK, json) }.apply()
    }

    override fun archiveCache(): String? = read(ARCHIVE)

    override fun setArchiveCache(json: String?) {
        prefs.edit().apply { if (json == null) remove(ARCHIVE) else write(ARCHIVE, json) }.apply()
    }

    override fun chatCache(): String? = read(CHAT)

    override fun setChatCache(json: String?) {
        prefs.edit().apply { if (json == null) remove(CHAT) else write(CHAT, json) }.apply()
    }

    override fun chatDraft(): String? = read(DRAFT)

    override fun setChatDraft(text: String?) {
        prefs.edit().apply { if (text == null) remove(DRAFT) else write(DRAFT, text) }.apply()
    }

    override fun chatReadSeq(): String? = read(READ_SEQ)

    override fun setChatReadSeq(seq: String?) {
        prefs.edit().apply { if (seq == null) remove(READ_SEQ) else write(READ_SEQ, seq) }.apply()
    }

    override fun bundleCache(): String? = read(BUNDLES)

    override fun setBundleCache(json: String?) {
        prefs.edit().apply { if (json == null) remove(BUNDLES) else write(BUNDLES, json) }.apply()
    }

    override fun deviceId(): String = read(DEVICE) ?: UUID.randomUUID().toString().also { prefs.edit().write(DEVICE, it).apply() }

    companion object {
        const val FILE = "pickle_session"
        private const val SIGNED_IN = "signed_in_before"
        private const val ACCESS = "access"
        private const val REFRESH = "refresh"
        private const val USER = "user"
        private const val TRUST = "trust:"
        private const val VERIFIER = "verifier"
        private const val CONNECT_VERIFIER = "connect_verifier"
        private const val NAVER_SETUP = "naver_setup"
        private const val DEVICE = "device"
        private const val READY = "ready_pickle"
        private const val SIGNED_OUT_BY = "signed_out_by"
        private const val LOOK = "pickle_look"
        private const val ARCHIVE = "archive_cache"
        private const val CHAT = "chat_cache"
        private const val BUNDLES = "bundle_cache"
        private const val DRAFT = "chat_draft"
        private const val READ_SEQ = "chat_read_seq"
        private const val CONTACT = "pending_contact"
        private const val WAITLIST = "waitlist_token"
        private const val INVITE = "pending_invite"
    }
}
