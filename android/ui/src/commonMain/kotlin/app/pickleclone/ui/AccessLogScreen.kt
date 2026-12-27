package app.pickleclone.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import app.pickleclone.codePointLength
import app.pickleclone.takeCodePoints
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.TaskStage
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.vault_access_off
import app.pickleclone.ui.resources.vault_access_on
import app.pickleclone.ui.resources.vault_access_period
import app.pickleclone.ui.resources.vault_access_period_days
import app.pickleclone.ui.resources.vault_admin_can_see
import app.pickleclone.ui.resources.vault_came_through
import app.pickleclone.ui.resources.vault_card_cvc
import app.pickleclone.ui.resources.vault_card_number
import app.pickleclone.ui.resources.vault_card_tail
import app.pickleclone.ui.resources.vault_log_at_least
import app.pickleclone.ui.resources.vault_log_card
import app.pickleclone.ui.resources.vault_log_check
import app.pickleclone.ui.resources.vault_log_check_card
import app.pickleclone.ui.resources.vault_log_connection
import app.pickleclone.ui.resources.vault_log_days
import app.pickleclone.ui.resources.vault_log_deleted_item
import app.pickleclone.ui.resources.vault_log_failed
import app.pickleclone.ui.resources.vault_log_filled_origin
import app.pickleclone.ui.resources.vault_log_fold
import app.pickleclone.ui.resources.vault_log_incomplete
import app.pickleclone.ui.resources.vault_log_item
import app.pickleclone.ui.resources.vault_log_login
import app.pickleclone.ui.resources.vault_log_memo
import app.pickleclone.ui.resources.vault_log_origin
import app.pickleclone.ui.resources.vault_log_period_changed
import app.pickleclone.ui.resources.vault_log_protected
import app.pickleclone.ui.resources.vault_log_release
import app.pickleclone.ui.resources.vault_log_row_unverified
import app.pickleclone.ui.resources.vault_log_secret
import app.pickleclone.ui.resources.vault_log_settings
import app.pickleclone.ui.resources.vault_log_state
import app.pickleclone.ui.resources.vault_log_state_stored
import app.pickleclone.ui.resources.vault_log_states
import app.pickleclone.ui.resources.vault_log_time
import app.pickleclone.ui.resources.vault_log_today
import app.pickleclone.ui.resources.vault_log_turn_off
import app.pickleclone.ui.resources.vault_log_turned_off
import app.pickleclone.ui.resources.vault_log_turned_on
import app.pickleclone.ui.resources.vault_log_unfold
import app.pickleclone.ui.resources.vault_log_unverified
import app.pickleclone.ui.resources.vault_log_used_card
import app.pickleclone.ui.resources.vault_log_used_card_cvc
import app.pickleclone.ui.resources.vault_log_used_card_number
import app.pickleclone.ui.resources.vault_log_used_code
import app.pickleclone.ui.resources.vault_log_used_password
import app.pickleclone.ui.resources.vault_log_used_secret
import app.pickleclone.ui.resources.vault_log_values
import app.pickleclone.ui.resources.vault_log_verified
import app.pickleclone.ui.resources.vault_log_week
import app.pickleclone.ui.resources.vault_log_yesterday
import app.pickleclone.ui.resources.vault_save_failed
import app.pickleclone.vault.AccessCategory
import app.pickleclone.vault.AccessEntry
import app.pickleclone.vault.AccessReport
import app.pickleclone.vault.SETTING_PERIOD
import app.pickleclone.vault.SETTING_TURNED_OFF
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultItemView
import app.pickleclone.vault.VaultResult
import app.pickleclone.vault.foldRows
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import kotlin.math.roundToInt
import kotlin.time.Clock
import kotlin.time.Instant
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.LocalDate
import kotlinx.datetime.LocalDateTime
import kotlinx.datetime.TimeZone
import kotlinx.datetime.minus
import kotlinx.datetime.number
import kotlinx.datetime.toLocalDateTime

/** 접근 기록을 여는 `editing` 값. 서버의 id 와 겹치지 않는다. */
const val ACCESS_LOG = "log"
const val ACCESS_DAYS_TAG = "access-days"

