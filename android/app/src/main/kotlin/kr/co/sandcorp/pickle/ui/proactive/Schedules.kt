package kr.co.sandcorp.pickle.ui.proactive

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.res.stringArrayResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.BriefingInclude
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.Remaining
import kr.co.sandcorp.pickle.protocol.Schedule
import kr.co.sandcorp.pickle.protocol.ScheduleGroup
import kr.co.sandcorp.pickle.protocol.ScheduleRule
import kr.co.sandcorp.pickle.protocol.ScheduleRun
import kr.co.sandcorp.pickle.protocol.deleteSchedule
import kr.co.sandcorp.pickle.protocol.draftRule
import kr.co.sandcorp.pickle.protocol.group
import kr.co.sandcorp.pickle.protocol.remaining
import kr.co.sandcorp.pickle.protocol.scheduleRuns
import kr.co.sandcorp.pickle.protocol.schedules
import kr.co.sandcorp.pickle.protocol.updateSchedule
import kr.co.sandcorp.pickle.ui.SubPage
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

internal const val SCHEDULES_READY = true

private const val INSTRUCTION_MAX = 200

/** 「예약한 작업」: 목록 · 자세히 · 수정. */
@Composable
internal fun SchedulesScreen(onBack: () -> Unit) {
    val server = LocalProactive.current.server
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var editing by rememberSaveable { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    var loaded by remember { mutableStateOf<List<Schedule>?>(null) }
    var failed by remember { mutableStateOf(false) }
    val reload: () -> Unit = { version++ }

    LaunchedEffect(server) { server?.events?.collect { if (it.type == "schedule.updated") reload() } }
    LaunchedEffect(server, version) {
        if (server == null) return@LaunchedEffect
        val r = server.sessions.authorized { server.api.schedules(it) }
        failed = r !is ApiResult.Ok
        if (r is ApiResult.Ok) loaded = r.value
    }

    val open = loaded?.firstOrNull { it.id == openId }
    val back = {
        when {
            editing && open != null -> editing = false
            openId != null -> openId = null
            else -> onBack()
        }
    }
    BackHandler(onBack = back)
    SubPage(stringResource(R.string.schedules_title), back) {
        val list = loaded
        when {
            server == null -> ProactiveEmpty(R.string.schedules_empty)
            list == null -> if (failed) LoadFailed(reload)
            open != null && editing -> EditSchedule(server, open) {
                editing = false
                reload()
            }
            open != null -> ScheduleDetail(server, open, version, reload, { editing = true }) {
                openId = null
                reload()
            }
            list.isEmpty() -> ProactiveEmpty(R.string.schedules_empty)
            else -> ScheduleList(list) {
                openId = it
                editing = false
            }
        }
    }
}

@Composable
private fun LoadFailed(retry: () -> Unit) {
    Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
        Text(stringResource(R.string.schedules_load_failed), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = retry) { Text(stringResource(R.string.schedules_retry)) }
    }
}

