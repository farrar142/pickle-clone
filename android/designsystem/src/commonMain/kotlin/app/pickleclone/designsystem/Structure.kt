package app.pickleclone.designsystem

import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text as MaterialText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import app.pickleclone.designsystem.resources.Res
import app.pickleclone.designsystem.resources.ds_back
import app.pickleclone.designsystem.resources.ds_off
import app.pickleclone.designsystem.resources.ds_on

internal fun Modifier.clickableButton(enabled: Boolean, onClick: () -> Unit): Modifier = clickable(enabled = enabled, role = Role.Button, onClick = onClick)

/** 뒤로+제목 머리. 본문 스크롤 밖에 둔다(고정). [line] 은 본문이 스크롤됐을 때의 아래 선. */
@Composable
fun ScreenHeader(
    title: String,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    line: Boolean = false,
    actions: @Composable RowScope.() -> Unit = {},
    /** 제목을 누르면 가는 곳이 있을 때. */
    onTitle: (() -> Unit)? = null,
) {
    val large = isLargeText()
    val pad = Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.header).padding(
        start = if (onBack != null) PickleTheme.spacing.xs else PickleTheme.spacing.screenHorizontal,
        end = PickleTheme.spacing.xs,
    )
    val back: @Composable () -> Unit = {
        if (onBack != null) {
            IconButton(onClick = onBack) {
                Icon(painterResource(PickleIcons.ArrowBack), stringResource(Res.string.ds_back), Modifier.size(PickleTheme.sizes.icon))
            }
        }
    }
    val heading: @Composable (Modifier) -> Unit = {
        Text(
            title,
            (if (onTitle != null) it.clickable(onClick = onTitle) else it).semantics { heading() },
            color = MaterialTheme.colorScheme.onSurface,
            style = MaterialTheme.typography.titleLarge,
            maxLines = if (large) 2 else Int.MAX_VALUE,
            overflow = TextOverflow.Ellipsis,
        )
    }
    Column(modifier.fillMaxWidth()) {
        if (large) {
            LargeHeader(pad, back, { heading(Modifier) }, actions)
        } else {
            Row(pad, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                back()
                heading(Modifier.weight(1f))
                actions()
            }
        }
        if (line) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** 큰 글씨 머리: 제목이 단추 사이에 한 줄로 안 들어가면 단추 아래 온 폭에 둔다(낱말이 쪼개지지 않게). */
@Composable
private fun LargeHeader(modifier: Modifier, back: @Composable () -> Unit, title: @Composable () -> Unit, actions: @Composable RowScope.() -> Unit) {
    val gap = PickleTheme.spacing.sm
    val inset = PickleTheme.spacing.screenHorizontal
    val startInset = PickleTheme.spacing.xs
    Layout(
        contents = listOf(back, title, { Row(verticalAlignment = Alignment.CenterVertically, content = actions) }),
        modifier = modifier,
    ) { (backs, titles, actionRows), constraints ->
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val gapPx = gap.roundToPx()
        val backPlaced = backs.firstOrNull()?.measure(loose)
        val actionsPlaced = actionRows.first().measure(loose)
        val left = backPlaced?.let { it.width + gapPx } ?: 0
        val right = if (actionsPlaced.width > 0) actionsPlaced.width + gapPx else 0
        val room = (constraints.maxWidth - left - right).coerceAtLeast(0)
        val below = titles.first().maxIntrinsicWidth(Constraints.Infinity) > room
        // 머리의 시작 여백은 단추 몫(xs)이라, 아래 줄의 제목은 본문 여백에 맞춰 들여쓴다.
        val indent = if (backPlaced != null) (inset - startInset).roundToPx() else 0
        val end = (inset - startInset).roundToPx()
        val titlePlaced = titles.first().measure(loose.copy(maxWidth = if (below) (constraints.maxWidth - indent - end).coerceAtLeast(0) else room))
        val top = maxOf(backPlaced?.height ?: 0, actionsPlaced.height, if (below) 0 else titlePlaced.height, constraints.minHeight)
        val height = if (below) top + titlePlaced.height + gapPx else top
        layout(constraints.maxWidth, height) {
            backPlaced?.placeRelative(0, (top - backPlaced.height) / 2)
            actionsPlaced.placeRelative(constraints.maxWidth - actionsPlaced.width, (top - actionsPlaced.height) / 2)
            if (below) titlePlaced.placeRelative(indent, top) else titlePlaced.placeRelative(left, (top - titlePlaced.height) / 2)
        }
    }
}

/** 첫 화면의 머리 왼쪽 위에 두는 단추(왼쪽 메뉴, 덮은 화면에서는 뒤로). */
val LocalHeaderLeading = staticCompositionLocalOf<(@Composable () -> Unit)?> { null }

/** 탭 첫 화면의 큰 제목 머리. */
@Composable
fun TabHeader(title: String, modifier: Modifier = Modifier, actions: @Composable RowScope.() -> Unit = {}) {
    val leading = LocalHeaderLeading.current
    Row(
        modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.tabHeader)
            .padding(start = if (leading == null) PickleTheme.spacing.screenHorizontal else PickleTheme.spacing.xs, end = PickleTheme.spacing.xs, bottom = PickleTheme.spacing.sm),
        verticalAlignment = Alignment.Bottom,
    ) {
        leading?.invoke()
        Text(title, Modifier.weight(1f).semantics { heading() }, color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.headlineMedium)
        actions()
    }
}

