package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.answerAction
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.close
import app.pickleclone.ui.resources.mail_change_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private fun Value?.field(name: String): Value? = (this as? Value.Obj)?.fields?.get(name)
private fun Value?.str(name: String): String? = (field(name) as? Value.Str)?.v

/** `mail-change-card@1`: 메일 여러 통을 바꾸기 전의 목록(줄마다 뺄 수 있다)과, 바꾼 뒤의 「되돌리기」. */
@Composable
internal fun MailChangeCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf(false) }
    var excluded by remember { mutableStateOf(emptySet<String>()) }
    val state = card.state
    val status = state.cardStatus()
    val open = status == "open" || status == "failed"
    val items = (state.field("items") as? Value.Arr)?.items.orEmpty()
    val removable = open && (state.field("removable") as? Value.Bool)?.v == true
    val undo = (state.field("undo") as? Value.Bool)?.v == true

    fun answer(approve: Boolean) {
        val server = ui.server ?: return
        val actionId = state.str("actionId") ?: return
        val version = (state.field("version") as? Value.Num)?.v?.toInt() ?: 0
        if (busy || !card.armed()) return
        busy = true
        failed = false
        scope.launch {
            if (approve) ui.keepAccess()
            val result = server.sessions.authorized { server.api.answerAction(it, actionId, approve, version, exclude = if (approve) excluded.toList() else emptyList()) }
            failed = result !is ApiResult.Ok
            busy = false
        }
    }

    BundleCardFrame(status) {
        val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
        Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.md), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            Text(state.str("title").orEmpty(), side, style = MaterialTheme.typography.titleMedium)
            listOfNotNull(state.str("label"), state.str("account")).forEach {
                Text(it, side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            for (item in items) {
                val key = item.str("key") ?: continue
                val subject = item.str("subject").orEmpty()
                val detail = listOfNotNull(item.str("from"), item.str("when")).joinToString(" · ")
                if (removable) SwitchRow(subject, key !in excluded, { on -> excluded = if (on) excluded - key else excluded + key }, detail = detail, enabled = !busy)
                else ListRow(subject, detail = detail)
            }
            state.str("statusText")?.let { Text(it, side, style = MaterialTheme.typography.bodyMedium) }
            if (open) {
                Row(side.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm, Alignment.End)) {
                    if (!undo) PickleButton(stringResource(Res.string.close), { answer(false) }, kind = ButtonKind.Text, enabled = !busy)
                    PickleButton(state.str("approveLabel").orEmpty(), { answer(true) }, enabled = !busy && (items.isEmpty() || excluded.size < items.size))
                }
            }
            if (failed) Text(stringResource(Res.string.mail_change_failed), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
}
