package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.CardState
import app.pickleclone.designsystem.CodeBlock
import app.pickleclone.designsystem.DecisionButtons
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.QuoteBlock
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.StatusCard
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.revealText
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ApprovalStatement
import app.pickleclone.protocol.ChatState
import app.pickleclone.protocol.PcTab
import app.pickleclone.protocol.canonicalJson
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.card_band_permission
import app.pickleclone.ui.resources.pc_card_approve
import app.pickleclone.ui.resources.pc_card_close_lost
import app.pickleclone.ui.resources.pc_card_close_tabs
import app.pickleclone.ui.resources.pc_card_closed
import app.pickleclone.ui.resources.pc_card_delete
import app.pickleclone.ui.resources.pc_card_deny
import app.pickleclone.ui.resources.pc_card_expired
import app.pickleclone.ui.resources.pc_card_info
import app.pickleclone.ui.resources.pc_card_list
import app.pickleclone.ui.resources.pc_card_open
import app.pickleclone.ui.resources.pc_card_other
import app.pickleclone.ui.resources.pc_card_read
import app.pickleclone.ui.resources.pc_card_read_all
import app.pickleclone.ui.resources.pc_card_release
import app.pickleclone.ui.resources.pc_card_run
import app.pickleclone.ui.resources.pc_card_search
import app.pickleclone.ui.resources.pc_card_send
import app.pickleclone.ui.resources.pc_card_update
import app.pickleclone.ui.resources.pc_card_use_tab
import app.pickleclone.ui.resources.pc_card_write
import app.pickleclone.ui.resources.pc_explain
import app.pickleclone.ui.resources.pc_field_append
import app.pickleclone.ui.resources.pc_field_command
import app.pickleclone.ui.resources.pc_field_content
import app.pickleclone.ui.resources.pc_field_cwd
import app.pickleclone.ui.resources.pc_field_folder
import app.pickleclone.ui.resources.pc_field_path
import app.pickleclone.ui.resources.pc_field_ref
import app.pickleclone.ui.resources.pc_field_secrets
import app.pickleclone.ui.resources.pc_field_submit
import app.pickleclone.ui.resources.pc_field_text
import app.pickleclone.ui.resources.pc_field_timeout
import app.pickleclone.ui.resources.pc_field_url
import app.pickleclone.ui.resources.pc_reason_admin
import app.pickleclone.ui.resources.pc_reason_close_tabs
import app.pickleclone.ui.resources.pc_reason_delete
import app.pickleclone.ui.resources.pc_reason_executable
import app.pickleclone.ui.resources.pc_reason_install
import app.pickleclone.ui.resources.pc_reason_link
import app.pickleclone.ui.resources.pc_reason_local_address
import app.pickleclone.ui.resources.pc_reason_new_site
import app.pickleclone.ui.resources.pc_reason_other
import app.pickleclone.ui.resources.pc_reason_overwrite
import app.pickleclone.ui.resources.pc_reason_pay
import app.pickleclone.ui.resources.pc_reason_screen_app
import app.pickleclone.ui.resources.pc_reason_secrets
import app.pickleclone.ui.resources.pc_reason_send
import app.pickleclone.ui.resources.pc_reason_settings
import app.pickleclone.ui.resources.pc_reason_tainted
import app.pickleclone.ui.resources.pc_reason_unclassified
import app.pickleclone.ui.resources.pc_reason_unnamed
import app.pickleclone.ui.resources.pc_reason_use_tab
import app.pickleclone.ui.resources.pc_tab_untitled
import app.pickleclone.ui.resources.pc_unknown
import app.pickleclone.ui.resources.permission_answer_failed
import app.pickleclone.ui.resources.permission_answer_sending
import app.pickleclone.ui.resources.permission_answer_unconfirmed
import app.pickleclone.ui.resources.permission_answer_waiting
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.jetbrains.compose.resources.stringResource
import kotlin.time.Instant
import org.jetbrains.compose.resources.StringResource

