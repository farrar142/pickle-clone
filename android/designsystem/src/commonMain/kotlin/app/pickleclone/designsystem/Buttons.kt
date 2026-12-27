package app.pickleclone.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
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
import androidx.compose.ui.platform.LocalDensity
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.resources.Res
import app.pickleclone.designsystem.resources.ds_off
import app.pickleclone.designsystem.resources.ds_on
import org.jetbrains.compose.resources.DrawableResource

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
    icon: DrawableResource? = null,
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
    /** 원문을 끝까지 보기 전처럼 주 버튼만 막을 때. */
    approveEnabled: Boolean = true,
) {
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        PickleButton(approve, onApprove, Modifier.fillMaxWidth(), enabled = enabled && approveEnabled)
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

/** 통화 조작의 켜고 끄는 버튼 하나. 이름은 고정하고 상태는 [state] 글로(기본 「켜짐/꺼짐」). */
data class CallToggle(
    val label: String,
    val icon: DrawableResource,
    val on: Boolean,
    val onToggle: () -> Unit,
    val state: String? = null,
)

/**
 * 전화·음성 통화·접힌 통화 바의 조작 묶음. 위에 토글(켜짐은 진한 채움), 아래에 따로 떨어진 [end](끊기).
 * 글씨를 1.5배 넘게 키우면 한 줄로 놓고 아이콘과 상태 글을 숨긴다. 상태 글은 읽어 주기에는 남는다.
 */
@Composable
fun CallControls(
    toggles: List<CallToggle>,
    end: String,
    endIcon: DrawableResource,
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val compact = LocalDensity.current.fontScale > COMPACT_FONT_SCALE
    val gap = Arrangement.spacedBy(PickleTheme.spacing.sm)
    if (compact) {
        Row(modifier.fillMaxWidth(), horizontalArrangement = gap) {
            toggles.forEach { Toggle(it, compact = true, Modifier.weight(1f)) }
            PickleButton(end, onEnd, Modifier.weight(1f), ButtonKind.Danger)
        }
    } else {
        Column(modifier.fillMaxWidth(), verticalArrangement = gap) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                toggles.forEach { Toggle(it, compact = false, Modifier.weight(1f)) }
            }
            PickleButton(end, onEnd, Modifier.fillMaxWidth(), ButtonKind.Danger, icon = endIcon)
        }
    }
}

private const val COMPACT_FONT_SCALE = 1.5f

@Composable
private fun Toggle(toggle: CallToggle, compact: Boolean, modifier: Modifier) {
    val c = MaterialTheme.colorScheme
    val state = toggle.state ?: stringResource(if (toggle.on) Res.string.ds_on else Res.string.ds_off)
    Surface(
        modifier = modifier
            .heightIn(min = if (compact) PickleTheme.sizes.button else PickleTheme.sizes.row)
            .toggleable(toggle.on, role = Role.Switch) { toggle.onToggle() }
            .then(if (compact) Modifier.semantics { stateDescription = state } else Modifier),
        shape = PickleTheme.shapes.button,
        color = if (toggle.on) c.primary else Color.Transparent,
        contentColor = if (toggle.on) c.onPrimary else c.onSurface,
        border = if (toggle.on) null else BorderStroke(PickleTheme.sizes.buttonBorder, c.outline),
    ) {
        Row(
            Modifier.padding(horizontal = PickleTheme.spacing.sm, vertical = PickleTheme.spacing.xs),
            horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (!compact) Icon(painterResource(toggle.icon), null, Modifier.size(PickleTheme.sizes.icon))
            Column {
                Text(toggle.label, style = MaterialTheme.typography.labelLarge)
                if (!compact) Text(state, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}
