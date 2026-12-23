package kr.co.sandcorp.pickle.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import java.net.URI
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.vault.AccessCategory
import kr.co.sandcorp.pickle.vault.AccessEntry
import kr.co.sandcorp.pickle.vault.AccessReport
import kr.co.sandcorp.pickle.vault.SETTING_PERIOD
import kr.co.sandcorp.pickle.vault.SETTING_TURNED_OFF
import kr.co.sandcorp.pickle.vault.Vault
import kr.co.sandcorp.pickle.vault.foldLoginStates
import kr.co.sandcorp.pickle.vault.task
import kr.co.sandcorp.pickle.vault.VaultError
import kr.co.sandcorp.pickle.vault.VaultItemView
import kr.co.sandcorp.pickle.vault.VaultResult

/** 접근 기록을 여는 `editing` 값. 서버의 id 와 겹치지 않는다. */
internal const val ACCESS_LOG = "log"
const val ACCESS_DAYS_TAG = "access-days"

/** 「접근 기록」: 최근 7일 횟수, 접근 설정, 날짜별 줄과 줄을 누르면 뜨는 상세. */
@Composable
internal fun AccessLogScreen(vault: Vault) {
    SecureScreen()
    Column(Modifier.fillMaxSize().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        KeyGate(vault) { AccessLogBody(vault) }
    }
}

@Composable
private fun AccessLogBody(vault: Vault) {
    val revision by vault.revision.collectAsState()
    var attempt by remember { mutableIntStateOf(0) }
    var report by remember { mutableStateOf<VaultResult<AccessReport>?>(null) }
    var opened by remember { mutableStateOf<AccessEntry?>(null) }
    LaunchedEffect(revision, attempt) { report = vault.accessReport() }

    when (val s = report) {
        null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
        is VaultResult.Failed -> Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
            Text(stringResource(R.string.vault_log_failed), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            TextButton(onClick = { report = null; attempt++ }) { Text(stringResource(R.string.connect_retry)) }
        }
        is VaultResult.Ok -> {
            val log = s.value
            val today = LocalDate.now()
            val days = log.entries.sortedByDescending { it.timeMs }.groupBy { zoned(it.timeMs).toLocalDate() }
            LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                item { Summary(log) }
                item { AccessSettings(vault, log) { attempt++ } }
                if (log.incomplete) item { Notice(R.string.vault_log_incomplete) }
                if (log.unverified) item { Notice(R.string.vault_log_unverified) }
                for ((date, entries) in days) {
                    item {
                        Text(dayLabel(date, today), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
                    }
                    items(foldLoginStates(entries)) { row ->
                        if (row.size == 1) EntryRow(row.first()) { opened = row.first() } else TaskStates(row) { opened = it }
                    }
                }
            }
            opened?.let { entry -> Detail(entry, log.items) { opened = null } }
        }
    }
}

@Composable
private fun Summary(log: AccessReport) {
    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        Text(stringResource(R.string.vault_log_protected), style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
        Note(stringResource(R.string.vault_admin_can_see))
        Note(stringResource(R.string.vault_log_week))
        Row(Modifier.fillMaxWidth()) {
            val usage = log.usage
            for ((label, count) in listOf(R.string.vault_log_login to usage.login, R.string.vault_log_card to usage.card, R.string.vault_log_secret to usage.secret)) {
                Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        if (usage.atLeast) stringResource(R.string.vault_log_at_least, count) else count.toString(),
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
@Composable
private fun AccessSettings(vault: Vault, log: AccessReport, onChanged: () -> Unit) {
    val setting = log.setting?.takeIf { it.on }
    var days by remember(log) { mutableFloatStateOf((setting?.days ?: 1).toFloat()) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<VaultError?>(null) }
    val scope = rememberCoroutineScope()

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

    Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        Text(stringResource(R.string.vault_log_settings), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface)
        if (setting == null) {
            Note(stringResource(R.string.vault_access_off))
            Button(onClick = { run { vault.turnOn() } }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.vault_access_on))
            }
        } else {
            Note(stringResource(R.string.vault_log_days, stringResource(R.string.app_name), days.roundToInt()))
            Row(Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.vault_access_period), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                Text(stringResource(R.string.vault_access_period_days, days.roundToInt()), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.primary)
            }
            Slider(
                value = days,
                onValueChange = { days = it.roundToInt().toFloat() },
                onValueChangeFinished = {
                    val chosen = days.roundToInt()
                    if (chosen != setting.days) run { vault.setDays(chosen) }
                },
                valueRange = 1f..30f,
                enabled = !busy,
                modifier = Modifier.testTag(ACCESS_DAYS_TAG),
            )
            Row(Modifier.fillMaxWidth()) {
                Note(stringResource(R.string.vault_access_period_days, 1))
                Spacer(Modifier.weight(1f))
                Note(stringResource(R.string.vault_access_period_days, 30))
            }
            TextButton(onClick = { run { vault.turnOff() } }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.vault_log_turn_off), color = MaterialTheme.colorScheme.error)
            }
        }
        error?.takeIf { it != VaultError.NoKey }?.let { VaultErrorText(it, R.string.vault_save_failed) }
    }
}

@Composable
private fun EntryRow(entry: AccessEntry, onClick: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = PickleTheme.spacing.sm),
    ) {
        Row(Modifier.fillMaxWidth()) {
            Text(what(entry), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
            Note(zoned(entry.timeMs).format(TIME))
        }
        if (entry.context.isNotEmpty()) Note(memoText(entry.context, entry.origin))
        if (!entry.verified) Notice(R.string.vault_log_row_unverified)
    }
}

