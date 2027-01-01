package app.pickleclone.ui.basics

import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.ui.LocalSignInReturn
import app.pickleclone.ui.MY_DELETE_PAGE
import app.pickleclone.DeleteOutcome
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.AccountDeletionPreview
import app.pickleclone.ui.LocalAccountDeletion
import app.pickleclone.ui.resources.deletion_revoke_microsoft
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.account_sign_in_again
import app.pickleclone.ui.resources.deletion_confirm
import app.pickleclone.ui.resources.deletion_confirm_title
import app.pickleclone.ui.resources.deletion_erased
import app.pickleclone.ui.resources.deletion_erased_title
import app.pickleclone.ui.resources.deletion_failed
import app.pickleclone.ui.resources.deletion_irreversible
import app.pickleclone.ui.resources.deletion_kept
import app.pickleclone.ui.resources.deletion_kept_title
import app.pickleclone.ui.resources.deletion_load_failed
import app.pickleclone.ui.resources.deletion_name_field
import app.pickleclone.ui.resources.deletion_name_mismatch
import app.pickleclone.ui.resources.deletion_reauth
import app.pickleclone.ui.resources.deletion_revoke_google
import app.pickleclone.ui.resources.deletion_revoke_naver
import app.pickleclone.ui.resources.deletion_revoke_title
import app.pickleclone.ui.resources.deletion_running
import app.pickleclone.ui.resources.deletion_running_title
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 계정 삭제 확인(명세 16 §7). */
@Composable
fun AccountDeletionScreen() {
    val deletion = LocalAccountDeletion.current ?: return
    var attempt by remember { mutableIntStateOf(0) }
    var preview by remember { mutableStateOf<AccountDeletionPreview?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(attempt) {
        failed = false
        preview = deletion.preview()
        failed = preview == null
    }
    val p = preview
    if (p == null) {
        if (failed) LoadFailed(stringResource(Res.string.deletion_load_failed), { attempt++ }) else Progress()
        return
    }

    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var outcome by remember { mutableStateOf<DeleteOutcome?>(null) }
    val returns = LocalSignInReturn.current
    var typed by rememberSaveable { mutableStateOf("") }
    var confirming by rememberSaveable { mutableStateOf(false) }
    val delete: (String?) -> Unit = { name ->
        busy = true
        outcome = null
        scope.launch {
            outcome = deletion.delete(name)
            busy = false
        }
    }
    val inset = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)

    @Composable
    fun body(text: String) = Text(text, inset, style = MaterialTheme.typography.bodyMedium)

    // 삭제 버튼은 키보드 위에 남고, 읽고 적는 것만 민다.
    Column(Modifier.fillMaxSize().imePadding()) {
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = PickleTheme.spacing.xl), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        SectionTitle(stringResource(Res.string.deletion_erased_title))
        body(stringResource(Res.string.deletion_erased))
        SectionTitle(stringResource(Res.string.deletion_kept_title))
        body(stringResource(Res.string.deletion_kept))
        SectionTitle(stringResource(Res.string.deletion_running_title))
        body(stringResource(Res.string.deletion_running, p.tasks, p.schedules, p.calls))
        if (p.connections.isNotEmpty()) {
            SectionTitle(stringResource(Res.string.deletion_revoke_title))
            if ("google" in p.connections) body(stringResource(Res.string.deletion_revoke_google))
            if ("microsoft" in p.connections) body(stringResource(Res.string.deletion_revoke_microsoft))
            if ("naver" in p.connections) body(stringResource(Res.string.deletion_revoke_naver))
        }
        val name = p.pickleName
        Column(inset.fillMaxWidth().padding(top = PickleTheme.spacing.xl), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm), horizontalAlignment = Alignment.Start) {
            if (name != null) PickleField(typed, { typed = it }, stringResource(Res.string.deletion_name_field, name))
        }
    }
        Column(inset.fillMaxWidth().padding(vertical = PickleTheme.spacing.sm), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            val name = p.pickleName
            Text(stringResource(Res.string.deletion_irreversible), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error)
            when (outcome) {
                DeleteOutcome.Reauth -> {
                    ErrorBox(stringResource(Res.string.deletion_reauth))
                    PickleButton(stringResource(Res.string.account_sign_in_again), {
                        returns?.keep(MY_DELETE_PAGE)
                        deletion.signInAgain()
                    }, Modifier.fillMaxWidth(), ButtonKind.Outline)
                }
                DeleteOutcome.NameMismatch -> ErrorBox(stringResource(Res.string.deletion_name_mismatch))
                DeleteOutcome.Failed -> ErrorBox(stringResource(Res.string.deletion_failed))
                DeleteOutcome.Accepted, null -> Unit
            }
            PickleButton(
                stringResource(Res.string.deletion_confirm),
                { if (name == null) confirming = true else delete(typed.trim()) },
                Modifier.fillMaxWidth(),
                ButtonKind.Danger,
                enabled = !busy && (name == null || typed.trim() == name),
            )
            if (busy) Progress()
        }
    }
    if (confirming) {
        PickleConfirmDialog(
            title = stringResource(Res.string.deletion_confirm_title),
            confirm = stringResource(Res.string.deletion_confirm),
            onConfirm = { confirming = false; delete(null) },
            onDismiss = { confirming = false },
            message = stringResource(Res.string.deletion_irreversible),
            danger = true,
        )
    }
}
