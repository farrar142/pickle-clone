package kr.co.sandcorp.pickle.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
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
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.vault.KeyState
import kr.co.sandcorp.pickle.vault.SetupSubject
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultResult

private sealed interface SetupState {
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

    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            Modifier.fillMaxSize().padding(PickleTheme.spacing.screenHorizontal),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.CenterVertically),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            val wide = Modifier.fillMaxWidth()
            when (val s = state) {
                SetupState.Reading, SetupState.Creating -> {
                    CircularProgressIndicator()
                    if (s == SetupState.Reading) Headline(R.string.vault_key_searching)
                }
                SetupState.Replaced -> {
                    Headline(R.string.vault_new_key_done)
                    Button(onClick = vault::closeSetup, modifier = wide) { Text(stringResource(R.string.confirm)) }
                }
                is SetupState.Shown -> if (s.key == KeyState.NoServerKey) {
                    Headline(
                        when (vault.setupSubject) {
                            SetupSubject.LOGIN -> R.string.vault_protect
                            SetupSubject.CARD -> R.string.vault_protect_card
                            SetupSubject.SECRET -> R.string.vault_protect_secret
                        },
                    )
                    Button(onClick = { scope.launch { create() } }, modifier = wide) { Text(stringResource(R.string.vault_create_key)) }
                } else {
                    Headline(R.string.vault_key_mismatch)
                    Button(onClick = { confirming = true }, modifier = wide) { Text(stringResource(R.string.vault_new_key)) }
                }
                is SetupState.Failed -> {
                    VaultErrorText(s.error, if (s.creating) R.string.vault_key_failed else R.string.vault_load_failed)
                    Button(onClick = { scope.launch { if (s.creating) create() else read() } }, modifier = wide) { Text(stringResource(R.string.connect_retry)) }
                }
            }
            if (state != SetupState.Creating && state != SetupState.Replaced) {
                TextButton(onClick = vault::closeSetup, modifier = wide) { Text(stringResource(R.string.close)) }
            }
            Text(
                stringResource(R.string.vault_admin_can_see),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    }

    if (confirming) {
        AlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.vault_new_key_confirm)) },
            text = { Text(stringResource(R.string.vault_new_key_warning)) },
            confirmButton = {
                TextButton(onClick = { confirming = false; signInAgain() }) {
                    Text(stringResource(R.string.vault_new_key), color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = { TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun Headline(text: Int) {
    Text(stringResource(text), style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface, textAlign = TextAlign.Center)
}
