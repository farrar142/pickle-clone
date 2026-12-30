package app.pickleclone.ui.basics

import app.pickleclone.ui.resources.report_kind_needed
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ReportRequest
import app.pickleclone.protocol.TrayState
import app.pickleclone.ui.AttachmentTrayRow
import app.pickleclone.ui.AttachmentUi
import app.pickleclone.ui.LocalReports
import app.pickleclone.ui.osName
import app.pickleclone.ui.peer.CheckRow
import app.pickleclone.ui.rememberAttachmentPicker
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.report_attach
import app.pickleclone.ui.resources.report_body
import app.pickleclone.ui.resources.report_body_help
import app.pickleclone.ui.resources.report_failed
import app.pickleclone.ui.resources.report_files_add
import app.pickleclone.ui.resources.report_files_too_many
import app.pickleclone.ui.resources.report_kind
import app.pickleclone.ui.resources.report_kind_account
import app.pickleclone.ui.resources.report_kind_apps
import app.pickleclone.ui.resources.report_kind_chat
import app.pickleclone.ui.resources.report_kind_friends
import app.pickleclone.ui.resources.report_kind_other
import app.pickleclone.ui.resources.report_kind_privacy
import app.pickleclone.ui.resources.report_kind_voice
import app.pickleclone.ui.resources.report_limit
import app.pickleclone.ui.resources.report_send
import app.pickleclone.ui.resources.report_sent
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private const val BODY_MIN = 10
private const val BODY_MAX = 2000

private val KINDS = listOf(
    "chat" to Res.string.report_kind_chat,
    "voice" to Res.string.report_kind_voice,
    "apps" to Res.string.report_kind_apps,
    "friends" to Res.string.report_kind_friends,
    "privacy" to Res.string.report_kind_privacy,
    "account" to Res.string.report_kind_account,
    "other" to Res.string.report_kind_other,
)

/** 문제 신고(명세 16 §10). 대화나 화면은 붙이지 않고, [messageText] 는 체크한 때만 보낸다. */
@Composable
internal fun ReportScreen(messageText: String? = null) {
    val reports = LocalReports.current ?: return
    var kind by rememberSaveable { mutableStateOf(if (messageText != null) "chat" else null) }
    var body by rememberSaveable { mutableStateOf("") }
    var attach by rememberSaveable { mutableStateOf(false) }
    var sent by rememberSaveable { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<Int?>(null) }
    val scope = rememberCoroutineScope()
    val files = remember(reports) { reports.newFiles?.invoke() }
    val tray = files?.tray?.state?.collectAsState()?.value
    // 보내지 않고 나가면 올리던 것을 버린다. 서버에 남은 것은 서버가 정리한다.
    DisposableEffect(files) { onDispose { files?.tray?.clear() } }
    LaunchedEffect(files) { files?.tray?.refreshPolicy() }
    if (sent) {
        EmptyView(stringResource(Res.string.report_sent))
        return
    }
    // 적는 글이 늘면 치는 줄까지 민다.
    val typing = remember { BringIntoViewRequester() }
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(body) { if (focused) typing.bringIntoView() }
    Column(Modifier.fillMaxSize().imePadding()) {
    // 보내기는 키보드 위에 남고, 적는 것만 민다.
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())) {
        SectionTitle(stringResource(Res.string.report_kind))
        for ((value, label) in KINDS) {
            ListRow(
                stringResource(label),
                Modifier.selectable(kind == value, role = Role.RadioButton) { kind = value },
                leading = { RadioButton(kind == value, onClick = null) },
            )
        }
        Column(Modifier.fillMaxWidth().padding(PickleTheme.spacing.screenHorizontal), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
            PickleField(body, { body = it.take(BODY_MAX) }, stringResource(Res.string.report_body), help = stringResource(Res.string.report_body_help), singleLine = false, modifier = Modifier.bringIntoViewRequester(typing).onFocusChanged { focused = it.hasFocus })
            if (messageText != null) {
                Text(messageText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                CheckRow(stringResource(Res.string.report_attach), attach) { attach = it }
            }
            if (files != null && tray != null && tray.supported) ReportFiles(files, tray)
        }
    }
        Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            if (kind == null) Text(stringResource(Res.string.report_kind_needed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            failure?.let { ErrorBox(stringResource(if (it == 429) Res.string.report_limit else Res.string.report_failed)) }
            PickleButton(
                stringResource(Res.string.report_send),
                {
                    val report = ReportRequest(kind.orEmpty(), body.trim(), messageText?.takeIf { attach }, reports.appVersion, osName(), reports.model, tray?.items?.mapNotNull { it.artifactId }.orEmpty())
                    sending = true
                    failure = null
                    scope.launch {
                        when (val r = reports.send(report)) {
                            is ApiResult.Ok -> sent = true
                            is ApiResult.Failure -> failure = r.status
                            is ApiResult.NetworkError -> failure = 0
                        }
                        sending = false
                    }
                },
                Modifier.fillMaxWidth(),
                enabled = !sending && kind != null && body.trim().length >= BODY_MIN && tray?.canSend != false,
            )
        }
    }
}

/** 스크린샷·녹화. 고르자마자 올린다. */
@Composable
private fun ReportFiles(files: AttachmentUi, tray: TrayState) {
    val picker = rememberAttachmentPicker(files.tray::add)
    AttachmentTrayRow(tray, files, Res.string.report_files_too_many)
    TextButton({ picker.photos(tray.remaining) }, enabled = tray.remaining > 0) { Text(stringResource(Res.string.report_files_add)) }
}

