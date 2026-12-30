package app.pickleclone.ui

import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.SystemTextSize
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.security_app_lock
import app.pickleclone.ui.resources.security_app_lock_prompt
import app.pickleclone.ui.resources.security_hide_screen
import app.pickleclone.ui.resources.security_hide_screen_scope
import app.pickleclone.ui.resources.security_no_device_lock
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 「보안」(명세 18 §6). 앱 잠금은 켤 때도 끌 때도 기기 잠금으로 인증한다. */
@Composable
internal fun SecurityPage(lock: AppLock) {
    val unlock = LocalDeviceUnlock.current
    val secure = unlock.secureCheck()
    var wanted by remember { mutableStateOf<Boolean?>(null) }
    var noDeviceLock by remember { mutableStateOf(false) }
    // 휴대폰 설정에서 잠금을 만들고 돌아오면 안내를 거둔다.
    LifecycleResumeEffect(Unit) {
        if (noDeviceLock && secure()) noDeviceLock = false
        onPauseOrDispose {}
    }
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())) {
        SwitchRow(
            stringResource(Res.string.security_app_lock),
            checked = lock.enabled,
            onCheckedChange = { on ->
                noDeviceLock = on && !secure()
                if (!noDeviceLock) wanted = on
            },
        )
        if (noDeviceLock) ErrorBox(stringResource(Res.string.security_no_device_lock), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm))
        SwitchRow(stringResource(Res.string.security_hide_screen), checked = lock.hideScreen, onCheckedChange = lock::chooseHideScreen)
        if (!canBlockCapture) HideScreenScope()
    }
    wanted?.let { on ->
        unlock.Prompt(stringResource(Res.string.security_app_lock_prompt)) { ok ->
            wanted = null
            if (ok) lock.chooseEnabled(on)
        }
    }
}

/** 캡처를 막지 못하는 기기에서 가리는 범위. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HideScreenScope() {
    val state = rememberTooltipState(isPersistent = true)
    val scope = rememberCoroutineScope()
    TooltipBox(
        positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
        tooltip = { PlainTooltip { SystemTextSize { Text(stringResource(Res.string.security_hide_screen_scope)) } } },
        state = state,
        modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
    ) {
        TextButton(onClick = { scope.launch { state.show() } }) { Text("ⓘ") }
    }
}