/** 「접근 기록」: 최근 7일 횟수, 접근 설정, 날짜별 줄과 줄을 누르면 뜨는 상세. */
@Composable
fun AccessLogScreen(vault: Vault) {
    SecureScreen()
    Column(Modifier.fillMaxSize()) {
        KeyGate(vault, modifier = Modifier.padding(PickleTheme.spacing.screenHorizontal)) { AccessLogBody(vault) }
    }
}

@Composable
private fun AccessLogBody(vault: Vault) {
    val revision by vault.revision.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var report by remember { mutableStateOf<VaultResult<AccessReport>?>(null) }
    var opened by remember { mutableStateOf<List<AccessEntry>?>(null) }
    LaunchedEffect(revision, attempt) { report = vault.accessReport() }
    // 설정은 목록 끝에 있어 줄이 늘면 화면 밖으로 밀린다. 끄고 켜는 일은 목록보다 오래 산다.
    val scope = rememberCoroutineScope()

    when (val s = report) {
        null -> Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
        is VaultResult.Failed -> LoadFailed(stringResource(Res.string.vault_log_failed), { report = null; attempt++ })
        is VaultResult.Ok -> {
            val log = s.value
            val today = Clock.System.now().toLocalDateTime(TimeZone.currentSystemDefault()).date
            val days = foldRows(log.entries.sortedByDescending { it.timeMs }).groupBy { local(it.first().timeMs).date }
            LazyColumn(Modifier.fillMaxSize()) {
                if (log.incomplete || log.unverified) item { Warning(log) }
                item { Summary(log) }
                for ((date, rows) in days) {
                    item { SectionTitle(dayLabel(date, today)) }
                    items(rows) { row ->
                        if (row.size > 1 && row.first().category == AccessCategory.STATE) {
                            TaskStates(row) { opened = listOf(it) }
                        } else {
                            EntryRow(row) { opened = row }
                        }
                    }
                }
                item(key = "settings") { AccessSettings(vault, log, scope) { attempt++ } }
            }
            opened?.let { row -> Detail(row, log.items) { opened = null } }
        }
    }
}

@Composable
private fun Warning(log: AccessReport) {
    val lines = listOfNotNull(
        if (log.incomplete) stringResource(Res.string.vault_log_incomplete) else null,
        if (log.unverified) stringResource(Res.string.vault_log_unverified) else null,
        stringResource(Res.string.vault_log_check_card),
    )
    ErrorBox(lines.joinToString("\n"), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm))
}

@Composable
private fun Summary(log: AccessReport) {
    Column {
        Column(
            Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            Text(stringResource(Res.string.vault_log_protected), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
            Note(stringResource(Res.string.vault_admin_can_see))
        }
        SectionTitle(stringResource(Res.string.vault_log_week))
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)) {
            val usage = log.usage
            for ((label, count) in listOf(Res.string.vault_log_login to usage.login, Res.string.vault_log_card to usage.card, Res.string.vault_log_secret to usage.secret)) {
                Column(Modifier.weight(1f)) {
                    Text(
                        if (usage.atLeast) stringResource(Res.string.vault_log_at_least, count) else count.toString(),
                        style = MaterialTheme.typography.titleLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Note(stringResource(label))
                }
            }
        }
    }
}

