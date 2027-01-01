package app.pickleclone.ui.basics

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleMenu
import app.pickleclone.designsystem.PickleMenuItem
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.TaskDetail
import app.pickleclone.protocol.cancelTask
import app.pickleclone.protocol.task
import app.pickleclone.protocol.taskIdOfCard
import app.pickleclone.ui.localOf
import app.pickleclone.ui.monthDayTime
import app.pickleclone.ui.proactive.LocalProactive
import app.pickleclone.ui.rememberAskAbout
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.ask_about
import app.pickleclone.ui.resources.takeover_view
import app.pickleclone.ui.resources.task_cancel
import app.pickleclone.ui.resources.task_cancel_confirm
import app.pickleclone.ui.resources.task_cancel_failed
import app.pickleclone.ui.resources.task_cancel_late
import app.pickleclone.ui.resources.task_cancel_keeps_call
import app.pickleclone.ui.resources.task_cancel_no
import app.pickleclone.ui.resources.task_cancel_yes
import app.pickleclone.ui.resources.task_cancelled
import app.pickleclone.ui.resources.task_cancelling
import app.pickleclone.ui.resources.task_done
import app.pickleclone.ui.resources.task_failed
import app.pickleclone.ui.resources.task_finished_at
import app.pickleclone.ui.resources.task_in_chat
import app.pickleclone.ui.resources.task_from_automation
import app.pickleclone.ui.resources.task_from_peer
import app.pickleclone.ui.resources.task_from_schedule
import app.pickleclone.ui.resources.task_gone
import app.pickleclone.ui.resources.task_load_failed
import app.pickleclone.ui.resources.task_more
import app.pickleclone.ui.resources.task_queued
import app.pickleclone.ui.resources.task_result
import app.pickleclone.ui.resources.task_running
import app.pickleclone.ui.resources.task_started_at
import app.pickleclone.ui.resources.task_waiting
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

private val CANCELLABLE = setOf("queued", "running", "waiting")
private val FINISHED_UNCANCELLED = setOf("done", "failed")

@Composable
internal fun taskStatusText(status: String): String? = when (status) {
    "queued" -> Res.string.task_queued
    "running" -> Res.string.task_running
    "waiting" -> Res.string.task_waiting
    "cancelling" -> Res.string.task_cancelling
    "done" -> Res.string.task_done
    "failed" -> Res.string.task_failed
    "cancelled" -> Res.string.task_cancelled
    else -> null
}?.let { stringResource(it) }

private enum class LoadError { Gone, Failed }

/**
 * 작업 하나의 진행 내역. [taskId] 를 모르면 [cardId] 로 찾는다. [changes] 가 바뀔 때마다(카드가 바뀔 때), 앞에 올 때 다시 읽는다.
 */