/** 채팅 머리: 피클 그림 + 이름 + 상태 줄. [ask] 면 상태를 머스터드 배지로(내가 답해야 할 때만). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PickleHeader(name: String, modifier: Modifier = Modifier, status: String? = null, ask: Boolean = false, onClick: (() -> Unit)? = null, badge: @Composable () -> Unit = {}, actions: @Composable RowScope.() -> Unit = {}) {
    val leading = LocalHeaderLeading.current
    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth()
                .then(if (onClick != null) Modifier.clickableButton(true, onClick) else Modifier)
                .heightIn(min = PickleTheme.sizes.header)
                .padding(start = if (leading == null) PickleTheme.spacing.screenHorizontal else PickleTheme.spacing.xs, end = PickleTheme.spacing.screenHorizontal, top = PickleTheme.spacing.xs, bottom = PickleTheme.spacing.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        ) {
            leading?.invoke()
            val photo = PickleTheme.display.photo
            if (photo != PhotoSize.Hidden) PickleDisc(PickleTheme.sizes.avatarSm * photo.scale, Modifier.testTag(PROFILE_PHOTO_TAG))
            FlowRow(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), itemVerticalAlignment = Alignment.CenterVertically) {
                Text(name, color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                badge()
                if (status != null) {
                    if (ask) {
                        AskBadge(status)
                    } else {
                        Text(status, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelMedium, maxLines = statusLines(), overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            actions()
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** 큰 글씨에서는 상태가 잘리지 않게 두 줄까지 둔다. */
@Composable
private fun statusLines(): Int = if (LocalDensity.current.fontScale > 1.15f) 2 else 1

/** 「내 확인이 필요해요」 같은 머스터드 배지. 내가 답해야 할 때만 쓴다. */
@Composable
fun AskBadge(text: String, modifier: Modifier = Modifier) {
    Box(modifier.backgroundShape(PickleTheme.colors.askBand, PickleTheme.shapes.badge).padding(horizontal = PickleTheme.spacing.sm, vertical = PickleTheme.spacing.xxs)) {
        Text(text, color = PickleTheme.colors.onAskBand, style = MaterialTheme.typography.labelMedium, maxLines = statusLines(), overflow = TextOverflow.Ellipsis)
    }
}

/** 아래 탭 하나. */
data class BottomTab(val label: String, val icon: PickleIcons.Tab)

/** 아래 탭. 아이콘만 보이고, 고른 탭 위에 초록 3dp 막대. */
@Composable
fun BottomTabs(tabs: List<BottomTab>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier) {
    val line = MaterialTheme.colorScheme.outlineVariant
    val mark = MaterialTheme.colorScheme.primary
    val sizes = PickleTheme.sizes
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Row(
        modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .height(sizes.tabBarHeight)
            .drawBehind {
                drawRect(line, size = Size(size.width, sizes.divider.toPx()))
                val cell = size.width / tabs.size
                val index = if (rtl) tabs.size - 1 - selected else selected
                drawRect(mark, Offset(cell * index + (cell - sizes.markWidth.toPx()) / 2, 0f), Size(sizes.markWidth.toPx(), sizes.markBar.toPx()))
            },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        tabs.forEachIndexed { i, tab ->
            val on = i == selected
            val color = if (on) mark else MaterialTheme.colorScheme.onSurfaceVariant
            Box(
                Modifier.weight(1f).heightIn(min = sizes.touchTarget).selectable(on, role = Role.Tab) { onSelect(i) }.semantics { contentDescription = tab.label },
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(if (on) tab.icon.filled else tab.icon.outlined), null, Modifier.size(sizes.icon), tint = color)
            }
        }
    }
}

