package app.pickleclone.designsystem

import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily

/** 옮겨 적는 복구 코드 목록. 한 줄에 하나, 고정폭 글꼴, 길게 눌러 복사한다. */
@Composable
fun RecoveryCodes(codes: List<String>, modifier: Modifier = Modifier) {
    SelectionContainer(modifier) {
        Text(codes.joinToString("\n"), style = MaterialTheme.typography.titleMedium.copy(fontFamily = FontFamily.Monospace))
    }
}