@Composable
internal fun TaskDetailScreen(
    taskId: String?,
    cardId: String?,
    title: String,
    changes: Any?,
    onBack: () -> Unit,
    onResult: (cardId: String) -> Unit,
    onOpenFile: (artifactId: String, name: String) -> Unit,
    onViewBrowser: ((taskId: String) -> Unit)? = null,
) {
    val server = LocalProactive.current.server ?: return
    val scope = rememberCoroutineScope()
    var id by remember(taskId, cardId) { mutableStateOf(taskId) }
    var detail by remember(taskId, cardId) { mutableStateOf<TaskDetail?>(null) }
    var error by remember(taskId, cardId) { mutableStateOf<LoadError?>(null) }
    var version by remember { mutableIntStateOf(0) }
    var menu by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var refused by remember { mutableStateOf<String?>(null) }
    var cancelFailed by remember { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(taskId, cardId, changes, version, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            fun fail(r: ApiResult<*>) {
                error = if (r is ApiResult.Failure && r.status == 404) LoadError.Gone else LoadError.Failed
            }
            if (id == null && cardId != null) {
                when (val r = server.sessions.authorized { server.api.taskIdOfCard(it, cardId) }) {
                    is ApiResult.Ok -> id = r.value
                    else -> fail(r)
                }
            }
            val known = id ?: return@repeatOnLifecycle
            when (val r = server.sessions.authorized { server.api.task(it, known) }) {
                is ApiResult.Ok -> {
                    detail = r.value
                    error = null
                }
                else -> fail(r)
            }
        }
    }
    val task = detail.takeIf { error != LoadError.Gone }
    val cancellable = task != null && task.status in CANCELLABLE
    val late = stringResource(Res.string.task_cancel_late)
    // 취소를 고르는 사이에 끝나면 메뉴와 확인을 거두고 그렇게 알린다.
    LaunchedEffect(task?.status) {
        if (task?.status in FINISHED_UNCANCELLED && (menu || asking)) {
            menu = false
            asking = false
            refused = late
            cancelFailed = true
        }
    }
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(task?.title ?: title, onBack = onBack, line = true, actions = {
            if (cancellable) {
                Box {
                    IconButton(onClick = { menu = true }) {
                        Icon(painterResource(PickleIcons.MoreVert), stringResource(Res.string.task_more), Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    PickleMenu(menu, { menu = false }) {
                        PickleMenuItem(stringResource(Res.string.task_cancel), {
                            menu = false
                            asking = true
                        })
                    }
                }
            }
        })
        if (task == null) {
            when (error) {
                null -> Box(Modifier.fillMaxSize(), Alignment.Center) { Progress() }
                LoadError.Gone -> LoadFailed(stringResource(Res.string.task_gone), null)
                LoadError.Failed -> LoadFailed(stringResource(Res.string.task_load_failed), {
                    error = null
                    version++
                })
            }
            return@Column
        }
        val side = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.md), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md)) {
            Column(side.fillMaxWidth()) {
                taskStatusText(task.status)?.let { Text(it, style = MaterialTheme.typography.titleMedium) }
                val quiet = MaterialTheme.typography.bodySmall
                val color = MaterialTheme.colorScheme.onSurfaceVariant
                localOf(task.createdAt)?.let { Text(stringResource(Res.string.task_started_at, it.monthDayTime()), style = quiet, color = color) }
                task.finishedAt?.let(::localOf)?.let { Text(stringResource(Res.string.task_finished_at, it.monthDayTime()), style = quiet, color = color) }
                task.origin?.let { origin ->
                    val res = when (origin.kind) {
                        "schedule" -> Res.string.task_from_schedule
                        "automation" -> Res.string.task_from_automation
                        else -> Res.string.task_from_peer
                    }
                    Text(stringResource(res, origin.name), style = quiet, color = color)
                }
            }
            if (cancelFailed) ErrorBox(refused ?: stringResource(Res.string.task_cancel_failed), side)
            task.reason?.let { ErrorBox(it, side) }
            if (task.browserView && onViewBrowser != null) {
                PickleButton(stringResource(Res.string.takeover_view), { onViewBrowser(task.id) }, side.fillMaxWidth(), ButtonKind.Outline)
            }
            task.steps.forEach { step ->
                Column(side.fillMaxWidth()) {
                    Text(step.label, style = MaterialTheme.typography.bodyLarge)
                    step.at?.let(::localOf)?.let { Text(it.monthDayTime(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            }
            task.files.forEach { file -> ListRow(file.name, onClick = { onOpenFile(file.id, file.name) }) }
            task.resultCardId?.let { result -> PickleButton(stringResource(if (task.status == "cancelled") Res.string.task_in_chat else Res.string.task_result), { onResult(result) }, side.fillMaxWidth(), ButtonKind.Text) }
            if (task.status !in CANCELLABLE && task.status != "cancelling") {
                rememberAskAbout(task.title)?.let { PickleButton(stringResource(Res.string.ask_about), it, side.fillMaxWidth(), ButtonKind.Text) }
            }
        }
    }
    if (asking) {
        val message = listOfNotNull(
            stringResource(Res.string.task_cancel_confirm),
            stringResource(Res.string.task_cancel_keeps_call).takeIf { task?.keepsCall == true },
        ).joinToString("\n")
        PickleConfirmDialog(
            title = stringResource(Res.string.task_cancel),
            confirm = stringResource(Res.string.task_cancel_yes),
            onConfirm = {
                asking = false
                val known = id
                if (known != null && !busy) {
                    busy = true
                    cancelFailed = false
                    scope.launch {
                        val r = server.sessions.authorized { server.api.cancelTask(it, known) }
                        cancelFailed = r !is ApiResult.Ok
                        refused = (r as? ApiResult.Failure)?.error?.message?.takeIf { it.isNotBlank() }
                        busy = false
                        version++
                    }
                }
            },
            onDismiss = { asking = false },
            message = message,
            dismiss = stringResource(Res.string.task_cancel_no),
            danger = true,
        )
    }
}
