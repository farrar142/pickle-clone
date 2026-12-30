package app.pickleclone

import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import android.os.LocaleList
import app.pickleclone.ui.AppLanguage
import app.pickleclone.interpreter.exprLanguage
import app.pickleclone.ui.uiLanguage
import java.util.Locale

private fun locale(language: AppLanguage): Locale = language.tag?.let(Locale::forLanguageTag) ?: Resources.getSystem().configuration.locales[0]

/** 고른 언어만 덮는 설정. 밝기·글씨 같은 나머지는 휴대폰을 계속 따른다. */
fun languageOverride(language: AppLanguage): Configuration =
    Configuration().apply {
        fontScale = 0f
        setLocales(LocaleList(locale(language)))
    }

/** Compose 문구와 날짜 글자는 프로세스의 기본 언어를 본다. 시스템이 설정을 바꿀 때마다 되돌리므로 그때 다시 부른다. */
fun applyLanguage(language: AppLanguage) {
    val locale = locale(language)
    LocaleList.setDefault(LocaleList(locale))
    uiLanguage = locale.language
    exprLanguage = uiLanguage
}

/** 알림처럼 화면 밖에서 `R.string` 을 읽는 곳의 [Context]. */
fun Context.inLanguage(language: AppLanguage): Context =
    if (language == AppLanguage.System) this else createConfigurationContext(languageOverride(language))

fun Context.inAppLanguage(): Context = (applicationContext as? PickleApp)?.let { inLanguage(it.display.language) } ?: this
