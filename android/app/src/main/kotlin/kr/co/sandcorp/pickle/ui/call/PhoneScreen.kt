package kr.co.sandcorp.pickle.ui.call

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.call.PhoneCallController
import kr.co.sandcorp.pickle.call.PhoneError
import kr.co.sandcorp.pickle.call.PhoneNotice
import kr.co.sandcorp.pickle.call.PhonePhase
import kr.co.sandcorp.pickle.call.PhoneScript
import kr.co.sandcorp.pickle.call.PhoneUi
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.push.PushNotifier

/** 연습 전화가 오면 앱 위에 받는 화면을 띄운다. 앞에 올 때와 다시 이어졌을 때([online]) 거는 중인 전화를 묻는다. */
@Composable
fun PhoneHost(phone: PhoneCallController, online: Int = 0, questions: List<PhoneQuestion> = emptyList()) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(phone, online, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { phone.check() }
    }
    val ui = phone.state.collectAsState().value ?: return
    val context = LocalContext.current
    // 받는 화면이 보이면 그 전화의 알림을 거둔다. 뒤에 있을 때는 알림이 남는다.
    if (ui.phase == PhonePhase.Ringing) {
        LaunchedEffect(ui.phoneCallId, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { NotificationManagerCompat.from(context).cancel(ui.phoneCallId, PushNotifier.PHONE_ID) }
        }
    }
    if (ui.phase == PhonePhase.Ended) {
        CallEndedLine(
            stringResource(
                when (ui.notice) {
                    PhoneNotice.Gone -> R.string.phone_gone
                    PhoneNotice.Failed -> R.string.call_failed
                    else -> R.string.call_ended
                },
            ),
            phone::dismiss,
        )
        return
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) phone.talk() else phone.micDenied(context.micBlocked())
    }
    // 60초 안에 받지 않으면 서버가 「응답 없음」으로 끝낸다. 뒤로 가기로는 닫지 않는다.
    BackHandler {}
    PhoneScreen(
        ui,
        questions.lastOrNull { it.phoneCallId == ui.phoneCallId },
        onPickUp = phone::pickUp,
        onDecline = phone::decline,
        onScript = phone::choose,
        onTalk = {
            if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) phone.talk() else ask.launch(Manifest.permission.RECORD_AUDIO)
        },
        onSpeaker = phone::toggleSpeaker,
        onHangUp = phone::hangUp,
        onSettings = { context.openAppSettings() },
    )
}

@Composable
private fun PhoneScreen(
    ui: PhoneUi,
    question: PhoneQuestion?,
    onPickUp: () -> Unit,
    onDecline: () -> Unit,
    onScript: (PhoneScript) -> Unit,
    onTalk: () -> Unit,
    onSpeaker: () -> Unit,
    onHangUp: () -> Unit,
    onSettings: () -> Unit,
) {
    val scheme = MaterialTheme.colorScheme
    val wide = Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget)
    Surface(Modifier.fillMaxSize(), color = scheme.background) {
        Column(
            Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().padding(horizontal = PickleTheme.spacing.screenHorizontal),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                stringResource(R.string.phone_title, ui.label),
                modifier = Modifier.padding(top = PickleTheme.spacing.xxxl),
                style = MaterialTheme.typography.headlineSmall,
                color = scheme.onSurface,
                textAlign = TextAlign.Center,
            )
            if (ui.phase == PhonePhase.Connecting) {
                Text(stringResource(R.string.call_connecting), Modifier.padding(top = PickleTheme.spacing.sm), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant)
            }
            // 대본이 말하는 줄을 내가 한 말로 읽지 않게 무엇을 골랐는지 통화 내내 보인다.
            ui.script?.let {
                Text(stringResource(R.string.phone_script_chosen, stringResource(scriptText(it))), Modifier.padding(top = PickleTheme.spacing.sm), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant)
            }
            ui.error?.let {
                Text(
                    stringResource(if (it == PhoneError.Request) R.string.phone_request_failed else R.string.phone_mic_denied),
                    Modifier.padding(top = PickleTheme.spacing.md),
                    style = MaterialTheme.typography.bodyMedium,
                    color = scheme.error,
                )
                if (it == PhoneError.MicBlocked) TextButton(onSettings) { Text(stringResource(R.string.call_open_settings)) }
            }
            if (ui.phase == PhonePhase.Ringing) {
                Spacer(Modifier.weight(1f))
                Row(Modifier.fillMaxWidth().padding(bottom = PickleTheme.spacing.xxxl), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                    Button(
                        onDecline,
                        Modifier.weight(1f).heightIn(min = PickleTheme.sizes.touchTarget),
                        enabled = !ui.busy,
                        colors = ButtonDefaults.buttonColors(containerColor = scheme.error, contentColor = scheme.onError),
                    ) { Text(stringResource(R.string.phone_decline)) }
                    Button(onPickUp, Modifier.weight(1f).heightIn(min = PickleTheme.sizes.touchTarget), enabled = !ui.busy) { Text(stringResource(R.string.phone_pick_up)) }
                }
            } else {
                Column(
                    Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(top = PickleTheme.spacing.xxl),
                    verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
                ) {
                    val active = ui.phase == PhonePhase.Active
                    if (question != null) {
                        Text(stringResource(R.string.phone_owner_asked), style = MaterialTheme.typography.labelMedium, color = scheme.primary)
                        PhoneQuestionForm(question)
                    }
                    ui.line?.let {
                        Text(if (it.speaker == "pickle") stringResource(R.string.peer_mine) else ui.label, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
                        Text(it.text, Modifier.padding(bottom = PickleTheme.spacing.md), style = MaterialTheme.typography.bodyLarge, color = scheme.onSurface)
                    }
                    if (!ui.talking) {
                        val chosen = ui.script
                        for (script in if (chosen == null) PhoneScript.entries else listOf(chosen)) {
                            OutlinedButton({ onScript(script) }, wide, enabled = active && !ui.busy && chosen == null) { Text(stringResource(scriptText(script))) }
                        }
                    }
                    Button(onTalk, wide, enabled = active) {
                        Text(stringResource(if (!ui.talking) R.string.phone_talk else if (ui.muted) R.string.phone_unmute else R.string.call_mute))
                    }
                }
                TextButton(onSpeaker) { Text(stringResource(if (ui.speaker) R.string.phone_earpiece else R.string.call_speaker)) }
                Button(
                    onHangUp,
                    wide.padding(bottom = PickleTheme.spacing.xl),
                    colors = ButtonDefaults.buttonColors(containerColor = scheme.error, contentColor = scheme.onError),
                ) { Text(stringResource(R.string.phone_hang_up)) }
            }
        }
    }
}

private fun scriptText(script: PhoneScript): Int = when (script) {
    PhoneScript.Accept -> R.string.phone_script_accept
    PhoneScript.OtherTime -> R.string.phone_script_other_time
    PhoneScript.Deposit -> R.string.phone_script_deposit
    PhoneScript.Unknown -> R.string.phone_script_unknown
    PhoneScript.HangUp -> R.string.phone_script_hang_up
}