/** 「설정」: 접근 유지 기간과 끄기·켜기. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AccessSettings(vault: Vault, log: AccessReport, scope: CoroutineScope, onChanged: () -> Unit) {
    val setting = log.setting?.takeIf { it.on }
    var days by remember(log) { mutableFloatStateOf((setting?.days ?: 1).toFloat()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<VaultError?>(null) }

    fun run(action: suspend () -> VaultError?) {
        if (busy) return
        busy = true
        error = null
        scope.launch {
            error = action()
            busy = false
            if (error == VaultError.NoKey) vault.openSetup() else onChanged()
        }
    }

    SectionTitle(stringResource(Res.string.vault_log_settings))
    Column(
        Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        if (setting == null) {
            Note(stringResource(Res.string.vault_access_off))
            PickleButton(stringResource(Res.string.vault_access_on), { run { vault.turnOn() } }, Modifier.fillMaxWidth(), ButtonKind.Outline, !busy)
        } else {
            Row(Modifier.fillMaxWidth()) {
                Text(stringResource(Res.string.vault_access_period), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                Text(stringResource(Res.string.vault_access_period_days, days.roundToInt()), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.primary)
            }
            val thumb = PickleTheme.sizes.iconMd
            val edge = with(LocalDensity.current) { PickleTheme.spacing.screenHorizontal.toPx() }
            Slider(
                value = days,
                onValueChange = { days = it.roundToInt().toFloat() },
                onValueChangeFinished = {
                    val chosen = days.roundToInt()
                    if (chosen != setting.days) run { vault.setDays(chosen) }
                },
                valueRange = 1f..30f,
                enabled = !busy,
                // 양 끝의 손잡이는 뒤로 가기 제스처 영역에 든다. 화면 끝까지 빼지 않으면 끄는 것이 뒤로 가기가 된다.
                modifier = Modifier.excludeSideGestures(edge).testTag(ACCESS_DAYS_TAG),
                // 가는 선과 둥근 손잡이.
                thumb = { Box(Modifier.size(thumb).background(MaterialTheme.colorScheme.primary, PickleTheme.shapes.pill)) },
                track = { state ->
                    SliderDefaults.Track(
                        state,
                        Modifier.height(PickleTheme.sizes.progressWidth),
                        // 남은 구간은 선의 색이다. 기본값은 이 테마에서 겨자색이다.
                        colors = SliderDefaults.colors(inactiveTrackColor = MaterialTheme.colorScheme.outlineVariant),
                        enabled = !busy,
                        drawStopIndicator = null,
                        thumbTrackGapSize = PickleTheme.spacing.none,
                    )
                },
            )
            Row(Modifier.fillMaxWidth()) {
                Note(stringResource(Res.string.vault_access_period_days, 1))
                Spacer(Modifier.weight(1f))
                Note(stringResource(Res.string.vault_access_period_days, 30))
            }
            Note(stringResource(Res.string.vault_log_days, appName(), days.roundToInt()))
            PickleButton(stringResource(Res.string.vault_log_turn_off), { run { vault.turnOff() } }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, !busy)
        }
        error?.takeIf { it != VaultError.NoKey }?.let { VaultErrorText(it, Res.string.vault_save_failed) }
    }
}

@Composable
private fun EntryRow(row: List<AccessEntry>, onClick: () -> Unit) {
    val entry = row.first()
    val memo = entry.context.takeIf { it.isNotEmpty() }?.let { memoText(it, entry.origin) }
    ListRow(
        what(row),
        detail = if (entry.verified) memo?.let(::rowDetail) else stringResource(Res.string.vault_log_row_unverified),
        // 설정을 바꾼 줄은 상세에 더 볼 것이 없다.
        onClick = onClick.takeIf { entry.category != AccessCategory.SETTING },
        leading = if (entry.verified) {
            null
        } else {
            { Icon(painterResource(TaskStage.Failed.icon), null, Modifier.size(PickleTheme.sizes.iconMd), tint = MaterialTheme.colorScheme.error) }
        },
        trailing = {
            Note(clockTime(local(entry.timeMs)))
            if (entry.category != AccessCategory.SETTING) Chevron()
        },
    )
}

/** 한 작업의 로그인 상태 줄. 누르면 하나씩 보인다. */
@Composable
private fun TaskStates(row: List<AccessEntry>, onOpen: (AccessEntry) -> Unit) {
    var expanded by rememberSaveable(row.last().record) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        ListRow(
            stringResource(Res.string.vault_log_states, row.size),
            onClick = { expanded = !expanded },
            trailing = {
                Note(clockTime(local(row.first().timeMs)))
                Icon(
                    painterResource(PickleIcons.ChevronRight),
                    contentDescription = stringResource(if (expanded) Res.string.vault_log_fold else Res.string.vault_log_unfold),
                    modifier = Modifier.size(PickleTheme.sizes.iconSm).rotate(if (expanded) 90f else 0f),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            },
        )
        if (expanded) {
            Column(Modifier.padding(start = PickleTheme.spacing.lg)) {
                for (entry in row) EntryRow(listOf(entry)) { onOpen(entry) }
            }
        }
    }
}

