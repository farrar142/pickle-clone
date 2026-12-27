package app.pickleclone.ui.call

import android.Manifest
import android.content.pm.PackageManager
import app.pickleclone.ui.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.call.PhoneCallController
import app.pickleclone.call.PhoneError
import app.pickleclone.call.PhoneNotice
import app.pickleclone.call.PhonePhase
import app.pickleclone.ui.CenteredState
import app.pickleclone.ui.LocalNotifier
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.call_close
import app.pickleclone.ui.resources.call_ended
import app.pickleclone.ui.resources.call_failed
import app.pickleclone.ui.resources.phone_gone
import org.jetbrains.compose.resources.stringResource

/** 연습 전화가 오면 앱 위에 받는 화면을 띄운다. 앞에 올 때와 다시 이어졌을 때([online]) 거는 중인 전화를 묻는다. */
@Composable
actual fun PhoneHost(phone: PhoneCallController, online: Int, questions: List<PhoneQuestion>) {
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
