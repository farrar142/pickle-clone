package app.pickleclone.ui.call

import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.res.stringResource as androidStringResource
import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.lifecycle.compose.LifecycleResumeEffect
import app.pickleclone.R
import app.pickleclone.call.CallController
import app.pickleclone.call.CallNotice
import app.pickleclone.call.CallPhase
import app.pickleclone.call.CallUi
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CallControls
import app.pickleclone.designsystem.CallToggle
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.call_busy
import app.pickleclone.ui.resources.call_close
import app.pickleclone.ui.resources.call_collapse
import app.pickleclone.ui.resources.call_connecting
import app.pickleclone.ui.resources.call_ended
import app.pickleclone.ui.resources.call_ended_lost
import app.pickleclone.ui.resources.call_ended_max_length
import app.pickleclone.ui.resources.call_ended_model_stall
import app.pickleclone.ui.resources.call_ended_not_joined
import app.pickleclone.ui.resources.call_ended_phone
import app.pickleclone.ui.resources.call_ended_restart
import app.pickleclone.ui.resources.call_ended_silence
import app.pickleclone.ui.resources.call_ended_voice_unavailable
import app.pickleclone.ui.resources.call_failed
import app.pickleclone.ui.resources.call_mic_denied
import app.pickleclone.ui.resources.call_mute
import app.pickleclone.ui.resources.call_muted_state
import app.pickleclone.ui.resources.call_open_settings
import app.pickleclone.ui.resources.call_practice_active
import app.pickleclone.ui.resources.call_rate_limited
import app.pickleclone.ui.resources.call_reconnecting
import app.pickleclone.ui.resources.call_speaker
import kotlinx.coroutines.delay
import org.jetbrains.compose.resources.StringResource

/** 통화가 있으면 앱 위에 통화 화면이나 끝난 까닭을 띄운다. */
@Composable
fun CallHost(calls: CallController, now: () -> Long = android.os.SystemClock::elapsedRealtime) {
    val ui = calls.state.collectAsState().value ?: return
    when {
        ui.phase == CallPhase.Ended -> {
            val context = LocalContext.current
            val blocked = ui.notice == CallNotice.MicBlocked
            // 설정에서 켜고 돌아오면 안내를 걷는다. 통화 버튼을 다시 누르면 걸린다.
            LifecycleResumeEffect(blocked) {
                if (blocked && context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) calls.dismiss()
                onPauseOrDispose {}
            }
            CallEndedLine(
                stringResource(noticeText(ui.notice ?: CallNotice.Ended)),
                calls::dismiss,
                onSettings = if (blocked) ({ context.openAppSettings() }) else null,
            )
        }
        !ui.collapsed -> {
            BackHandler(onBack = calls::collapse)
            CallScreen(ui, now, onSpeaker = calls::toggleSpeaker, onMute = calls::toggleMute, onEnd = { calls.end() }, onCollapse = calls::collapse)
        }
    }
}

@Composable
internal fun CallScreen(ui: CallUi, now: () -> Long, onSpeaker: () -> Unit, onMute: () -> Unit, onEnd: () -> Unit, onCollapse: () -> Unit) {
    // Surface 가 뒤 화면으로 가는 누름을 막는다.
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.sm)) {
                PickleButton(stringResource(Res.string.call_collapse), onCollapse, kind = ButtonKind.Text)
            }
            Column(
                Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm, Alignment.CenterVertically),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(Modifier.background(PickleTheme.colors.tonal, PickleTheme.shapes.pill).padding(PickleTheme.spacing.lg)) { PickleDisc(PickleTheme.sizes.pickleLg) }
                Text(
                    ui.pickleName,
                    modifier = Modifier.padding(top = PickleTheme.spacing.lg),
                    style = MaterialTheme.typography.headlineSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    textAlign = TextAlign.Center,
                )
                Text(
                    when (ui.phase) {
                        CallPhase.Connecting -> stringResource(Res.string.call_connecting)
                        CallPhase.Reconnecting -> stringResource(Res.string.call_reconnecting)
                        else -> elapsed(ui.activeSince, now)
                    },
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            CallBar(ui.speaker, onSpeaker, ui.muted, onMute, onEnd, Modifier.padding(PickleTheme.spacing.screenHorizontal, PickleTheme.spacing.md))
        }
    }
}

