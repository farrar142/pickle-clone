package app.pickleclone.ui.dictation

import androidx.compose.material3.IconButton
import app.pickleclone.ui.resources.dictation_dismiss
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.graphics.Color
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.intl.Locale
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleSheet
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.DeviceSpeech
import app.pickleclone.protocol.Dictation
import app.pickleclone.protocol.DictationNotice
import app.pickleclone.protocol.DictationPhase
import app.pickleclone.protocol.DictationServer
import app.pickleclone.protocol.DictationState
import app.pickleclone.protocol.DraftMarks
import app.pickleclone.protocol.PcmRecorder
import app.pickleclone.ui.call.LocalCall
import androidx.compose.ui.unit.Dp
import app.pickleclone.ui.call.rememberMicAccess
import app.pickleclone.ui.peer.rememberSeenStore
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.dictation_cancel
import app.pickleclone.ui.resources.dictation_listening
import app.pickleclone.ui.resources.dictation_mic_denied
import app.pickleclone.ui.resources.dictation_no_speech
import app.pickleclone.ui.resources.dictation_notice
import app.pickleclone.ui.resources.dictation_notice_ok
import app.pickleclone.ui.resources.dictation_open_settings
import app.pickleclone.ui.resources.dictation_preparing
import app.pickleclone.ui.resources.dictation_release_cancel
import app.pickleclone.ui.resources.dictation_release_send
import app.pickleclone.ui.resources.dictation_say_again
import app.pickleclone.ui.resources.dictation_start
import app.pickleclone.ui.resources.dictation_stop
import app.pickleclone.ui.resources.dictation_transcribing
import app.pickleclone.ui.resources.dictation_unavailable
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 받아쓰기가 앱에서 받는 것. [marks] 는 보낼 때 받아쓴 구간을 읽는다. */
class DictationUi(
    val server: DictationServer,
    /** 시험에서 휴대폰의 녹음·인식 대신 넣는다. */
    val recorder: PcmRecorder? = null,
    val speech: DeviceSpeech? = null,
) {
    val marks = DraftMarks()
}

/** null 이면 마이크가 없는 앱이다. */
val LocalDictation = compositionLocalOf<DictationUi?> { null }

private const val NOTICE_SEEN = "dictation-notice"

/** 입력칸의 받아쓰기: 커서를 아는 글 칸 값, 마이크, 듣는 동안의 띠. */
internal class DictationInput(
    val active: Boolean,
    val field: TextFieldValue,
    val onField: (TextFieldValue) -> Unit,
    val mic: @Composable (enabled: Boolean) -> Unit,
    /** 마이크를 누른 채 말하는 중. 손가락이 있는 입력칸은 두고 [heldBar] 를 그 위에 둔다. */
    val holding: Boolean,
    val heldBar: @Composable () -> Unit,
    /** 듣는 동안 입력칸 자리에 둔다. */
    val bar: @Composable () -> Unit,
    /** 입력칸 위의 알림. */
    val notice: @Composable () -> Unit,
    /** 채팅 화면에 둔다. 알림이 있을 때 무엇이든 누르면 지운다. */
    val dismissOnPress: Modifier,
)

