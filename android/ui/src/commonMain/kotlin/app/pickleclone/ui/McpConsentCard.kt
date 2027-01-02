package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.withStyle
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.TaskStage
import app.pickleclone.designsystem.Text
import androidx.compose.material3.Text as MaterialText
import app.pickleclone.interpreter.BundleAction
import app.pickleclone.protocol.ChatState
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.card_band_permission
import app.pickleclone.ui.resources.consent_resource
import app.pickleclone.ui.resources.consent_returned
import app.pickleclone.ui.resources.consent_scopes
import app.pickleclone.ui.resources.consent_signed_in
import app.pickleclone.ui.resources.consent_storage
import app.pickleclone.ui.resources.consent_storage_note
import app.pickleclone.ui.resources.permission_answer_failed
import app.pickleclone.ui.resources.permission_answer_sending
import app.pickleclone.ui.resources.permission_answer_unconfirmed
import app.pickleclone.ui.resources.permission_answer_waiting
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.jetbrains.compose.resources.stringResource

private fun JsonObject.string(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content

private fun JsonObject.objects(key: String): List<JsonObject> = (get(key) as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()

/** [text] 안의 [code] 만 코드 글꼴로. */
private fun withCode(text: String, code: String): AnnotatedString = buildAnnotatedString {
    val at = text.indexOf(code)
    if (code.isEmpty() || at < 0) {
        append(text)
        return@buildAnnotatedString
    }
    append(text.substring(0, at))
    withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(code) }
    append(text.substring(at + code.length))
}

/** MCP 연결의 동의 허락 카드(명세 23 §6). [consent] 는 카드 상태의 `consent`. 누른 뒤에도 버튼은 남고 흐려진다. */
@Composable
internal fun McpConsentCard(
    card: JsonObject,
    consent: JsonObject,
    chat: ChatState,
    modifier: Modifier,
    blocked: (BundleAction) -> Boolean,
    onAction: (BundleAction) -> Unit,
) {
    val requestId = card.string("requestId")
    val status = card.string("status")
    val open = status == "open"
    val unconfirmed = open && requestId != null && requestId in chat.answerUnconfirmed
    val pending = open && chat.awaitsAnswer(card)
    val options = card.objects("options")

    BundleCardFrame(if (pending) PENDING else status, Res.string.card_band_permission, modifier) {
        Text(listOfNotNull(card.string("emoji"), card.string("title")).joinToString(" "), style = MaterialTheme.typography.titleLarge)
        consent.string("account")?.let { MaterialText(withCode(stringResource(Res.string.consent_signed_in, it), it), style = MaterialTheme.typography.bodyLarge) }
        consent.string("resource")?.let {
            Field(stringResource(Res.string.consent_resource)) {
                Text(it, style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace))
            }
        }
        val scopes = consent.objects("scopes")
        val lines = (consent["lines"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.content }.orEmpty()
        if (scopes.isNotEmpty() || lines.isNotEmpty()) {
            Field(stringResource(Res.string.consent_scopes)) {
                for (scope in scopes) {
                    val name = scope.string("name") ?: continue
                    val explained = scope.string("text")
                    MaterialText(withCode(if (explained == null) name else "$name ($explained)", name), style = MaterialTheme.typography.bodyLarge)
                }
                // scope 를 모으지 못했으면 동의 화면의 권한 줄 그대로다.
                if (scopes.isEmpty()) for (line in lines) Text(line, style = MaterialTheme.typography.bodyLarge)
            }
        }
        QuoteBlock(stringResource(Res.string.consent_storage)) {
            Text(stringResource(Res.string.consent_storage_note), style = MaterialTheme.typography.bodyMedium)
        }
        if ((consent["returned"] as? JsonPrimitive)?.content == "true") {
            Text(stringResource(Res.string.consent_returned), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        val approve = options.getOrNull(0)
        val reject = options.getOrNull(1)
        if (approve != null && reject != null) {
            fun action(option: JsonObject): BundleAction? {
                val id = option.string("id") ?: return null
                return requestId?.let { BundleAction.AnswerPermission(it, id) }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                val no = action(reject)
                val yes = action(approve)
                PickleButton(
                    reject.string("label").orEmpty(),
                    { no?.let(onAction) },
                    Modifier.weight(1f),
                    ButtonKind.TextDanger,
                    enabled = open && !pending && no != null && !blocked(no),
                )
                PickleButton(
                    approve.string("label").orEmpty(),
                    { yes?.let(onAction) },
                    Modifier.weight(1f),
                    enabled = open && !pending && yes != null && !blocked(yes),
                    icon = TaskStage.Succeeded.icon,
                )
            }
        }
        if (unconfirmed) {
            ResultLine(ResultKind.Failed, stringResource(Res.string.permission_answer_unconfirmed))
        } else if (pending) {
            ResultLine(
                ResultKind.Waiting,
                if (requestId in chat.answerReceived) stringResource(Res.string.permission_answer_waiting) else stringResource(Res.string.permission_answer_sending),
            )
        } else if (open && requestId != null && requestId in chat.answerFailed) {
            ResultLine(ResultKind.Failed, stringResource(Res.string.permission_answer_failed))
        }
        if (!open) {
            val result = card.string("resultText") ?: card.string("answerText")
            if (result != null) {
                val declined = card.string("result") == "no" || (card["declined"] as? JsonPrimitive)?.content == "true"
                ResultLine(if (declined) ResultKind.Declined else ResultKind.Answered, result)
            }
        }
    }
}

@Composable
private fun Field(label: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxs)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        content()
    }
}
