package app.pickleclone.designsystem

import app.pickleclone.protocol.PickleLook
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.unit.Density
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.window.DialogProperties
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.material3.TimePickerLayoutType
import androidx.compose.material3.TimePicker
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Dp
import app.pickleclone.designsystem.resources.Res
import app.pickleclone.designsystem.resources.ds_close
import app.pickleclone.designsystem.resources.ds_retry
import app.pickleclone.designsystem.resources.ic_task_failed
import app.pickleclone.designsystem.resources.pickle

/** 진행 표시. [small] 은 줄·버튼 옆. */
@Composable
fun Progress(modifier: Modifier = Modifier, small: Boolean = false) {
    CircularProgressIndicator(
        modifier = modifier.size(if (small) PickleTheme.sizes.iconMd else PickleTheme.sizes.progress),
        color = MaterialTheme.colorScheme.primary,
        trackColor = MaterialTheme.colorScheme.primaryContainer,
        strokeWidth = if (small) PickleTheme.sizes.progressSmallWidth else PickleTheme.sizes.progressWidth,
    )
}

/** 화면 전체의 상태. */
enum class ScreenStateKind { Failed, Done, Waiting }

/** 화면 전체가 실패·끝남·기다림일 때. 가운데 글, [action] 은 가운데 외곽선 버튼 하나(「닫기」「다시 시도」). */
@Composable
fun ScreenState(
    kind: ScreenStateKind,
    title: String,
    modifier: Modifier = Modifier,
    detail: String? = null,
    action: String? = null,
    onAction: () -> Unit = {},
) {
    Centered(modifier) {
        if (kind == ScreenStateKind.Waiting) Progress()
        Text(title, Modifier.semantics { heading() }, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
        if (detail != null) Text(detail, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall)
        if (action != null) PickleButton(action, onAction, Modifier.widthIn(min = PickleTheme.sizes.stateButtonWidth), ButtonKind.Outline)
    }
}

/** 목록·화면을 불러오지 못했을 때. [onRetry] 가 null 이면(없는 것) 버튼이 없다. */
@Composable
fun LoadFailed(message: String, onRetry: (() -> Unit)?, modifier: Modifier = Modifier) {
    ScreenState(ScreenStateKind.Failed, message, modifier, action = onRetry?.let { stringResource(Res.string.ds_retry) }, onAction = onRetry ?: {})
}

/** 빈 화면: 없다는 말이 먼저, 그다음 안내. 목록에 만들 것이 있으면 아래에 [AddButton] 을 따로 둔다. */
@Composable
fun EmptyView(title: String, modifier: Modifier = Modifier, hint: String? = null, pickle: Boolean = false) {
    Centered(modifier) {
        if (pickle) PickleDisc(PickleTheme.sizes.avatarLg)
        Text(title, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyMedium)
        if (hint != null) Text(hint, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall)
    }
}

// 글씨를 키우면 화면보다 길어질 수 있어 스크롤한다.
@Composable
private fun Centered(modifier: Modifier, content: @Composable ColumnScope.() -> Unit) {
    Box(modifier.fillMaxSize(), Alignment.Center) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = PickleTheme.spacing.xxxl, vertical = PickleTheme.spacing.xl),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
            content = content,
        )
    }
}

