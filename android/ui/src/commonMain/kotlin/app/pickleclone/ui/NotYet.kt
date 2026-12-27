package app.pickleclone.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.not_yet_ios
import org.jetbrains.compose.resources.stringResource

/** 아직 조립하지 않은 기능. 그리로 들어가는 길을 감추거나 [NotYetNote] 로 답한다. */
enum class NotYet { Vault, Notifications, Takeover, Files, Contacts, Pc }

/** 앱에 아직 없는 기능. 기본은 비어 있다. */
val LocalNotYet = staticCompositionLocalOf { emptySet<NotYet>() }

@Composable
internal fun NotYetNote(modifier: Modifier = Modifier) {
    Text(
        stringResource(Res.string.not_yet_ios),
        modifier = modifier,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
    )
}