/** 스피커·음소거 토글과 「끊기」. 음성 통화 화면과 접은 통화가 같이 쓴다. */
@Composable
internal fun CallBar(speaker: Boolean, onSpeaker: () -> Unit, muted: Boolean, onMute: () -> Unit, onEnd: () -> Unit, modifier: Modifier = Modifier) {
    CallControls(
        listOf(speakerToggle(speaker, onSpeaker), muteToggle(muted, onMute)),
        androidStringResource(R.string.call_end),
        PickleIcons.CallEnd,
        onEnd,
        modifier,
    )
}

@Composable
internal fun speakerToggle(on: Boolean, onToggle: () -> Unit) = CallToggle(stringResource(Res.string.call_speaker), PickleIcons.Speaker, on, onToggle)

@Composable
internal fun muteToggle(muted: Boolean, onToggle: () -> Unit) = CallToggle(
    stringResource(Res.string.call_mute),
    if (muted) PickleIcons.MicOff else PickleIcons.Mic,
    muted,
    onToggle,
    if (muted) stringResource(Res.string.call_muted_state) else null,
)

@Composable
internal fun elapsed(since: Long?, now: () -> Long): String {
    var time by remember { mutableLongStateOf(now()) }
    LaunchedEffect(since) {
        while (since != null) {
            time = now()
            delay(1_000)
        }
    }
    val seconds = if (since == null) 0 else ((time - since) / 1_000).coerceAtLeast(0)
    return "%d:%02d".format(seconds / 60, seconds % 60)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CallEndedLine(line: String, onClose: () -> Unit, onSettings: (() -> Unit)? = null) {
    Box(Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = PickleTheme.spacing.md, vertical = PickleTheme.spacing.xs), Alignment.TopCenter) {
        Surface(Modifier.fillMaxWidth(), shape = PickleTheme.shapes.card, color = MaterialTheme.colorScheme.inverseSurface, shadowElevation = PickleTheme.elevation.floating) {
            // 글씨를 키우면 버튼이 아랫줄로 간다.
            FlowRow(
                Modifier.padding(start = PickleTheme.spacing.lg, end = PickleTheme.spacing.xs, top = PickleTheme.spacing.xs, bottom = PickleTheme.spacing.xs),
                horizontalArrangement = Arrangement.End,
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    line,
                    modifier = Modifier.weight(1f).padding(vertical = PickleTheme.spacing.sm),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.inverseOnSurface,
                )
                if (onSettings != null) BannerButton(stringResource(Res.string.call_open_settings), onSettings)
                BannerButton(stringResource(Res.string.call_close), onClose)
            }
        }
    }
}

@Composable
private fun BannerButton(label: String, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.heightIn(min = PickleTheme.sizes.touchTarget)) {
        Text(label, style = MaterialTheme.typography.labelLarge.copy(textDecoration = TextDecoration.Underline), color = MaterialTheme.colorScheme.inverseOnSurface)
    }
}

private fun noticeText(notice: CallNotice): StringResource = when (notice) {
    CallNotice.Phone -> Res.string.call_ended_phone
    CallNotice.Silence -> Res.string.call_ended_silence
    CallNotice.MaxLength -> Res.string.call_ended_max_length
    CallNotice.Lost -> Res.string.call_ended_lost
    CallNotice.NotJoined -> Res.string.call_ended_not_joined
    CallNotice.Restart -> Res.string.call_ended_restart
    CallNotice.VoiceUnavailable -> Res.string.call_ended_voice_unavailable
    CallNotice.ModelStall -> Res.string.call_ended_model_stall
    CallNotice.Busy -> Res.string.call_busy
    CallNotice.PracticeCall -> Res.string.call_practice_active
    CallNotice.RateLimited -> Res.string.call_rate_limited
    CallNotice.MicDenied, CallNotice.MicBlocked -> Res.string.call_mic_denied
    CallNotice.Failed -> Res.string.call_failed
    CallNotice.Ended -> Res.string.call_ended
}