/** 화면 단위 오류·되돌리기 어려운 것의 경고 상자. 입력 칸의 오류는 [PickleField] 의 `error` 로. */
@Composable
fun ErrorBox(text: String, modifier: Modifier = Modifier) {
    Surface(
        modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
        shape = PickleTheme.shapes.badge,
        color = MaterialTheme.colorScheme.errorContainer,
        contentColor = MaterialTheme.colorScheme.onErrorContainer,
    ) {
        Row(Modifier.padding(PickleTheme.spacing.md), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            Icon(painterResource(Res.drawable.ic_task_failed), null, Modifier.size(PickleTheme.sizes.iconMd))
            Text(text, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

/** 채팅 위를 덮는 화면이 뜰 때 아래 글칸의 초점을 거둬 자판이 덮은 화면에 남지 않게 한다. 덮는 화면마다 부른다. */
@Composable
fun ClearFocusOnShow() {
    val focus = LocalFocusManager.current
    LaunchedEffect(Unit) { focus.clearFocus() }
}

/**
 * 아래 탭까지 덮는 화면. 바탕은 끝까지 칠하고 내용은 시스템 막대(상태 표시줄·탐색 막대) 안쪽에 둔다.
 */
@Composable
fun OverlayScreen(content: @Composable () -> Unit) {
    ClearFocusOnShow()
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(Modifier.windowInsetsPadding(WindowInsets.systemBars)) { content() }
    }
}

/** 화면 아래에 고정하는 주 동작 자리: 위 선 + 세로 버튼. 본문 스크롤 밖에 둔다. */
@Composable
fun BottomDock(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Column(modifier.fillMaxWidth()) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(
            Modifier.fillMaxWidth().padding(
                start = PickleTheme.spacing.screenHorizontal,
                end = PickleTheme.spacing.screenHorizontal,
                top = PickleTheme.spacing.md,
                bottom = PickleTheme.spacing.xs,
            ),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
            content = content,
        )
    }
}

/**
 * 입력 칸: 이름은 칸 위. [error] 가 있으면 테두리가 빨갛고 칸 아래 빨간 글, [help] 는 평소의 안내 글.
 * 오류 글을 다른 자리([ErrorBox])에 둘 때는 [isError] 만 켠다. 칸의 접근성 이름은 [label] 이다.
 */
@Composable
fun PickleField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    error: String? = null,
    help: String? = null,
    enabled: Boolean = true,
    singleLine: Boolean = true,
    isError: Boolean = error != null,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    /** 위에 [SectionTitle] 이 있어 이름이 겹치면 false. 접근성 이름은 남는다. */
    showLabel: Boolean = true,
    /** 빈 칸 안의 흐린 글. */
    placeholder: String? = null,
    /** 입력 칸 자체에 더할 것(자동 채우기 힌트 등). */
    inputModifier: Modifier = Modifier,
    visualTransformation: VisualTransformation = VisualTransformation.None,
) {
    val under = error ?: help
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        // 이름은 칸의 접근성 이름으로 한 번만 읽는다.
        if (showLabel) Text(label, Modifier.clearAndSetSemantics {}, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
        OutlinedTextField(
            value = value,
            onValueChange = onValueChange,
            modifier = inputModifier.fillMaxWidth().semantics {
                contentDescription = label
                if (error != null) error(error)
            },
            enabled = enabled,
            placeholder = placeholder?.let { { Text(it, style = MaterialTheme.typography.bodyLarge) } },
            isError = isError,
            singleLine = singleLine,
            shape = PickleTheme.shapes.field,
            textStyle = MaterialTheme.typography.bodyLarge,
            keyboardOptions = keyboardOptions,
            keyboardActions = keyboardActions,
            visualTransformation = visualTransformation,
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = PickleTheme.colors.surfaceRaised,
                unfocusedContainerColor = PickleTheme.colors.surfaceRaised,
                errorContainerColor = PickleTheme.colors.surfaceRaised,
                errorTextColor = MaterialTheme.colorScheme.error,
            ),
        )
        if (under != null) {
            Text(under, color = if (error != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}

/**
 * 모든 확인 창. [title] 은 대상이 든 질문(「나리님을 차단할까요?」), [message] 는 결과 한 줄.
 * 왼쪽 닫기 · 오른쪽 동작. 상대·데이터에 닿으면 [danger]. 동작에 「취소」가 있으면 [dismiss] 는 「그대로 두기」.
 * [content] 는 입력 칸처럼 더 둘 것.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PickleConfirmDialog(
    title: String,
    /** null 이면 알리기만 하는 창이라 닫기 하나다. */
    confirm: String?,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    message: String? = null,
    dismiss: String = stringResource(Res.string.ds_close),
    danger: Boolean = false,
    confirmEnabled: Boolean = true,
    content: (@Composable ColumnScope.() -> Unit)? = null,
) {
    PickleDialog(onDismissRequest = onDismiss) {
        Surface(shape = PickleTheme.shapes.dialog, color = PickleTheme.colors.surfaceRaised, contentColor = MaterialTheme.colorScheme.onSurface) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(start = PickleTheme.spacing.xl, end = PickleTheme.spacing.xl, top = PickleTheme.spacing.xl, bottom = PickleTheme.spacing.md),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
            ) {
                Text(title, Modifier.semantics { heading() }, style = PickleTheme.type.emphasis)
                if (message != null) Text(message, style = MaterialTheme.typography.bodyMedium)
                content?.invoke(this)
                // 안 들어가면 동작이 다음 줄 오른쪽으로 간다. 닫기 하나면 오른쪽이다.
                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    PickleButton(dismiss, onDismiss, kind = ButtonKind.Text)
                    if (confirm != null) {
                        Spacer(Modifier.weight(1f))
                        PickleButton(confirm, onConfirm, kind = if (danger) ButtonKind.TextDanger else ButtonKind.Text, enabled = confirmEnabled)
                    }
                }
            }
        }
    }
}