/** 한 작업의 로그인 상태 줄. 누르면 하나씩 보인다. */
@Composable
private fun TaskStates(row: List<AccessEntry>, onOpen: (AccessEntry) -> Unit) {
    var expanded by rememberSaveable(row.last().record) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth()) {
        Column(
            Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button) { expanded = !expanded }
                .padding(vertical = PickleTheme.spacing.sm),
        ) {
            Row(Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.vault_log_states, row.size), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
                Note(zoned(row.first().timeMs).format(TIME))
                Icon(
                    painterResource(PickleIcons.ChevronRight),
                    contentDescription = stringResource(if (expanded) R.string.vault_log_fold else R.string.vault_log_unfold),
                    modifier = Modifier.size(PickleTheme.sizes.iconSm).rotate(if (expanded) 90f else 0f),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Note("「${row.first().task.orEmpty()}」 작업")
        }
        if (expanded) {
            Column(Modifier.padding(start = PickleTheme.spacing.lg)) {
                for (entry in row) EntryRow(entry) { onOpen(entry) }
            }
        }
    }
}

@Composable
private fun Detail(entry: AccessEntry, items: List<VaultItemView>, onClose: () -> Unit) {
    val item = entry.recordId?.let { id -> items.firstOrNull { it.record.id == id || it.totpRecord?.id == id } }
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(what(entry)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                if (entry.origin.isNotEmpty()) Field(if (entry.category == AccessCategory.STATE) R.string.vault_log_origin else R.string.vault_log_filled_origin, hostOf(entry.origin))
                Field(R.string.vault_log_time, zoned(entry.timeMs).format(SECONDS))
                if (entry.context.isNotEmpty()) Field(R.string.vault_log_memo, memoText(entry.context, entry.origin))
                if (item != null) {
                    Field(R.string.vault_log_item, itemName(item))
                } else if (entry.recordId != null && entry.category != AccessCategory.STATE && entry.category != AccessCategory.CONNECTION) {
                    Field(R.string.vault_log_item, stringResource(R.string.vault_log_deleted_item))
                }
                Field(
                    R.string.vault_log_check,
                    stringResource(if (entry.verified) R.string.vault_log_verified else R.string.vault_log_row_unverified),
                )
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.close)) } },
    )
}

@Composable
private fun Field(label: Int, value: String) {
    Column {
        Note(stringResource(label))
        Text(value, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
private fun Note(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@Composable
private fun Notice(message: Int) {
    Text(stringResource(message), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
}

/** 줄은 값을 넣은 일을 말한다. 로그인이 됐는지는 기록이 모른다. */
@Composable
private fun what(entry: AccessEntry): String = when (entry.category) {
    AccessCategory.LOGIN -> stringResource(R.string.vault_log_used_password)
    AccessCategory.CODE -> stringResource(R.string.vault_log_used_code)
    AccessCategory.CARD -> stringResource(
        when (entry.field) {
            "card_number" -> R.string.vault_log_used_card_number
            "card_cvc" -> R.string.vault_log_used_card_cvc
            else -> R.string.vault_log_used_card
        },
    )
    AccessCategory.SECRET -> stringResource(R.string.vault_log_used_secret)
    AccessCategory.CONNECTION -> stringResource(R.string.vault_log_connection)
    AccessCategory.SETTING -> when (entry.type) {
        SETTING_TURNED_OFF -> stringResource(R.string.vault_log_turned_off)
        SETTING_PERIOD -> stringResource(R.string.vault_log_period_changed, entry.field.toInt())
        else -> stringResource(R.string.vault_log_turned_on, entry.field.toInt())
    }
    AccessCategory.STATE -> stringResource(if (entry.type == "secret_store") R.string.vault_log_state_stored else R.string.vault_log_state)
    // 내용을 못 연 값 사용은 종류를 모른다. 모르는 `t` 는 그대로 보인다.
    AccessCategory.OTHER -> if (entry.type == "secret_release") stringResource(R.string.vault_log_release) else entry.type
}

@Composable
private fun itemName(item: VaultItemView): String = when (item.kind) {
    "login" -> "${item.site.orEmpty()} ${item.username.orEmpty()}"
    "card" -> stringResource(R.string.vault_card_tail, item.card?.last4.orEmpty())
    else -> item.label.orEmpty()
}

@Composable
private fun dayLabel(date: LocalDate, today: LocalDate): String = when (date) {
    today -> stringResource(R.string.vault_log_today)
    today.minusDays(1) -> stringResource(R.string.vault_log_yesterday)
    else -> date.format(if (date.year == today.year) DATE else DATE_WITH_YEAR)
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
    val filled = runCatching { URI(origin).host }.getOrNull()?.takeIf { it != top } ?: return context
    return context.substring(0, match.range.first) + "」 작업에서 ${top}를 거쳐 ${filled}에 저장한 값을 넣음"
}

private val OLD_MEMO = Regex("」 작업에서 ([^ ]+)에 저장한 값을 넣음$")

private fun zoned(timeMs: Long): ZonedDateTime = Instant.ofEpochMilli(timeMs).atZone(ZoneId.systemDefault())

private val TIME = DateTimeFormatter.ofPattern("HH:mm", Locale.KOREA)
private val SECONDS = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss", Locale.KOREA)
private val DATE = DateTimeFormatter.ofPattern("M월 d일", Locale.KOREA)
private val DATE_WITH_YEAR = DateTimeFormatter.ofPattern("yyyy년 M월 d일", Locale.KOREA)
