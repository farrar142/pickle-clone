package app.pickleclone.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import org.jetbrains.compose.resources.painterResource
import app.pickleclone.designsystem.resources.Res
import app.pickleclone.designsystem.resources.ic_close
import app.pickleclone.designsystem.resources.ic_tab_chat_filled
import app.pickleclone.designsystem.resources.ic_task_failed
import app.pickleclone.designsystem.resources.ic_task_queued
import app.pickleclone.designsystem.resources.ic_task_succeeded
import org.jetbrains.compose.resources.DrawableResource

internal fun Modifier.backgroundShape(color: Color, shape: Shape): Modifier = background(color, shape)

/**
 * 카드의 상태. [Ask] 는 내가 답해야 할 때만(머스터드). 순서·반영 대기와 닫힘·답함은 회색인
 * [Waiting]·[Done] 이다.
 */
enum class CardState { Ask, Running, Waiting, Done, Failed }

/** 화면 폭 카드 + 상태 머리띠. [band] 는 상태를 말하는 글. */
@Composable
fun StatusCard(
    state: CardState,
    modifier: Modifier = Modifier,
    band: String? = null,
    /** 머리띠 오른쪽 끝의 단추(닫기). [band] 가 있을 때만 그린다. */
    bandAction: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = MaterialTheme.colorScheme
    val t = PickleTheme.colors
    val shape = PickleTheme.shapes.card
    val border = when (state) {
        CardState.Ask -> BorderStroke(PickleTheme.sizes.askBorder, t.askLine)
        CardState.Running -> BorderStroke(PickleTheme.sizes.divider, c.primary)
        else -> BorderStroke(PickleTheme.sizes.divider, c.outlineVariant)
    }
    val (bandColor, onBand) = when (state) {
        CardState.Ask -> t.askBand to t.onAskBand
        CardState.Running -> t.tonal to t.onTonal
        CardState.Failed -> c.errorContainer to c.onErrorContainer
        CardState.Waiting, CardState.Done -> Color.Transparent to c.onSurfaceVariant
    }
    Surface(
        modifier = modifier.fillMaxWidth().then(if (state == CardState.Ask) Modifier.shadow(PickleTheme.elevation.overlay, shape) else Modifier),
        shape = shape,
        color = if (state == CardState.Done) c.surface else t.surfaceRaised,
        contentColor = c.onSurface,
        border = border,
    ) {
        Column {
            if (band != null) {
                Row(Modifier.fillMaxWidth().background(bandColor), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        band,
                        Modifier.weight(1f).padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.sm),
                        color = onBand,
                        style = MaterialTheme.typography.labelMedium,
                    )
                    if (bandAction != null) CompositionLocalProvider(LocalContentColor provides onBand, content = bandAction)
                }
                if (bandColor == Color.Transparent) HorizontalDivider(color = c.outlineVariant)
            }
            Column(
                Modifier.fillMaxWidth().padding(start = PickleTheme.spacing.lg, end = PickleTheme.spacing.lg, top = PickleTheme.spacing.md, bottom = PickleTheme.spacing.lg),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
                content = content,
            )
        }
    }
}

/** 답했거나 끝난 것의 결과. [Answered] 는 답만 한 상태라 완료 표시·완료 색을 쓰지 않는다. */
enum class ResultKind(internal val icon: DrawableResource?) {
    Succeeded(Res.drawable.ic_task_succeeded),
    Answered(Res.drawable.ic_tab_chat_filled),
    Declined(Res.drawable.ic_close),
    Failed(Res.drawable.ic_task_failed),
    Waiting(Res.drawable.ic_task_queued),
}

@Composable
fun ResultLine(kind: ResultKind, text: String, modifier: Modifier = Modifier) {
    val color = when (kind) {
        ResultKind.Succeeded -> PickleTheme.colors.success
        ResultKind.Failed -> MaterialTheme.colorScheme.error
        ResultKind.Answered -> MaterialTheme.colorScheme.onSurface
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        if (kind.icon != null) Icon(painterResource(kind.icon), null, Modifier.size(PickleTheme.sizes.iconMd), tint = color)
        Text(text, color = color, style = MaterialTheme.typography.titleMedium)
    }
}

/** 바깥에서 온 글(메일·상대 피클·통화 상대): 왼쪽 세로줄 + 출처 이름. */
@Composable
fun QuoteBlock(source: String, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val line = MaterialTheme.colorScheme.outline
    val width = PickleTheme.sizes.quoteBar
    Column(
        modifier.drawBehind { drawRect(line, size = Size(width.toPx(), size.height)) }.padding(start = PickleTheme.spacing.md + width),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxs),
    ) {
        Text(source, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
        content()
    }
}
