package app.pickleclone.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.SystemTextSize
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.chat_menu
import app.pickleclone.ui.resources.conversations_title
import app.pickleclone.ui.resources.search_title
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 채팅 머리의 메뉴 단추(명세 18 §7). */
@Composable
internal fun ChatMenu(onConversations: (() -> Unit)?, onSearch: (() -> Unit)?) {
    if (onConversations == null) return
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton({ open = true }) { Icon(painterResource(PickleIcons.Menu), contentDescription = stringResource(Res.string.chat_menu)) }
        DropdownMenu(open, { open = false }) {
            SystemTextSize {
                val row = listOf(Res.string.conversations_title to onConversations, Res.string.search_title to onSearch)
                for ((label, action) in row) {
                    if (action == null) continue
                    DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = {
                        open = false
                        action()
                    })
                }
            }
        }
    }
}
