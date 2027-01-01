package app.pickleclone.ui.proactive

import app.pickleclone.ui.resources.ask_about
import app.pickleclone.ui.rememberAskAbout
import app.pickleclone.ui.resources.save_unknown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.produceState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Automation
import app.pickleclone.protocol.AutomationRun
import app.pickleclone.protocol.ChatItem
import app.pickleclone.protocol.ConnectRequest
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.automationLogin
import app.pickleclone.protocol.automationRuns
import app.pickleclone.protocol.automations
import app.pickleclone.protocol.belowText
import app.pickleclone.protocol.deleteAutomation
import app.pickleclone.protocol.draftBelow
import app.pickleclone.protocol.draftCycle
import app.pickleclone.protocol.needsLogin
import app.pickleclone.protocol.updateAutomation
import app.pickleclone.protocol.usesInstruction
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.automations_action_event_card
import app.pickleclone.ui.resources.automations_action_notify
import app.pickleclone.ui.resources.automations_action_task
import app.pickleclone.ui.resources.automations_below
import app.pickleclone.ui.resources.automations_below_error
import app.pickleclone.ui.resources.automations_checking
import app.pickleclone.ui.resources.automations_delete_confirm
import app.pickleclone.ui.resources.automations_delete_title
import app.pickleclone.ui.resources.automations_example_mail
import app.pickleclone.ui.resources.automations_example_notify
import app.pickleclone.ui.resources.automations_example_task
import app.pickleclone.ui.resources.automations_hours
import app.pickleclone.ui.resources.automations_hours_error
import app.pickleclone.ui.resources.automations_hours_hint
import app.pickleclone.ui.resources.automations_login
import app.pickleclone.ui.resources.automations_login_failed
import app.pickleclone.ui.resources.automations_next_check
import app.pickleclone.ui.resources.automations_reason_blocked
import app.pickleclone.ui.resources.automations_reason_code
import app.pickleclone.ui.resources.automations_reason_human
import app.pickleclone.ui.resources.automations_reason_computer_limit
import app.pickleclone.ui.resources.automations_reason_disconnected
import app.pickleclone.ui.resources.automations_reason_failures
import app.pickleclone.ui.resources.automations_reason_gone
import app.pickleclone.ui.resources.automations_reason_login
import app.pickleclone.ui.resources.automations_reason_reset
import app.pickleclone.ui.resources.automations_reason_robots
import app.pickleclone.ui.resources.automations_reason_unreadable
import app.pickleclone.ui.resources.automations_remove
import app.pickleclone.ui.resources.automations_ring_at_night
import app.pickleclone.ui.resources.automations_stop
import app.pickleclone.ui.resources.automations_url
import app.pickleclone.ui.resources.automations_waiting_access
import app.pickleclone.ui.resources.automations_waiting_reading_off
import app.pickleclone.ui.resources.automations_waiting_reauth
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.connect_consent_title
import app.pickleclone.ui.resources.schedules_delete
import app.pickleclone.ui.resources.schedules_delete_warning
import app.pickleclone.ui.resources.schedules_edit
import app.pickleclone.ui.resources.schedules_history
import app.pickleclone.ui.resources.schedules_history_empty
import app.pickleclone.ui.resources.schedules_instruction
import app.pickleclone.ui.resources.schedules_load_failed
import app.pickleclone.ui.resources.schedules_pause
import app.pickleclone.ui.resources.schedules_paused
import app.pickleclone.ui.resources.schedules_remove_failed
import app.pickleclone.ui.resources.schedules_removed
import app.pickleclone.ui.resources.schedules_resume
import app.pickleclone.ui.resources.schedules_save
import app.pickleclone.ui.resources.schedules_save_failed
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.onSubscription
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

// 「예약한 작업」의 자동화 줄과 채팅 말풍선의 단추(명세 11 §15).

