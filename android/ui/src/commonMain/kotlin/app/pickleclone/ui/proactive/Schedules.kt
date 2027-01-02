package app.pickleclone.ui.proactive

import app.pickleclone.ui.resources.ask_about
import app.pickleclone.ui.rememberAskAbout
import app.pickleclone.ui.resources.save_unknown
import app.pickleclone.ui.monthDayWithYear
import app.pickleclone.ui.monthDayTime
import app.pickleclone.ui.localOf
import kotlinx.datetime.LocalDate
import kotlin.time.Instant
import kotlin.time.Clock
import app.pickleclone.ui.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.PickleTimeDialog
import app.pickleclone.designsystem.ResultKind
import app.pickleclone.designsystem.ResultLine
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Automation
import app.pickleclone.protocol.BriefingInclude
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.Remaining
import app.pickleclone.protocol.Schedule
import app.pickleclone.protocol.ScheduleGroup
import app.pickleclone.protocol.ScheduleRule
import app.pickleclone.protocol.ScheduleRun
import app.pickleclone.protocol.automations
import app.pickleclone.protocol.deleteSchedule
import app.pickleclone.protocol.draftRule
import app.pickleclone.protocol.group
import app.pickleclone.protocol.remaining
import app.pickleclone.protocol.scheduleRuns
import app.pickleclone.protocol.schedules
import app.pickleclone.protocol.updateSchedule
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.automations_reason_reset
import app.pickleclone.ui.resources.automations_run_delivered
import app.pickleclone.ui.resources.automations_run_held
import app.pickleclone.ui.resources.automations_run_new
import app.pickleclone.ui.resources.automations_watching
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.ic_check
import app.pickleclone.ui.resources.schedules_by_pickle
import app.pickleclone.ui.resources.schedules_cycle_daily
import app.pickleclone.ui.resources.schedules_cycle_monthly
import app.pickleclone.ui.resources.schedules_cycle_once
import app.pickleclone.ui.resources.schedules_cycle_weekly
import app.pickleclone.ui.resources.schedules_date
import app.pickleclone.ui.resources.schedules_date_error
import app.pickleclone.ui.resources.schedules_date_hint
import app.pickleclone.ui.resources.schedules_day
import app.pickleclone.ui.resources.schedules_day_error
import app.pickleclone.ui.resources.schedules_day_hint
import app.pickleclone.ui.resources.schedules_delete
import app.pickleclone.ui.resources.schedules_delete_title
import app.pickleclone.ui.resources.schedules_delete_warning
import app.pickleclone.ui.resources.schedules_edit
import app.pickleclone.ui.resources.schedules_empty
import app.pickleclone.ui.resources.schedules_every_daily
import app.pickleclone.ui.resources.schedules_every_monthly
import app.pickleclone.ui.resources.schedules_every_once
import app.pickleclone.ui.resources.schedules_every_weekly
import app.pickleclone.ui.resources.schedules_history
import app.pickleclone.ui.resources.schedules_history_empty
import app.pickleclone.ui.resources.schedules_in_days
import app.pickleclone.ui.resources.schedules_in_hours
import app.pickleclone.ui.resources.schedules_in_minutes
import app.pickleclone.ui.resources.schedules_include_calendar
import app.pickleclone.ui.resources.schedules_include_decisions
import app.pickleclone.ui.resources.schedules_include_mail
import app.pickleclone.ui.resources.schedules_include_weather
import app.pickleclone.ui.resources.schedules_instruction
import app.pickleclone.ui.resources.schedules_load_failed
import app.pickleclone.ui.resources.schedules_next
import app.pickleclone.ui.resources.schedules_once
import app.pickleclone.ui.resources.schedules_pause
import app.pickleclone.ui.resources.schedules_paused
import app.pickleclone.ui.resources.schedules_repeating
import app.pickleclone.ui.resources.schedules_request
import app.pickleclone.ui.resources.schedules_resume
import app.pickleclone.ui.resources.schedules_run_cancelled
import app.pickleclone.ui.resources.schedules_run_delivering
import app.pickleclone.ui.resources.schedules_run_expired
import app.pickleclone.ui.resources.schedules_run_failed
import app.pickleclone.ui.resources.schedules_run_missed
import app.pickleclone.ui.resources.schedules_run_queued
import app.pickleclone.ui.resources.schedules_run_running
import app.pickleclone.ui.resources.schedules_run_skipped
import app.pickleclone.ui.resources.schedules_run_succeeded
import app.pickleclone.ui.resources.schedules_run_waiting
import app.pickleclone.ui.resources.schedules_save
import app.pickleclone.ui.resources.schedules_save_failed
import app.pickleclone.ui.resources.schedules_sent_today
import app.pickleclone.ui.resources.schedules_soon
import app.pickleclone.ui.resources.schedules_time
import app.pickleclone.ui.resources.schedules_time_confirm
import app.pickleclone.ui.resources.schedules_title
import app.pickleclone.ui.resources.schedules_weekdays
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringArrayResource
import org.jetbrains.compose.resources.pluralStringResource
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

