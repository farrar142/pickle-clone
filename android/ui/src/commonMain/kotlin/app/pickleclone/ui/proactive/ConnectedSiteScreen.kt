package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Box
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleMenu
import app.pickleclone.designsystem.PickleMenuItem
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_email
import app.pickleclone.ui.resources.connect_options
import app.pickleclone.ui.resources.connect_password_note
import app.pickleclone.ui.resources.connect_status_connected
import app.pickleclone.ui.resources.connect_user_name
import app.pickleclone.ui.resources.vault_apps_logins
import app.pickleclone.ui.resources.vault_disconnect
import app.pickleclone.ui.resources.vault_disconnect_confirm
import app.pickleclone.ui.resources.vault_disconnect_message
import app.pickleclone.ui.resources.vault_load_failed
import app.pickleclone.ui.resources.vault_password
import app.pickleclone.ui.resources.vault_save_failed
import app.pickleclone.ui.vaultMessage
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultItemView
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 비밀번호 자리. 길이를 알 수 없게 늘 같은 수의 점이다. */
private const val PASSWORD_DOTS = "••••••••"

/**
 * 연결된 사이트(저장한 로그인) 한 건의 화면(명세 25 §6). [page] 는 [SITE_PAGE] 값이다.
 * 아이디·비밀번호 줄은 [onEdit] 로 바꾸기 화면을 연다. 그 로그인이 없어지면 [onGone] 이다.
 */
@Composable
internal fun ConnectedSiteScreen(hub: ConnectHub, vault: Vault, page: String, onEdit: (String) -> Unit, onGone: () -> Unit) {
    val (itemId, _) = siteOf(page)
    val logins = hub.logins
    val item = logins?.firstOrNull { it.id == itemId }
    val gone = logins != null && item == null
    LaunchedEffect(page, gone) { if (gone) onGone() }
    if (item == null) {
        Box(Modifier.fillMaxSize()) {
            when {
                logins == null && hub.settled -> LoadFailed(stringResource(Res.string.vault_load_failed), hub::refresh)
                logins == null -> Progress(Modifier.align(Alignment.Center))
            }
        }
        return
    }
    var menu by remember { mutableStateOf(false) }
    var confirming by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<VaultError?>(null) }
    val scope = rememberCoroutineScope()
    val username = item.username.orEmpty()
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Box(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.sm), Alignment.CenterEnd) {
            Box {
                PickleButton(stringResource(Res.string.connect_options), { menu = true }, kind = ButtonKind.Text, enabled = !busy)
                PickleMenu(menu, { menu = false }) {
                    PickleMenuItem(stringResource(Res.string.vault_disconnect), { menu = false; confirming = true }, danger = true)
                }
            }
        }
        Text(stringResource(Res.string.connect_status_connected), side, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
        error?.let { Box(side) { ErrorBox(stringResource(vaultMessage(it, Res.string.vault_save_failed))) } }
        SectionTitle(stringResource(Res.string.vault_apps_logins))
        ListRow(
            stringResource(if ('@' in username) Res.string.connect_email else Res.string.connect_user_name),
            detail = username,
            onClick = { onEdit(item.id) },
            trailing = { Chevron() },
        )
        ListRow(stringResource(Res.string.vault_password), detail = PASSWORD_DOTS, onClick = { onEdit(item.id) }, trailing = { Chevron() })
        Text(stringResource(Res.string.connect_password_note), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (confirming) {
        LoginDisconnectDialog(
            item,
            onConfirm = {
                confirming = false
                busy = true
                error = null
                scope.launch {
                    error = vault.deleteItem(item.id)
                    busy = false
                    when (error) {
                        null -> onGone()
                        VaultError.NoKey -> vault.openSetup()
                        else -> Unit
                    }
                }
            },
            onDismiss = { confirming = false },
        )
    }
}

/** 저장한 로그인의 「연결 끊기」 확인 창. 바꾸기 화면과 연결된 사이트 화면이 같이 쓴다. */
@Composable
internal fun LoginDisconnectDialog(item: VaultItemView, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    PickleConfirmDialog(
        title = stringResource(Res.string.vault_disconnect_confirm, item.site.orEmpty()),
        confirm = stringResource(Res.string.vault_disconnect),
        onConfirm = onConfirm,
        onDismiss = onDismiss,
        message = stringResource(Res.string.vault_disconnect_message, item.username.orEmpty()),
        dismiss = stringResource(Res.string.cancel),
        danger = true,
    )
}
