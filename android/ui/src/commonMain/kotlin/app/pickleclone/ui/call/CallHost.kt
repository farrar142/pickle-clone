package app.pickleclone.ui.call

import org.jetbrains.compose.resources.stringResource
import app.pickleclone.ui.elapsedMillis
import app.pickleclone.ui.BackHandler
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.runtime.collectAsState
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.pickleclone.call.CallController
import app.pickleclone.call.CallNotice
import app.pickleclone.call.CallPhase

/** 통화가 있으면 앱 위에 통화 화면이나 끝난 까닭을 띄운다. */
@Composable
fun CallHost(calls: CallController, now: () -> Long = { elapsedMillis() }) {
    val ui = calls.state.collectAsState().value ?: return
    when {
        ui.phase == CallPhase.Ended -> {
            val mic = rememberMicAccess { _, _ -> }
            val blocked = ui.notice == CallNotice.MicBlocked
            // 설정에서 켜고 돌아오면 안내를 걷는다. 통화 버튼을 다시 누르면 걸린다.
            LifecycleResumeEffect(blocked) {
                if (blocked && mic.granted()) calls.dismiss()
                onPauseOrDispose {}
            }
            CallEndedLine(
                stringResource(noticeText(ui.notice ?: CallNotice.Ended)),
                calls::dismiss,
                onSettings = if (blocked) mic::openSettings else null,
            )
        }
        !ui.collapsed -> {
            val focus = LocalFocusManager.current
            LaunchedEffect(Unit) { focus.clearFocus() }
            BackHandler(onBack = calls::collapse)
            CallScreen(ui, now, onSpeaker = calls::toggleSpeaker, onMute = calls::toggleMute, onEnd = { calls.end() }, onCollapse = calls::collapse)
        }
    }
}
