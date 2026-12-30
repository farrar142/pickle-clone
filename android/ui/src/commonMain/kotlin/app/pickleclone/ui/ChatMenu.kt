package app.pickleclone.ui

import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.conversations_title
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 채팅 머리의 메뉴 단추(명세 18 §7). */
@Composable
internal fun ChatMenu(onConversations: (() -> Unit)?, onSearch: (() -> Unit)?) {
    if (onConversations != null) {
        IconButton(onConversations) { Icon(painterResource(PickleIcons.Menu), contentDescription = stringResource(Res.string.conversations_title)) }
    }
}