/** 카드 상태의 `pc`: 폰이 서명할 값 그대로(명세 08 §8). */
internal data class PcRequest(val statement: ApprovalStatement, val input: JsonObject, val reasons: List<String>, val explain: String?)

/** 서명할 수 있는 꼴이 아니면 null. */
internal fun pcRequest(raw: JsonElement?): PcRequest? {
    val o = raw as? JsonObject ?: return null
    fun string(key: String) = (o[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    fun long(key: String) = (o[key] as? JsonPrimitive)?.content?.toLongOrNull()
    val input = o["input"] as? JsonObject ?: return null
    val reasons = (o["reasons"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.content }
    val statement = ApprovalStatement(
        pcId = string("pcId") ?: return null,
        taskId = string("taskId") ?: return null,
        seq = long("seq") ?: return null,
        tool = string("tool") ?: return null,
        inputHash = "",
        folder = string("folder") ?: return null,
        nonce = string("nonce") ?: return null,
        expiresAt = long("expiresAt") ?: return null,
        // 까닭에 「바깥 글을 읽음」이 보일 때만 푼다.
        outside = long("outside")?.takeIf { "tainted" in reasons },
        targets = o["targets"]?.takeIf { it !is JsonNull }?.let { pcTabs(it) ?: return null },
        secrets = !(input["secrets"] as? JsonArray).isNullOrEmpty(),
    )
    val explain = (o["explain"] as? JsonPrimitive ?: input["explain"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    return PcRequest(statement, input, reasons, explain?.takeIf { it.isNotBlank() })
}

/** 카드에 보이고 서명에 담는 탭. 하나라도 꼴이 다르면 null. */
private fun pcTabs(raw: JsonElement): List<PcTab>? {
    val rows = (raw as? JsonArray)?.takeIf { it.isNotEmpty() } ?: return null
    return rows.map { row ->
        val o = row as? JsonObject ?: return null
        fun string(key: String) = (o[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        PcTab(
            tab = (o["tab"] as? JsonPrimitive)?.content?.toLongOrNull() ?: return null,
            title = string("title") ?: return null,
            url = string("url") ?: return null,
        )
    }
}

/** 탭 대상이 있는 카드는 PC 가 본 제목·주소로 그리므로 입력의 탭 번호는 보이지 않는다. */
private val TAB_KEYS = setOf("tab", "tabs")

/** 대상이 없으면 그릴 것이 없어 허락할 수 없는 도구. */
private val TAB_TOOLS = setOf("browser_use_tab", "browser_close_tabs")

private val FIELD_ORDER = listOf("command", "secrets", "path", "url", "ref", "text", "content", "submit", "append", "cwd", "timeout")

/** 비밀은 「이름 → 환경 변수」 줄로 보인다. 꼴이 다르면 null 이라 원문이 보인다. */
private fun secretLines(value: JsonElement): String? {
    val rows = (value as? JsonArray)?.takeIf { it.isNotEmpty() } ?: return null
    return rows.map { row ->
        val o = row as? JsonObject ?: return null
        val name = (o["name"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val env = (o["env"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        if (o.size != 2) return null
        "${revealText(name).text} → \$env:$env"
    }.joinToString("\n")
}

/** 화면에 보일 입력 칸: 서명하는 입력의 모든 키(설명은 갈라 보인다). 모르는 키도 뺄 수 없다. */
internal fun pcInputFields(input: JsonObject): List<Pair<String, String>> =
    input.keys.filter { it != "explain" }
        .sortedWith(compareBy<String> { FIELD_ORDER.indexOf(it).let { i -> if (i < 0) FIELD_ORDER.size else i } }.thenBy { it })
        .map { key ->
            val value = input.getValue(key)
            val text = (value as? JsonPrimitive)?.takeIf { it.isString && value !is JsonNull }?.content
                ?: if (key == "secrets") secretLines(value) else null
            key to (text ?: runCatching { canonicalJson(value) }.getOrDefault(value.toString()))
        }

private fun fieldName(key: String): StringResource? = when (key) {
    "command" -> Res.string.pc_field_command
    "secrets" -> Res.string.pc_field_secrets
    "path" -> Res.string.pc_field_path
    "url" -> Res.string.pc_field_url
    "ref" -> Res.string.pc_field_ref
    "text" -> Res.string.pc_field_text
    "content" -> Res.string.pc_field_content
    "submit" -> Res.string.pc_field_submit
    "append" -> Res.string.pc_field_append
    "cwd" -> Res.string.pc_field_cwd
    "timeout" -> Res.string.pc_field_timeout
    else -> null
}

private fun reasonName(reason: String): StringResource = when (reason) {
    "delete" -> Res.string.pc_reason_delete
    "secrets" -> Res.string.pc_reason_secrets
    "overwrite" -> Res.string.pc_reason_overwrite
    "install" -> Res.string.pc_reason_install
    "settings" -> Res.string.pc_reason_settings
    "admin" -> Res.string.pc_reason_admin
    "tainted" -> Res.string.pc_reason_tainted
    "unclassified" -> Res.string.pc_reason_unclassified
    "executable" -> Res.string.pc_reason_executable
    "new_site" -> Res.string.pc_reason_new_site
    "local_address" -> Res.string.pc_reason_local_address
    "use_tab" -> Res.string.pc_reason_use_tab
    "close_tabs" -> Res.string.pc_reason_close_tabs
    "screen_app" -> Res.string.pc_reason_screen_app
    "send" -> Res.string.pc_reason_send
    "pay" -> Res.string.pc_reason_pay
    "link" -> Res.string.pc_reason_link
    "unnamed" -> Res.string.pc_reason_unnamed
    else -> Res.string.pc_reason_other
}

/** 서명에 묶이는 도구([ApprovalStatement.tool])의 카드 제목. 이 앱이 모르는 도구면 null 이고 허락할 수 없다. */
private fun titleFor(statement: ApprovalStatement): StringResource? = if (statement.targets != null) {
    when (statement.tool) {
        "browser_close_tabs" -> Res.string.pc_card_close_tabs
        "browser_use_tab", "browser_click", "browser_type", "browser_read", "browser_screenshot" -> Res.string.pc_card_use_tab
        else -> null
    }
} else if (statement.tool in TAB_TOOLS) {
    null
} else {
    titleFor(statement.tool)
}

private fun titleFor(tool: String): StringResource? = when (tool) {
    "pc_run" -> Res.string.pc_card_run
    "pc_write" -> Res.string.pc_card_write
    "pc_delete" -> Res.string.pc_card_delete
    "pc_list" -> Res.string.pc_card_list
    "pc_read" -> Res.string.pc_card_read
    "pc_search" -> Res.string.pc_card_search
    "pc_info" -> Res.string.pc_card_info
    "pc_send_file" -> Res.string.pc_card_send
    // 브라우저 단계에서 묻는 것은 열려던 주소다.
    "browser_open", "browser_click", "browser_type", "browser_read", "browser_screenshot" -> Res.string.pc_card_open
    else -> null
}

/**
 * 내 PC 에서 할 일의 허락 카드. 앱이 고정으로 그리고, PC 이름과 승인 가능 여부는 이 폰의 기록에서만 정한다.
 * 「실행」은 원문을 끝까지 본 뒤에만 켜지고, 말로는 승인되지 않는다.
 */
@Composable
fun PcCommandCard(
    card: JsonObject,
    requestId: String?,
    chat: ChatState,
    now: String,
    armed: () -> Boolean,
    modifier: Modifier,
    onDeny: () -> Unit,
) {
    val screen = (card["pc"] as? JsonObject)?.get("screen") as? JsonObject
    if (screen != null) {
        PcScreenCard(card, requestId, chat, now, armed, modifier, onDeny)
        return
    }
    val ui = LocalPcs.current
    val request = remember(card["pc"]) { pcRequest(card["pc"]) }
    val fields = remember(request) {
        request?.let { r -> pcInputFields(r.input).filterNot { r.statement.targets != null && it.first in TAB_KEYS } + listOfNotNull(r.statement.folder.takeIf { it.isNotEmpty() }?.let { "folder" to it }) }.orEmpty()
    }
    val seen = remember(request) { mutableStateMapOf<String, Boolean>() }

    PcAskCard(
        card, requestId, chat, now, armed, modifier, onDeny,
        pcId = request?.statement?.pcId,
        expiresAt = request?.statement?.expiresAt,
        title = request?.let { titleFor(it.statement) },
        approve = Res.string.pc_card_approve,
        seenAll = fields.all { seen[it.first] == true },
        notice = Res.string.pc_card_release.takeIf { request?.statement?.outside != null },
        onApprove = { id -> request?.let { ui?.approve(id, it) } },
    ) { open ->
        // 「level」은 값 없이는 뜻이 없어 보이지 않는다(명세 08 §15 의 까닭 목록에도 없다).
        PcReasons(request?.reasons.orEmpty())
        request?.statement?.targets?.let { PcTabList(it) }
        if (open && request?.statement?.tool == "browser_close_tabs") Text(stringResource(Res.string.pc_card_close_lost), style = MaterialTheme.typography.bodyMedium)
        for ((key, value) in fields) {
            val label = if (key == "folder") stringResource(Res.string.pc_field_folder) else fieldName(key)?.let { stringResource(it) } ?: revealText(key).text
            PcValue(label) { CodeBlock(value, onSeenEnd = { seen[key] = true }) }
        }
        request?.explain?.let { explain ->
            QuoteBlock(stringResource(Res.string.pc_explain)) { Text(revealText(explain).text, style = MaterialTheme.typography.bodyMedium) }
        }
    }
}

@Composable
internal fun PcReasons(reasons: List<String>) {
    val names = reasons.filter { it != "level" }.map { stringResource(reasonName(it)) }.distinct()
    if (names.isNotEmpty()) {
        Text(names.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun PcValue(label: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxs)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        content()
    }
}

/**
 * 내 PC 허락 카드의 틀: 제목·본문 아래의 결과, 반영 대기, 거절 까닭, 버튼.
 * [title] 이 null 이면 이 앱이 모르는 것이라 거절만 된다. [blocked] 가 있으면 그 까닭을 보이고 거절만 된다.
 * [seenAll] 은 원문을 끝까지 봤는가, [ready] 는 보일 것이 다 왔는가.
 */
@Composable
internal fun PcAskCard(
    card: JsonObject,
    requestId: String?,
    chat: ChatState,
    now: String,
    armed: () -> Boolean,
    modifier: Modifier,
    onDeny: () -> Unit,
    pcId: String?,
    expiresAt: Long?,
    title: StringResource?,
    approve: StringResource,
    seenAll: Boolean,
    onApprove: (String) -> Unit,
    notice: StringResource? = null,
    blocked: StringResource? = null,
    ready: Boolean = true,
    body: @Composable ColumnScope.(open: Boolean) -> Unit,
) {
    val ui = LocalPcs.current
    val record = pcId?.let { ui?.links?.approver(it) }
    val open = card.text("status") == "open"
    val pending = open && requestId != null && chat.awaitsAnswer(card)
    val unconfirmed = open && requestId != null && requestId in chat.answerUnconfirmed
    val sent = requestId?.let { ui?.approvals?.get(it) }
    val waiting = pending || sent == PcApproval.Sent
    val expired = expiresAt != null && runCatching { expiresAt <= Instant.parse(now).toEpochMilliseconds() }.getOrDefault(false)
    val state = when {
        !open -> CardState.Done
        waiting -> CardState.Waiting
        else -> CardState.Ask
    }

    StatusCard(state, modifier, if (state == CardState.Ask) stringResource(Res.string.card_band_permission) else null) {
        val name = record?.name?.let { "「$it」" } ?: "PC "
        Text(stringResource(title ?: Res.string.pc_card_other, name), style = MaterialTheme.typography.titleMedium)
        body(open)
        if (!open) {
            val kind = if (card.text("result") == "no") ResultKind.Declined else ResultKind.Answered
            (card.text("resultText") ?: card.text("answerText"))?.let { ResultLine(kind, it) }
            card.text("resultNote")?.let { Text(it, style = MaterialTheme.typography.bodyLarge) }
            return@StatusCard
        }
        if (waiting || unconfirmed) {
            ResultLine(
                if (unconfirmed) ResultKind.Failed else ResultKind.Waiting,
                when {
                    unconfirmed -> stringResource(Res.string.permission_answer_unconfirmed)
                    sent == PcApproval.Sent || requestId in chat.answerReceived -> stringResource(Res.string.permission_answer_waiting)
                    else -> stringResource(Res.string.permission_answer_sending)
                },
            )
            return@StatusCard
        }
        if (requestId == null) return@StatusCard
        val error = when {
            title == null -> Res.string.pc_card_update
            record == null -> Res.string.pc_unknown
            expired -> Res.string.pc_card_expired
            else -> blocked ?: (sent as? PcApproval.Failed)?.message
        }
        error?.let { ErrorBox(stringResource(it)) }
        if (requestId in chat.answerFailed) ResultLine(ResultKind.Failed, stringResource(Res.string.permission_answer_failed))
        val idle = armed() && sent != PcApproval.Sending && requestId !in chat.answering
        val deny = { if (armed()) onDeny() }
        if (ui == null || title == null || record == null || expired || blocked != null) {
            if (ui == null && NotYet.Pc in LocalNotYet.current) NotYetNote()
            PickleButton(stringResource(Res.string.pc_card_deny), deny, kind = ButtonKind.Outline, enabled = idle)
        } else {
            notice?.let { Text(stringResource(it), style = MaterialTheme.typography.bodyMedium) }
            if (!seenAll) Text(stringResource(Res.string.pc_card_read_all), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            DecisionButtons(
                approve = stringResource(approve),
                onApprove = { if (armed()) onApprove(requestId) },
                reject = stringResource(Res.string.pc_card_deny),
                onReject = deny,
                enabled = idle,
                approveEnabled = seenAll && ready,
            )
        }
    }
}

/** 닫거나 다룰 탭. 제목의 줄바꿈은 다른 탭처럼 보일 수 있어 한 칸으로 바꾼다. */
@Composable
private fun PcTabList(tabs: List<PcTab>) {
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        for (tab in tabs) {
            Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xxs)) {
                val title = tab.title.replace(Regex("[\\s\\u0085\\u2028\\u2029]+"), " ").trim()
                Text(if (title.isEmpty()) stringResource(Res.string.pc_tab_untitled) else revealText(title).text, style = MaterialTheme.typography.bodyLarge)
                if (tab.url.isNotEmpty()) Text(revealText(tab.url).text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal sealed interface PcApproval {
    data object Sending : PcApproval
    data object Sent : PcApproval
    data class Failed(val message: StringResource) : PcApproval
}

internal fun <T> approvalAfter(result: ApiResult<T>): PcApproval = when {
    result is ApiResult.Ok -> PcApproval.Sent
    result is ApiResult.Failure && result.status == 409 -> PcApproval.Failed(Res.string.pc_card_closed)
    result is ApiResult.Failure && result.status == 403 -> PcApproval.Failed(Res.string.pc_unknown)
    else -> PcApproval.Failed(Res.string.permission_answer_failed)
}

/** 꺼진 PC 를 기다리는 카드. 그만두기만 있어 채운 버튼이 아니라 보조 버튼이다. */
@Composable
fun PcWaitingCard(card: JsonObject, enabled: Boolean, onStop: () -> Unit) {
    card.text("title")?.let { Text(it, style = MaterialTheme.typography.titleMedium) }
    val option = (card["options"] as? JsonArray)?.singleOrNull() as? JsonObject
    PickleButton(option?.text("label").orEmpty(), onStop, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = enabled)
}