/** 「면접 메일 · 5분 뒤 확인」. 멈췄거나 기다리면 까닭. */
@Composable
internal fun automationText(a: Automation): String {
    val until = untilText(a.nextCheckAt)
    val tail = when {
        a.state == "paused" -> pausedText(a.pausedReason)
        a.waiting != null -> waitingText(a.waiting)
        a.checking -> stringResource(Res.string.automations_checking)
        until == null -> null
        a.triggerType == "cycle" -> until
        else -> stringResource(Res.string.automations_next_check, until)
    }
    return listOfNotNull(a.condition, tail).joinToString(" · ")
}

/** 사용자가 멈춘 것과 모르는 까닭은 적지 않는다. 묶음 제목이 멈춤을 말한다. */
@Composable
private fun pausedText(reason: String?): String? = when (reason) {
    "reset" -> Res.string.automations_reason_reset
    "login" -> Res.string.automations_reason_login
    "code" -> Res.string.automations_reason_code
    "human" -> Res.string.automations_reason_human
    "blocked" -> Res.string.automations_reason_blocked
    "robots" -> Res.string.automations_reason_robots
    "gone" -> Res.string.automations_reason_gone
    "unreadable" -> Res.string.automations_reason_unreadable
    "computer_limit" -> Res.string.automations_reason_computer_limit
    "failures" -> Res.string.automations_reason_failures
    "disconnected" -> Res.string.automations_reason_disconnected
    else -> null
}?.let { stringResource(it) }

@Composable
private fun waitingText(waiting: String?): String? = when (waiting) {
    "access" -> Res.string.automations_waiting_access
    "reauth" -> Res.string.automations_waiting_reauth
    "reading_off" -> Res.string.automations_waiting_reading_off
    else -> null
}?.let { stringResource(it) }

@Composable
private fun actionText(action: String): String? = when (action) {
    "notify" -> Res.string.automations_action_notify
    "event_card" -> Res.string.automations_action_event_card
    "task" -> Res.string.automations_action_task
    else -> null
}?.let { stringResource(it) }

