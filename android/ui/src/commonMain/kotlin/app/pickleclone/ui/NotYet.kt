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

/**
 * 보관함·알림·직접 조작·파일 보기가 아직 없는 앱(지금의 아이폰)이면 true.
 * 그 자리로 들어가는 길은 감추거나 [NotYetNote] 로 답한다.
 */
val LocalNotYet = staticCompositionLocalOf { false }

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
