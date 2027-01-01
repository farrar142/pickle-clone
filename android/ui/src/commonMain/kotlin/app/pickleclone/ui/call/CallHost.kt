package app.pickleclone.ui.call

import kotlinx.coroutines.delay
import app.pickleclone.call.CallUi
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import org.jetbrains.compose.resources.stringResource
import app.pickleclone.ui.elapsedMillis
import app.pickleclone.ui.periodLimitText
import app.pickleclone.ui.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.runtime.collectAsState
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.pickleclone.call.CallController
import app.pickleclone.call.CallNotice
import app.pickleclone.call.CallPhase

/** 끝난 까닭이 저절로 걷히기까지. */
internal const val CALL_NOTICE_MS = 6_000L

/**
 * [content] 위에 통화 화면을 띄운다. 끝난 까닭은 화면을 덮지 않고 [content] 위의 자리를 차지해 머리글을 가리지 않는다.
 */
@Composable
fun CallHost(calls: CallController, now: () -> Long = { elapsedMillis() }, content: @Composable () -> Unit = {}) {
    val ui = calls.state.collectAsState().value
    val ended = ui?.takeIf { it.phase == CallPhase.Ended }
    Column(Modifier.fillMaxSize()) {
        if (ended != null) CallNoticeBar(calls, ended)
        // 안내가 상태 표시줄 자리를 썼으면 아래 화면은 다시 비우지 않는다.
        Box(Modifier.weight(1f).then(if (ended != null) Modifier.consumeWindowInsets(WindowInsets.statusBars) else Modifier)) { content() }
    }
    if (ui != null && ended == null && !ui.collapsed) {
        val focus = LocalFocusManager.current
        LaunchedEffect(Unit) { focus.clearFocus() }
        BackHandler(onBack = calls::collapse)
        CallScreen(ui, now, onSpeaker = calls::toggleSpeaker, onMute = calls::toggleMute, onEnd = { calls.end() }, onCollapse = calls::collapse)
    }
}

@Composable
private fun CallNoticeBar(calls: CallController, ui: CallUi) {
    val mic = rememberMicAccess { _, _ -> }
    val blocked = ui.notice == CallNotice.MicBlocked
    // 설정에서 켜고 돌아오면 안내를 걷는다. 통화 버튼을 다시 누르면 걸린다.
    LifecycleResumeEffect(blocked) {
        if (blocked && mic.granted()) calls.dismiss()
        onPauseOrDispose {}
    }
    if (!blocked) {
        LaunchedEffect(ui.notice) {
            delay(CALL_NOTICE_MS)
            calls.dismiss()
        }
    }
    CallEndedLine(
        periodLimitText()?.takeIf { ui.notice == CallNotice.UsageExhausted } ?: stringResource(noticeText(ui.notice ?: CallNotice.Ended)),
        calls::dismiss,
        onSettings = if (blocked) mic::openSettings else null,
    )
}
