package app.pickleclone.ui

import app.pickleclone.designsystem.ClearFocusOnShow
import org.jetbrains.compose.resources.StringResource
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.close
import app.pickleclone.ui.resources.confirm
import app.pickleclone.ui.resources.vault_admin_can_see
import app.pickleclone.ui.resources.vault_create_key
import app.pickleclone.ui.resources.vault_error_network
import app.pickleclone.ui.resources.vault_key_failed
import app.pickleclone.ui.resources.vault_key_mismatch_detail
import app.pickleclone.ui.resources.vault_account_other
import app.pickleclone.ui.resources.sign_out
import app.pickleclone.ui.resources.vault_key_mismatch_title
import app.pickleclone.ui.resources.vault_key_searching
import app.pickleclone.ui.resources.vault_key_sync_wait
import app.pickleclone.ui.resources.vault_load_failed
import app.pickleclone.ui.resources.vault_new_key
import app.pickleclone.ui.resources.vault_new_key_confirm
import app.pickleclone.ui.resources.vault_new_key_done
import app.pickleclone.ui.resources.vault_new_key_warning
import app.pickleclone.ui.resources.vault_not_applied
import app.pickleclone.ui.resources.vault_protect
import app.pickleclone.ui.resources.vault_setup_card
import app.pickleclone.ui.resources.vault_setup_secret
import app.pickleclone.ui.resources.vault_receive
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.SetupSubject
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

sealed interface SetupState {
    data object Reading : SetupState
    data object Creating : SetupState
    data object Replaced : SetupState
    /** [otherAccount] 면 이 기기의 키는 다른 계정의 것이다. */
    data class Shown(val key: KeyState, val otherAccount: Boolean = false) : SetupState

    /** `creating` 이면 「다시 시도」가 키 만들기를 다시 한다. */
    data class Failed(val error: VaultError, val creating: Boolean) : SetupState
}

/**
 * 키 설정 화면(명세 §2). 서버의 키를 바꾸는 길은 확인 → 다시 로그인([onSignInAgain]) → 만들기다.
 * 다시 로그인하고 돌아오면 [Vault.takeResume] 이 곧바로 만들게 한다.
 */
@Composable
fun KeySetupScreen(vault: Vault, onSignInAgain: () -> Unit) {
    ClearFocusOnShow()
    var state by remember { mutableStateOf<SetupState>(SetupState.Reading) }
    var confirming by remember { mutableStateOf(false) }
    // 다시 로그인하고 돌아와 키를 바꾸는 중이면, 끝났다고 말하고 닫는다.
    var replacing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    // 다른 기기에서 가져오는 중. 다시 로그인하고 돌아오면 곧바로 잇는다.
    var receiving by remember { mutableStateOf(false) }

    fun signInAgain() {
        vault.rememberNewKey()
        onSignInAgain()
    }

    suspend fun read() {
        state = SetupState.Reading
        when (val r = vault.status()) {
            is VaultResult.Failed -> state = SetupState.Failed(r.error, creating = false)
            is VaultResult.Ok -> if (r.value.key == KeyState.Ready) vault.closeSetup() else state = SetupState.Shown(r.value.key, r.value.otherAccount)
        }
    }

    suspend fun create() {
        state = SetupState.Creating
        when (val error = vault.createKey()) {
            null -> if (replacing) state = SetupState.Replaced else vault.closeSetup()
            VaultError.Reauth -> signInAgain()
            else -> state = SetupState.Failed(error, creating = true)
        }
    }

    LaunchedEffect(Unit) {
        replacing = vault.takeResume()
        if (vault.takeReceiveResume()) receiving = true else if (replacing) create() else read()
    }
    if (receiving) {
        KeyReceiveScreen(vault, onClose = vault::dismissSetup, onSignInAgain = onSignInAgain)
        return
    }
    // 만드는 중에 나가면 결과를 모른 채 끊긴다.
    BackHandler { if (state != SetupState.Creating) vault.dismissSetup() }
    SecureScreen()

    KeySetupContent(
        state,
        subject = vault.setupSubject,
        onCreate = { scope.launch { create() } },
        onRead = { scope.launch { read() } },
        onReplace = { confirming = true },
        onClose = vault::dismissSetup,
        onReceive = { receiving = true },
        synced = vault.keysSynced,
        onSignOut = {
            vault.closeSetup()
            onSignInAgain()
        },
    )

    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.vault_new_key_confirm),
            confirm = stringResource(Res.string.vault_new_key),
            onConfirm = { confirming = false; signInAgain() },
            onDismiss = { confirming = false },
            message = stringResource(Res.string.vault_new_key_warning),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}

