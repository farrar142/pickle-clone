package app.pickleclone.ui

import app.pickleclone.ui.resources.sign_out
import app.pickleclone.ui.resources.phonebook_open_settings
import app.pickleclone.ui.resources.check_title
import app.pickleclone.ui.resources.check_prompt
import app.pickleclone.ui.resources.check_need_lock
import app.pickleclone.ui.resources.check_confirm
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.ButtonKind
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.lock_prompt
import app.pickleclone.ui.resources.lock_title
import app.pickleclone.ui.resources.lock_unlock
import kotlinx.coroutines.delay
import org.jetbrains.compose.resources.stringResource

/** 덮개 뒤에 새 창이 뜬 것을 본 뒤 덮개를 다시 올리기까지. */
private const val RAISE_MS = 300L

/**
 * 화면 가리기와 앱 잠금(명세 18 §6). [content] 는 그대로 두고 위를 덮어, 화면 상태와 고르기 창의 결과가 남는다.
 * [above] 는 덮개 위에 떠야 하는 것(걸려 온 통화)이고, 있는 동안 [aboveShown] 이 참이다.
 */
@Composable
fun LockLayer(
    lock: AppLock?,
    onLeaveApp: () -> Unit,
    aboveShown: Boolean = false,
    above: @Composable () -> Unit = {},
    onSignOut: () -> Unit = {},
    content: @Composable () -> Unit,
) {
    if (lock?.hideScreen == true) CaptureBlock()
    if (lock != null) {
        SwitcherGuard(lock.enabled)
        val secure = LocalDeviceUnlock.current.secureCheck()
        LifecycleResumeEffect(lock) {
            lock.look(secure())
            onPauseOrDispose {}
        }
    }
    Box(propagateMinConstraints = true) {
        // 잠긴 동안 화면 읽기가 아래 내용을 읽지 않는다. 자리는 그대로라 화면 상태는 남는다.
        Box(if (lock?.locked == true) Modifier.clearAndSetSemantics {} else Modifier, propagateMinConstraints = true) { content() }
        if (lock?.locked == true) LockCover(lock, onLeaveApp, aboveShown, above, onSignOut)
    }
}

@Composable
private fun LockCover(lock: AppLock, onLeaveApp: () -> Unit, aboveShown: Boolean, above: @Composable () -> Unit, onSignOut: () -> Unit) {
    // 덮개 창이 뜨기 전 첫 화면에도 내용이 보이지 않게 본 창도 덮는다.
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {}
    val focus = LocalFocusManager.current
    LaunchedEffect(Unit) { focus.clearFocus() }
    var asking by remember { mutableStateOf(true) }
    // 앞에 오기 전에는 묻지 않는다. 한 번 묻기 시작하면 인증 화면이 앱을 가려도 그대로 둔다.
    var resumed by remember { mutableStateOf(false) }
    LifecycleResumeEffect(Unit) {
        resumed = true
        onPauseOrDispose {}
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var layer by remember { mutableIntStateOf(0) }
    // 앱 잠금으로 잠긴 것이 아니면 본인 확인(명세 21 §16.26)이다.
    val checking = !lock.appLockLocked
    val needsLock = lock.needsScreenLock
    val lockSettings = LocalDeviceUnlock.current.lockSettings()
    val title = stringResource(if (checking) Res.string.check_prompt else Res.string.lock_prompt)
    val covered by rememberUpdatedState(aboveShown)
    key(layer) {
        TopCover {
            // 잠긴 뒤에 뜬 대화상자는 덮개보다 위다. 초점을 빼앗기면 덮개를 다시 올린다.
            val focused = LocalWindowInfo.current.isWindowFocused
            var had by remember { mutableStateOf(false) }
            LaunchedEffect(focused) {
                if (focused) {
                    had = true
                } else if (had && !asking && !covered && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                    delay(RAISE_MS)
                    layer++
                }
            }
            BackHandler(onBack = onLeaveApp)
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CenteredState(
                        stringResource(if (needsLock) Res.string.check_need_lock else if (checking) Res.string.check_title else Res.string.lock_title),
                        Modifier.weight(1f),
                        action = when {
                            needsLock -> lockSettings?.let { stringResource(Res.string.phonebook_open_settings) }
                            checking -> stringResource(Res.string.check_confirm)
                            else -> stringResource(Res.string.lock_unlock)
                        },
                        onAction = { if (needsLock) lockSettings?.invoke() else asking = true },
                    )
                    if (checking) PickleButton(stringResource(Res.string.sign_out), onSignOut, Modifier.padding(PickleTheme.spacing.lg), kind = ButtonKind.Text)
                }
            }
            if (asking && resumed && !aboveShown && !needsLock) {
                LocalDeviceUnlock.current.Prompt(title) {
                    asking = false
                    if (it) lock.unlock()
                }
            }
            above()
        }
    }
}
