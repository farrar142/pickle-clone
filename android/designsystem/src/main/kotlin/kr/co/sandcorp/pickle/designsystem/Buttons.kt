package kr.co.sandcorp.pickle.designsystem

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign

/** 빨간 글은 글자 버튼이면 [TextDanger], 외곽선 버튼이면 [OutlineDanger]. [Danger] 는 끊기·종료처럼 빨간 면. */
enum class ButtonKind { Primary, Outline, Text, TextDanger, Danger, OutlineDanger }

/** 모든 버튼. 최소 48dp, 모서리 10. 글은 줄을 바꿀 수 있고 버튼이 따라 자란다. */
@Composable
fun PickleButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    kind: ButtonKind = ButtonKind.Primary,
    enabled: Boolean = true,
    @DrawableRes icon: Int? = null,
) {
    val c = MaterialTheme.colorScheme
    val t = PickleTheme.colors
    val textOnly = kind == ButtonKind.Text || kind == ButtonKind.TextDanger
    val (container, content) = when (kind) {
        ButtonKind.Primary -> c.primary to c.onPrimary
        ButtonKind.Outline -> Color.Transparent to c.onSurface
        ButtonKind.Text -> Color.Transparent to c.primary
        ButtonKind.TextDanger -> Color.Transparent to c.error
        ButtonKind.Danger -> t.dangerFill to t.onDangerFill
        ButtonKind.OutlineDanger -> Color.Transparent to c.error
    }
    Button(
        onClick = onClick,
        modifier = modifier.heightIn(min = PickleTheme.sizes.button),
        enabled = enabled,
        shape = PickleTheme.shapes.button,
        colors = ButtonDefaults.buttonColors(
            containerColor = container,
            contentColor = content,
            disabledContainerColor = if (textOnly) Color.Transparent else c.surfaceContainer,
            disabledContentColor = t.textOff,
        ),
        border = if ((kind == ButtonKind.Outline || kind == ButtonKind.OutlineDanger) && enabled) BorderStroke(PickleTheme.sizes.buttonBorder, c.outline) else null,
        contentPadding = PaddingValues(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.xs),
    ) {
        if (icon != null) Icon(painterResource(icon), null, Modifier.padding(end = PickleTheme.spacing.sm).size(PickleTheme.sizes.iconMd))
        Text(label, style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center)
    }
}

/**
 * 결정 카드의 버튼 묶음. 폭·글씨 크기와 상관없이 늘 세로이고 주 버튼이 위다.
 * 두 버튼이 한 덩어리라 함께 보이거나 함께 안 보인다. [extra] 는 셋째 글자 버튼(「다른 말 하기」).
 */
@Composable
fun DecisionButtons(
    approve: String,
    onApprove: () -> Unit,
    reject: String,
    onReject: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    extra: String? = null,
    onExtra: () -> Unit = {},
) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        PickleButton(approve, onApprove, Modifier.fillMaxWidth(), enabled = enabled)
        PickleButton(reject, onReject, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled)
        if (extra != null) PickleButton(extra, onExtra, Modifier.fillMaxWidth(), ButtonKind.Text, enabled)
    }
}

/** 목록에 새로 만들기. 목록 아래에 하나만 둔다. */
@Composable
fun AddButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    PickleButton(
        label,
        onClick,
        modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
        ButtonKind.Outline,
        enabled,
        PickleIcons.Add,
    )
}

/**
 * 통화 조작 버튼(스피커·음소거·종료). 켜짐은 진한 채움, 이름은 고정하고 상태는 [on] 의 「켜짐/꺼짐」 글로.
 * [on] 이 null 이면 켜고 끄는 버튼이 아니다(종료·걸기).
 */
@Composable
fun CallButton(
    label: String,
    @DrawableRes icon: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    on: Boolean? = null,
    danger: Boolean = false,
    enabled: Boolean = true,
    state: String? = on?.let { stringResource(if (it) R.string.ds_on else R.string.ds_off) },
) {
    val c = MaterialTheme.colorScheme
    val t = PickleTheme.colors
    val press = if (on != null) {
        Modifier.toggleable(on, enabled, Role.Switch) { onClick() }
    } else {
        Modifier.clickableButton(enabled, onClick)
    }
    val (fill, content) = when {
        !enabled -> c.surfaceContainer to t.textOff
        danger -> t.dangerFill to t.onDangerFill
        on == true -> c.primary to c.onPrimary
        else -> Color.Transparent to c.onSurface
    }
    Column(
        modifier.widthIn(min = PickleTheme.sizes.callButtonWidth).then(press),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs),
    ) {
        Surface(
            shape = PickleTheme.shapes.pill,
            color = fill,
            contentColor = content,
            border = if (enabled && !danger && on != true) BorderStroke(PickleTheme.sizes.buttonBorder, c.outline) else null,
        ) {
            Row(Modifier.size(PickleTheme.sizes.callButton), Arrangement.Center, Alignment.CenterVertically) {
                Icon(painterResource(icon), null, Modifier.size(PickleTheme.sizes.iconLg))
            }
        }
        Text(label, style = MaterialTheme.typography.labelMedium, color = c.onSurface, textAlign = TextAlign.Center)
        if (state != null) Text(state, style = MaterialTheme.typography.bodySmall, color = c.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}
