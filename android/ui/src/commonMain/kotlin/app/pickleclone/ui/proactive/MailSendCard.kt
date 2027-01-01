package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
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
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.Value
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.answerAction
import app.pickleclone.ui.BundleCardFrame
import app.pickleclone.ui.cardStatus
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.close
import app.pickleclone.ui.resources.mail_send_attachments
import app.pickleclone.ui.resources.mail_send_bcc
import app.pickleclone.ui.resources.mail_send_cc
import app.pickleclone.ui.resources.mail_send_failed
import app.pickleclone.ui.resources.mail_send_from
import app.pickleclone.ui.resources.mail_send_pick
import app.pickleclone.ui.resources.mail_send_subject
import app.pickleclone.ui.resources.mail_send_to
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

private fun Value?.field(name: String): Value? = (this as? Value.Obj)?.fields?.get(name)
private fun Value?.str(name: String): String? = (field(name) as? Value.Str)?.v
private fun Value?.list(name: String): List<Value> = (field(name) as? Value.Arr)?.items.orEmpty()

private fun sizeText(bytes: Long): String =
    if (bytes < 1024 * 1024) "${(bytes + 1023) / 1024} KB" else "${bytes * 10 / (1024 * 1024) / 10.0} MB"

/** `mail-send-card@1`: 보낼 메일 전부와 「보내기」. 주소가 여럿이면 골라야 누를 수 있다. */
@Composable
internal fun MailSendCard(card: ProactiveCard) {
    val ui = LocalProactive.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember(card.state) { mutableStateOf(false) }
    var picked by remember { mutableStateOf<String?>(null) }
    val state = card.state
    val status = state.cardStatus()
    val open = status == "open" || status == "failed"
    val choice = state.field("choice")
    val options = choice.list("options").mapNotNull { (it as? Value.Str)?.v }

    fun answer(approve: Boolean) {
        val server = ui.server ?: return
        val actionId = state.str("actionId") ?: return
        val version = (state.field("version") as? Value.Num)?.v?.toInt() ?: 0
        if (busy || !card.armed()) return
        busy = true
        failed = false
        scope.launch {
            if (approve) ui.keepAccess()
            val result = server.sessions.authorized { server.api.answerAction(it, actionId, approve, version, pick = if (approve) picked else null) }
            failed = result !is ApiResult.Ok
            busy = false
        }
    }

    BundleCardFrame(status) {
        val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
        Column(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.md), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            Text(state.str("title").orEmpty(), side, style = MaterialTheme.typography.titleMedium)

            @Composable
            fun line(label: String, value: String) {
                if (value.isEmpty()) return
                Column(side.fillMaxWidth()) {
                    Text(label, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(value, style = MaterialTheme.typography.bodyMedium)
                }
            }
            fun addresses(name: String) = state.list(name).mapNotNull { (it as? Value.Str)?.v }.joinToString("\n")

            line(stringResource(Res.string.mail_send_from), state.str("account").orEmpty())
            line(stringResource(Res.string.mail_send_to), addresses("to"))
            line(stringResource(Res.string.mail_send_cc), addresses("cc"))
            line(stringResource(Res.string.mail_send_bcc), addresses("bcc"))
            if (options.isNotEmpty() && open) {
                Text(stringResource(Res.string.mail_send_pick), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                for (option in options) {
                    ListRow(option, onClick = { picked = option }, enabled = !busy, trailing = { RadioButton(picked == option, null) })
                }
            }
            state.str("notice")?.let { Text(it, side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
            line(stringResource(Res.string.mail_send_subject), state.str("subject").orEmpty())
            Text(state.str("content").orEmpty(), side, style = MaterialTheme.typography.bodyMedium)
            line(
                stringResource(Res.string.mail_send_attachments),
                state.list("attachments").joinToString("\n") { "${it.str("name").orEmpty()} · ${sizeText((it.field("size") as? Value.Num)?.v?.toLong() ?: 0)}" },
            )
            state.str("statusText")?.let { Text(it, side, style = MaterialTheme.typography.bodyMedium) }
            if (open) {
                Row(side.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm, Alignment.End)) {
                    PickleButton(stringResource(Res.string.close), { answer(false) }, kind = ButtonKind.Text, enabled = !busy)
                    PickleButton(state.str("approveLabel").orEmpty(), { answer(true) }, enabled = !busy && (options.isEmpty() || picked != null))
                }
            }
            if (failed) Text(stringResource(Res.string.mail_send_failed), side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
    }
}
