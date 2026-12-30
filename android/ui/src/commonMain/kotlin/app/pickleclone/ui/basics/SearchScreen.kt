package app.pickleclone.ui.basics

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DatePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SelectableDates
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatSearch
import app.pickleclone.protocol.SearchDay
import app.pickleclone.protocol.SearchHit
import app.pickleclone.ui.localOf
import app.pickleclone.ui.monthDayTime
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.search_dates
import app.pickleclone.ui.resources.search_day_chat
import app.pickleclone.ui.resources.search_empty
import app.pickleclone.ui.resources.search_failed
import app.pickleclone.ui.resources.search_hint
import app.pickleclone.ui.resources.search_me
import app.pickleclone.ui.resources.search_more
import app.pickleclone.ui.resources.search_other
import app.pickleclone.ui.resources.search_peer
import app.pickleclone.ui.resources.search_phone
import app.pickleclone.ui.resources.search_run
import app.pickleclone.ui.resources.search_short
import app.pickleclone.ui.resources.search_title
import kotlin.time.Clock
import kotlin.time.Instant
import kotlinx.coroutines.launch
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

private const val WORD_MIN = 2

internal fun currentMonth(): String = Clock.System.now().toLocalDateTime(TimeZone.currentSystemDefault()).date.toString().take(7)

/** 달력의 값은 그 날의 UTC 0시다. */
private fun dateOf(utcMillis: Long): String = Instant.fromEpochMilliseconds(utcMillis).toLocalDateTime(TimeZone.UTC).date.toString()

private data class Found(val word: String, val hits: List<SearchHit> = emptyList(), val next: String? = null, val loading: Boolean = true, val failed: Boolean = false)

/** 지난 대화 검색(명세 16 §4). [onPeer]·[onPhone] 이 null 이면 그 줄은 눌리지 않는다. */
@Composable
internal fun SearchScreen(
    find: ChatSearch,
    pickle: String,
    initialQuery: String,
    onBack: () -> Unit,
    onChat: (seq: Long) -> Unit,
    onPeer: ((errandId: String) -> Unit)?,
    onPhone: ((phoneCallId: String) -> Unit)?,
) {
    var query by rememberSaveable(initialQuery) { mutableStateOf(initialQuery) }
    // 마지막으로 찾은 낱말. 화면을 다시 만들면 이것으로 다시 찾는다.
    var word by rememberSaveable(initialQuery) { mutableStateOf(initialQuery) }
    var dates by rememberSaveable { mutableStateOf(false) }
    var found by remember { mutableStateOf<Found?>(null) }
    var short by remember { mutableStateOf(false) }
    var attempt by remember { mutableStateOf(0) }
    val scope = rememberCoroutineScope()

    fun tooShort(q: String) = q.trim().split(Regex("\\s+")).any { it.length < WORD_MIN }

    fun submit() {
        short = tooShort(query)
        if (short) return
        dates = false
        word = query.trim()
        attempt++
    }

    LaunchedEffect(find, word, attempt) {
        if (word.isBlank() || tooShort(word)) return@LaunchedEffect
        found = Found(word)
        found = when (val r = find.search(word, null)) {
            is ApiResult.Ok -> Found(word, r.value.results, r.value.next, loading = false)
            else -> Found(word, loading = false, failed = true)
        }
    }

    fun more() {
        val now = found ?: return
        if (now.loading || now.next == null) return
        found = now.copy(loading = true)
        scope.launch {
            val r = find.search(now.word, now.next)
            // 그사이 다른 낱말을 찾았으면 버린다.
            if (found?.word != now.word) return@launch
            found = if (r is ApiResult.Ok) now.copy(hits = now.hits + r.value.results, next = r.value.next) else now.copy(failed = true)
        }
    }

    // 열자마자 입력할 수 있게 한다. 찾은 낱말이 있으면 결과를 가리지 않는다.
    val input = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (word.isBlank()) input.requestFocus() }

    Column(Modifier.fillMaxSize()) {
        ScreenHeader(stringResource(Res.string.search_title), onBack = onBack, line = true)
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                query,
                { query = it.take(100) },
                Modifier.weight(1f).focusRequester(input),
                singleLine = true,
                placeholder = { Text(stringResource(Res.string.search_hint)) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { submit() }),
            )
            IconButton({ submit() }) { Icon(painterResource(PickleIcons.Search), contentDescription = stringResource(Res.string.search_run)) }
        }
        PickleButton(stringResource(Res.string.search_dates), { dates = !dates }, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), kind = ButtonKind.Text)
        if (short) Text(stringResource(Res.string.search_short), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
        val now = found
        when {
            dates -> Dates(find, pickle, onChat, onPeer, onPhone)
            now == null -> Unit
            now.hits.isEmpty() && now.loading -> Progress(Modifier.align(Alignment.CenterHorizontally))
            now.hits.isEmpty() && now.failed -> LoadFailed(stringResource(Res.string.search_failed), { attempt++ })
            now.hits.isEmpty() -> EmptyView(stringResource(Res.string.search_empty))
            else -> LazyColumn(Modifier.fillMaxSize()) {
                items(now.hits) { HitRow(it, pickle, onChat, onPeer, onPhone) }
                if (now.failed) item { LoadFailed(stringResource(Res.string.search_failed), { found = now.copy(failed = false, loading = false); more() }) }
                else if (now.next != null) item { PickleButton(stringResource(Res.string.search_more), { more() }, kind = ButtonKind.Text, enabled = !now.loading) }
            }
        }
    }
}

