package app.pickleclone.ui

import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.material3.FilterChip
import androidx.compose.material3.TextButton
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.semantics.selected
import app.pickleclone.ui.resources.files_selected
import app.pickleclone.ui.resources.files_delete_title
import app.pickleclone.ui.resources.files_cancel
import app.pickleclone.ui.resources.video_speed
import app.pickleclone.ui.resources.photo_load_failed
import app.pickleclone.ui.resources.video_load_failed
import app.pickleclone.ui.resources.scan_unchecked
import app.pickleclone.ui.resources.scan_flagged
import app.pickleclone.ui.resources.ask_about
import app.pickleclone.designsystem.ClearFocusOnShow
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.runtime.produceState
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.PickleDialog
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Thumbnail
import app.pickleclone.ui.resources.artifact_open
import app.pickleclone.ui.resources.artifact_copy
import app.pickleclone.ui.resources.artifact_show_in_chat
import app.pickleclone.ui.resources.artifact_save_device
import kotlinx.datetime.TimeZone
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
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
import org.jetbrains.compose.resources.StringResource
import app.pickleclone.ui.resources.kind_audio
import app.pickleclone.ui.resources.kind_file
import app.pickleclone.ui.resources.kind_hwp
import app.pickleclone.ui.resources.kind_pdf
import app.pickleclone.ui.resources.kind_photo
import app.pickleclone.ui.resources.kind_sheet
import app.pickleclone.ui.resources.kind_slides
import app.pickleclone.ui.resources.kind_text
import app.pickleclone.ui.resources.kind_video
import app.pickleclone.ui.resources.kind_word
import app.pickleclone.ui.resources.kind_zip
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.testTag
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
    /** 글이 아닌 파일을 시스템 앱으로 연다. */
    val onOpenOutside: (Artifact) -> Unit = {},
    val onCopy: (Artifact) -> Unit = {},
    /** 지워졌다는 소식: 내보내려고 받아 둔 파일을 버린다. */
    val onForgetExports: () -> Unit = {},
    /** 안에서 틀 파일을 받아 그 경로를 돌려준다. 못 받으면 null. */
    val onFetch: suspend (Artifact) -> String? = { null },
)

/** 채팅 사진 보기가 저장·복사에 쓴다. 없으면 단추를 두지 않는다. */
internal val LocalFileActions = staticCompositionLocalOf<ArchiveActions?> { null }

internal val Artifact.isMedia: Boolean get() = mime.startsWith("image/") || mime.startsWith("video/")

/** 글은 md 시트가 펴 보이고 나머지는 시스템 앱이 연다. */
internal fun ArchiveActions.open(a: Artifact) = if (a.mime.startsWith("text/")) onOpen(a.id, a.name) else onOpenOutside(a)

private fun dayOf(a: Artifact): String? = localOf(a.createdAt)?.date?.monthDayWithYear()

/** 보관함의 한 탭. 그 탭의 것만 날짜별로 놓는다. */
@Composable
private fun ArchiveList(state: ArchiveState, actions: ArchiveActions, media: Boolean, onShowInChat: (Long) -> Unit) {
    val days = state.shown.filter { it.isMedia == media }.groupBy(::dayOf)
    var viewing by rememberSaveable { mutableStateOf<String?>(null) }
    var picked by rememberSaveable(media) { mutableStateOf(listOf<String>()) }
    var confirming by remember { mutableStateOf(false) }
    // 지워진 것은 고른 것에서도 빠진다.
    val selected = state.items.filter { it.id in picked }
    val canPick = actions.onDelete != null && NotYet.Files !in LocalNotYet.current
    val toggle: (Artifact) -> Unit = { a -> picked = if (a.id in picked) picked - a.id else picked + a.id }
    if (confirming) {
        PickleConfirmDialog(
            stringResource(Res.string.files_delete_title, selected.size),
            confirm = stringResource(Res.string.artifact_delete),
            onConfirm = {
                confirming = false
                selected.forEach { actions.onDelete?.invoke(it) }
                picked = emptyList()
            },
            onDismiss = { confirming = false },
            message = stringResource(Res.string.artifact_delete_message),
            danger = true,
        )
    }
    Column(Modifier.fillMaxSize()) {
    if (selected.isNotEmpty()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(Res.string.files_selected, selected.size), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            TextButton({ picked = emptyList() }) { Text(stringResource(Res.string.files_cancel)) }
            TextButton({ confirming = true }) { Text(stringResource(Res.string.artifact_delete), color = MaterialTheme.colorScheme.error) }
        }
    }
    Box(Modifier.fillMaxWidth().weight(1f)) {
        when {
            !state.loaded && state.error -> LoadFailed(stringResource(Res.string.artifact_list_error), actions.onRefresh)
            !state.loaded -> Progress(Modifier.align(Alignment.Center))
            days.isEmpty() && state.next == null -> EmptyView(stringResource(if (media) Res.string.archive_empty_media else Res.string.archive_empty_artifacts))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = PickleTheme.spacing.sm)) {
                if (state.deleteFailed) item(key = "delete-failed") {
                    Text(
                        stringResource(Res.string.artifact_delete_failed),
                        modifier = Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                days.forEach { (day, items) ->
                    if (day != null) item(key = "day:$day") { SectionTitle(day, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) }
                    if (media) {
                        items(items.chunked(MEDIA_COLUMNS), key = { it.first().id }) { line ->
                            MediaLine(line, picked, onHold = toggle.takeIf { canPick }) { if (selected.isEmpty()) viewing = it.id else toggle(it) }
                        }
                    } else {
                        items(items, key = { it.id }) { a ->
                            ArtifactRow(a, actions, onShowInChat, selected = a.id in picked, onHold = toggle.takeIf { canPick }, onPick = if (selected.isEmpty()) null else toggle)
                        }
                    }
                }
                // 맨 끝에 닿으면 다음 쪽을 받는다.
                if (state.next != null) item(key = "more:${state.next}") { LaunchedEffect(state.next) { actions.onLoadMore() } }
            }
        }
    }
    }
    // 지워진 것은 목록에 없으니 창도 닫힌다.
    state.items.firstOrNull { it.id == viewing }?.let { a -> MediaViewer(a, actions, onShowInChat) { viewing = null } }
}

