package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.breakAtSeparators
import app.pickleclone.designsystem.revealText
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.PcApp
import app.pickleclone.protocol.PcAppList
import app.pickleclone.protocol.PcItem
import app.pickleclone.protocol.PcRevoke
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.pc_app_no_publisher
import app.pickleclone.ui.resources.pc_app_revoke
import app.pickleclone.ui.resources.pc_app_revoke_failed
import app.pickleclone.ui.resources.pc_app_revoke_pending
import app.pickleclone.ui.resources.pc_app_revoke_unverified
import app.pickleclone.ui.resources.pc_app_revoked
import app.pickleclone.ui.resources.pc_apps
import app.pickleclone.ui.resources.pc_apps_empty
import app.pickleclone.ui.resources.pc_apps_failed
import app.pickleclone.ui.resources.pc_apps_offline
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 그 PC 에서 다루도록 허락한 프로그램(명세 10 §5). 목록을 모르거나 기능이 꺼진 서버(404)에서는 구역째 없다. */
@Composable
internal fun PcAppSection(ui: PcUi, pc: PcItem) {
    var result by remember(pc.view.id) { mutableStateOf<ApiResult<PcAppList>?>(null) }
    LaunchedEffect(ui, pc.view.id, pc.view.online) { result = ui.links.apps(pc.view.id) }
    val revokes = remember(pc.view.id) { mutableStateMapOf<String, PcRevoke?>() }
    val scope = rememberCoroutineScope()
    val current = result ?: return
    if (current is ApiResult.Failure && current.status == 404) return
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    SectionTitle(stringResource(Res.string.pc_apps))
    if (current !is ApiResult.Ok) {
        Box(side) { ErrorBox(stringResource(Res.string.pc_apps_failed)) }
        return
    }
    val list = current.value
    when {
        !list.online -> Text(stringResource(Res.string.pc_apps_offline), side, color = muted)
        list.items.isEmpty() -> Text(stringResource(Res.string.pc_apps_empty), side, color = muted)
    }
    for (app in list.items) {
        // 값이 null 이면 보내는 중이다.
        val busy = app.appId in revokes && revokes[app.appId] == null
        PcAppRow(app, revokes[app.appId], busy, side) {
            revokes[app.appId] = null
            scope.launch { revokes[app.appId] = ui.links.revokeApp(pc, app.appId) }
        }
    }
}

@Composable
private fun PcAppRow(app: PcApp, revoke: PcRevoke?, busy: Boolean, modifier: Modifier, onRevoke: () -> Unit) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxs)) {
        Text(revealText(app.name).text, style = MaterialTheme.typography.bodyLarge)
        Text(if (app.publisher.isEmpty()) stringResource(Res.string.pc_app_no_publisher) else revealText(app.publisher).text, style = MaterialTheme.typography.bodySmall, color = muted)
        if (app.location.isNotEmpty()) Text(breakAtSeparators(revealText(app.location)).text, style = MaterialTheme.typography.bodySmall, color = muted)
        when (revoke) {
            PcRevoke.Revoked -> ResultLine(ResultKind.Succeeded, stringResource(Res.string.pc_app_revoked))
            PcRevoke.Pending -> ResultLine(ResultKind.Waiting, stringResource(Res.string.pc_app_revoke_pending))
            else -> {
                if (revoke == PcRevoke.Unverified) ResultLine(ResultKind.Failed, stringResource(Res.string.pc_app_revoke_unverified))
                if (revoke == PcRevoke.Failed) ResultLine(ResultKind.Failed, stringResource(Res.string.pc_app_revoke_failed))
                PickleButton(stringResource(Res.string.pc_app_revoke), onRevoke, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = !busy)
            }
        }
    }
}
