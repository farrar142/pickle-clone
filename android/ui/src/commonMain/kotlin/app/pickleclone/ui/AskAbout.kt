package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.ui.proactive.LocalSayInChat
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.ask_about_message
import org.jetbrains.compose.resources.stringResource

/** 카드·목록의 항목 하나를 채팅에서 바로 묻는다. 채팅으로 갈 수 없는 자리면 null. */
@Composable
internal fun rememberAskAbout(title: String): (() -> Unit)? {
    val say = LocalSayInChat.current ?: return null
    val message = stringResource(Res.string.ask_about_message, title)
    return { say(message) }
}
