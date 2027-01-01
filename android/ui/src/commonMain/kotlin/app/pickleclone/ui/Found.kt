package app.pickleclone.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.platform.testTag
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.search_next
import app.pickleclone.ui.resources.search_prev
import org.jetbrains.compose.resources.stringResource

/** 검색에서 들어온 대화의 찾은 말 번호(용건의 말, 통화의 줄). */
val LocalFoundLine = compositionLocalOf<Int?> { null }

/** 찾은 말이면 그 자리로 옮기고 테두리를 두른다. */
@OptIn(ExperimentalFoundationApi::class)
fun Modifier.foundLine(found: Boolean): Modifier = if (!found) this else composed {
    val into = remember { BringIntoViewRequester() }
    LaunchedEffect(into) { into.bringIntoView() }
    bringIntoViewRequester(into)
        .testTag(FOUND_BUBBLE_TAG)
        .border(PickleTheme.sizes.askBorder, MaterialTheme.colorScheme.primary, PickleTheme.shapes.card)
        .padding(PickleTheme.spacing.xs)
}

/** 들어간 대화 안의 결과를 오가는 줄. 이전은 더 오래된 말이다. */
@Composable
internal fun SearchWalkBar(onOlder: (() -> Unit)?, onNewer: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
        PickleButton(stringResource(Res.string.search_prev), { onOlder?.invoke() }, kind = ButtonKind.Text, enabled = onOlder != null)
        PickleButton(stringResource(Res.string.search_next), { onNewer?.invoke() }, kind = ButtonKind.Text, enabled = onNewer != null)
    }
}