@Composable
internal fun rememberDictationInput(
    draft: String,
    onDraft: (String) -> Unit,
    /** 누른 채 말하고 놓았을 때 보낸다. 지금 못 보내면 false 이고 글은 입력창에 남는다. */
    onHeld: (String) -> Boolean,
): DictationInput? {
    val ui = LocalDictation.current ?: return null
    val platform = rememberDictationPlatform()
    val scope = rememberCoroutineScope()
    val dictation = remember(ui, platform) { Dictation(ui.server, ui.recorder ?: platform.recorder, ui.speech ?: platform.speech, scope) }
    val state by dictation.state.collectAsState()
    var unsupported by remember(ui) { mutableStateOf(false) }
    var denied by remember { mutableStateOf<Boolean?>(null) }
    var explaining by remember { mutableStateOf(false) }
    val focus = LocalFocusManager.current
    val seen = rememberSeenStore()
    val language = Locale.current.language.take(2).lowercase().ifBlank { "ko" }

    fun listen() {
        denied = null
        focus.clearFocus()
        dictation.start(language)
    }
    val access = rememberMicAccess { granted, blocked -> if (granted) listen() else denied = blocked }
    fun askThenListen() = if (access.granted()) listen() else access.request()

    // 화면을 벗어나거나, 통화가 시작되거나, 마이크를 빼앗기면 버린다.
    DisposableEffect(dictation) { onDispose { dictation.cancel() } }
    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { dictation.cancel() }
    val inCall = LocalCall.current?.calls?.state?.collectAsState()?.value != null
    LaunchedEffect(inCall) { if (inCall) dictation.cancel() }
    DisposableEffect(state.active) {
        val stop = if (state.active) platform.watchInterruptions { dictation.cancel() } else null
        onDispose { stop?.invoke() }
    }
    LaunchedEffect(state.unsupported) { if (state.unsupported) unsupported = true }

    var holding by remember { mutableStateOf(false) }
    var cancelling by remember { mutableStateOf(false) }
    var sendResult by remember { mutableStateOf(false) }
    val currentDraft by rememberUpdatedState(draft)
    val held by rememberUpdatedState(onHeld)
    LaunchedEffect(state.result) {
        state.result?.let {
            val text = ui.marks.insert(currentDraft, it)
            onDraft(text)
            if (sendResult && held(text)) onDraft("")
            sendResult = false
            dictation.consume()
        }
    }
    LaunchedEffect(state.notice, state.active) { if (state.notice != null) sendResult = false }
    SideEffect { ui.marks.edited(draft) }

    var field by remember { mutableStateOf(TextFieldValue(draft, TextRange(draft.length))) }
    val shown = if (field.text == draft) {
        field
    } else {
        TextFieldValue(draft, TextRange(if (ui.marks.text == draft) ui.marks.cursor else draft.length))
    }

    if (explaining) {
        PickleSheet(stringResource(Res.string.dictation_start), onDismiss = { explaining = false }) {
            Text(
                stringResource(Res.string.dictation_notice),
                modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                style = MaterialTheme.typography.bodyMedium,
            )
            PickleButton(
                stringResource(Res.string.dictation_notice_ok),
                onClick = {
                    explaining = false
                    seen.save(seen.ids() + NOTICE_SEEN)
                    askThenListen()
                },
                modifier = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal),
            )
        }
    }

    val noticeShown by rememberUpdatedState(state.notice != null || denied != null)
    val dismissOnPress = Modifier.pointerInput(dictation) {
        awaitEachGesture {
            // 누르기 전부터 있던 알림만 지운다. 지우는 것은 누른 곳이 처리한 뒤다.
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val stale = noticeShown
            // 누른 곳이 up 을 써도 알 수 있게 모든 손가락이 떨어질 때까지 본다.
            do {
                val event = awaitPointerEvent(PointerEventPass.Final)
            } while (event.changes.any { it.pressed })
            if (stale) {
                dictation.dismissNotice()
                denied = null
            }
        }
    }

    return DictationInput(
        active = state.active,
        field = shown,
        onField = {
            field = it
            ui.marks.edited(it.text, it.selection.end)
            dictation.dismissNotice()
            denied = null
            onDraft(it.text)
        },
        mic = { enabled ->
            if (!unsupported && !inCall) {
                val tap = { if (NOTICE_SEEN in seen.ids()) askThenListen() else explaining = true }
                val gesture = HoldGesture(
                    onStart = {
                        // 처음이라 안내나 권한을 물어야 하면 누른 것으로 친다.
                        if (NOTICE_SEEN in seen.ids() && access.granted()) {
                            holding = true
                            cancelling = false
                            sendResult = false
                            listen()
                        } else {
                            tap()
                        }
                    },
                    onCancelling = { cancelling = it },
                    onRelease = { cancel ->
                        if (holding) {
                            holding = false
                            if (cancel || dictation.state.value.phase != DictationPhase.Listening) dictation.cancel() else {
                                sendResult = true
                                dictation.stop()
                            }
                        }
                    },
                )
                MicButton(enabled, gesture, tap)
            }
        },
        holding = holding,
        heldBar = {
            Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
                if (state.partial.isNotEmpty()) Latest(state.partial, MaterialTheme.colorScheme.onSurface)
                Text(
                    stringResource(if (cancelling) Res.string.dictation_release_cancel else Res.string.dictation_release_send),
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (cancelling) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        bar = { ListeningBar(state, onStop = dictation::stop, onCancel = dictation::cancel) },
        notice = { Notice(state.notice, denied, onSettings = access::openSettings) { dictation.dismissNotice(); denied = null } },
        dismissOnPress = dismissOnPress,
    )
}

private class HoldGesture(val onStart: () -> Unit, val onCancelling: (Boolean) -> Unit, val onRelease: (cancel: Boolean) -> Unit)

/** 길게 누르면 시작하고 놓으면 끝난다. 짧게 누른 것은 건드리지 않아 버튼의 누름이 받는다. */
private fun Modifier.holdToTalk(cancelSlide: Dp, gesture: () -> HoldGesture): Modifier = pointerInput(Unit) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val released = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
            while (awaitPointerEvent(PointerEventPass.Initial).changes.any { it.id == down.id && it.pressed }) Unit
        }
        if (released != null) return@awaitEachGesture
        gesture().onStart()
        var cancel = false
        var finished = false
        try {
            while (!finished) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: break
                // 버튼이 누름으로 받지 않게 먼저 쓴다.
                change.consume()
                val up = down.position.y - change.position.y > cancelSlide.toPx()
                if (up != cancel) {
                    cancel = up
                    gesture().onCancelling(up)
                }
                finished = !change.pressed
            }
        } finally {
            gesture().onRelease(cancel || !finished)
        }
    }
}

