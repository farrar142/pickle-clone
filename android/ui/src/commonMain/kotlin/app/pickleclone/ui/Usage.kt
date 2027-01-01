package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.platform.LocalUriHandler
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.TicketPrice
import app.pickleclone.protocol.TicketReceipt
import app.pickleclone.protocol.UsageState
import app.pickleclone.protocol.buyTicket
import app.pickleclone.protocol.confirmTicket
import app.pickleclone.protocol.setTicketAuto
import app.pickleclone.protocol.submitReview
import app.pickleclone.protocol.ticketShop
import app.pickleclone.protocol.usage
import app.pickleclone.protocol.useTicket
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.usage_auto
import app.pickleclone.ui.resources.usage_buy_failed
import app.pickleclone.ui.resources.usage_buy_full
import app.pickleclone.ui.resources.usage_buy_half
import app.pickleclone.ui.resources.usage_exhausted
import app.pickleclone.ui.resources.usage_exhausted_month
import app.pickleclone.ui.resources.usage_exhausted_week
import app.pickleclone.ui.resources.usage_exhausted_year
import app.pickleclone.ui.resources.usage_get_tickets
import app.pickleclone.ui.resources.usage_half_tickets
import app.pickleclone.ui.resources.usage_nothing_to_reset
import app.pickleclone.ui.resources.usage_reset_daily
import app.pickleclone.ui.resources.usage_review
import app.pickleclone.ui.resources.usage_review_failed
import app.pickleclone.ui.resources.usage_review_granted
import app.pickleclone.ui.resources.usage_review_pending
import app.pickleclone.ui.resources.usage_review_submit
import app.pickleclone.ui.resources.usage_tickets
import app.pickleclone.ui.resources.usage_title
import app.pickleclone.ui.resources.usage_use_failed
import app.pickleclone.ui.resources.usage_use_half_ticket
import app.pickleclone.ui.resources.usage_use_ticket
import app.pickleclone.ui.resources.usage_wait_days
import app.pickleclone.ui.resources.usage_wait_hours
import app.pickleclone.ui.resources.usage_wait_minutes
import kotlin.time.Clock
import kotlin.time.Instant
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

/** 답을 받지 못한 구매의 키. 화면을 다시 열어 눌러도 같은 주문이다. */
private val orders = mutableMapOf<String, String>()

/** 하루 사용량(명세 21 §3). 화면들이 같은 값을 본다. */
@OptIn(ExperimentalUuidApi::class)
class UsageUi(private val server: ProactiveServer, private val checkout: StoreCheckout? = null) {
    /** 아직 못 읽었거나 옛 서버면 null. */
    var state by mutableStateOf<UsageState?>(null)
        private set

    var using by mutableStateOf(false)
        private set

    /** 이 서버에서 파는 티켓. 구매가 없으면 비어 있다. */
    var prices by mutableStateOf<List<TicketPrice>>(emptyList())
        private set

    /** 답을 못 받은 누름(티켓 종류마다). 다시 누르면 같은 값이라 한 장만 준다. */
    private val keys = mutableMapOf<String, String>()


    val blocked: Boolean get() = state?.blocked == true

    suspend fun refresh() {
        val result = server.sessions.authorized { server.api.usage(it) }
        if (result !is ApiResult.Ok) return
        // 장수나 창이 달라졌으면 답을 못 받은 누름은 처리됐거나 지난 것이다.
        if (state?.let { it.tickets != result.value.tickets || it.halfTickets != result.value.halfTickets || it.resetAt != result.value.resetAt } == true) {
            keys.clear()
            orders.clear()
        }
        state = result.value
    }

    /** 티켓 한 장을 쓴다. 답의 `result` 를 돌려주고, 못 닿았으면 null. */
    suspend fun useTicket(kind: String = "full"): String? {
        if (using) return null
        using = true
        try {
            val pressed = keys.getOrPut(kind) { Uuid.random().toString() }
            val have = state?.let { if (kind == "half") it.halfTickets else it.tickets }
            val result = server.sessions.authorized { server.api.useTicket(it, pressed, have, kind) }
            if (result !is ApiResult.NetworkError) keys.remove(kind)
            if (result !is ApiResult.Ok) return null
            state = result.value
            return result.value.result
        } finally {
            using = false
        }
    }