@Composable
private fun MediaLine(line: List<Artifact>, picked: List<String>, onHold: ((Artifact) -> Unit)?, onView: (Artifact) -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.xs / 2),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs),
    ) {
        line.forEach { a -> MediaTile(a, Modifier.weight(1f).aspectRatio(1f), selected = a.id in picked, onHold = onHold?.let { { it(a) } }) { onView(a) } }
        repeat(MEDIA_COLUMNS - line.size) { Spacer(Modifier.weight(1f)) }
    }
}

@Composable
internal fun MediaTile(a: Artifact, modifier: Modifier, selected: Boolean = false, onHold: (() -> Unit)? = null, onClick: () -> Unit) {
    val library = LocalAttachments.current?.library
    val image by produceState<ImageBitmap?>(null, a.id, library) {
        value = (library?.thumbnail(a.id) as? Thumbnail.Ready)?.let { decodeImage(it.bytes, TILE_SIDE) }
    }
    Box(
        modifier
            .clip(PickleTheme.shapes.card)
            .background(PickleTheme.colors.surfaceRaised)
            .combinedClickable(role = Role.Button, onLongClick = onHold, onClick = onClick)
            .then(if (selected) Modifier.border(PickleTheme.sizes.progressStroke, MaterialTheme.colorScheme.primary, PickleTheme.shapes.card) else Modifier)
            .semantics { contentDescription = a.name; if (selected) this.selected = true },
        contentAlignment = Alignment.Center,
    ) {
        val bitmap = image
        if (bitmap != null) Image(bitmap, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else Icon(painterResource(PickleIcons.FileImage), contentDescription = null, Modifier.size(PickleTheme.sizes.iconLg), tint = MaterialTheme.colorScheme.primary)
        if (a.mime.startsWith("video/")) VideoMark()
    }
}

/** 썸네일 위의 동영상 표시. 바탕 색과 상관없이 보인다. */
@Composable
internal fun VideoMark() {
    Box(Modifier.size(PickleTheme.sizes.iconLg).background(MaterialTheme.colorScheme.surface, CircleShape), Alignment.Center) {
        Text("▶", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
    }
}

/** 채팅·작업 화면에서 연 글이 아닌 파일. 사진·동영상은 크게 보고, 나머지는 시스템 앱이 연다. */
@Composable
internal fun OutsideArtifact(a: Artifact, actions: ArchiveActions, onShowInChat: (Long) -> Unit) {
    if (a.isMedia) {
        MediaViewer(a, actions, onShowInChat, actions.onCloseViewer)
    } else {
        LaunchedEffect(a.id) {
            actions.onCloseViewer()
            actions.onOpenOutside(a)
        }
    }
}

/** 크게 보기. 사진은 원본을 그리고 동영상은 튼다. 못 그리거나 못 트는 것은 눌러 시스템 앱으로 연다. */
@Composable
private fun MediaViewer(a: Artifact, actions: ArchiveActions, onShowInChat: (Long) -> Unit, onClose: () -> Unit) {
    val library = LocalAttachments.current?.library
    var loadFailed by remember(a.id) { mutableStateOf(false) }
    val image by produceState<ImageBitmap?>(null, a.id, library) {
        value = if (a.mime.startsWith("image/") && library != null) {
            val got = library.original(a.id) as? ApiResult.Ok
            loadFailed = got == null
            got?.let { decodeImage(it.value, FULL_SIDE) }
        } else null
    }
    PickleDialog(onDismissRequest = onClose) {
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card)) {
            Row(Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.header), verticalAlignment = Alignment.CenterVertically) {
                SheetButton(PickleIcons.Close, stringResource(Res.string.artifact_close), onClose)
                Spacer(Modifier.weight(1f))
                if (NotYet.Files !in LocalNotYet.current) {
                    SheetButton(PickleIcons.Download, stringResource(Res.string.artifact_save_device)) { actions.onSave(a) }
                    SheetButton(PickleIcons.Copy, stringResource(Res.string.artifact_copy)) { actions.onCopy(a) }
                    ArtifactMore(a, actions, onShowInChat)
                }
            }
            val bitmap = image
            ScanLabel(a.scan, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
            if (bitmap != null) {
                Image(bitmap, contentDescription = null, Modifier.fillMaxWidth(), contentScale = ContentScale.Fit)
            } else {
                if (loadFailed) PhotoLoadFailed()
                if (a.mime.startsWith("video/")) VideoBox(a, actions)
                ListRow(a.name, detail = fileSubtitle(a), onClick = { actions.onOpenOutside(a) })
            }
        }
    }
}