@Composable
private fun HitRow(hit: SearchHit, pickle: String, onChat: (Long) -> Unit, onPeer: ((String) -> Unit)?, onPhone: ((String) -> Unit)?) {
    val who = when (hit.kind) {
        "peer" -> stringResource(Res.string.search_peer, hit.contactName.orEmpty())
        "phone" -> stringResource(Res.string.search_phone, hit.name.orEmpty())
        else -> null
    }
    val sender = when (hit.from) {
        "me" -> stringResource(Res.string.search_me)
        "pickle" -> pickle
        "peer", "other" -> stringResource(Res.string.search_other)
        else -> null
    }
    val open: (() -> Unit)? = when (hit.kind) {
        "chat" -> hit.seq?.let { seq -> { onChat(seq) } }
        "peer" -> hit.errandId?.let { id -> onPeer?.let { { it(id) } } }
        "phone" -> hit.phoneCallId?.let { id -> onPhone?.let { { it(id) } } }
        else -> null
    }
    ListRow(hit.snippet.replace(MARKS, ""), detail = listOfNotNull(who, sender, localOf(hit.at)?.monthDayTime()).joinToString(" · "), onClick = open)
}

/** 답의 마크다운 표시. 한 줄 미리보기에서는 뺀다. */
private val MARKS = Regex("""\*\*|__|`|(?m)^#{1,6}\s+""")

/** 대화가 있는 날만 누를 수 있다. 고르면 그날의 피클 대화·전화와 채팅으로 가는 단추. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Dates(find: ChatSearch, pickle: String, onChat: (Long) -> Unit, onPeer: ((String) -> Unit)?, onPhone: ((String) -> Unit)?) {
    var days by remember { mutableStateOf(emptySet<String>()) }
    var failed by remember { mutableStateOf(false) }
    var attempt by remember { mutableStateOf(0) }
    val selectable = remember {
        object : SelectableDates {
            override fun isSelectableDate(utcTimeMillis: Long) = dateOf(utcTimeMillis) in days
        }
    }
    val picker = rememberDatePickerState(selectableDates = selectable)
    val month = dateOf(picker.displayedMonthMillis).take(7)
    LaunchedEffect(find, month, attempt) {
        val r = find.searchDays(month)
        failed = r !is ApiResult.Ok
        if (r is ApiResult.Ok) days = days + r.value.days
    }
    val date = picker.selectedDateMillis?.let(::dateOf)
    var day by remember(date) { mutableStateOf<SearchDay?>(null) }
    LaunchedEffect(find, date, attempt) {
        if (date == null) return@LaunchedEffect
        val r = find.searchDay(date)
        failed = r !is ApiResult.Ok
        if (r is ApiResult.Ok) day = r.value
    }
    LazyColumn(Modifier.fillMaxSize()) {
        // 달력은 날짜마다 누를 수 있는지를 처음 한 번만 묻는다. 대화가 있는 날을 받으면 새로 그린다.
        item { key(days) { DatePicker(picker, title = null, headline = null, showModeToggle = false) } }
        if (failed) item { LoadFailed(stringResource(Res.string.search_failed), { attempt++ }) }
        day?.let { chosen ->
            chosen.seq?.let { seq -> item { PickleButton(stringResource(Res.string.search_day_chat), { onChat(seq) }, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) } }
            items(chosen.peer + chosen.phone) { HitRow(it, pickle, onChat, onPeer, onPhone) }
        }
    }
}
