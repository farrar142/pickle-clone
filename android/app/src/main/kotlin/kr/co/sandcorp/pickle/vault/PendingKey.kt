package kr.co.sandcorp.pickle.vault

import android.content.Context

/** 다시 로그인하러 브라우저에 다녀오는 사이 프로세스가 죽어도 이어 가게 디스크에 둔다. 비밀은 없다. */
class SharedPrefsPendingKeyStore(context: Context) : PendingKeyStore {
    private val prefs = context.applicationContext.getSharedPreferences("pickle_vault_ui", Context.MODE_PRIVATE)

    override var pending: PendingKey?
        get() = prefs.getString(USER, null)?.let { PendingKey(it, prefs.getLong(AT, 0)) }
        set(value) {
            val edit = prefs.edit()
            if (value == null) edit.clear() else edit.putString(USER, value.userId).putLong(AT, value.atMs)
            edit.apply()
        }

    private companion object {
        const val USER = "userId"
        const val AT = "atMs"
    }
}