internal const val SCHEDULES_READY = true

internal const val INSTRUCTION_MAX = 200

/** 「예약한 작업」: 예약과 자동화의 목록 · 자세히 · 수정. */
@Composable
fun SchedulesScreen(onBack: () -> Unit) {
    val server = LocalProactive.current.server
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var editing by rememberSaveable { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    var loaded by remember { mutableStateOf<List<Schedule>?>(null) }
    var automations by remember { mutableStateOf<List<Automation>>(emptyList()) }
    var failed by remember { mutableStateOf(false) }
    val reload: () -> Unit = { version++ }

    LaunchedEffect(server) { server?.events?.collect { if (it.type == "schedule.updated") reload() } }
    LaunchedEffect(server, version) {
        if (server == null) return@LaunchedEffect
        val r = server.sessions.authorized { server.api.schedules(it) }
        val a = server.sessions.authorized { server.api.automations(it) }
        // 자동화를 모르는 앞 서버(404)에서는 예약만 보인다.
        val unknown = a is ApiResult.Failure && a.status == 404
        failed = r !is ApiResult.Ok || (a !is ApiResult.Ok && !unknown)
        if (a is ApiResult.Ok) automations = a.value else if (unknown) automations = emptyList()
        // 둘을 한 번에 바꾼다. 처음에 한쪽만 읽혔으면 「다시 시도」를 보인다.
        if (r is ApiResult.Ok && (a is ApiResult.Ok || unknown)) loaded = r.value
    }

    val open = loaded?.firstOrNull { it.id == openId }
    val openAutomation = automations.firstOrNull { it.id == openId }
    val back = {
        when {
            editing && (open != null || openAutomation != null) -> editing = false
            openId != null -> openId = null
            else -> onBack()
        }
    }
    BackHandler(onBack = back)
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(stringResource(Res.string.schedules_title), onBack = back)
        val list = loaded
        when {
            server == null -> EmptyView(stringResource(Res.string.schedules_empty))
            list == null -> if (failed) LoadFailed(stringResource(Res.string.schedules_load_failed), reload)
            open != null && editing -> EditSchedule(server, open) {
                editing = false
                reload()
            }
            open != null -> ScheduleDetail(server, open, version, reload, { editing = true }) {
                openId = null
                reload()
            }
            openAutomation != null && editing -> EditAutomation(server, openAutomation) {
                editing = false
                reload()
            }
            openAutomation != null -> AutomationDetail(server, openAutomation, version, reload, { editing = true }) {
                openId = null
                reload()
            }
            list.isEmpty() && automations.all { it.group == null } -> EmptyView(stringResource(Res.string.schedules_empty))
            else -> ScheduleList(list, automations) {
                openId = it
                editing = false
            }
        }
    }
}

