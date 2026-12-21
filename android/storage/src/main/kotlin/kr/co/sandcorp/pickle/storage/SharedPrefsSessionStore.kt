package kr.co.sandcorp.pickle.storage

import android.content.Context
import kr.co.sandcorp.pickle.protocol.SessionStore
import kr.co.sandcorp.pickle.protocol.StoredSession
import java.util.UUID

/** 앱 전용 저장소(SharedPreferences, 다른 앱이 못 읽음)에 세션을 둔다. allowBackup 이 꺼져 있어 백업으로도 나가지 않는다. */
class SharedPrefsSessionStore(context: Context) : SessionStore {
    private val prefs = context.applicationContext.getSharedPreferences("pickle_session", Context.MODE_PRIVATE)

    override fun load(): StoredSession? {
        val access = prefs.getString(ACCESS, null) ?: return null
        val refresh = prefs.getString(REFRESH, null) ?: return null
        val user = prefs.getString(USER, null) ?: return null
        return StoredSession(access, refresh, user)
    }

    override fun save(session: StoredSession) {
        prefs.edit()
            .putString(ACCESS, session.accessToken)
            .putString(REFRESH, session.refreshToken)
            .putString(USER, session.userId)
            .apply()
    }

    override fun clear() {
        prefs.edit().remove(ACCESS).remove(REFRESH).remove(USER).apply()
    }

    override fun pendingVerifier(): String? = prefs.getString(VERIFIER, null)

    override fun setPendingVerifier(verifier: String?) {
        prefs.edit().apply { if (verifier == null) remove(VERIFIER) else putString(VERIFIER, verifier) }.apply()
    }

    override fun deviceId(): String =
        prefs.getString(DEVICE, null) ?: UUID.randomUUID().toString().also { prefs.edit().putString(DEVICE, it).apply() }

    private companion object {
        const val ACCESS = "access"
        const val REFRESH = "refresh"
        const val USER = "user"
        const val VERIFIER = "verifier"
        const val DEVICE = "device"
    }
}
