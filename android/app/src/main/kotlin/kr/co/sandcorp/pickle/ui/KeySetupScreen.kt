package kr.co.sandcorp.pickle.ui

import androidx.activity.compose.BackHandler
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleConfirmDialog
import kr.co.sandcorp.pickle.designsystem.PickleDisc
import kr.co.sandcorp.pickle.designsystem.Progress
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.SetupSubject
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultResult

internal sealed interface SetupState {
    data object Reading : SetupState
    data object Creating : SetupState
    data object Replaced : SetupState
    data class Shown(val key: KeyState) : SetupState

    /** `creating` 이면 「다시 시도」가 키 만들기를 다시 한다. */
    data class Failed(val error: VaultError, val creating: Boolean) : SetupState
}

/**
 * 키 설정 화면(명세 §2). 서버의 키를 바꾸는 길은 확인 → 다시 로그인([onSignInAgain]) → 만들기다.
 * 다시 로그인하고 돌아오면 [Vault.takeResume] 이 곧바로 만들게 한다.
 */
@Composable
fun KeySetupScreen(vault: Vault, onSignInAgain: () -> Unit) {
    var state by remember { mutableStateOf<SetupState>(SetupState.Reading) }
    var confirming by remember { mutableStateOf(false) }
    // 다시 로그인하고 돌아와 키를 바꾸는 중이면, 끝났다고 말하고 닫는다.
    var replacing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    fun signInAgain() {
        vault.rememberNewKey()
        onSignInAgain()
    }

    suspend fun read() {
        state = SetupState.Reading
        when (val r = vault.status()) {
            is VaultResult.Failed -> state = SetupState.Failed(r.error, creating = false)
            is VaultResult.Ok -> if (r.value.key == KeyState.Ready) vault.closeSetup() else state = SetupState.Shown(r.value.key)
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
        if (replacing) create() else read()
    }
    // 만드는 중에 나가면 결과를 모른 채 끊긴다.
    BackHandler { if (state != SetupState.Creating) vault.closeSetup() }
    SecureScreen()

    KeySetupContent(
        state,
        subject = vault.setupSubject,
        onCreate = { scope.launch { create() } },
        onRead = { scope.launch { read() } },
        onReplace = { confirming = true },
        onClose = vault::closeSetup,
    )

    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(R.string.vault_new_key_confirm),
            confirm = stringResource(R.string.vault_new_key),
            onConfirm = { confirming = false; signInAgain() },
            onDismiss = { confirming = false },
            message = stringResource(R.string.vault_new_key_warning),
            dismiss = stringResource(R.string.cancel),
            danger = true,
        )
    }
}

@Composable
internal fun KeySetupContent(
    state: SetupState,
    subject: SetupSubject,
    onCreate: () -> Unit,
    onRead: () -> Unit,
    onReplace: () -> Unit,
    onClose: () -> Unit,
) {
    val wide = Modifier.fillMaxWidth()
    val dock: @Composable ColumnScope.() -> Unit = {
        if (state == SetupState.Replaced) PickleButton(stringResource(R.string.confirm), onClose, wide)
        if (state is SetupState.Shown && state.key == KeyState.NoServerKey) PickleButton(stringResource(R.string.vault_create_key), onCreate, wide)
        if (state is SetupState.Shown && state.key != KeyState.NoServerKey) PickleButton(stringResource(R.string.vault_new_key), onReplace, wide, ButtonKind.OutlineDanger)
        if (state != SetupState.Creating && state != SetupState.Replaced) PickleButton(stringResource(R.string.close), onClose, wide, ButtonKind.Text)
        Text(
            stringResource(R.string.vault_admin_can_see),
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
                Headline(R.string.vault_key_searching)
            }
            SetupState.Creating -> Progress()
            SetupState.Replaced -> {
                PickleDisc(PickleTheme.sizes.pickleKey)
                Headline(R.string.vault_new_key_done)
            }
            is SetupState.Shown -> if (state.key == KeyState.NoServerKey) {
                PickleDisc(PickleTheme.sizes.pickleKey)
                Headline(
                    when (subject) {
                        SetupSubject.LOGIN -> R.string.vault_protect
                        SetupSubject.CARD -> R.string.vault_protect_card
                        SetupSubject.SECRET -> R.string.vault_protect_secret
                    },
                )
            } else {
                Headline(R.string.vault_key_mismatch_title)
                Text(
                    stringResource(R.string.vault_key_mismatch_detail),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                    textAlign = TextAlign.Center,
                )
            }
            is SetupState.Failed -> Unit
        }
    }
}

@Composable
private fun failureText(failed: SetupState.Failed): String = stringResource(
    when (failed.error) {
        VaultError.Network -> R.string.vault_error_network
        VaultError.NotApplied -> R.string.vault_not_applied
        else -> if (failed.creating) R.string.vault_key_failed else R.string.vault_load_failed
    },
)

@Composable
private fun Headline(text: Int) {
    Text(stringResource(text), style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)
}
