package app.pickleclone.ui.call

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.call.PhoneCallController
import app.pickleclone.call.PhoneError
import app.pickleclone.call.PhoneNotice
import app.pickleclone.call.PhonePhase
import app.pickleclone.call.PhoneScript
import app.pickleclone.call.PhoneUi
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CallControls
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.CenteredState
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.call_close
import app.pickleclone.ui.resources.call_connecting
import app.pickleclone.ui.resources.call_ended
import app.pickleclone.ui.resources.call_failed
import app.pickleclone.ui.resources.call_open_settings
import app.pickleclone.ui.resources.peer_mine
import app.pickleclone.ui.resources.phone_decline
import app.pickleclone.ui.resources.phone_gone
import app.pickleclone.ui.resources.phone_hang_up
import app.pickleclone.ui.resources.phone_mic_denied
import app.pickleclone.ui.resources.phone_owner_asked
import app.pickleclone.ui.resources.phone_pick_up
import app.pickleclone.ui.resources.phone_request_failed
import app.pickleclone.ui.resources.phone_script_accept
import app.pickleclone.ui.resources.phone_script_chosen
import app.pickleclone.ui.resources.phone_script_deposit
import app.pickleclone.ui.resources.phone_script_hang_up
import app.pickleclone.ui.resources.phone_script_other_time
import app.pickleclone.ui.resources.phone_script_unknown
import app.pickleclone.ui.resources.phone_scripts
import app.pickleclone.ui.resources.phone_talk
import app.pickleclone.ui.resources.phone_title
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

/** 연습 전화가 오면 앱 위에 받는 화면을 띄운다. 앞에 올 때와 다시 이어졌을 때([online]) 거는 중인 전화를 묻는다. */
@Composable
fun PhoneHost(phone: PhoneCallController, online: Int = 0, questions: List<PhoneQuestion> = emptyList()) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(phone, online, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { phone.check() }
    }
    val ui = phone.state.collectAsState().value ?: return
    val context = LocalContext.current
    val notifier = LocalNotifier.current
    // 받는 화면이 보이면 그 전화의 알림을 거둔다. 뒤에 있을 때는 알림이 남는다.
    if (ui.phase == PhonePhase.Ringing) {
        LaunchedEffect(ui.phoneCallId, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { notifier.cancelRinging(ui.phoneCallId) }
        }
    }
    if (ui.phase == PhonePhase.Ended) {
        BackHandler(onBack = phone::dismiss)
        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
            CenteredState(
                stringResource(
                    when (ui.notice) {
                        PhoneNotice.Gone -> Res.string.phone_gone
                        PhoneNotice.Failed -> Res.string.call_failed
                        else -> Res.string.call_ended
                    },
                ),
                Modifier.statusBarsPadding().navigationBarsPadding(),
                action = stringResource(Res.string.call_close),
                onAction = phone::dismiss,
            )
        }
        return
    }
    // 설정에서 마이크를 켜고 돌아오면 「직접 말하기」를 다시 켠다.
    LifecycleResumeEffect(ui.error) {
        if (ui.error == PhoneError.MicBlocked && context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) phone.micAllowed()
        onPauseOrDispose {}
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
    Surface(Modifier.fillMaxSize(), color = scheme.background) {
        Column(Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding()) {
            val title = stringResource(Res.string.phone_title, ui.label)
            if (ui.phase == PhonePhase.Ringing) {
                Ringing(title, ui, onPickUp, onDecline)
                return@Column
            }
            Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)) {
                Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = scheme.onSurface)
                if (ui.phase == PhonePhase.Connecting) Caption(stringResource(Res.string.call_connecting))
                // 대본이 말하는 줄을 내가 한 말로 읽지 않게 무엇을 골랐는지 통화 내내 보인다.
                ui.script?.let { Caption(stringResource(Res.string.phone_script_chosen, stringResource(scriptText(it)))) }
            }
            HorizontalDivider(color = scheme.outlineVariant)
            val active = ui.phase == PhonePhase.Active
            val scripts = !ui.talking && ui.script == null
            Column(
                Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.md),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
            ) {
                val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
                ui.line?.let {
                    Column(side) {
                        Caption(if (it.speaker == "pickle") stringResource(Res.string.peer_mine) else ui.label)
                        Text(it.text, style = MaterialTheme.typography.bodyLarge, color = scheme.onSurface)
                    }
                }
                if (question != null) {
                    Box(side) { StatusCard(CardState.Ask, band = stringResource(Res.string.phone_owner_asked)) { PhoneQuestionForm(question) } }
                }
                if (scripts) {
                    SectionTitle(stringResource(Res.string.phone_scripts))
                    if (ui.error == PhoneError.Request) ErrorBox(stringResource(Res.string.phone_request_failed), side)
                    for (script in PhoneScript.entries) {
                        PickleButton(stringResource(scriptText(script)), { onScript(script) }, side, ButtonKind.Outline, enabled = active && !ui.busy)
                    }
                }
            }
            HorizontalDivider(color = scheme.outlineVariant)
            Column(
                Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
            ) {
                when (ui.error) {
                    PhoneError.Request -> if (!scripts) ErrorBox(stringResource(Res.string.phone_request_failed))
                    PhoneError.MicDenied, PhoneError.MicBlocked -> ErrorBox(stringResource(Res.string.phone_mic_denied))
                    null -> Unit
                }
                val blocked = ui.error == PhoneError.MicBlocked
                if (blocked) PickleButton(stringResource(Res.string.call_open_settings), onSettings, Modifier.align(Alignment.CenterHorizontally), ButtonKind.Text)
                if (!ui.talking) {
                    PickleButton(stringResource(Res.string.phone_talk), onTalk, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = active && !blocked, icon = PickleIcons.Mic)
                }
                CallControls(
                    listOfNotNull(speakerToggle(ui.speaker, onSpeaker), if (ui.talking) muteToggle(ui.muted, onTalk) else null),
                    stringResource(Res.string.phone_hang_up),
                    PickleIcons.CallEnd,
                    onHangUp,
                )
            }
        }
    }
}

@Composable
private fun Caption(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 걸려 온 화면: 가운데 피클, 아래에 거절·받기. */
@Composable
private fun ColumnScope.Ringing(title: String, ui: PhoneUi, onPickUp: () -> Unit, onDecline: () -> Unit) {
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.xxl),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xl, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        PickleDisc(PickleTheme.sizes.avatarLg)
        Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        if (ui.error == PhoneError.Request) ErrorBox(stringResource(Res.string.phone_request_failed))
        Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
            PickleButton(stringResource(Res.string.phone_decline), onDecline, Modifier.weight(1f), ButtonKind.Outline, enabled = !ui.busy)
            PickleButton(stringResource(Res.string.phone_pick_up), onPickUp, Modifier.weight(1f), enabled = !ui.busy)
        }
    }
}

private fun scriptText(script: PhoneScript): StringResource = when (script) {
    PhoneScript.Accept -> Res.string.phone_script_accept
    PhoneScript.OtherTime -> Res.string.phone_script_other_time
    PhoneScript.Deposit -> Res.string.phone_script_deposit
    PhoneScript.Unknown -> Res.string.phone_script_unknown
    PhoneScript.HangUp -> Res.string.phone_script_hang_up
}
