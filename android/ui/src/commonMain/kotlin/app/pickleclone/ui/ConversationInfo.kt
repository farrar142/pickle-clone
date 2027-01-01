package app.pickleclone.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleDisc
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.conversation_info
import app.pickleclone.ui.resources.conversation_info_empty
import app.pickleclone.ui.resources.conversation_info_files
import app.pickleclone.ui.resources.conversation_info_more
import app.pickleclone.ui.resources.menu_back
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import app.pickleclone.ui.resources.conversation_alerts
import app.pickleclone.ui.resources.notifications_save_error
import app.pickleclone.designsystem.SwitchRow
import app.pickleclone.designsystem.ErrorBox
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

private const val PHOTO_COLUMNS = 3

/** 대화 정보(명세 21 §16.1): 대화 상대, 알림 스위치, 대화에서 주고받은 파일·사진. */
@Composable
internal fun ConversationInfo(
    pickleName: String,
    archive: ArchiveState,
    actions: ArchiveActions,
    onBack: () -> Unit,
    onProfile: (() -> Unit)?,
    onShowInChat: (Long) -> Unit,
    alerts: Boolean? = null,
    saveAlerts: suspend (Boolean) -> Boolean = { true },
) {
    LaunchedEffect(Unit) { actions.onRefresh() }
    val fold = remember { Fold() }
    val shared = fold.shown(archive.shown.filter { it.messageSeq != null })
    val photos = shared.filter { it.isMedia }
    val files = shared.filterNot { it.isMedia }
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            Row {
                IconButton(onBack) { Icon(painterResource(PickleIcons.ArrowBack), contentDescription = stringResource(Res.string.menu_back)) }
            }
            Text(
                stringResource(Res.string.conversation_info),
                Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal).semantics { heading() },
                style = MaterialTheme.typography.titleLarge,
            )
            ListRow(pickleName, onClick = onProfile, leading = { PickleDisc(PickleTheme.sizes.avatarSm) })
            if (alerts != null) AlertsSwitch(alerts, saveAlerts)
            Text(
                stringResource(Res.string.conversation_info_files),
                Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm).semantics { heading() },
                style = PickleTheme.type.emphasis,
            )
        }
        if (archive.loaded && shared.isEmpty() && archive.next == null) item {
            Text(
                stringResource(Res.string.conversation_info_empty),
                Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        items(photos.chunked(PHOTO_COLUMNS)) { line ->
            Row(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.xs), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                line.forEach { a -> MediaTile(a, Modifier.weight(1f).aspectRatio(1f)) { actions.open(a) } }
                repeat(PHOTO_COLUMNS - line.size) { Spacer(Modifier.weight(1f)) }
            }
        }
        items(files, key = { it.id }) { a -> ArtifactRow(a, actions, onShowInChat) }
        item {
            MoreButtons(
                fold,
                archive.shown.count { it.messageSeq != null },
                archive.next != null,
                stringResource(Res.string.conversation_info_more),
                actions.onLoadMore,
                Modifier.padding(PickleTheme.spacing.screenHorizontal),
                ButtonKind.Outline,
            )
        }
    }
}

/** 누르면 바로 저장하고, 실패하면 이전 값으로 남는다. */
@Composable
private fun AlertsSwitch(on: Boolean, save: suspend (Boolean) -> Boolean) {
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    SwitchRow(
        stringResource(Res.string.conversation_alerts),
        checked = on,
        onCheckedChange = { next ->
            saving = true
            failed = false
            scope.launch {
                failed = !save(next)
                saving = false
            }
        },
        enabled = !saving,
    )
    if (failed) ErrorBox(stringResource(Res.string.notifications_save_error), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md))
}
