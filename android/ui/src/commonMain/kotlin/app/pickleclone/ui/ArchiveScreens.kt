package app.pickleclone.ui

import app.pickleclone.designsystem.ClearFocusOnShow
import kotlinx.datetime.TimeZone
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.FileName
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleMenu
import app.pickleclone.designsystem.PickleMenuItem
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.TopTabs
import app.pickleclone.designsystem.isLargeText
import app.pickleclone.interpreter.formatBytes
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.Artifact
import app.pickleclone.protocol.ViewerState
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.archive_artifacts
import app.pickleclone.ui.resources.archive_empty_artifacts
import app.pickleclone.ui.resources.archive_empty_media
import app.pickleclone.ui.resources.archive_media
import app.pickleclone.ui.resources.artifact_close
import app.pickleclone.ui.resources.artifact_delete
import app.pickleclone.ui.resources.artifact_delete_failed
import app.pickleclone.ui.resources.artifact_delete_message
import app.pickleclone.ui.resources.artifact_delete_title
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.ui.resources.artifact_failed
import app.pickleclone.ui.resources.artifact_kind_md
import app.pickleclone.ui.resources.artifact_list_error
import app.pickleclone.ui.resources.artifact_loading
import app.pickleclone.ui.resources.artifact_more
import app.pickleclone.ui.resources.artifact_not_found
import app.pickleclone.ui.resources.artifact_offline
import app.pickleclone.ui.resources.artifact_save
import app.pickleclone.ui.resources.artifact_share
import app.pickleclone.ui.resources.tab_archive
import org.jetbrains.compose.resources.DrawableResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 보관함·md 시트가 화면 밖으로 알리는 일. 화면 시험에서는 기록만 하는 것을 끼운다. */
class ArchiveActions(
    val onRefresh: () -> Unit = {},
    val onLoadMore: () -> Unit = {},
    val onOpen: (artifactId: String, name: String?) -> Unit = { _, _ -> },
    val onCloseViewer: () -> Unit = {},
    val onSave: (Artifact) -> Unit = {},
    val onShare: (Artifact) -> Unit = {},
    /** 확인을 받은 뒤 부른다. 없으면 메뉴에 두지 않는다. */
    val onDelete: ((Artifact) -> Unit)? = null,
    val onOpenLink: (String) -> Unit = {},
)

/** 보관함 > 아티팩트 목록(비었을 때 빈 상태). */
@Composable
fun ArtifactList(state: ArchiveState, actions: ArchiveActions) {
    LaunchedEffect(Unit) { actions.onRefresh() }
    Box(Modifier.fillMaxSize()) {
        when {
            !state.loaded && state.error -> LoadFailed(stringResource(Res.string.artifact_list_error), actions.onRefresh)
            !state.loaded -> Progress(Modifier.align(Alignment.Center))
            state.items.isEmpty() -> EmptyView(stringResource(Res.string.archive_empty_artifacts))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = PickleTheme.spacing.sm)) {
                if (state.deleteFailed) item(key = "delete-failed") {
                    Text(
                        stringResource(Res.string.artifact_delete_failed),
                        modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                items(state.shown, key = { it.id }) { a -> ArtifactRow(a, actions) }
                // 맨 끝에 닿으면 다음 쪽을 받는다.
                if (state.next != null) item(key = "more:${state.next}") { LaunchedEffect(state.next) { actions.onLoadMore() } }
            }
        }
    }
}