    suspend fun loadShop() {
        val result = server.sessions.authorized { server.api.ticketShop(it, checkout?.platform) }
        if (result is ApiResult.Ok) prices = result.value.items
    }

    /** 결제를 시작한다. 이어서 할 곳이 있으면 [open] 으로, 앱 스토어면 구매 창으로 연다. 못 했으면 false. */
    suspend fun buy(kind: String, open: (String) -> Unit): Boolean {
        val key = orders.getOrPut(kind) { Uuid.random().toString() }
        val result = server.sessions.authorized { server.api.buyTicket(it, kind, key, checkout?.platform) }
        if (result !is ApiResult.Ok) {
            if (result !is ApiResult.NetworkError) orders.remove(kind)
            return false
        }
        val order = result.value
        order.url?.let(open)
        if (order.status != "pending") orders.remove(kind)
        val productId = order.productId
        if (productId != null && checkout != null) {
            // 창을 닫은 것은 실패가 아니다. 스토어의 오류는 구매 창이 알린다.
            val owned = firstAnswer(checkout::unfinished).firstOrNull { it.productId == productId }
            val earlier = owned?.let { confirm(checkout, it) ?: return false }
            // 다른 계정의 구매가 남아 있었으면 마저 확인해 끝내고 새로 산다.
            if (earlier == null || (!earlier.mine && earlier.status != "pending")) {
                val bought = firstAnswer<StoreBought?> { checkout.buy(productId, order.id, it) } ?: return true
                confirm(checkout, bought) ?: return false
            }
            orders.remove(kind)
        }
        refresh()
        return true
    }

    /** 결제됐지만 서버에 못 알린 구매를 마저 확인한다. */
    suspend fun restorePurchases() {
        val store = checkout ?: return
        for (bought in firstAnswer(store::unfinished)) confirm(store, bought)
    }

    /** 서버가 확인하지 못하면 null. */
    private suspend fun confirm(store: StoreCheckout, bought: StoreBought): TicketReceipt? {
        val result = server.sessions.authorized { server.api.confirmTicket(it, store.platform, bought.receipt, bought.productId) }
        if (result !is ApiResult.Ok) return null
        if (result.value.status != "pending") store.finish(bought.receipt)
        return result.value
    }