@Composable
private fun ScheduleList(list: List<Schedule>, onOpen: (String) -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        for (group in ScheduleGroup.entries) {
            val rows = list.filter { it.group == group }
            if (rows.isEmpty()) continue
            Heading(
                when (group) {
                    ScheduleGroup.Once -> R.string.schedules_once
                    ScheduleGroup.Repeating -> R.string.schedules_repeating
                    ScheduleGroup.Paused -> R.string.schedules_paused
                },
            )
            for (s in rows) {
                Column(
                    Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button) { onOpen(s.id) }
                        .padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                ) {
                    Text(s.title, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                    Note(listOfNotNull(cycleText(s.rule), sentTodayText(s), untilText(s.nextAt)).joinToString(" · "))
                    if (s.madeBy == "pickle") Note(stringResource(R.string.schedules_by_pickle))
                }
            }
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
    val failedText = stringResource(R.string.schedules_save_failed)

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
                error = serverMessage(r) ?: failedText
                reload()
            }
        }
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md)) {
            Text(s.title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            if (s.instruction.isNotBlank() && s.instruction != s.title) {
                Text(s.instruction, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            }
            Note(listOfNotNull(cycleText(s.rule), sentTodayText(s), untilText(s.nextAt)).joinToString(" · "))
            if (s.madeBy == "pickle") Note(stringResource(R.string.schedules_by_pickle))
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.sm)) {
            when (s.state) {
                "on" -> TextButton(onClick = { act({ server.api.updateSchedule(it, s.id, s.version, state = "paused") }, reload) }, enabled = !busy) {
                    Text(stringResource(R.string.schedules_pause))
                }
                "paused" -> TextButton(onClick = { act({ server.api.updateSchedule(it, s.id, s.version, state = "on") }, reload) }, enabled = !busy) {
                    Text(stringResource(R.string.schedules_resume))
                }
            }
            // 답장 확인은 서버가 고치기를 받지 않는다.
            if (s.kind != "check_reply") TextButton(onClick = onEdit) { Text(stringResource(R.string.schedules_edit)) }
            TextButton(onClick = { deleting = true }, enabled = !busy) { Text(stringResource(R.string.schedules_delete), color = MaterialTheme.colorScheme.error) }
        }
        Heading(R.string.schedules_history)
        val history = runs
        val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)
        when {
            history == null -> if (runsFailed) Note(stringResource(R.string.schedules_load_failed), side)
            history.isEmpty() -> Note(stringResource(R.string.schedules_history_empty), side)
            else -> for (run in history) {
                Row(side.fillMaxWidth(), Arrangement.SpaceBetween) {
                    Note(localTime(run.finishedAt ?: run.startedAt ?: run.scheduledAt))
                    Text(runStatus(run.status), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                }
            }
        }
    }
    if (deleting) {
        AlertDialog(
            onDismissRequest = { deleting = false },
            title = { Text(stringResource(R.string.schedules_delete_confirm)) },
            text = { Text(stringResource(R.string.schedules_delete_warning)) },
            confirmButton = {
                TextButton(onClick = {
                    deleting = false
                    act({ server.api.deleteSchedule(it, s.id) }, onDeleted)
                }) { Text(stringResource(R.string.schedules_delete), color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { deleting = false }) { Text(stringResource(R.string.cancel)) } },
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
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val failedText = stringResource(R.string.schedules_save_failed)

    val rule = draftRule(every, time, date, weekday, day, if (briefing) BriefingInclude(mail, calendar, decisions) else null)
    val text = instruction.trim()
    val valid = rule != null && (briefing || text.isNotEmpty())
    // 브리핑은 매일만, 피클이 만든 것은 한 번·매일만 받는다.
    val choices = when {
        briefing -> listOf("daily")
        s.madeBy == "pickle" -> listOf("once", "daily")
        else -> listOf("once", "daily", "weekly", "monthly")
    }
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        OutlinedTextField(
            instruction,
            { instruction = it.take(INSTRUCTION_MAX) },
            modifier = side,
            label = { Text(stringResource(if (briefing) R.string.schedules_request else R.string.schedules_instruction)) },
        )
        if (choices.size > 1) {
            FlowRow(side, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                for (choice in choices) {
                    FilterChip(selected = every == choice, onClick = { every = choice }, label = { Text(stringResource(everyLabel(choice))) })
                }
            }
        }
        if (every == "once") Field(R.string.schedules_date, date, side, hint = R.string.schedules_date_hint) { date = it }
        if (every == "weekly") {
            FlowRow(side, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                stringArrayResource(R.array.schedules_weekdays).forEachIndexed { i, name ->
                    FilterChip(selected = weekday == i, onClick = { weekday = i }, label = { Text(name) })
                }
            }
        }
        if (every == "monthly") Field(R.string.schedules_day, day, side, hint = R.string.schedules_day_hint) { day = it }
        Field(R.string.schedules_time, time, side, hint = R.string.schedules_time_hint) { time = it }
        if (briefing) {
            Include(R.string.schedules_include_mail, mail) { mail = it }
            Include(R.string.schedules_include_calendar, calendar) { calendar = it }
            Include(R.string.schedules_include_decisions, decisions) { decisions = it }
        }
        error?.let { Text(it, modifier = side, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
        TextButton(
            onClick = {
                busy = true
                error = null
                // 바꾸지 않은 것은 보내지 않는다. 같은 규칙을 다시 보내면 서버가 다음 때를 새로 잡는다.
                val newRule = rule!!.takeIf { it != draftRule(s.rule.every, s.rule.time, s.rule.date.orEmpty(), s.rule.weekday ?: 1, s.rule.day?.toString().orEmpty(), if (briefing) start else null) }
                val newText = text.takeIf { it != s.instruction }
                if (newRule == null && newText == null) {
                    onSaved()
                    return@TextButton
                }
                scope.launch {
                    val r = server.sessions.authorized { server.api.updateSchedule(it, s.id, s.version, rule = newRule, instruction = newText) }
                    busy = false
                    if (r is ApiResult.Ok) onSaved() else error = serverMessage(r) ?: failedText
                }
            },
            enabled = valid && !busy,
            modifier = Modifier.padding(horizontal = PickleTheme.spacing.sm),
        ) { Text(stringResource(R.string.schedules_save)) }
    }
}

@Composable
private fun Field(label: Int, value: String, modifier: Modifier, hint: Int? = null, onChange: (String) -> Unit) {
    OutlinedTextField(
        value,
        onChange,
        modifier = modifier,
        singleLine = true,
        label = { Text(stringResource(label)) },
        // 꼴 안내는 칸이 비었을 때만 보인다.
        placeholder = hint?.let { { Text(stringResource(it)) } },
    )
}

@Composable
private fun Include(label: Int, on: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).toggleable(on, role = Role.Switch, onValueChange = onChange)
            .padding(horizontal = PickleTheme.spacing.screenHorizontal),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(stringResource(label), modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        Switch(checked = on, onCheckedChange = null)
    }
}

@Composable
private fun Heading(text: Int) {
    Text(
        stringResource(text),
        modifier = Modifier.padding(start = PickleTheme.spacing.screenHorizontal, top = PickleTheme.spacing.md),
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun Note(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier = modifier, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 지난 시각·한도처럼 사용자가 고칠 수 있는 것은 서버의 말을 그대로 보인다. */
private fun serverMessage(r: ApiResult<*>): String? = (r as? ApiResult.Failure)?.error?.message?.takeIf { it.isNotBlank() }

private fun everyLabel(every: String): Int = when (every) {
    "once" -> R.string.schedules_every_once
    "daily" -> R.string.schedules_every_daily
    "weekly" -> R.string.schedules_every_weekly
    else -> R.string.schedules_every_monthly
}

@Composable
private fun cycleText(rule: ScheduleRule): String = when (rule.every) {
    "once" -> stringResource(R.string.schedules_cycle_once, rule.date.orEmpty(), rule.time)
    "weekly" -> stringResource(R.string.schedules_cycle_weekly, stringArrayResource(R.array.schedules_weekdays).getOrElse(rule.weekday ?: 0) { "" }, rule.time)
    "monthly" -> stringResource(R.string.schedules_cycle_monthly, rule.day ?: 1, rule.time)
    else -> stringResource(R.string.schedules_cycle_daily, rule.time)
}

@Composable
private fun sentTodayText(s: Schedule): String? = if (s.sentToday) stringResource(R.string.schedules_sent_today) else null

@Composable
private fun untilText(nextAt: String?): String? {
    val at = nextAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
    return when (val left = remaining(at.toEpochMilli() - System.currentTimeMillis())) {
        Remaining.Soon -> stringResource(R.string.schedules_soon)
        is Remaining.Minutes -> stringResource(R.string.schedules_in_minutes, left.n)
        is Remaining.Hours -> stringResource(R.string.schedules_in_hours, left.n)
        is Remaining.Days -> stringResource(R.string.schedules_in_days, left.n)
    }
}

private val RUN_TIME = DateTimeFormatter.ofPattern("M월 d일 HH:mm")

private fun localTime(iso: String?): String =
    iso?.let { runCatching { RUN_TIME.format(Instant.parse(it).atZone(ZoneId.systemDefault())) }.getOrNull() }.orEmpty()

@Composable
private fun runStatus(status: String): String = when (status) {
    "queued" -> stringResource(R.string.schedules_run_queued)
    "running" -> stringResource(R.string.schedules_run_running)
    "delivering" -> stringResource(R.string.schedules_run_delivering)
    "waiting" -> stringResource(R.string.schedules_run_waiting)
    "succeeded" -> stringResource(R.string.schedules_run_succeeded)
    "failed" -> stringResource(R.string.schedules_run_failed)
    "skipped" -> stringResource(R.string.schedules_run_skipped)
    "missed" -> stringResource(R.string.schedules_run_missed)
    "cancelled" -> stringResource(R.string.schedules_run_cancelled)
    "expired" -> stringResource(R.string.schedules_run_expired)
    else -> ""
}