@Composable
private fun Detail(row: List<AccessEntry>, items: List<VaultItemView>, onClose: () -> Unit) {
    val entry = row.first()
    // 묶은 결제는 무엇을 넣었는지 따로 적는다. 카드 번호가 먼저다.
    val number = stringResource(Res.string.vault_card_number)
    val cvc = stringResource(Res.string.vault_card_cvc)
    val filled = row.takeIf { it.size > 1 }?.sortedByDescending { it.field == "card_number" }?.joinToString { if (it.field == "card_number") number else cvc }
    val item = entry.recordId?.let { id -> items.firstOrNull { it.record.id == id || it.totpRecord?.id == id } }
    val memo = entry.context.takeIf { it.isNotEmpty() }?.let { memoText(it, entry.origin) }
    val task = memo?.let(::taskMemo)
    val checked = stringResource(if (entry.verified) Res.string.vault_log_verified else Res.string.vault_log_row_unverified)
    val rows = buildList {
        if (entry.origin.isNotEmpty()) add((if (entry.category == AccessCategory.STATE) Res.string.vault_log_origin else Res.string.vault_log_filled_origin) to hostOf(entry.origin))
        task?.via?.let { add(Res.string.vault_came_through to it) }
        filled?.let { add(Res.string.vault_log_values to it) }
        add(Res.string.vault_log_time to local(entry.timeMs).let { "${monthDay(it.date)} ${clockTime(it)}" })
        if (memo != null) add(Res.string.vault_log_memo to (task?.name ?: memo))
        if (item != null) {
            add(Res.string.vault_log_item to itemName(item))
        } else if (entry.recordId != null && entry.category != AccessCategory.STATE && entry.category != AccessCategory.CONNECTION) {
            add(Res.string.vault_log_item to stringResource(Res.string.vault_log_deleted_item))
        }
        add(Res.string.vault_log_check to checked)
    }.map { (label, value) -> stringResource(label) to value }
    // 큰 글씨·좁은 화면에서도 겹치지 않고 밀어서 다 읽는 공통 창이다.
    PickleConfirmDialog(what(row), confirm = null, onConfirm = {}, onDismiss = onClose) { LabelValues(rows) }
}

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 줄은 값을 넣은 일을 말한다. 로그인이 됐는지는 기록이 모른다. 여러 건인 줄은 카드 번호와 CVC 를 넣은 결제 한 번이다. */
@Composable
private fun what(row: List<AccessEntry>): String = if (row.size > 1) stringResource(Res.string.vault_log_used_card) else what(row.first())

@Composable
private fun what(entry: AccessEntry): String = when (entry.category) {
    AccessCategory.LOGIN -> stringResource(Res.string.vault_log_used_password)
    AccessCategory.CODE -> stringResource(Res.string.vault_log_used_code)
    AccessCategory.CARD -> stringResource(
        when (entry.field) {
            "card_number" -> Res.string.vault_log_used_card_number
            "card_cvc" -> Res.string.vault_log_used_card_cvc
            else -> Res.string.vault_log_used_card
        },
    )
    AccessCategory.SECRET -> stringResource(Res.string.vault_log_used_secret)
    AccessCategory.CONNECTION -> stringResource(Res.string.vault_log_connection)
    AccessCategory.SETTING -> when (entry.type) {
        SETTING_TURNED_OFF -> stringResource(Res.string.vault_log_turned_off)
        SETTING_PERIOD -> stringResource(Res.string.vault_log_period_changed, entry.field.toInt())
        else -> stringResource(Res.string.vault_log_turned_on, entry.field.toInt())
    }
    AccessCategory.STATE -> stringResource(if (entry.type == "secret_store") Res.string.vault_log_state_stored else Res.string.vault_log_state)
    // 내용을 못 연 값 사용은 종류를 모른다. 모르는 `t` 는 그대로 보인다.
    AccessCategory.OTHER -> if (entry.type == "secret_release") stringResource(Res.string.vault_log_release) else entry.type
}

@Composable
private fun itemName(item: VaultItemView): String = when (item.kind) {
    "login" -> "${item.site.orEmpty()} ${item.username.orEmpty()}"
    "card" -> stringResource(Res.string.vault_card_tail, item.card?.last4.orEmpty())
    else -> item.label.orEmpty()
}

@Composable
private fun dayLabel(date: LocalDate, today: LocalDate): String = when (date) {
    today -> stringResource(Res.string.vault_log_today)
    today.minus(1, DateTimeUnit.DAY) -> stringResource(Res.string.vault_log_yesterday)
    else -> if (date.year == today.year) monthDay(date) else "${date.year}년 ${monthDay(date)}"
}

/** 기록의 `origin` 은 서버가 `https://` 를 붙인 것이라 실제 스킴이 아니다. 호스트만 보인다. */
private fun hostOf(origin: String): String = origin.substringAfter("://")

