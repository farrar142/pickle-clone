package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.UsageState
import app.pickleclone.protocol.setTicketAuto
import app.pickleclone.protocol.usage
import app.pickleclone.protocol.useTicket
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.usage_auto
import app.pickleclone.ui.resources.usage_exhausted
import app.pickleclone.ui.resources.usage_nothing_to_reset
import app.pickleclone.ui.resources.usage_reset_daily
import app.pickleclone.ui.resources.usage_tickets
import app.pickleclone.ui.resources.usage_title
import app.pickleclone.ui.resources.usage_use_failed
import app.pickleclone.ui.resources.usage_use_ticket
import app.pickleclone.ui.resources.usage_wait_hours
import app.pickleclone.ui.resources.usage_wait_minutes
import kotlin.time.Clock
import kotlin.time.Instant
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 하루 사용량(명세 21 §3). 화면들이 같은 값을 본다. */
@OptIn(ExperimentalUuidApi::class)
class UsageUi(private val server: ProactiveServer) {
    /** 아직 못 읽었거나 옛 서버면 null. */
    var state by mutableStateOf<UsageState?>(null)
        private set

    var using by mutableStateOf(false)
        private set

    /** 답을 못 받은 누름. 다시 누르면 같은 값이라 한 장만 준다. */
    private var key: String? = null

    val blocked: Boolean get() = state?.blocked == true

    suspend fun refresh() {
        val result = server.sessions.authorized { server.api.usage(it) }
        if (result !is ApiResult.Ok) return
        // 장수나 창이 달라졌으면 답을 못 받은 누름은 처리됐거나 지난 것이다.
        if (state?.let { it.tickets != result.value.tickets || it.resetAt != result.value.resetAt } == true) key = null
        state = result.value
    }

    /** 티켓 한 장을 쓴다. 답의 `result` 를 돌려주고, 못 닿았으면 null. */
    suspend fun useTicket(): String? {
        if (using) return null
        using = true
        try {
            val pressed = key ?: Uuid.random().toString().also { key = it }
            val have = state?.tickets
            val result = server.sessions.authorized { server.api.useTicket(it, pressed, have) }
            if (result !is ApiResult.NetworkError) key = null
            if (result !is ApiResult.Ok) return null
            state = result.value
            return result.value.result
        } finally {
            using = false
        }
    }

    suspend fun setAuto(on: Boolean): Boolean {
        val result = server.sessions.authorized { server.api.setTicketAuto(it, on) }
        if (result is ApiResult.Ok) state = result.value
        return result is ApiResult.Ok
    }
}

val LocalUsage = compositionLocalOf<UsageUi?> { null }

/** 처음, `usage.changed`, 앱으로 돌아올 때, 초기화 때에 다시 읽는다. */
@Composable
fun rememberUsage(server: ProactiveServer?): UsageUi? {
    if (server == null) return null
    val ui = remember(server) { UsageUi(server) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(ui) {
        ui.refresh()
        server.events.collect { if (it.type == "usage.changed") ui.refresh() }
    }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { scope.launch { ui.refresh() } }
    val resetAt = ui.state?.takeIf { it.exhausted }?.resetAt
    LaunchedEffect(ui, resetAt) {
        val at = resetAt?.let(::instantOrNull) ?: return@LaunchedEffect
        delay((at - Clock.System.now()).inWholeMilliseconds.coerceAtLeast(0) + RESET_SLACK_MS)
        ui.refresh()
    }
    return ui
}

private const val RESET_SLACK_MS = 1000L

private fun instantOrNull(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

/** 「3시간 20분」. 1분이 안 남아도 1분이다. 분이 바뀔 때마다 새로 그린다. */
@Composable
private fun waitLabel(resetAt: String): String {
    var now by remember { mutableStateOf(Clock.System.now()) }
    LaunchedEffect(resetAt) {
        while (true) {
            delay(MINUTE_MS)
            now = Clock.System.now()
        }
    }
    val at = instantOrNull(resetAt) ?: now
    val minutes = (((at - now).inWholeSeconds + 59) / 60).coerceAtLeast(1).toInt()
    return if (minutes < 60) stringResource(Res.string.usage_wait_minutes, minutes) else stringResource(Res.string.usage_wait_hours, minutes / 60, minutes % 60)
}

private const val MINUTE_MS = 60_000L

/** 한도에 닿아 못 시작할 때 입력창·시작하기 위에 두는 줄. */
@Composable
internal fun UsageBlockedLine(modifier: Modifier = Modifier) {
    val state = LocalUsage.current?.state?.takeIf { it.blocked } ?: return
    Text(
        stringResource(Res.string.usage_exhausted, waitLabel(state.resetAt)),
        modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
    )
}

/** 「티켓 사용」. 쓸 것이 없었으면 아래에 알린다. */
@Composable
internal fun UseTicketButton(ui: UsageUi, modifier: Modifier = Modifier, kind: ButtonKind = ButtonKind.Outline) {
    val scope = rememberCoroutineScope()
    var notice by remember { mutableStateOf<StringResource?>(null) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        PickleButton(
            stringResource(Res.string.usage_use_ticket),
            {
                scope.launch {
                    notice = when (ui.useTicket()) {
                        "unused" -> Res.string.usage_nothing_to_reset
                        null -> Res.string.usage_use_failed
                        else -> null
                    }
                }
            },
            kind = kind,
            enabled = !ui.using && (ui.state?.tickets ?: 0) > 0,
        )
        notice?.let {
            Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** 「나의 피클」 맨 위의 사용량 카드. 한도를 끈 서버에는 없다. */
@Composable
internal fun UsageCard(modifier: Modifier = Modifier) {
    val ui = LocalUsage.current ?: return
    val state = ui.state?.takeIf { it.enabled } ?: return
    val scope = rememberCoroutineScope()
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    LaunchedEffect(ui) { ui.refresh() }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal).padding(top = PickleTheme.spacing.lg), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            Row(Modifier.fillMaxWidth()) {
                Text(stringResource(Res.string.usage_title), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                Text("${state.percent}%", style = MaterialTheme.typography.titleMedium, color = if (state.exhausted) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
            }
            LinearProgressIndicator(progress = { state.percent / 100f }, modifier = Modifier.fillMaxWidth())
            Text(stringResource(Res.string.usage_reset_daily), style = MaterialTheme.typography.bodySmall, color = muted)
        }
        UsageBlockedLine()
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(Res.string.usage_tickets, state.tickets), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            UseTicketButton(ui)
        }
        var saving by remember { mutableStateOf(false) }
        SwitchRow(
            stringResource(Res.string.usage_auto),
            checked = state.auto,
            enabled = !saving,
            onCheckedChange = { on ->
                saving = true
                scope.launch {
                    ui.setAuto(on)
                    saving = false
                }
            },
        )
    }
}