/** 동영상을 받아 튼다. 받지 못했거나 틀 수 없으면 그렇게 알린다. 받지 못한 때는 [onFetchFailed] 도 부른다. */
@Composable
internal fun VideoBox(a: Artifact, actions: ArchiveActions, onFetchFailed: () -> Unit = {}) {
    var failed by remember(a.id) { mutableStateOf(false) }
    val path by produceState<String?>(null, a.id) {
        value = actions.onFetch(a)
        failed = value == null
        if (failed) onFetchFailed()
    }
    if (failed) return LoadFailed(Res.string.video_load_failed)
    var speed by rememberSaveable(a.id) { mutableStateOf(1f) }
    Box(Modifier.fillMaxWidth().aspectRatio(1f), contentAlignment = Alignment.Center) {
        val file = path
        if (file == null) Progress() else VideoPlayer(file, speed, { failed = true }, Modifier.fillMaxSize().testTag("video"))
    }
    val label = stringResource(Res.string.video_speed)
    FlowRow(
        Modifier.fillMaxWidth().semantics { contentDescription = label },
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs, Alignment.CenterHorizontally),
    ) {
        VIDEO_SPEEDS.forEach { s -> FilterChip(selected = s == speed, onClick = { speed = s }, label = { Text(speedLabel(s)) }) }
    }
}

internal val VIDEO_SPEEDS = listOf(0.5f, 1f, 1.25f, 1.5f, 2f)

internal fun speedLabel(speed: Float) = speed.toString().removeSuffix(".0") + "×"

@Composable
internal fun PhotoLoadFailed() = LoadFailed(Res.string.photo_load_failed)

@Composable
private fun LoadFailed(message: StringResource) {
    Text(
        stringResource(message),
        Modifier.fillMaxWidth().padding(PickleTheme.spacing.screenHorizontal),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.error,
        textAlign = TextAlign.Center,
    )
}

/** 검사하지 않았거나 위험하다고 나온 파일의 표시(명세 21 §16.5). */
@Composable
private fun scanLabel(scan: String?): String? = when (scan) {
    "clean" -> null
    "flagged" -> stringResource(Res.string.scan_flagged)
    else -> stringResource(Res.string.scan_unchecked)
}