@Composable
private fun ScheduleList(list: List<Schedule>, automations: List<Automation>, onOpen: (String) -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        for (group in ScheduleGroup.entries) {
            val rows = list.filter { it.group == group }
            val watchers = automations.filter { it.group == group }
            if (rows.isEmpty() && watchers.isEmpty()) continue
            SectionTitle(
                stringResource(
                    when (group) {
                        ScheduleGroup.Once -> Res.string.schedules_once
                        ScheduleGroup.Repeating -> Res.string.schedules_repeating
                        ScheduleGroup.Watching -> Res.string.automations_watching
                        ScheduleGroup.Paused -> Res.string.schedules_paused
                    },
                ),
            )
            for (s in rows) {
                val by = if (s.madeBy == "pickle") stringResource(Res.string.schedules_by_pickle) else null
                ListRow(s.title, detail = listOfNotNull(whenText(s), by, resetText(s)).joinToString(" · "), onClick = { onOpen(s.id) }, trailing = { Chevron() })
            }
            for (a in watchers) ListRow(a.title, detail = listOfNotNull(a.page, automationText(a)).joinToString("\n"), onClick = { onOpen(a.id) }, trailing = { Chevron() })
        }
    }
}

@Composable
private fun ScheduleDetail(server: ProactiveServer, s: Schedule, version: Int, reload: () -> Unit, onEdit: () -> Unit, onDeleted: () -> Unit) {
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    var runs by remember(s.id) { mutableStateOf<List<ScheduleRun>?>(null) }
    var runsFailed by remember(s.id) { mutableStateOf(false) }
    val failedText = stringResource(Res.string.schedules_save_failed)
    val unknownText = stringResource(Res.string.save_unknown)

    LaunchedEffect(s.id, version) {
        val r = server.sessions.authorized { server.api.scheduleRuns(it, s.id) }
        runsFailed = r !is ApiResult.Ok
        if (r is ApiResult.Ok) runs = r.value
    }

    fun act(call: suspend (String) -> ApiResult<Unit>, done: () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            val r = server.sessions.authorized(call)
            busy = false
            if (r is ApiResult.Ok) {
                done()
            } else {
                error = serverMessage(r) ?: if (r is ApiResult.NetworkError) unknownText else failedText
                reload()
            }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Column(
            Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            Text(s.title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
            val by = if (s.madeBy == "pickle") stringResource(Res.string.schedules_by_pickle) else null
            val paused = if (s.state == "paused") stringResource(Res.string.schedules_paused) else null
            Text(listOfNotNull(paused, resetText(s), whenText(s), by).joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (s.instruction.isNotBlank() && s.instruction != s.title) {
                Text(s.instruction, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            }
            error?.let { ErrorBox(it) }
            // 답장 확인은 서버가 고치기를 받지 않는다.
            val editable = s.kind != "check_reply"
            val toggle = when (s.state) {
                "on" -> Res.string.schedules_pause to "paused"
                "paused" -> Res.string.schedules_resume to "on"
                else -> null
            }
            if (toggle != null || editable) {
                Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
                    if (toggle != null) {
                        val (label, state) = toggle
                        PickleButton(stringResource(label), { act({ server.api.updateSchedule(it, s.id, s.version, state = state) }, reload) }, Modifier.weight(1f), ButtonKind.Outline, !busy)
                    }
                    if (editable) PickleButton(stringResource(Res.string.schedules_edit), onEdit, Modifier.weight(1f), ButtonKind.Outline)
                }
            }
            rememberAskAbout(s.title)?.let { PickleButton(stringResource(Res.string.ask_about), it, Modifier.align(Alignment.CenterHorizontally), ButtonKind.Text) }
            PickleButton(stringResource(Res.string.schedules_delete), { deleting = true }, Modifier.align(Alignment.CenterHorizontally), ButtonKind.TextDanger, !busy)
        }
        RunHistory(runs?.map { it.status to (it.finishedAt ?: it.startedAt ?: it.scheduledAt) }, runsFailed)
    }
    if (deleting) {
        PickleConfirmDialog(
            title = stringResource(Res.string.schedules_delete_title, s.title),
            message = stringResource(Res.string.schedules_delete_warning),
            dismiss = stringResource(Res.string.cancel),
            confirm = stringResource(Res.string.schedules_delete),
            danger = true,
            onDismiss = { deleting = false },
            onConfirm = {
                deleting = false
                act({ server.api.deleteSchedule(it, s.id) }, onDeleted)
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EditSchedule(server: ProactiveServer, s: Schedule, onSaved: () -> Unit) {
    val scope = rememberCoroutineScope()
    var instruction by rememberSaveable(s.id) { mutableStateOf(s.instruction) }
    var every by rememberSaveable(s.id) { mutableStateOf(s.rule.every) }
    var time by rememberSaveable(s.id) { mutableStateOf(s.rule.time) }
    var date by rememberSaveable(s.id) { mutableStateOf(s.rule.date.orEmpty()) }
    var weekday by rememberSaveable(s.id) { mutableIntStateOf(s.rule.weekday ?: 1) }
    var day by rememberSaveable(s.id) { mutableStateOf(s.rule.day?.toString().orEmpty()) }
    val briefing = s.kind == "briefing"
    val start = s.rule.include ?: BriefingInclude()
    var mail by rememberSaveable(s.id) { mutableStateOf(start.mail) }
    var calendar by rememberSaveable(s.id) { mutableStateOf(start.calendar) }
    var decisions by rememberSaveable(s.id) { mutableStateOf(start.decisions) }
    var weather by rememberSaveable(s.id) { mutableStateOf(start.weather) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val failedText = stringResource(Res.string.schedules_save_failed)
    val unknownText = stringResource(Res.string.save_unknown)

    val rule = draftRule(every, time, date, weekday, day, if (briefing) BriefingInclude(mail, calendar, decisions, weather) else null)
    val text = instruction.trim()
    val valid = rule != null && (briefing || text.isNotEmpty())
    // 브리핑은 매일·매주만, 피클이 만든 것은 한 번·매일만 받는다.
    val choices = when {
        briefing -> listOf("daily", "weekly")
        s.madeBy == "pickle" -> listOf("once", "daily")
        else -> listOf("once", "daily", "weekly", "monthly")
    }
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
    // 어느 칸이 틀렸는지는 다른 칸을 맞는 값으로 두고 같은 검사로 가린다. 빈 칸에는 꼴 안내만 보인다.
    val dateError = date.isNotBlank() && draftRule("once", "00:00", date, 1, "", null) == null
    val dayError = day.isNotBlank() && draftRule("monthly", "00:00", "", 1, day, null) == null

    val save: () -> Unit = save@{
        busy = true
        error = null
        // 바꾸지 않은 것은 보내지 않는다. 같은 규칙을 다시 보내면 서버가 다음 때를 새로 잡는다.
        val newRule = rule!!.takeIf { it != draftRule(s.rule.every, s.rule.time, s.rule.date.orEmpty(), s.rule.weekday ?: 1, s.rule.day?.toString().orEmpty(), if (briefing) start else null) }
        val newText = text.takeIf { it != s.instruction }
        if (newRule == null && newText == null) {
            onSaved()
            return@save
        }
        scope.launch {
            val r = server.sessions.authorized { server.api.updateSchedule(it, s.id, s.version, rule = newRule, instruction = newText) }
            busy = false
            if (r is ApiResult.Ok) onSaved() else error = serverMessage(r) ?: if (r is ApiResult.NetworkError) unknownText else failedText
        }
    }

    Column(Modifier.fillMaxSize().imePadding()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.md)) {
            PickleField(
                instruction,
                { instruction = it.take(INSTRUCTION_MAX) },
                stringResource(if (briefing) Res.string.schedules_request else Res.string.schedules_instruction),
                side,
                singleLine = false,
            )
            if (choices.size > 1) {
                FlowRow(side.selectableGroup(), Arrangement.spacedBy(PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                    for (choice in choices) Choice(stringResource(everyLabel(choice)), every == choice, check = true) { every = choice }
                }
            }
            if (every == "once") {
                Field(Res.string.schedules_date, date, side, Res.string.schedules_date_hint, Res.string.schedules_date_error.takeIf { dateError }) { date = it }
            }
            if (every == "weekly") {
                FlowRow(side.selectableGroup(), Arrangement.spacedBy(PickleTheme.spacing.xs), Arrangement.spacedBy(PickleTheme.spacing.xs)) {
                    stringArrayResource(Res.array.schedules_weekdays).forEachIndexed { i, name ->
                        Choice(name, weekday == i, Modifier.weight(1f)) { weekday = i }
                    }
                }
            }
            if (every == "monthly") {
                Field(Res.string.schedules_day, day, side, Res.string.schedules_day_hint, Res.string.schedules_day_error.takeIf { dayError }) { day = it }
            }
            TimeRow(time) { time = it }
            if (briefing) {
                Column {
                    SwitchRow(stringResource(Res.string.schedules_include_weather), weather, { weather = it })
                    SwitchRow(stringResource(Res.string.schedules_include_mail), mail, { mail = it })
                    SwitchRow(stringResource(Res.string.schedules_include_calendar), calendar, { calendar = it })
                    SwitchRow(stringResource(Res.string.schedules_include_decisions), decisions, { decisions = it })
                }
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Column(side.padding(vertical = PickleTheme.spacing.md), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            error?.let { ErrorBox(it) }
            PickleButton(stringResource(Res.string.schedules_save), save, Modifier.fillMaxWidth(), enabled = valid && !busy)
        }
    }
}

/** 시각 줄(`HH:MM`). 누르면 시각 고르기가 열린다. */
@Composable
internal fun TimeRow(value: String, onChange: (String) -> Unit) {
    var picking by rememberSaveable { mutableStateOf(false) }
    val label = stringResource(Res.string.schedules_time)
    ListRow(label, onClick = { picking = true }, trailing = { Text(value, style = MaterialTheme.typography.titleMedium) })
    if (picking) {
        PickleTimeDialog(
            title = label,
            initial = value,
            confirm = stringResource(Res.string.schedules_time_confirm),
            onConfirm = {
                picking = false
                onChange(it)
            },
            dismiss = stringResource(Res.string.cancel),
            onDismiss = { picking = false },
        )
    }
}

@Composable
private fun Field(label: StringResource, value: String, modifier: Modifier, hint: StringResource, error: StringResource?, onChange: (String) -> Unit) {
    PickleField(
        value,
        onChange,
        stringResource(label),
        modifier,
        error = error?.let { stringResource(it) },
        // 꼴 안내는 칸이 비었을 때만 보인다.
        help = if (value.isEmpty()) stringResource(hint) else null,
    )
}

/** 여럿 가운데 하나를 고르는 칸. [check] 면 고른 것 앞에 ✓. */
@Composable
private fun Choice(label: String, selected: Boolean, modifier: Modifier = Modifier, check: Boolean = false, onSelect: () -> Unit) {
    val c = MaterialTheme.colorScheme
    Surface(
        modifier.heightIn(min = PickleTheme.sizes.button).selectable(selected, role = Role.RadioButton, onClick = onSelect),
        shape = PickleTheme.shapes.button,
        color = if (selected) c.primaryContainer else c.background,
        contentColor = if (selected) c.onPrimaryContainer else c.onSurface,
        border = BorderStroke(if (selected) PickleTheme.sizes.askBorder else PickleTheme.sizes.divider, if (selected) c.primary else c.outline),
    ) {
        Row(
            Modifier.heightIn(min = PickleTheme.sizes.button).padding(horizontal = if (check) PickleTheme.spacing.lg else PickleTheme.spacing.xs),
            Arrangement.Center,
            Alignment.CenterVertically,
        ) {
            if (check && selected) Icon(painterResource(Res.drawable.ic_check), null, Modifier.padding(end = PickleTheme.spacing.xs).size(PickleTheme.sizes.iconSm))
            Text(label, style = MaterialTheme.typography.labelLarge)
        }
    }
}

/** 실행 기록. 줄은 (상태, 시각)이고, 아직 읽지 못했으면 [history] 가 null 이다. */
@Composable
internal fun RunHistory(history: List<Pair<String, String?>>?, failed: Boolean) {
    SectionTitle(stringResource(Res.string.schedules_history))
    val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md)
    when {
        history == null -> if (failed) ScheduleNote(stringResource(Res.string.schedules_load_failed), side)
        history.isEmpty() -> ScheduleNote(stringResource(Res.string.schedules_history_empty), side)
        else -> for ((status, at) in history) {
            Column(side.fillMaxWidth(), Arrangement.spacedBy(PickleTheme.spacing.xxs)) {
                ResultLine(runKind(status), runStatus(status))
                ScheduleNote(localTime(at))
            }
            HorizontalDivider(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}

@Composable
internal fun ScheduleNote(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier = modifier, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 지난 시각·한도처럼 사용자가 고칠 수 있는 것은 서버의 말을 그대로 보인다. */
internal fun serverMessage(r: ApiResult<*>): String? = (r as? ApiResult.Failure)?.error?.message?.takeIf { it.isNotBlank() }

private fun everyLabel(every: String): StringResource = when (every) {
    "once" -> Res.string.schedules_every_once
    "daily" -> Res.string.schedules_every_daily
    "weekly" -> Res.string.schedules_every_weekly
    else -> Res.string.schedules_every_monthly
}

/** 「매주 토요일 10:00 · 2일 뒤」. 오늘 이미 보냈으면 남은 때 앞에 「다음」. */
@Composable
private fun whenText(s: Schedule): String {
    val until = untilText(s.nextAt)
    return listOfNotNull(
        cycleText(s.rule),
        if (s.sentToday) stringResource(Res.string.schedules_sent_today) else null,
        if (s.sentToday && until != null) stringResource(Res.string.schedules_next, until) else until,
    ).joinToString(" · ")
}

/** 비밀번호를 다시 정해서 멈춘 것만 적는다. 스스로 멈춘 것과 갈린다. */
@Composable
private fun resetText(s: Schedule): String? = if (s.pausedReason == "reset") stringResource(Res.string.automations_reason_reset) else null

@Composable
private fun cycleText(rule: ScheduleRule): String = when (rule.every) {
    "once" -> stringResource(Res.string.schedules_cycle_once, dayText(rule.date.orEmpty()), rule.time)
    "weekly" -> stringResource(Res.string.schedules_cycle_weekly, stringArrayResource(Res.array.schedules_weekdays).getOrElse(rule.weekday ?: 0) { "" }, rule.time)
    "monthly" -> stringResource(Res.string.schedules_cycle_monthly, rule.day ?: 1, rule.time)
    else -> stringResource(Res.string.schedules_cycle_daily, rule.time)
}

/** 올해면 해를 빼고 보인다. */
private fun dayText(date: String): String {
    val day = runCatching { LocalDate.parse(date) }.getOrNull() ?: return date
    return day.monthDayWithYear()
}

@Composable
internal fun untilText(nextAt: String?): String? {
    val at = nextAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
    return when (val left = remaining(at.toEpochMilliseconds() - Clock.System.now().toEpochMilliseconds())) {
        Remaining.Soon -> stringResource(Res.string.schedules_soon)
        is Remaining.Minutes -> stringResource(Res.string.schedules_in_minutes, left.n)
        is Remaining.Hours -> stringResource(Res.string.schedules_in_hours, left.n)
        is Remaining.Days -> pluralStringResource(Res.plurals.schedules_in_days, left.n.toInt(), left.n)
    }
}

internal fun localTime(iso: String?): String =
    iso?.let { localOf(it)?.monthDayTime() }.orEmpty()

internal fun runKind(status: String): ResultKind = when (status) {
    "succeeded", "delivered" -> ResultKind.Succeeded
    "failed" -> ResultKind.Failed
    "queued", "running", "delivering", "waiting", "new", "held" -> ResultKind.Waiting
    else -> ResultKind.Declined
}

@Composable
internal fun runStatus(status: String): String = when (status) {
    "queued" -> stringResource(Res.string.schedules_run_queued)
    "running" -> stringResource(Res.string.schedules_run_running)
    "delivering" -> stringResource(Res.string.schedules_run_delivering)
    "waiting" -> stringResource(Res.string.schedules_run_waiting)
    "succeeded" -> stringResource(Res.string.schedules_run_succeeded)
    "failed" -> stringResource(Res.string.schedules_run_failed)
    "skipped" -> stringResource(Res.string.schedules_run_skipped)
    "missed" -> stringResource(Res.string.schedules_run_missed)
    "cancelled" -> stringResource(Res.string.schedules_run_cancelled)
    "expired" -> stringResource(Res.string.schedules_run_expired)
    "new" -> stringResource(Res.string.automations_run_new)
    "delivered" -> stringResource(Res.string.automations_run_delivered)
    "held" -> stringResource(Res.string.automations_run_held)
    else -> ""
}
