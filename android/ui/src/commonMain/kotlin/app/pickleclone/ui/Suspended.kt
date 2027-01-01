package app.pickleclone.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.protocol.AccountSuspension
import app.pickleclone.ui.basics.AccountDeletionScreen
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.account_suspended
import app.pickleclone.ui.resources.close
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.deletion_row
import app.pickleclone.ui.resources.sign_out
import org.jetbrains.compose.resources.stringResource

/**
 * 정지된 계정. 까닭은 적힌 글 그대로 보이고, 할 수 있는 일은 다시 확인·로그아웃·계정 삭제뿐이다.
 * 삭제 화면이 읽는 [LocalAccountDeletion] 은 부르는 쪽이 둔다.
 */
@Composable
fun SuspendedScreen(suspension: AccountSuspension, onRetry: () -> Unit, onSignOut: () -> Unit, onLeaveApp: () -> Unit) {
    var deleting by rememberSaveable { mutableStateOf(false) }
    if (deleting) {
        BackHandler { deleting = false }
        IntroFrame(dock = { PickleButton(stringResource(Res.string.close), { deleting = false }, Modifier.fillMaxWidth(), ButtonKind.Text) }) {
            Box(Modifier.weight(1f)) { AccountDeletionScreen() }
        }
        return
    }
    BackHandler(onBack = onLeaveApp)
    IntroFrame(dock = {
        PickleButton(stringResource(Res.string.sign_out), onSignOut, Modifier.fillMaxWidth(), ButtonKind.Text)
        if (suspension.accountDeletion) PickleButton(stringResource(Res.string.deletion_row), { deleting = true }, Modifier.fillMaxWidth(), ButtonKind.Text)
    }) {
        CenteredState(
            suspension.reason?.takeIf { it.isNotBlank() } ?: stringResource(Res.string.account_suspended),
            Modifier.weight(1f),
            action = stringResource(Res.string.connect_retry),
            onAction = onRetry,
        )
    }
}