@Composable
private fun MicButton(enabled: Boolean, hold: HoldGesture, onClick: () -> Unit) {
    val current by rememberUpdatedState(hold)
    val label = stringResource(Res.string.dictation_start)
    val slide = PickleTheme.sizes.cancelSlide
    Box(
        Modifier
            .size(PickleTheme.sizes.touchTarget)
            .then(if (enabled) Modifier.holdToTalk(slide) { current } else Modifier)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(PickleIcons.Mic), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.icon), tint = if (enabled) MaterialTheme.colorScheme.onSurfaceVariant else PickleTheme.colors.textOff)
    }
}

/** 긴 글은 몇 줄 높이 안에서 끝(방금 말한 곳)을 보인다. */
@Composable
private fun Latest(text: String, color: Color, modifier: Modifier = Modifier) {
    val scroll = rememberScrollState()
    LaunchedEffect(text, scroll.maxValue) { scroll.scrollTo(scroll.maxValue) }
    Box(modifier.fillMaxWidth().heightIn(max = PickleTheme.sizes.touchTarget * 2).verticalScroll(scroll)) {
        Text(text, style = MaterialTheme.typography.bodyMedium, color = color)
    }
}

@Composable
private fun ListeningBar(state: DictationState, onStop: () -> Unit, onCancel: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val status = when {
        state.phase == DictationPhase.Starting || state.preparing && state.phase == DictationPhase.Transcribing -> Res.string.dictation_preparing
        state.phase == DictationPhase.Transcribing -> Res.string.dictation_transcribing
        else -> Res.string.dictation_listening
    }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Latest(state.partial.ifEmpty { stringResource(status) }, if (state.partial.isEmpty()) scheme.onSurfaceVariant else scheme.onSurface)
        Box(Modifier.fillMaxWidth().height(PickleTheme.spacing.xs).background(scheme.surfaceContainer, PickleTheme.shapes.pill)) {
            Box(Modifier.fillMaxWidth(state.level).fillMaxHeight().background(scheme.primary, PickleTheme.shapes.pill))
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm, Alignment.End)) {
            PickleButton(stringResource(Res.string.dictation_cancel), onCancel, kind = ButtonKind.Outline)
            PickleButton(stringResource(Res.string.dictation_stop), onStop, enabled = state.phase == DictationPhase.Listening)
        }
    }
}

@Composable
private fun Notice(notice: DictationNotice?, denied: Boolean?, onSettings: () -> Unit, onDismiss: () -> Unit) {
    val text = when {
        denied != null -> Res.string.dictation_mic_denied
        notice == DictationNotice.NoSpeech -> Res.string.dictation_no_speech
        notice == DictationNotice.Unavailable -> Res.string.dictation_unavailable
        notice == DictationNotice.SayAgain -> Res.string.dictation_say_again
        else -> return
    }
    Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(text), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        if (denied == true) PickleButton(stringResource(Res.string.dictation_open_settings), onSettings, kind = ButtonKind.Text)
        IconButton(onDismiss) { Icon(painterResource(PickleIcons.Close), stringResource(Res.string.dictation_dismiss), Modifier.size(PickleTheme.sizes.iconSm)) }
    }
}