/** 피클 그림. 머리·빈 화면·통화가 같은 그림이다. */
@Composable
fun PickleDisc(size: Dp, modifier: Modifier = Modifier) {
    val look = LocalPickleLook.current
    if (look != null) {
        Canvas(modifier.size(size)) { drawPickleLook(look) }
        return
    }
    Box(modifier.size(size).backgroundShape(PickleTheme.colors.disc, PickleTheme.shapes.pill), Alignment.Center) {
        Image(painterResource(Res.drawable.pickle), contentDescription = null, Modifier.size(size))
    }
}

/** 상대 사람의 첫 글자 원. [photo] 면 프로필 사진 크기를 따른다. */
@Composable
fun InitialAvatar(name: String, modifier: Modifier = Modifier, photo: Boolean = true, look: PickleLook? = null) {
    val size = if (photo) PickleTheme.display.photo else PhotoSize.Normal
    if (size == PhotoSize.Hidden) return
    // 상대가 고른 모습이 있으면 같은 크기로 그린다.
    if (look != null) {
        Canvas(modifier.size(PickleTheme.sizes.avatar * size.scale)) { drawPickleLook(look) }
        return
    }
    Box(modifier.size(PickleTheme.sizes.avatar * size.scale).backgroundShape(MaterialTheme.colorScheme.primaryContainer, PickleTheme.shapes.pill), Alignment.Center) {
        Text(name.take(1), color = MaterialTheme.colorScheme.onPrimaryContainer, style = MaterialTheme.typography.titleSmall)
    }
}

/** 아래에서 올라오는 목록 시트. 고를 줄([ListRow])을 [content] 에 둔다. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PickleSheet(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    // 창 안에서는 키보드 높이가 0 으로 온다.
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = PickleTheme.shapes.sheet,
        containerColor = PickleTheme.colors.surfaceRaised,
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        LayerBack(keyboard, onDismiss)
        SystemTextSize {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = PickleTheme.spacing.lg)) {
                Text(title, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal).semantics { heading() }, style = PickleTheme.type.emphasis)
                content()
            }
        }
    }
}

/** 단추 자리에 붙는 메뉴. 모서리·색은 앱 토큰이다. */
@Composable
fun PickleMenu(expanded: Boolean, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    DropdownMenu(expanded = expanded, onDismissRequest = onDismiss, shape = PickleTheme.shapes.card, containerColor = PickleTheme.colors.surfaceRaised) {
        LayerBack(keyboard = false, onDismiss)
        SystemTextSize { content() }
    }
}

/** [PickleMenu] 의 한 줄. [danger] 는 되돌릴 수 없는 일. */
@Composable
fun PickleMenuItem(text: String, onClick: () -> Unit, enabled: Boolean = true, danger: Boolean = false) {
    DropdownMenuItem(
        text = { Text(text, style = MaterialTheme.typography.bodyLarge, color = if (!enabled) PickleTheme.colors.textOff else if (danger) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface) },
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.heightIn(min = PickleTheme.sizes.touchTarget),
        contentPadding = PaddingValues(horizontal = PickleTheme.spacing.lg),
    )
}

/** 시각 고르기 창(24시간). [initial] 과 고른 값은 `HH:MM` 이다. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PickleTimeDialog(title: String, initial: String, confirm: String, onConfirm: (String) -> Unit, dismiss: String, onDismiss: () -> Unit) {
    val state = rememberTimePickerState(
        initialHour = initial.substringBefore(':').toIntOrNull() ?: 0,
        initialMinute = initial.substringAfter(':').toIntOrNull() ?: 0,
        is24Hour = true,
    )
    // 기본 창 폭은 320dp 화면에서 시계판보다 좁다.
    PickleDialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            Modifier.padding(PickleTheme.spacing.sm).widthIn(max = PickleTheme.sizes.timeDialogWidth),
            shape = PickleTheme.shapes.dialog,
            color = PickleTheme.colors.surfaceRaised,
            contentColor = MaterialTheme.colorScheme.onSurface,
        ) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(start = PickleTheme.spacing.lg, end = PickleTheme.spacing.lg, top = PickleTheme.spacing.xl, bottom = PickleTheme.spacing.sm),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.lg),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(title, Modifier.fillMaxWidth().semantics { heading() }, style = PickleTheme.type.emphasis)
                val density = LocalDensity.current
                CompositionLocalProvider(LocalDensity provides Density(density.density, minOf(density.fontScale, PickleTheme.sizes.timePickerMaxFontScale / PickleTheme.display.text.factor))) {
                    TimePicker(state, layoutType = TimePickerLayoutType.Vertical)
                }
                FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    PickleButton(dismiss, onDismiss, kind = ButtonKind.Text)
                    Spacer(Modifier.weight(1f))
                    PickleButton(confirm, { onConfirm("${state.hour.toString().padStart(2, '0')}:${state.minute.toString().padStart(2, '0')}") }, kind = ButtonKind.Text)
                }
            }
        }
    }
}

