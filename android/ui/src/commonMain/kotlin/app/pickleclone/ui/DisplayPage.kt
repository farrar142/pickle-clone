package app.pickleclone.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.ui.resources.display_tab_order
import app.pickleclone.ui.resources.tab_move_down
import app.pickleclone.ui.resources.tab_move_up
import org.jetbrains.compose.resources.painterResource
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.RadioButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.platform.LocalUriHandler
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.Text
import androidx.compose.ui.semantics.Role
import app.pickleclone.designsystem.BubbleColor
import app.pickleclone.designsystem.BubbleSwatch
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PhotoSize
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.TextSize
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.display_bubble
import app.pickleclone.ui.resources.display_bubble_black
import app.pickleclone.ui.resources.display_bubble_cream
import app.pickleclone.ui.resources.display_bubble_default
import app.pickleclone.ui.resources.display_bubble_lavender
import app.pickleclone.ui.resources.display_bubble_pink
import app.pickleclone.ui.resources.display_bubble_teal
import app.pickleclone.ui.resources.display_language_system
import app.pickleclone.ui.resources.display_photo
import app.pickleclone.ui.resources.display_photo_hidden
import app.pickleclone.ui.resources.display_photo_large
import app.pickleclone.ui.resources.display_photo_normal
import app.pickleclone.ui.resources.display_photo_small
import app.pickleclone.ui.resources.display_photo_xlarge
import app.pickleclone.ui.resources.display_text
import app.pickleclone.ui.resources.display_text_large
import app.pickleclone.ui.resources.display_text_normal
import app.pickleclone.ui.resources.display_text_small
import app.pickleclone.ui.resources.display_theme
import app.pickleclone.ui.resources.display_theme_dark
import app.pickleclone.ui.resources.display_theme_light
import app.pickleclone.ui.resources.display_theme_system
import app.pickleclone.ui.resources.language_settings_continue
import app.pickleclone.ui.resources.language_settings_message
import app.pickleclone.ui.resources.language_settings_title
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 「화면 및 디자인」. 고르면 바로 바뀐다. */
@Composable
fun DisplayPage(display: Display) {
    val style = display.style
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
        if (display.themeSelectable) {
            Options(Res.string.display_theme, ThemeChoice.entries, display.theme, display::chooseTheme, {
                when (it) {
                    ThemeChoice.System -> Res.string.display_theme_system
                    ThemeChoice.Light -> Res.string.display_theme_light
                    ThemeChoice.Dark -> Res.string.display_theme_dark
                }
            })
        }
        SectionTitle(stringResource(Res.string.display_tab_order))
        for ((index, tab) in display.tabs.withIndex()) {
            val name = stringResource(tab.label)
            ListRow(
                name,
                leading = { Icon(painterResource(tab.icon.outlined), null) },
                trailing = {
                    Row {
                        IconButton({ display.moveTab(tab, -1) }, enabled = index > 0) { Icon(painterResource(PickleIcons.ChevronRight), stringResource(Res.string.tab_move_up, name), Modifier.rotate(-90f)) }
                        IconButton({ display.moveTab(tab, 1) }, enabled = index < display.tabs.lastIndex) { Icon(painterResource(PickleIcons.ChevronRight), stringResource(Res.string.tab_move_down, name), Modifier.rotate(90f)) }
                    }
                },
            )
        }
        Options(Res.string.display_text, TextSize.entries, style.text, { display.choose(style.copy(text = it)) }, {
            when (it) {
                TextSize.Small -> Res.string.display_text_small
                TextSize.Normal -> Res.string.display_text_normal
                TextSize.Large -> Res.string.display_text_large
            }
        })
        val dark = PickleTheme.dark
        Options(Res.string.display_bubble, BubbleColor.entries, style.bubble, { display.choose(style.copy(bubble = it)) }, {
            when (it) {
                BubbleColor.Default -> Res.string.display_bubble_default
                BubbleColor.Black -> Res.string.display_bubble_black
                BubbleColor.Cream -> Res.string.display_bubble_cream
                BubbleColor.Lavender -> Res.string.display_bubble_lavender
                BubbleColor.Teal -> Res.string.display_bubble_teal
                BubbleColor.Pink -> Res.string.display_bubble_pink
            }
        }) { BubbleSwatch(it, dark) }
        Options(Res.string.display_photo, PhotoSize.entries, style.photo, { display.choose(style.copy(photo = it)) }, {
            when (it) {
                PhotoSize.Hidden -> Res.string.display_photo_hidden
                PhotoSize.Small -> Res.string.display_photo_small
                PhotoSize.Normal -> Res.string.display_photo_normal
                PhotoSize.Large -> Res.string.display_photo_large
                PhotoSize.XLarge -> Res.string.display_photo_xlarge
            }
        })
    }
}

/** 「언어」. 앱 안에서 고를 수 없는 휴대폰(iOS)은 설정 앱으로 안내한다. */
@Composable
fun LanguagePage(display: Display) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
        if (!display.languageSelectable) {
            val uris = LocalUriHandler.current
            SectionTitle(stringResource(Res.string.language_settings_title))
            Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                Text(stringResource(Res.string.language_settings_message))
                PickleButton(stringResource(Res.string.language_settings_continue), { runCatching { uris.openUri(SYSTEM_SETTINGS_URI) }; Unit }, Modifier.fillMaxWidth())
            }
            return@Column
        }
        for (value in AppLanguage.entries) {
            // 언어 이름은 그 언어로 적어 번역하지 않는다.
            val name = when (value) {
                AppLanguage.System -> stringResource(Res.string.display_language_system)
                AppLanguage.Korean -> "한국어"
                AppLanguage.English -> "English"
                AppLanguage.Japanese -> "日本語"
            }
            ListRow(
                name,
                Modifier.selectable(value == display.language, role = Role.RadioButton) { display.chooseLanguage(value) },
                leading = { RadioButton(value == display.language, onClick = null) },
            )
        }
    }
}

/** iOS 의 이 앱 설정 화면. */
internal const val SYSTEM_SETTINGS_URI = "app-settings:"

@Composable
private fun <T> Options(
    title: StringResource,
    values: List<T>,
    selected: T,
    onSelect: (T) -> Unit,
    label: (T) -> StringResource,
    swatch: (@Composable (T) -> Unit)? = null,
) {
    SectionTitle(stringResource(title))
    for (value in values) {
        ListRow(
            stringResource(label(value)),
            Modifier.selectable(value == selected, role = Role.RadioButton) { onSelect(value) },
            leading = { RadioButton(value == selected, onClick = null) },
            trailing = swatch?.let { { it(value) } },
        )
    }
}