    suspend fun submitReview(url: String): Boolean {
        val result = server.sessions.authorized { server.api.submitReview(it, url) }
        if (result is ApiResult.Ok) state = result.value
        return result is ApiResult.Ok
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
    val checkout = LocalStoreCheckout.current
    val ui = remember(server, checkout) { UsageUi(server, checkout) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(ui) { ui.restorePurchases() }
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

/** 결제 라이브러리는 답을 두 번 줄 수 있다. 처음 답만 받는다. */
private suspend fun <T> firstAnswer(ask: ((T) -> Unit) -> Unit): T {
    val answer = CompletableDeferred<T>()
    ask { answer.complete(it) }
    return answer.await()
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
    return when {
        minutes < 60 -> stringResource(Res.string.usage_wait_minutes, minutes)
        minutes < 24 * 60 -> stringResource(Res.string.usage_wait_hours, minutes / 60, minutes % 60)
        else -> stringResource(Res.string.usage_wait_days, minutes / (24 * 60), minutes % (24 * 60) / 60)
    }
}

private const val MINUTE_MS = 60_000L

/** 「이번 주 한도를 다 썼어요. …」. 주·월·년 한도가 아니면 null. */
@Composable
internal fun periodLimitText(): String? {
    val state = LocalUsage.current?.state?.takeIf { it.exhausted && it.period != null } ?: return null
    return limitText(state)
}

@Composable
private fun limitText(state: UsageState): String = stringResource(
    when (state.period) {
        "week" -> Res.string.usage_exhausted_week
        "month" -> Res.string.usage_exhausted_month
        "year" -> Res.string.usage_exhausted_year
        else -> Res.string.usage_exhausted
    },
    waitLabel(state.resetAt),
)

/** 한도에 닿아 못 시작할 때 입력창·시작하기 위에 두는 줄. */
@Composable
internal fun UsageBlockedLine(modifier: Modifier = Modifier) {
    val state = LocalUsage.current?.state?.takeIf { it.blocked } ?: return
    Text(
        limitText(state),
        modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
    )
}

/** 「티켓 사용」·「절반 티켓 사용」. 쓸 것이 없었으면 아래에 알린다. */
@Composable
internal fun UseTicketButton(ui: UsageUi, modifier: Modifier = Modifier, kind: ButtonKind = ButtonKind.Outline, half: Boolean = false) {
    val scope = rememberCoroutineScope()
    var notice by remember { mutableStateOf<StringResource?>(null) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        PickleButton(
            stringResource(if (half) Res.string.usage_use_half_ticket else Res.string.usage_use_ticket),
            {
                scope.launch {
                    notice = when (ui.useTicket(if (half) "half" else "full")) {
                        "unused" -> Res.string.usage_nothing_to_reset
                        null -> Res.string.usage_use_failed
                        else -> null
                    }
                }
            },
            kind = kind,
            enabled = !ui.using && (ui.state?.let { if (half) it.halfTickets else it.tickets } ?: 0) > 0,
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
    LaunchedEffect(ui) {
        ui.refresh()
        ui.loadShop()
    }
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
        if (state.halfTickets > 0) {
            Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(Res.string.usage_half_tickets, state.halfTickets), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
                UseTicketButton(ui, half = true)
            }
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
        GetTickets(ui, state)
    }
}

/** 「초기화 티켓 획득하기」: 후기 링크와, 스토어가 있는 서버의 구매. */
@Composable
private fun GetTickets(ui: UsageUi, state: UsageState) {
    var open by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val uris = LocalUriHandler.current
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    var failed by remember { mutableStateOf<StringResource?>(null) }
    var busy by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        PickleButton(stringResource(Res.string.usage_get_tickets), { open = !open }, kind = ButtonKind.Text)
        if (!open) return@Column
        Row(Modifier.fillMaxWidth()) {
            Text(stringResource(Res.string.usage_review), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
            when (state.review) {
                "pending" -> Text(stringResource(Res.string.usage_review_pending), style = MaterialTheme.typography.bodyMedium, color = muted)
                "granted" -> Text(stringResource(Res.string.usage_review_granted), style = MaterialTheme.typography.bodyMedium, color = muted)
            }
        }
        if (state.review == null || state.review == "rejected") {
            var link by remember { mutableStateOf("") }
            OutlinedTextField(link, { link = it.take(2000) }, Modifier.fillMaxWidth(), placeholder = { Text("https://") }, singleLine = true)
            PickleButton(
                stringResource(Res.string.usage_review_submit),
                {
                    busy = true
                    scope.launch {
                        failed = if (ui.submitReview(link.trim())) null else Res.string.usage_review_failed
                        busy = false
                    }
                },
                kind = ButtonKind.Outline,
                enabled = !busy && link.isNotBlank(),
            )
        }
        for (item in ui.prices) {
            val name = if (item.kind == "half") Res.string.usage_buy_half else Res.string.usage_buy_full
            PickleButton(
                stringResource(name, item.price.toString().reversed().chunked(3).joinToString(",").reversed()),
                {
                    busy = true
                    scope.launch {
                        failed = if (ui.buy(item.kind) { uris.openUri(it) }) null else Res.string.usage_buy_failed
                        busy = false
                    }
                },
                kind = ButtonKind.Outline,
                enabled = !busy,
            )
        }
        failed?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error) }
    }
}