/**
 * 옛 메모는 맨 위 화면의 호스트만 「…에 저장한 값을 넣음」으로 적었다. 값이 들어간 곳([origin])이 다르면
 * 지금 서버의 꼴(「A를 거쳐 B에 저장한 값을 넣음」)로 읽는다. 새 글과 다른 꼴의 메모는 그대로다.
 */
internal fun memoText(context: String, origin: String): String {
    val match = OLD_MEMO.find(context) ?: return context
    val top = match.groupValues[1]
    val filled = origin.substringAfter("://", "").substringBefore('/').substringBefore(':').takeIf { it.isNotEmpty() && it != top } ?: return context
    return context.substring(0, match.range.first) + "」 작업에서 ${top}를 거쳐 ${filled}에 저장한 값을 넣음"
}

/** 값을 넣거나 로그인 상태를 다룬 메모에서 읽은 작업 이름, 거쳐 온 곳, 주소. */
internal class TaskMemo(val name: String, val via: String?, val address: String)

internal fun taskMemo(memo: String): TaskMemo? {
    val (task, address) = TASK_MEMO.matchEntire(memo)?.destructured ?: return null
    return TaskMemo(shortTask(task), address.substringBefore(VIA, "").ifEmpty { null }, address.substringAfter(VIA))
}

/** 목록 줄의 「목적 · 주소」. 거쳐 온 곳은 상세에 있다. 다른 꼴의 메모는 그대로다. */
fun rowDetail(memo: String): String {
    val task = taskMemo(memo) ?: return memo
    return "${task.name} · ${task.address}"
}

/** 작업 제목은 부탁한 말이라 이모지와 주소가 섞인다. 둘을 빼고 길면 줄인다. */
private fun shortTask(title: String): String {
    val plain = title.replace(ADDRESS, " ").withoutSymbols().replace(SPACES, " ").trim()
    val name = plain.ifEmpty { title }
    return if (name.codePointLength() <= TASK_MAX) name else name.takeCodePoints(TASK_MAX).trimEnd() + "…"
}

/**
 * 기호(So·Sk), 변형 선택자, ZWJ, 그림 문자 영역(U+1F000~1FAFF)을 뺀다. 정규식으로 쓰지 않는 까닭은
 * Kotlin/Native 의 엔진이 `\x{…}` 를 읽지 못하고 `\p{So}` 로 BMP 밖 이모지를 잡지 못해서다.
 */
private fun String.withoutSymbols(): String {
    val out = StringBuilder(length)
    var i = 0
    while (i < length) {
        val c = this[i]
        if (c.isHighSurrogate() && i + 1 < length && this[i + 1].isLowSurrogate()) {
            val point = 0x10000 + ((c.code - 0xD800) shl 10) + (this[i + 1].code - 0xDC00)
            if (point !in PICTOGRAPHS) out.append(c).append(this[i + 1])
            i += 2
        } else {
            val symbol = c.category == CharCategory.OTHER_SYMBOL || c.category == CharCategory.MODIFIER_SYMBOL
            if (!symbol && c != '\uFE0F' && c != '\u200D') out.append(c)
            i++
        }
    }
    return out.toString()
}

private val PICTOGRAPHS = 0x1F000..0x1FAFF
private const val TASK_MAX = 24
private const val VIA = "를 거쳐 "
private val TASK_MEMO = Regex("「(.+)」 작업에서 (.+?)(?:에 저장한 값을 넣음| 로그인 상태를 (?:되살림|남김))")
private val ADDRESS = Regex("(https?://[^\\s가-힣]+|(?<![A-Za-z0-9.-])([A-Za-z0-9-]+\\.)+[A-Za-z]{2,}(/[^\\s가-힣]*)?)(\\s?(에서|으로|에|로|의)(?=\\s|$))?")
private val SPACES = Regex("\\s+")

private val OLD_MEMO = Regex("」 작업에서 ([^ ]+)에 저장한 값을 넣음$")

private fun local(timeMs: Long): LocalDateTime = Instant.fromEpochMilliseconds(timeMs).toLocalDateTime(TimeZone.currentSystemDefault())

private fun clockTime(at: LocalDateTime): String = "${at.hour.toString().padStart(2, '0')}:${at.minute.toString().padStart(2, '0')}"

private fun monthDay(date: LocalDate): String = "${date.month.number}월 ${date.day}일"