@Composable
internal fun ScanLabel(scan: String?, modifier: Modifier = Modifier) {
    val label = scanLabel(scan) ?: return
    Text(label, modifier, style = MaterialTheme.typography.labelMedium, color = if (scan == "flagged") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 「더 보기」: 열기·공유·저장·복사·채팅에서 보기·지우기. */
@Composable
private fun ArtifactMore(a: Artifact, actions: ArchiveActions, onShowInChat: (Long) -> Unit) {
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
    val ask = rememberAskAbout(a.name)
    val save = stringResource(if (a.isMedia) Res.string.artifact_save_device else Res.string.artifact_save)
    Box {
        IconButton(onClick = { menu = true }) {
            Icon(painterResource(PickleIcons.MoreVert), stringResource(Res.string.artifact_more), Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        PickleMenu(menu, { menu = false }) {
            PickleMenuItem(stringResource(Res.string.artifact_open), { menu = false; actions.open(a) })
            ask?.let { PickleMenuItem(stringResource(Res.string.ask_about), { menu = false; it() }) }
            PickleMenuItem(stringResource(Res.string.artifact_share), { menu = false; actions.onShare(a) })
            PickleMenuItem(save, { menu = false; actions.onSave(a) })
            PickleMenuItem(stringResource(Res.string.artifact_copy), { menu = false; actions.onCopy(a) })
            val seq = a.messageSeq
            if (seq != null) PickleMenuItem(stringResource(Res.string.artifact_show_in_chat), { menu = false; onShowInChat(seq) })
            if (actions.onDelete != null) PickleMenuItem(stringResource(Res.string.artifact_delete), { menu = false; confirming = true }, danger = true)
        }
    }
}

/** 파일 한 줄(종류, 크기). 탭하면 열고, 오른쪽 「더 보기」에 나머지가 있다. */
@Composable
fun ArtifactRow(a: Artifact, actions: ArchiveActions, onShowInChat: (Long) -> Unit = {}, selected: Boolean = false, onHold: ((Artifact) -> Unit)? = null, onPick: ((Artifact) -> Unit)? = null) {
    val subtitle = listOfNotNull(fileSubtitle(a), a.source, scanLabel(a.scan)).joinToString(" · ")
    ListRow(
        a.name,
        modifier = if (selected) Modifier.background(PickleTheme.colors.surfaceRaised).semantics { this.selected = true } else Modifier,
        detail = subtitle,
        onClick = { if (onPick != null) onPick(a) else actions.open(a) },
        onLongClick = onHold?.let { { it(a) } },
        leading = {
            Icon(
                painterResource(PickleIcons.File),
                contentDescription = null,
                modifier = Modifier.size(PickleTheme.sizes.icon),
                tint = MaterialTheme.colorScheme.primary,
            )
        },
        trailing = if (NotYet.Files in LocalNotYet.current) null else ({ ArtifactMore(a, actions, onShowInChat) }),
    )
}

/** 「MD · 1.2 KB」. 채팅 파일 카드도 같은 글을 쓴다. */
@Composable
fun fileSubtitle(a: Artifact): String {
    val kind = fileKind(a.mime, a.name)
    val date = createdLabel(a.createdAt)
    return listOfNotNull(kind, formatBytes(a.size), date).joinToString(" · ")
}

/** 「표 문서」처럼. 채팅의 파일 카드도 같은 이름을 쓴다. */
@Composable
internal fun fileKind(mime: String, name: String): String = stringResource(kindOf(mime, name))

private fun kindOf(mime: String, name: String): StringResource {
    val extension = name.substringAfterLast('.', "").lowercase()
    return when {
        mime.startsWith("text/markdown") || extension == "md" -> Res.string.artifact_kind_md
        mime.startsWith("image/") -> Res.string.kind_photo
        mime.startsWith("video/") -> Res.string.kind_video
        mime.startsWith("audio/") -> Res.string.kind_audio
        mime == "application/pdf" -> Res.string.kind_pdf
        "wordprocessingml" in mime || mime == "application/msword" -> Res.string.kind_word
        "spreadsheetml" in mime || mime == "application/vnd.ms-excel" || mime == "text/csv" -> Res.string.kind_sheet
        "presentationml" in mime || mime == "application/vnd.ms-powerpoint" -> Res.string.kind_slides
        extension == "hwp" || extension == "hwpx" -> Res.string.kind_hwp
        "zip" in mime || extension == "zip" -> Res.string.kind_zip
        mime.startsWith("text/") -> Res.string.kind_text
        else -> Res.string.kind_file
    }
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
        is ViewerState.Outside -> viewer.artifact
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
                is ViewerState.Outside -> Unit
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
internal fun SheetButton(icon: DrawableResource, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick) {
        Icon(painterResource(icon), label, Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
fun ArchiveTab(archive: ArchiveState, actions: ArchiveActions, onAsk: (String) -> Unit = {}, pickleName: String? = null, onShowInChat: (Long) -> Unit = {}) {
    var sub by rememberSaveable { mutableStateOf(0) }
    LaunchedEffect(Unit) { actions.onRefresh() }
    Column(Modifier.fillMaxSize()) {
        TabTitle(Res.string.tab_archive)
        TopTabs(listOf(stringResource(Res.string.archive_artifacts), stringResource(Res.string.archive_media)), sub, { sub = it })
        Box(Modifier.weight(1f)) {
            ArchiveList(archive, actions, media = sub == 1, onShowInChat)
            ArchiveAddMenu(pickleName ?: appName(), onAsk, Modifier.align(Alignment.BottomEnd))
        }
    }
}

private const val MEDIA_COLUMNS = 3
private const val TILE_SIDE = 512
private const val FULL_SIDE = 8192