/** 문서 한 줄(MD, 크기). 탭하면 md 시트, 오른쪽 「더 보기」에서 저장·공유. */
@Composable
fun ArtifactRow(a: Artifact, actions: ArchiveActions) {
    var menu by rememberSaveable(a.id) { mutableStateOf(false) }
    var confirming by rememberSaveable(a.id) { mutableStateOf(false) }
    if (confirming) {
        PickleConfirmDialog(
            stringResource(Res.string.artifact_delete_title, a.name),
            confirm = stringResource(Res.string.artifact_delete),
            onConfirm = { confirming = false; actions.onDelete?.invoke(a) },
            onDismiss = { confirming = false },
            message = stringResource(Res.string.artifact_delete_message),
            danger = true,
        )
    }
    ListRow(
        a.name,
        detail = fileSubtitle(a),
        onClick = { actions.onOpen(a.id, a.name) },
        leading = {
            Icon(
                painterResource(if (a.mime.startsWith("image/")) PickleIcons.FileImage else PickleIcons.File),
                contentDescription = null,
                modifier = Modifier.size(PickleTheme.sizes.icon),
                tint = MaterialTheme.colorScheme.primary,
            )
        },
        trailing = if (NotYet.Files in LocalNotYet.current) null else ({
            Box {
                IconButton(onClick = { menu = true }) {
                    Icon(painterResource(PickleIcons.MoreVert), stringResource(Res.string.artifact_more), Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                PickleMenu(menu, { menu = false }) {
                    PickleMenuItem(stringResource(Res.string.artifact_save), { menu = false; actions.onSave(a) })
                    PickleMenuItem(stringResource(Res.string.artifact_share), { menu = false; actions.onShare(a) })
                    if (actions.onDelete != null) PickleMenuItem(stringResource(Res.string.artifact_delete), { menu = false; confirming = true }, danger = true)
                }
            }
        }),
    )
}

/** 「MD · 1.2 KB」. 채팅 파일 카드도 같은 글을 쓴다. */
@Composable
fun fileSubtitle(a: Artifact): String {
    val kind = if (a.mime.startsWith("text/markdown") || a.name.endsWith(".md", ignoreCase = true)) stringResource(Res.string.artifact_kind_md) else a.mime
    val date = createdLabel(a.createdAt)
    return listOfNotNull(kind, formatBytes(a.size), date).joinToString(" · ")
}

/** 만든 때를 이 기기 시간대로 「12월 3일 09:00」처럼. 이름이 같은 문서를 가른다. 읽지 못하면 뺀다. */
fun createdLabel(iso: String, zone: TimeZone = TimeZone.currentSystemDefault()): String? = localOf(iso, zone)?.monthDayTime()

/** md 보기 시트: 닫기·파일에 저장·공유와 격리 WebView. */
@Composable
fun ArtifactSheet(viewer: ViewerState, actions: ArchiveActions) {
    ClearFocusOnShow()
    val artifact = when (viewer) {
        is ViewerState.Ready -> viewer.artifact
        is ViewerState.Loading -> viewer.artifact
        is ViewerState.Failed -> null
    }
    val name = artifact?.name ?: (viewer as? ViewerState.Failed)?.name
    val ready = viewer is ViewerState.Ready
    val large = isLargeText()
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.sheet)
            .navigationBarsPadding(),
    ) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.header).padding(horizontal = PickleTheme.spacing.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SheetButton(PickleIcons.Close, stringResource(Res.string.artifact_close), actions.onCloseViewer)
            // 큰 글씨는 단추 사이가 좁아 이름을 머리 아래 줄에 온 폭으로 둔다.
            if (large) {
                Spacer(Modifier.weight(1f))
            } else {
                FileName(name.orEmpty(), MaterialTheme.typography.titleLarge, Modifier.weight(1f).padding(horizontal = PickleTheme.spacing.sm))
            }
            // 내용을 받기 전(불러오는 중·실패)에는 저장·공유를 감춘다: 눌러도 아무 일이 없는 단추를 두지 않는다(S18).
            if (ready && NotYet.Files !in LocalNotYet.current) {
                SheetButton(PickleIcons.Download, stringResource(Res.string.artifact_save)) { artifact?.let(actions.onSave) }
                SheetButton(PickleIcons.Share, stringResource(Res.string.artifact_share)) { artifact?.let(actions.onShare) }
            }
        }
        if (large) {
            FileName(name.orEmpty(), MaterialTheme.typography.titleLarge, Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal).padding(bottom = PickleTheme.spacing.sm))
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (viewer) {
                is ViewerState.Loading -> Column(
                    Modifier.fillMaxSize().padding(PickleTheme.spacing.screenHorizontal),
                    Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.CenterVertically),
                    Alignment.CenterHorizontally,
                ) {
                    Progress()
                    Text(stringResource(Res.string.artifact_loading), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                }
                is ViewerState.Failed -> {
                    val message = stringResource(if (viewer.notFound) Res.string.artifact_not_found else if (viewer.offline) Res.string.artifact_offline else Res.string.artifact_failed)
                    LoadFailed(message, if (viewer.notFound) null else ({ actions.onOpen(viewer.artifactId, viewer.name) }))
                }
                is ViewerState.Ready -> if (NotYet.Files in LocalNotYet.current) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { NotYetNote() }
                } else {
                    IsolatedHtml(viewer.html, actions.onOpenLink)
                }
            }
        }
    }
}

@Composable
private fun SheetButton(icon: DrawableResource, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick) {
        Icon(painterResource(icon), label, Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
fun ArchiveTab(archive: ArchiveState, actions: ArchiveActions) {
    var sub by rememberSaveable { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        TabTitle(Res.string.tab_archive)
        TopTabs(listOf(stringResource(Res.string.archive_artifacts), stringResource(Res.string.archive_media)), sub, { sub = it })
        Box(Modifier.weight(1f)) {
            if (sub == 0) ArtifactList(archive, actions) else EmptyView(stringResource(Res.string.archive_empty_media))
        }
    }
}