@Composable
internal fun AutomationDetail(server: ProactiveServer, a: Automation, version: Int, reload: () -> Unit, onEdit: () -> Unit, onDeleted: () -> Unit) {
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    var needsConnection by remember(a.id) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    var runs by remember(a.id) { mutableStateOf<List<AutomationRun>?>(null) }
    var runsFailed by remember(a.id) { mutableStateOf(false) }
    val failedText = stringResource(Res.string.schedules_save_failed)
    val unknownText = stringResource(Res.string.save_unknown)

    LaunchedEffect(a.id, version) {
        val r = server.sessions.authorized { server.api.automationRuns(it, a.id) }
        runsFailed = r !is ApiResult.Ok
        if (r is ApiResult.Ok) runs = r.value
    }

    fun act(call: suspend (String) -> ApiResult<Unit>, done: () -> Unit) {
        if (busy) return
        busy = true
        error = null
        needsConnection = false
        scope.launch {
            val r = server.sessions.authorized(call)
            busy = false
            needsConnection = (r as? ApiResult.Failure)?.error?.code == "disconnected"
            if (r is ApiResult.Ok) {
                done()
            } else {
                error = serverMessage(r) ?: if (r is ApiResult.NetworkError) unknownText else failedText
                reload()
            }
        }
    }

    // 안내를 보고 연결을 마치고 돌아오면 「다시 시작」을 이어서 한다. 켜지지 않으면 `act` 가 안내를 치우고 지금 상태를 다시 읽는다.
    val resume by rememberUpdatedState { act({ server.api.updateAutomation(it, a.id, a.version, state = "on") }, reload) }
    if (needsConnection) {
        LaunchedEffect(server, a.id) {
            server.events.first { it.type == "connection.updated" && it.payload["linked"] != null }
            resume()
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            Text(a.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
            val paused = if (a.state == "paused") stringResource(Res.string.schedules_paused) else null
            Text(listOfNotNull(paused, automationText(a), actionText(a.action)).joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            // 주소의 뒷부분은 아래 주소에 있다. 페이지 이름만 따로 보인다.
            a.page?.takeIf { it.startsWith("「") }?.let { Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface) }
            a.url?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (a.usesInstruction && a.instruction.isNotBlank() && a.instruction != a.title) {
                Text(a.instruction, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            }
            error?.let { ErrorBox(it) }
            if (needsConnection) {
                // 일정은 네이버에 없다. Microsoft 는 켠 서버에서만 보인다.
                val available by produceState(emptyList<String>()) { value = server.connect.available() }
                val mailOnly = a.triggerType == "mail" && a.action != "event_card"
                for (provider in listOfNotNull(ConnectRequest.GOOGLE, ConnectRequest.MICROSOFT.takeIf { it in available }, ConnectRequest.NAVER.takeIf { mailOnly && NAVER_CONNECT_READY })) {
                    PickleButton(stringResource(Res.string.connect_consent_title, stringResource(providerName(provider))), { server.connect.open(ConnectRequest(provider)) }, Modifier.fillMaxWidth(), ButtonKind.Outline)
                }
            }
            val toggle = when (a.state) {
                "on" -> Res.string.schedules_pause to "paused"
                "paused" -> Res.string.schedules_resume to "on"
                else -> null
            }
            // 글자를 키우면 두 단추가 한 줄에 서지 못한다.
            ActionButtons {
                if (toggle != null) {
                    val (label, state) = toggle
                    PickleButton(stringResource(label), { act({ server.api.updateAutomation(it, a.id, a.version, state = state) }, reload) }, Modifier.weight(1f), ButtonKind.Outline, !busy)
                }
                PickleButton(stringResource(Res.string.schedules_edit), onEdit, Modifier.weight(1f), ButtonKind.Outline)
            }
            rememberAskAbout(a.title)?.let { PickleButton(stringResource(Res.string.ask_about), it, Modifier.align(Alignment.CenterHorizontally), ButtonKind.Text) }
            PickleButton(stringResource(Res.string.schedules_delete), { deleting = true }, Modifier.align(Alignment.CenterHorizontally), ButtonKind.TextDanger, !busy)
        }
        SectionTitle(stringResource(Res.string.schedules_history))
        val history = runs
        val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md)
        when {
            history == null -> if (runsFailed) ScheduleNote(stringResource(Res.string.schedules_load_failed), side)
            history.isEmpty() -> ScheduleNote(stringResource(Res.string.schedules_history_empty), side)
            else -> for (run in history) {
                Column(side.fillMaxWidth(), Arrangement.spacedBy(PickleTheme.spacing.xxs)) {
                    ResultLine(runKind(run.status), runStatus(run.status))
                    ScheduleNote(localTime(run.finishedAt ?: run.startedAt ?: run.at))
                }
                HorizontalDivider(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
    }
    if (deleting) {
        DeleteAutomationDialog(a.title, Res.string.schedules_delete, { deleting = false }) {
            deleting = false
            act({ server.api.deleteAutomation(it, a.id) }, onDeleted)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ActionButtons(content: @Composable androidx.compose.foundation.layout.FlowRowScope.() -> Unit) {
    FlowRow(Modifier.fillMaxWidth(), Arrangement.spacedBy(PickleTheme.spacing.md), Arrangement.spacedBy(PickleTheme.spacing.sm), content = content)
}

@Composable
private fun DeleteAutomationDialog(title: String?, confirm: StringResource, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    PickleConfirmDialog(
        title = title?.let { stringResource(Res.string.automations_delete_title, it) } ?: stringResource(Res.string.automations_delete_confirm),
        message = stringResource(Res.string.schedules_delete_warning),
        dismiss = stringResource(Res.string.cancel),
        confirm = stringResource(confirm),
        danger = true,
        onDismiss = onDismiss,
        onConfirm = onConfirm,
    )
}

/** 명세 11 §14 가 받는 것만 고친다: 쓰이는 할 일 글, 밤에도 알림, 주기의 시각·간격, 값의 기준. */
@Composable
internal fun EditAutomation(server: ProactiveServer, a: Automation, onSaved: () -> Unit) {
    val scope = rememberCoroutineScope()
    var instruction by rememberSaveable(a.id) { mutableStateOf(a.instruction) }
    var ring by rememberSaveable(a.id) { mutableStateOf(a.ringAtNight) }
    var time by rememberSaveable(a.id) { mutableStateOf(a.cycle?.time.orEmpty()) }
    var hours by rememberSaveable(a.id) { mutableStateOf(a.cycle?.hours?.toString().orEmpty()) }
    var below by rememberSaveable(a.id) { mutableStateOf(a.below?.let(::belowText).orEmpty()) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val failedText = stringResource(Res.string.schedules_save_failed)
    val unknownText = stringResource(Res.string.save_unknown)

    val cycle = a.cycle?.let { draftCycle(it.every, time, hours) }
    val price = a.below?.let { draftBelow(below) }
    val text = instruction.trim()
    val valid = (!a.usesInstruction || text.isNotEmpty()) && (a.cycle == null || cycle != null) && (a.below == null || price != null)
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    val save: () -> Unit = save@{
        val newText = text.takeIf { a.usesInstruction && it != a.instruction }
        val newRing = ring.takeIf { it != a.ringAtNight }
        val newCycle = cycle?.takeIf { it != a.cycle }
        val newBelow = price?.takeIf { it != a.below }
        if (newText == null && newRing == null && newCycle == null && newBelow == null) {
            onSaved()
            return@save
        }
        busy = true
        error = null
        scope.launch {
            val r = server.sessions.authorized { server.api.updateAutomation(it, a.id, a.version, instruction = newText, ringAtNight = newRing, cycle = newCycle, below = newBelow) }
            busy = false
            if (r is ApiResult.Ok) onSaved() else error = serverMessage(r) ?: if (r is ApiResult.NetworkError) unknownText else failedText
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.md)) {
            if (a.usesInstruction) {
                // 만든 말이 긴 것은 잘라 버리지 않는다.
                PickleField(
                    instruction,
                    { instruction = it.take(maxOf(INSTRUCTION_MAX, a.instruction.length)) },
                    stringResource(Res.string.schedules_instruction),
                    side,
                    singleLine = false,
                    placeholder = stringResource(instructionExample(a)),
                )
            }
            // 주소는 여기서 바꾸지 못한다(§14).
            a.url?.let {
                Column(side, Arrangement.spacedBy(PickleTheme.spacing.xs)) {
                    Text(stringResource(Res.string.automations_url), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(it, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                }
            }
            if (a.cycle?.every == "weekdays") TimeRow(time) { time = it }
            if (a.cycle?.every == "hours") {
                PickleField(
                    hours,
                    { hours = it },
                    stringResource(Res.string.automations_hours),
                    side,
                    error = if (hours.isNotBlank() && cycle == null) stringResource(Res.string.automations_hours_error) else null,
                    help = if (hours.isEmpty()) stringResource(Res.string.automations_hours_hint) else null,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
            }
            if (a.below != null) {
                PickleField(
                    below,
                    { below = it },
                    stringResource(Res.string.automations_below),
                    side,
                    error = if (below.isNotBlank() && price == null) stringResource(Res.string.automations_below_error) else null,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                )
            }
            // 시각을 정한 평일 주기는 밤이어도 울린다(§11).
            if (a.cycle?.every != "weekdays") SwitchRow(stringResource(Res.string.automations_ring_at_night), ring, { ring = it })
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(side.padding(vertical = PickleTheme.spacing.md), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            error?.let { ErrorBox(it) }
            PickleButton(stringResource(Res.string.schedules_save), save, Modifier.fillMaxWidth(), enabled = valid && !busy)
        }
    }
}

private fun instructionExample(a: Automation): StringResource = when {
    a.action != "task" -> Res.string.automations_example_notify
    a.triggerType == "mail" -> Res.string.automations_example_mail
    else -> Res.string.automations_example_task
}

private fun ChatItem.text(key: String): String? = (body[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }

/**
 * `body.automationId` 를 실은 피클의 말 아래 단추. `body.automationCard` 가 `made` 면 「지우기」,
 * `login` 이면 로그인이 필요해 멈춰 있는 동안 두 단추. 그 밖의 말(알림·결과)에는 단추가 없다.
 */
@Composable
internal fun AutomationBubble(item: ChatItem) {
    if (item.role != "pickle") return
    val id = item.text("automationId") ?: return
    val card = item.text("automationCard")?.takeIf { it == "made" || it == "login" } ?: return
    val ui = LocalProactive.current
    val server = ui.server?.takeIf { ui.ready.schedules } ?: return
    val scope = rememberCoroutineScope()
    var removed by rememberSaveable(id) { mutableStateOf(false) }
    // 서버가 답해 단추를 낼 수 있는가.
    var known by remember(id) { mutableStateOf(false) }
    var found by remember(id) { mutableStateOf<Automation?>(null) }
    var confirming by rememberSaveable(id) { mutableStateOf(false) }
    var busy by remember(id) { mutableStateOf(false) }
    var started by rememberSaveable(id) { mutableStateOf(false) }
    var error by remember(id) { mutableStateOf<String?>(null) }

    LaunchedEffect(server, id) {
        suspend fun check() {
            val list = server.sessions.authorized { server.api.automations(it) }
            if (list is ApiResult.Failure && list.status == 404) return
            found = (list as? ApiResult.Ok)?.value?.firstOrNull { it.id == id }
            // 끝난 것은 목록에 없을 수 있어, 지운 것만 404 인 기록 주소로 가린다.
            if (list is ApiResult.Ok && found == null) {
                val runs = server.sessions.authorized { server.api.automationRuns(it, id) }
                if (runs is ApiResult.Failure && runs.status == 404) removed = true
            }
            known = true
        }
        server.events.onSubscription { check() }.collect {
            if (it.type == "schedule.updated" && (it.payload["scheduleId"] as? JsonPrimitive)?.contentOrNull == id) {
                started = false
                check()
            }
        }
    }
    if (removed) {
        Text(stringResource(Res.string.schedules_removed), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        return
    }
    if (!known) return
    val login = card == "login"
    if (login && found?.needsLogin != true) return
    val loginFailed = stringResource(Res.string.automations_login_failed)
    val removeFailed = stringResource(Res.string.schedules_remove_failed)
    Column {
        if (login) {
            PickleButton(
                stringResource(Res.string.automations_login),
                {
                    busy = true
                    error = null
                    scope.launch {
                        val r = server.sessions.authorized { server.api.automationLogin(it, id) }
                        busy = false
                        if (r is ApiResult.Ok) started = true else error = serverMessage(r) ?: loginFailed
                    }
                },
                kind = ButtonKind.Outline,
                enabled = !busy && !started,
            )
        }
        PickleButton(stringResource(if (login) Res.string.automations_stop else Res.string.automations_remove), { confirming = true }, kind = ButtonKind.TextDanger, enabled = !busy)
        error?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error) }
    }
    if (confirming) {
        DeleteAutomationDialog(found?.title, if (login) Res.string.automations_stop else Res.string.automations_remove, { confirming = false }) {
            confirming = false
            busy = true
            error = null
            scope.launch {
                val r = server.sessions.authorized { server.api.deleteAutomation(it, id) }
                busy = false
                // 다른 데서 이미 지운 것(404)도 지운 것이다.
                if (r is ApiResult.Ok || (r is ApiResult.Failure && r.status == 404)) removed = true else error = removeFailed
            }
        }
    }
}