/** 화면 안의 위 탭. 큰 글씨에서 이름이 칸 한 줄에 안 들어가면 위아래로 놓고, 낱말이 칸에서 끊기면 옆으로 민다. */
@Composable
fun TopTabs(labels: List<String>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier, marked: Int? = null, mark: String = "") {
    val large = isLargeText()
    val measurer = rememberTextMeasurer()
    val style = MaterialTheme.typography.labelLarge
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val tabWidth = with(LocalDensity.current) { ((maxWidth - PickleTheme.spacing.screenHorizontal * 2) / labels.size.coerceAtLeast(1)).toPx() }
        val stacked = large && labels.any { measurer.measure(it, style).size.width > tabWidth }
        val broken = labels.any { label -> label.split(' ').any { measurer.measure(it, style).size.width > tabWidth } }
        Column(Modifier.fillMaxWidth()) {
            val pad = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
            if (stacked) {
                Column(pad) {
                    labels.forEachIndexed { i, label ->
                        // 마지막 낱말만 홀로 다음 줄에 가지 않는다.
                        Tab(label, label.glueLastWord(), i == selected, { onSelect(i) }, Modifier.fillMaxWidth(), mark.takeIf { i == marked })
                    }
                }
            } else if (broken) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.screenHorizontal), Arrangement.spacedBy(PickleTheme.spacing.lg)) {
                    labels.forEachIndexed { i, label ->
                        Tab(label, label, i == selected, { onSelect(i) }, Modifier.width(IntrinsicSize.Max), mark.takeIf { i == marked })
                    }
                }
            } else {
                Row(pad) {
                    labels.forEachIndexed { i, label ->
                        Tab(label, label, i == selected, { onSelect(i) }, Modifier.weight(1f), mark.takeIf { i == marked })
                    }
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}

private fun String.glueLastWord(): String {
    val at = lastIndexOf(' ')
    return if (at < 0) this else substring(0, at) + '\u00A0' + substring(at + 1)
}

@Composable
private fun Tab(label: String, shown: String, on: Boolean, onClick: () -> Unit, modifier: Modifier, mark: String?) {
    val line = MaterialTheme.colorScheme.primary
    val bar = PickleTheme.sizes.markBar
    Column(
        modifier.heightIn(min = PickleTheme.sizes.touchTarget)
            .selectable(on, role = Role.Tab, onClick = onClick)
            .drawBehind { if (on) drawRect(line, Offset(0f, size.height - bar.toPx()), Size(size.width, bar.toPx())) }
            .padding(vertical = PickleTheme.spacing.md),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        MaterialText(
            shown.keepWords(),
            modifier = Modifier.clearAndSetSemantics { text = AnnotatedString(label) },
            color = if (on) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            style = MaterialTheme.typography.labelLarge,
        )
        if (mark != null) Text(mark, color = MaterialTheme.colorScheme.primary, textAlign = TextAlign.Center, style = MaterialTheme.typography.labelSmall)
    }
}

/** 구역 시작: 글자색 2dp 선 + 이름. */
@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal).padding(top = PickleTheme.spacing.xl)) {
        HorizontalDivider(thickness = PickleTheme.sizes.rule, color = MaterialTheme.colorScheme.onSurface)
        Text(
            text,
            Modifier.padding(top = PickleTheme.spacing.sm).semantics { heading() },
            color = MaterialTheme.colorScheme.onSurface,
            style = MaterialTheme.typography.labelMedium,
        )
    }
}

/**
 * 상자 없는 목록 한 줄(최소 56dp, 아래 1dp 선). 좌우 여백은 줄이 스스로 갖는다.
 * [onClick] 이 없으면 눌리지 않는다. [enabled] 가 false 면 흐린 글자.
 */
@Composable
fun ListRow(
    title: String,
    modifier: Modifier = Modifier,
    detail: String? = null,
    onClick: (() -> Unit)? = null,
    enabled: Boolean = true,
    leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null,
    /** 제목 아래에 글 대신(또는 글에 더해) 둘 것. 배지처럼. */
    below: (@Composable () -> Unit)? = null,
    onLongClick: (() -> Unit)? = null,
) {
    val press = when {
        onClick == null -> Modifier
        onLongClick == null -> Modifier.clickableButton(enabled, onClick)
        else -> Modifier.combinedClickable(enabled = enabled, role = Role.Button, onLongClick = onLongClick, onClick = onClick)
    }
    Column(modifier.fillMaxWidth().then(press).padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.row).padding(vertical = PickleTheme.spacing.sm),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            leading?.invoke()
            Column(Modifier.weight(1f)) {
                Text(title, color = if (enabled) MaterialTheme.colorScheme.onSurface else PickleTheme.colors.textOff, style = MaterialTheme.typography.bodyLarge)
                if (detail != null) {
                    Text(detail, color = if (enabled) MaterialTheme.colorScheme.onSurfaceVariant else PickleTheme.colors.textOff, style = MaterialTheme.typography.bodySmall)
                }
                below?.invoke()
            }
            trailing?.invoke()
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** 목록 줄 뒤의 화살표. */
@Composable
fun Chevron() {
    Icon(painterResource(PickleIcons.ChevronRight), null, Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 켜고 끄는 줄: 「켜짐/꺼짐」 글 + 스위치. 줄 전체가 눌린다. */
@Composable
fun SwitchRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    detail: String? = null,
    enabled: Boolean = true,
    /** 스위치 옆의 설명 단추. */
    info: (@Composable () -> Unit)? = null,
) {
    ListRow(
        title,
        modifier.toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = onCheckedChange),
        detail = detail,
        enabled = enabled,
        trailing = {
            info?.invoke()
            Text(
                stringResource(if (checked) Res.string.ds_on else Res.string.ds_off),
                color = if (checked && enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelMedium,
            )
            Switch(
                checked = checked,
                onCheckedChange = null,
                enabled = enabled,
                colors = SwitchDefaults.colors(uncheckedTrackColor = MaterialTheme.colorScheme.surface),
            )
        },
    )
}