@Composable
fun KeySetupContent(
    state: SetupState,
    subject: SetupSubject,
    onCreate: () -> Unit,
    onRead: () -> Unit,
    onReplace: () -> Unit,
    onClose: () -> Unit,
    onReceive: () -> Unit = {},
    synced: Boolean = false,
    onSignOut: () -> Unit = {},
) {
    val wide = Modifier.fillMaxWidth()
    val dock: @Composable ColumnScope.() -> Unit = {
        if (state == SetupState.Replaced) PickleButton(stringResource(Res.string.confirm), onClose, wide)
        if (state is SetupState.Shown && state.otherAccount) PickleButton(stringResource(Res.string.sign_out), onSignOut, wide)
        if (state is SetupState.Shown && state.key == KeyState.NoServerKey) PickleButton(stringResource(Res.string.vault_create_key), onCreate, wide)
        if (state is SetupState.Shown && state.key == KeyState.Mismatch) PickleButton(stringResource(Res.string.vault_receive), onReceive, wide)
        if (state is SetupState.Shown && state.key != KeyState.NoServerKey) PickleButton(stringResource(Res.string.vault_new_key), onReplace, wide, ButtonKind.OutlineDanger)
        if (state != SetupState.Creating && state != SetupState.Replaced) PickleButton(stringResource(Res.string.close), onClose, wide, ButtonKind.Text)
        Text(
            stringResource(Res.string.vault_admin_can_see),
            wide,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
    if (state is SetupState.Failed) {
        IntroFrame(dock) {
            LoadFailed(failureText(state), if (state.creating) onCreate else onRead, Modifier.weight(1f))
        }
        return
    }
    IntroScreen(dock, align = Alignment.CenterHorizontally) {
        when (state) {
            SetupState.Reading -> {
                Progress()
                Headline(Res.string.vault_key_searching)
                if (synced) Note(Res.string.vault_key_sync_wait)
            }
            SetupState.Creating -> Progress()
            SetupState.Replaced -> {
                PickleDisc(PickleTheme.sizes.pickleKey)
                Headline(Res.string.vault_new_key_done)
            }
            is SetupState.Shown -> if (state.key == KeyState.NoServerKey) {
                if (state.otherAccount) Note(Res.string.vault_account_other)
                PickleDisc(PickleTheme.sizes.pickleKey)
                Headline(
                    when (subject) {
                        SetupSubject.LOGIN -> Res.string.vault_protect
                        SetupSubject.CARD -> Res.string.vault_setup_card
                        SetupSubject.SECRET -> Res.string.vault_setup_secret
                    },
                )
            } else {
                Text(
                    stringResource(Res.string.vault_key_mismatch_title, deviceName()),
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                    textAlign = TextAlign.Center,
                )
                if (state.otherAccount) Note(Res.string.vault_account_other)
                Note(Res.string.vault_key_mismatch_detail)
                if (synced) Note(Res.string.vault_key_sync_wait)
            }
            is SetupState.Failed -> Unit
        }
    }
}

@Composable
private fun failureText(failed: SetupState.Failed): String = stringResource(
    when (failed.error) {
        VaultError.Network -> Res.string.vault_error_network
        VaultError.NotApplied -> Res.string.vault_not_applied
        else -> if (failed.creating) Res.string.vault_key_failed else Res.string.vault_load_failed
    },
)

@Composable
private fun Note(text: StringResource) {
    Text(stringResource(text), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
}

@Composable
private fun Headline(text: StringResource) {
    Text(stringResource(text), style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)
}
