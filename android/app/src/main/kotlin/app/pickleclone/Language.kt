package app.pickleclone

import android.content.Context
import android.content.res.Configuration
import android.os.LocaleList
import app.pickleclone.ui.AppLanguage
import app.pickleclone.ui.isTraditionalChinese
import app.pickleclone.ui.useLanguage
import java.util.Locale

/** 고른 언어만 덮는 설정. 밝기·글씨 같은 나머지는 휴대폰을 계속 따른다. */
private fun languageOverride(tag: String): Configuration =
    Configuration().apply {
        fontScale = 0f
        setLocales(LocaleList(Locale.forLanguageTag(tag)))
    }

/**
 * 고른 언어를 프로세스의 기본 언어(Compose 문구), 날짜 글자, 요청의 `Accept-Language` 에 적용하고 그 언어를 돌려준다.
 * 「휴대폰 설정」은 휴대폰의 앱별 언어까지 반영된 앱 리소스를 따른다. 시스템이 Activity 를 띄우거나 설정을 바꾸면 기본 언어를 되돌리므로 다시 부른다.
 */
fun Context.applyLanguage(language: AppLanguage): String {
    val system = applicationContext.resources.configuration.locales[0]
    // 지역은 휴대폰 것을 남긴다. 가입할 때 나라 기본값이 여기서 나온다.
    val chosen = language.tag?.let { Locale.Builder().setLocale(Locale.forLanguageTag(it)).setRegion(system.country).build() }
    // Compose 문구의 중국어는 `values-zh` 하나(번체)라, 간체 휴대폰은 여기서 처음 값(한국어)으로 돌린다.
    val simplified = system.language == "zh" && !isTraditionalChinese(system.toLanguageTag())
    val locale = chosen ?: if (simplified) Locale.Builder().setLanguage("ko").setRegion(system.country).build() else system
    LocaleList.setDefault(LocaleList(locale))
    return useLanguage(locale.toLanguageTag())
}

/** 알림처럼 화면 밖에서 `R.string` 을 읽는 곳의 [Context]. */
fun Context.inLanguage(language: AppLanguage): Context =
    language.tag?.let { createConfigurationContext(languageOverride(it)) } ?: this

fun Context.inAppLanguage(): Context = (applicationContext as? PickleApp)?.let { inLanguage(it.display.language) } ?: this
