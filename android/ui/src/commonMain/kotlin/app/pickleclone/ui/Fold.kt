package app.pickleclone.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.list_fold
import org.jetbrains.compose.resources.stringResource

/** 「더 보기」로 늘린 목록을 첫 묶음으로 접는다. 읽어 온 것은 버리지 않는다. */
@Stable
internal class Fold {
    var first by mutableStateOf<Int?>(null)
    var folded by mutableStateOf(false)
    fun <T> shown(items: List<T>): List<T> = if (folded) items.take(first ?: items.size) else items
}

@Composable
internal fun MoreButtons(
    fold: Fold,
    size: Int,
    hasNext: Boolean,
    more: String,
    onLoad: () -> Unit,
    modifier: Modifier = Modifier,
    kind: ButtonKind = ButtonKind.Text,
    enabled: Boolean = true,
) {
    Column(modifier) {
        if (fold.folded) {
            PickleButton(more, { fold.folded = false }, kind = kind)
        } else {
            if (hasNext) PickleButton(more, { if (fold.first == null) fold.first = size; onLoad() }, kind = kind, enabled = enabled)
            if (size > (fold.first ?: size)) PickleButton(stringResource(Res.string.list_fold), { fold.folded = true }, kind = ButtonKind.Text)
        }
    }
}
