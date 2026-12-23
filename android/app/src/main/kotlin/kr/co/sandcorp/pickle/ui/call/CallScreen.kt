package kr.co.sandcorp.pickle.ui.call

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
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
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.delay
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.call.CallController
import kr.co.sandcorp.pickle.call.CallNotice
import kr.co.sandcorp.pickle.call.CallPhase
import kr.co.sandcorp.pickle.call.CallUi
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text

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
                TextButton(onClick = onCollapse) { Text(stringResource(R.string.call_collapse)) }
            }
            Spacer(Modifier.weight(1f))
            Box(
                Modifier.size(PickleTheme.sizes.avatarLg * 2).background(MaterialTheme.colorScheme.primary, PickleTheme.shapes.pill),
                Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.ic_notification), contentDescription = null, Modifier.size(PickleTheme.sizes.avatarLg), tint = MaterialTheme.colorScheme.onPrimary)
            }
            Text(
                ui.pickleName,
                modifier = Modifier.padding(top = PickleTheme.spacing.xxl),
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                when (ui.phase) {
                    CallPhase.Connecting -> stringResource(R.string.call_connecting)
                    CallPhase.Reconnecting -> stringResource(R.string.call_reconnecting)
                    else -> elapsed(ui.activeSince, now)
                },
                modifier = Modifier.padding(top = PickleTheme.spacing.sm),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.weight(2f))
            Row(Modifier.fillMaxWidth().padding(bottom = PickleTheme.spacing.xxxl), horizontalArrangement = Arrangement.SpaceEvenly) {
                CallButton(R.drawable.ic_speaker, R.string.call_speaker, ui.speaker, onSpeaker)
                CallButton(if (ui.muted) R.drawable.ic_mic_off else PickleIcons.Mic, R.string.call_mute, ui.muted, onMute)
                CallButton(R.drawable.ic_call_end, R.string.call_end, false, onEnd, danger = true)
            }
        }
    }
}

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

@Composable
private fun CallButton(icon: Int, label: Int, on: Boolean, onClick: () -> Unit, danger: Boolean = false) {
    val scheme = MaterialTheme.colorScheme
    val text = stringResource(label)
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        FilledIconButton(
            onClick = onClick,
            modifier = Modifier.size(PickleTheme.sizes.avatarLg).semantics {
                contentDescription = text
                selected = on
            },
            shape = PickleTheme.shapes.pill,
            colors = IconButtonDefaults.filledIconButtonColors(
                containerColor = if (danger) scheme.error else if (on) scheme.primary else scheme.surfaceVariant,
                contentColor = if (danger) scheme.onError else if (on) scheme.onPrimary else scheme.onSurfaceVariant,
            ),
        ) {
            Icon(painterResource(icon), contentDescription = null, Modifier.size(PickleTheme.sizes.iconLg))
        }
        Text(text, modifier = Modifier.padding(top = PickleTheme.spacing.sm), style = MaterialTheme.typography.labelMedium, color = scheme.onSurface)
    }
}

@Composable
internal fun CallEndedLine(line: String, onClose: () -> Unit, onSettings: (() -> Unit)? = null) {
    Box(Modifier.fillMaxSize().statusBarsPadding().padding(PickleTheme.spacing.screenHorizontal), Alignment.TopCenter) {
        Surface(Modifier.fillMaxWidth(), shape = PickleTheme.shapes.card, color = MaterialTheme.colorScheme.inverseSurface, shadowElevation = PickleTheme.elevation.floating) {
            Row(Modifier.padding(start = PickleTheme.spacing.cardPadding), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    line,
                    modifier = Modifier.weight(1f).padding(vertical = PickleTheme.spacing.md),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.inverseOnSurface,
                    textAlign = TextAlign.Start,
                )
                if (onSettings != null) {
                    TextButton(onClick = onSettings, modifier = Modifier.heightIn(min = PickleTheme.sizes.touchTarget)) {
                        Text(stringResource(R.string.call_open_settings), color = MaterialTheme.colorScheme.inversePrimary)
                    }
                }
                TextButton(onClick = onClose, modifier = Modifier.heightIn(min = PickleTheme.sizes.touchTarget)) {
                    Text(stringResource(R.string.call_close), color = MaterialTheme.colorScheme.inversePrimary)
                }
            }
        }
    }
}

private fun noticeText(notice: CallNotice): Int = when (notice) {
    CallNotice.Phone -> R.string.call_ended_phone
    CallNotice.Silence -> R.string.call_ended_silence
    CallNotice.MaxLength -> R.string.call_ended_max_length
    CallNotice.Lost -> R.string.call_ended_lost
    CallNotice.NotJoined -> R.string.call_ended_not_joined
    CallNotice.Restart -> R.string.call_ended_restart
    CallNotice.VoiceUnavailable -> R.string.call_ended_voice_unavailable
    CallNotice.ModelStall -> R.string.call_ended_model_stall
    CallNotice.Busy -> R.string.call_busy
    CallNotice.PracticeCall -> R.string.call_practice_active
    CallNotice.RateLimited -> R.string.call_rate_limited
    CallNotice.MicDenied, CallNotice.MicBlocked -> R.string.call_mic_denied
    CallNotice.Failed -> R.string.call_failed
    CallNotice.Ended -> R.string.call_ended
}
