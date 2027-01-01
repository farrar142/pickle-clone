package app.pickleclone.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PrivacyInfo
import app.pickleclone.protocol.privacy
import app.pickleclone.protocol.setImprove
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.data_access_detail
import app.pickleclone.ui.resources.data_access_title
import app.pickleclone.ui.resources.data_accounts_detail
import app.pickleclone.ui.resources.data_accounts_title
import app.pickleclone.ui.resources.data_ai_provider
import app.pickleclone.ui.resources.data_calls_detail
import app.pickleclone.ui.resources.data_calls_title
import app.pickleclone.ui.resources.data_chat_detail
import app.pickleclone.ui.resources.data_chat_title
import app.pickleclone.ui.resources.data_contacts_detail
import app.pickleclone.ui.resources.data_contacts_title
import app.pickleclone.ui.resources.data_deletion
import app.pickleclone.ui.resources.data_logs_detail
import app.pickleclone.ui.resources.data_logs_title
import app.pickleclone.ui.resources.data_memory_detail
import app.pickleclone.ui.resources.data_memory_title
import app.pickleclone.ui.resources.data_no_sale
import app.pickleclone.ui.resources.data_policy_web
import app.pickleclone.ui.resources.data_reports_detail
import app.pickleclone.ui.resources.data_reports_title
import app.pickleclone.ui.resources.data_request_mail
import app.pickleclone.ui.resources.data_staff
import app.pickleclone.ui.resources.improve_detail
import app.pickleclone.ui.resources.improve_failed
import app.pickleclone.ui.resources.improve_title
import app.pickleclone.ui.resources.privacy_load_failed
import app.pickleclone.ui.resources.profile_retry
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private val ITEMS = listOf(
    Res.string.data_chat_title to Res.string.data_chat_detail,
    Res.string.data_memory_title to Res.string.data_memory_detail,
    Res.string.data_accounts_title to Res.string.data_accounts_detail,
    Res.string.data_contacts_title to Res.string.data_contacts_detail,
    Res.string.data_calls_title to Res.string.data_calls_detail,
    Res.string.data_reports_title to Res.string.data_reports_detail,
    Res.string.data_access_title to Res.string.data_access_detail,
    Res.string.data_logs_title to Res.string.data_logs_detail,
)

/** 「데이터와 개인 정보」: 개선 참여 스위치, 종류별로 읽는 것과 두는 기간, 요청 메일과 정책 주소, 끝에 [documents]. */
@Composable
fun DataPrivacyScreen(documents: @Composable () -> Unit = {}) {
    val server = LocalProactive.current.server
    val uris = LocalUriHandler.current
    val scope = rememberCoroutineScope()
    var info by remember { mutableStateOf<PrivacyInfo?>(null) }
    var loadFailed by remember { mutableStateOf(false) }
    var saveFailed by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(server, attempt) {
        if (server == null) return@LaunchedEffect
        loadFailed = false
        val r = server.sessions.authorized { server.api.privacy(it) }
        if (r is ApiResult.Ok) info = r.value else loadFailed = true
    }
    val pad = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md)
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        if (loadFailed) {
            ErrorBox(stringResource(Res.string.privacy_load_failed), pad)
            PickleButton(stringResource(Res.string.profile_retry), { attempt++ }, pad, ButtonKind.Text)
        }
        info?.let { shown ->
            SwitchRow(
                stringResource(Res.string.improve_title),
                checked = shown.improve,
                enabled = !saving,
                detail = stringResource(Res.string.improve_detail),
                onCheckedChange = { on ->
                    saving = true
                    saveFailed = false
                    scope.launch {
                        val r = server?.sessions?.authorized { server.api.setImprove(it, on) }
                        if (r is ApiResult.Ok) info = shown.copy(improve = on) else saveFailed = true
                        saving = false
                    }
                },
            )
            if (saveFailed) ErrorBox(stringResource(Res.string.improve_failed), pad)
        }
        ITEMS.forEach { (title, detail) ->
            Column(pad) {
                Text(stringResource(title), style = MaterialTheme.typography.titleSmall)
                Text(stringResource(detail), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        val staff = Res.string.data_staff.takeIf { info?.staffAccess == true }
        listOfNotNull(Res.string.data_no_sale, Res.string.data_ai_provider, staff, Res.string.data_deletion).forEach {
            Text(stringResource(it), style = MaterialTheme.typography.bodyMedium, modifier = pad)
        }
        info?.requestEmail?.let { mail ->
            ListRow(stringResource(Res.string.data_request_mail), detail = mail, onClick = { runCatching { uris.openUri("mailto:$mail") } })
        }
        info?.policyUrl?.let { url ->
            ListRow(stringResource(Res.string.data_policy_web), detail = url, onClick = { runCatching { uris.openUri(url) } })
        }
        documents()
    }
}
