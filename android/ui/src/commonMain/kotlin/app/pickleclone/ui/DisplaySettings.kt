package app.pickleclone.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.designsystem.DisplayStyle
import app.pickleclone.designsystem.PickleTheme

enum class ThemeChoice { System, Light, Dark }

/** 앱 안에서 고르는 화면 언어. [tag] 가 없으면 휴대폰 설정을 따른다. */
enum class AppLanguage(val tag: String?) { System(null), Korean("ko"), English("en"), Japanese("ja") }

/** 화면 설정을 두는 기기 저장 자리. 로그아웃해도 남는다. */
interface DisplayStore {
    fun get(key: String): String?

    fun put(key: String, value: String)
}

private const val THEME = "theme"
private const val TEXT = "text"
private const val BUBBLE = "bubble"
private const val PHOTO = "photo"
private const val LANGUAGE = "language"

/** 고른 화면 설정. 바꾸면 화면이 바로 바뀐다. [themeSelectable] 이 아니면 휴대폰의 밝기를 따른다. [languageSelectable] 이 아니면 언어는 OS 가 정한다. */
class Display(private val store: DisplayStore, val themeSelectable: Boolean = false, val languageSelectable: Boolean = false) {
    var language by mutableStateOf(saved<AppLanguage>(LANGUAGE) ?: AppLanguage.System)
        private set

    var theme by mutableStateOf(saved<ThemeChoice>(THEME) ?: ThemeChoice.System)
        private set
    var style by mutableStateOf(
        DisplayStyle().let { it.copy(bubble = saved(BUBBLE) ?: it.bubble, photo = saved(PHOTO) ?: it.photo, text = saved(TEXT) ?: it.text) },
    )
        private set

    fun chooseTheme(next: ThemeChoice) {
        theme = next
        store.put(THEME, next.name)
    }

    fun chooseLanguage(next: AppLanguage) {
        language = next
        store.put(LANGUAGE, next.name)
    }

    fun choose(next: DisplayStyle) {
        style = next
        store.put(BUBBLE, next.bubble.name)
        store.put(PHOTO, next.photo.name)
        store.put(TEXT, next.text.name)
    }

    private inline fun <reified T : Enum<T>> saved(key: String): T? = store.get(key)?.let { value -> enumValues<T>().firstOrNull { it.name == value } }
}

val LocalDisplay = staticCompositionLocalOf<Display?> { null }

/** [display] 의 설정을 입힌 앱 테마. */
@Composable
fun DisplayTheme(display: Display, content: @Composable () -> Unit) {
    val dark = when (display.theme.takeIf { display.themeSelectable }) {
        ThemeChoice.Light -> false
        ThemeChoice.Dark -> true
        else -> isSystemInDarkTheme()
    }
    PickleTheme(dark, display.style) { CompositionLocalProvider(LocalDisplay provides display, content = content) }
}
