package app.pickleclone.ui

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.reply_cancel
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 입력칸 위의 답장 자리(명세 18 §5). */
@Composable
internal fun ReplyBar() {
    val actions = LocalBubbleActions.current ?: return
    val quote = actions.replying ?: return
    Row(Modifier.fillMaxWidth().padding(start = PickleTheme.spacing.lg), verticalAlignment = Alignment.CenterVertically) {
        val label = replyLabel(quote, actions.pickleName)
        Text(
            "↩ " + (label?.let { "$it · " } ?: "") + quote.text.replace('\n', ' '),
            Modifier.weight(1f),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        IconButton(onClick = actions.onCancelReply) {
            Icon(painterResource(PickleIcons.Close), stringResource(Res.string.reply_cancel), Modifier.size(PickleTheme.sizes.iconSm), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
