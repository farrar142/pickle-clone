package app.pickleclone.ui

import android.content.Context

/** 화면 설정 파일. 로그인 저장과 다른 파일이라 로그아웃해도 남는다. */
class SharedPrefsDisplayStore(context: Context, name: String = "pickle_display") : DisplayStore {
    private val prefs = context.applicationContext.getSharedPreferences(name, Context.MODE_PRIVATE)

    override fun get(key: String): String? = prefs.getString(key, null)

    override fun put(key: String, value: String) = prefs.edit().putString(key, value).apply()
}
