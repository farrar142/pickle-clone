package app.pickleclone.ui.proactive

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.DIARY_BODY_MAX
import app.pickleclone.protocol.DIARY_TITLE_MAX
import app.pickleclone.protocol.Diary
import app.pickleclone.protocol.deleteDiary
import app.pickleclone.protocol.diaries
import app.pickleclone.protocol.editDiary
import app.pickleclone.ui.BackHandler
import app.pickleclone.ui.CenteredState
import app.pickleclone.ui.SubPage
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.diary_body
import app.pickleclone.ui.resources.diary_delete
import app.pickleclone.ui.resources.diary_delete_confirm
import app.pickleclone.ui.resources.diary_delete_warning
import app.pickleclone.ui.resources.diary_edit
import app.pickleclone.ui.resources.diary_empty
import app.pickleclone.ui.resources.diary_failed
import app.pickleclone.ui.resources.diary_save
import app.pickleclone.ui.resources.diary_subject
import app.pickleclone.ui.resources.diary_title
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

/** 「함께한 추억」을 주는 서버에만 줄을 둔다. */
@Composable
internal fun rememberDiariesServed(): Boolean {
    val server = LocalProactive.current.server
    var served by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(server) {
        if (server == null) return@LaunchedEffect
        when (server.sessions.authorized { server.api.diaries(it) }) {
            is ApiResult.Ok -> served = true
            is ApiResult.Failure -> served = false
            is ApiResult.NetworkError -> Unit
        }
    }
    return served
}

private fun dates(d: Diary) = if (d.fromDate == d.toDate) d.toDate else "${d.fromDate} ~ ${d.toDate}"

/** 날짜 내림차순의 일기 목록과, 하나를 읽고 고치고 지우는 화면. */
@Composable
internal fun DiaryPage(onBack: () -> Unit) {
    val server = LocalProactive.current.server ?: return
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<List<Diary>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var version by remember { mutableIntStateOf(0) }
    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var editing by rememberSaveable { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(server, version) {
        val r = server.sessions.authorized { server.api.diaries(it) }
        if (r is ApiResult.Ok) list = r.value else failed = true
    }
    val act: (suspend (String) -> ApiResult<Unit>, () -> Unit) -> Unit = { call, done ->
        busy = true
        failed = false
        scope.launch {
            if (server.sessions.authorized(call) is ApiResult.Ok) {
                done()
                version++
            } else {
                failed = true
            }
            busy = false
        }
    }
    val open = list?.firstOrNull { it.id == openId }
    val back = {
        failed = false
        when {
            editing -> editing = false
            openId != null -> openId = null
            else -> onBack()
        }
    }
    BackHandler(onBack = back)
    SubPage(stringResource(Res.string.diary_title), back) {
        val all = list
        val error: @Composable () -> Unit = {
            if (failed) ErrorBox(stringResource(Res.string.diary_failed), Modifier.padding(PickleTheme.spacing.screenHorizontal))
        }
        if (open != null) {
            Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(PickleTheme.spacing.screenHorizontal),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
            ) {
                error()
                Text(dates(open), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (editing) {
                    var title by rememberSaveable(open.id) { mutableStateOf(open.title) }
                    var body by rememberSaveable(open.id) { mutableStateOf(open.body) }
                    PickleField(title, { title = it.filterNot { c -> c == '\n' }.take(DIARY_TITLE_MAX) }, stringResource(Res.string.diary_subject))
                    PickleField(body, { body = it.take(DIARY_BODY_MAX) }, stringResource(Res.string.diary_body), singleLine = false)
                    PickleButton(
                        stringResource(Res.string.diary_save),
                        { act({ server.api.editDiary(it, open.id, title.trim(), body.trim()) }) { editing = false } },
                        Modifier.fillMaxWidth(),
                        enabled = !busy && title.isNotBlank() && body.isNotBlank(),
                    )
                } else {
                    Text(open.title, style = MaterialTheme.typography.titleMedium)
                    Text(open.body, style = MaterialTheme.typography.bodyLarge)
                    PickleButton(stringResource(Res.string.diary_edit), { editing = true }, Modifier.fillMaxWidth(), ButtonKind.Text, enabled = !busy)
                    PickleButton(stringResource(Res.string.diary_delete), { deleting = true }, Modifier.fillMaxWidth(), ButtonKind.TextDanger, enabled = !busy)
                }
            }
        } else if (all == null) {
            error()
        } else if (all.isEmpty()) {
            CenteredState(stringResource(Res.string.diary_empty))
        } else {
            LazyColumn(Modifier.fillMaxSize()) {
                items(all, key = { it.id }) { d -> ListRow(d.title, detail = dates(d), onClick = { openId = d.id }, trailing = { Chevron() }) }
            }
        }
    }
    if (deleting && open != null) {
        PickleConfirmDialog(
            title = stringResource(Res.string.diary_delete_confirm),
            confirm = stringResource(Res.string.diary_delete),
            onConfirm = {
                deleting = false
                act({ server.api.deleteDiary(it, open.id) }) { openId = null }
            },
            onDismiss = { deleting = false },
            message = stringResource(Res.string.diary_delete_warning),
            dismiss = stringResource(Res.string.cancel),
            danger = true,
        )
    }
}
