package app.pickleclone.ui

import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.TextButton
import app.pickleclone.protocol.Artifact
import app.pickleclone.ui.resources.photo_save
import app.pickleclone.ui.resources.video_save
import app.pickleclone.ui.resources.artifact_copy
import app.pickleclone.ui.resources.artifact_show_in_chat
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.PickleDialog
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleMenu
import app.pickleclone.designsystem.PickleMenuItem
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.interpreter.formatBytes
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.AttachmentNotice
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.protocol.PendingAttachment
import app.pickleclone.protocol.Thumbnail
import app.pickleclone.protocol.TrayState
import app.pickleclone.protocol.UploadPhase
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.artifact_close
import app.pickleclone.ui.resources.attach_add
import app.pickleclone.ui.resources.attach_cancel
import app.pickleclone.ui.resources.attach_connections
import app.pickleclone.ui.resources.attach_deleted
import app.pickleclone.ui.resources.attach_failed
import app.pickleclone.designsystem.FileName
import app.pickleclone.ui.resources.attach_camera
import app.pickleclone.ui.resources.attach_file
import app.pickleclone.ui.resources.attach_photo
import app.pickleclone.ui.resources.attach_remove
import app.pickleclone.ui.resources.attach_retry
import app.pickleclone.ui.resources.attach_server_full
import app.pickleclone.ui.resources.attach_storage_full
import app.pickleclone.ui.resources.attach_too_big
import app.pickleclone.ui.resources.attach_too_many
import app.pickleclone.ui.resources.attach_unreadable
import app.pickleclone.ui.resources.attach_video
import app.pickleclone.ui.resources.attach_video_too_long
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 알림이 채팅을 열 때마다 는다. */
internal val LocalChatRequests = compositionLocalOf { 0 }

/** 입력칸 왼쪽의 `+` 메뉴. */
@Composable
internal fun AttachButton(ui: AttachmentUi, tray: TrayState, enabled: Boolean = true) {
    var menu by remember { mutableStateOf(false) }
    val picker = rememberAttachmentPicker(ui.tray::add)
    val connections = LocalOpenConnections.current
    if (!tray.supported && connections == null) return
    Box {
        IconButton(onClick = { menu = true }, enabled = enabled) {
            Icon(painterResource(PickleIcons.Add), stringResource(Res.string.attach_add), Modifier.size(PickleTheme.sizes.icon), tint = if (enabled) MaterialTheme.colorScheme.onSurface else PickleTheme.colors.textOff)
        }
        PickleMenu(menu, { menu = false }) {
            if (tray.supported) {
                // 다 찼으면 고르기 대신 한도를 알린다.
                val full = tray.remaining == 0
                PickleMenuItem(stringResource(Res.string.attach_photo), { menu = false; picker.photos(tray.remaining) }, enabled = !full)
                PickleMenuItem(stringResource(Res.string.attach_camera), { menu = false; picker.camera(tray.remaining) }, enabled = !full)
                PickleMenuItem(stringResource(Res.string.attach_file), { menu = false; picker.files(tray.remaining) }, enabled = !full)
            }
            if (connections != null) PickleMenuItem(stringResource(Res.string.attach_connections), { menu = false; connections() })
        }
    }
}

/** 입력칸 위의 올리는 것들. 올리는 중에 누르면 취소, 실패한 것을 누르면 다시 올린다. */
@Composable
internal fun AttachmentTrayRow(tray: TrayState, ui: AttachmentUi, tooMany: StringResource = Res.string.attach_too_many) {
    if (tray.items.isEmpty() && tray.notice == null) return
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        if (tray.items.isNotEmpty()) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                tray.items.forEach { PendingTile(it, ui) }
            }
        }
        val error = MaterialTheme.colorScheme.error
        if (tray.items.any { it.phase == UploadPhase.Failed }) Text(stringResource(Res.string.attach_failed), style = MaterialTheme.typography.bodySmall, color = error)
        tray.notice?.let { notice ->
            val message = when (notice) {
                AttachmentNotice.TooBig -> Res.string.attach_too_big
                AttachmentNotice.TooMany -> tooMany
                AttachmentNotice.Video -> Res.string.attach_video
                AttachmentNotice.VideoTooLong -> Res.string.attach_video_too_long
                AttachmentNotice.Unreadable -> Res.string.attach_unreadable
                AttachmentNotice.StorageFull -> Res.string.attach_storage_full
                AttachmentNotice.ServerFull -> Res.string.attach_server_full
            }
            Text(stringResource(message), style = MaterialTheme.typography.bodySmall, color = error)
        }
    }
}

@Composable
private fun PendingTile(item: PendingAttachment, ui: AttachmentUi) {
    val tile = PickleTheme.sizes.avatarLg
    val preview = item.file?.preview
    val image by produceState<ImageBitmap?>(null, preview) { value = preview?.let { decodeImage(it, PREVIEW_SIDE) } }
    val failed = item.phase == UploadPhase.Failed
    val uploading = item.phase == UploadPhase.Uploading
    val action = stringResource(if (failed) Res.string.attach_retry else Res.string.attach_cancel)
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.widthIn(max = tile)) {
        Box(Modifier.size(tile)) {
        Box(
            Modifier
                .size(tile)
                .clip(PickleTheme.shapes.card)
                .background(PickleTheme.colors.surfaceRaised)
                .border(PickleTheme.sizes.divider, if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outlineVariant, PickleTheme.shapes.card)
                .clickable(enabled = failed || uploading, role = Role.Button) { if (failed) ui.tray.retry(item.id) else ui.tray.remove(item.id) }
                .semantics { contentDescription = if (failed || uploading) "${item.name}, $action" else item.name },
            contentAlignment = Alignment.Center,
        ) {
            val bitmap = image
            if (bitmap != null) Image(bitmap, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else if (!uploading && !failed) FileIcon(item.mime)
            if (uploading) {
                CircularProgressIndicator(progress = { item.progress }, modifier = Modifier.fillMaxSize().padding(PickleTheme.spacing.xs), strokeWidth = PickleTheme.sizes.progressStroke)
                Text("${(item.progress * 100).toInt()}%", style = MaterialTheme.typography.labelMedium, modifier = Modifier.background(PickleTheme.colors.surfaceRaised))
            }
            if (failed) Text(action, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.error, modifier = Modifier.background(PickleTheme.colors.surfaceRaised))
        }
        // 지우기는 그림 모서리에 붙는다. 누르는 자리는 48dp 다.
        val remove = stringResource(Res.string.attach_remove)
        Box(
            Modifier.align(Alignment.TopEnd).size(PickleTheme.sizes.touchTarget).clickable(role = Role.Button) { ui.tray.remove(item.id) },
            contentAlignment = Alignment.TopEnd,
        ) {
            Icon(
                painterResource(PickleIcons.Close),
                "${item.name}, $remove",
                Modifier.padding(PickleTheme.spacing.xs).clip(CircleShape).background(PickleTheme.colors.surfaceRaised).size(PickleTheme.sizes.iconSm),
                tint = MaterialTheme.colorScheme.onSurface,
            )
        }
        }
        if (image == null) FileName(item.name, MaterialTheme.typography.labelSmall)
    }
}

@Composable
private fun FileIcon(mime: String) {
    Icon(
        painterResource(if (mime.startsWith("image/")) PickleIcons.FileImage else PickleIcons.File),
        contentDescription = null,
        modifier = Modifier.size(PickleTheme.sizes.iconLg),
        tint = MaterialTheme.colorScheme.primary,
    )
}

/** 내 말에 붙은 것: 사진·동영상은 작은 그림 묶음, 파일은 이름과 크기의 칸. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AttachmentBubble(files: List<MessageAttachment>, seq: Long? = null) {
    val ui = LocalAttachments.current
    // 알림을 누르면 크게 보던 것을 닫는다.
    var viewing by remember(LocalChatRequests.current) { mutableStateOf<MessageAttachment?>(null) }
    val opener = ui?.let { rememberAttachmentOpener(it.library) }
    val open = confirmRisky<MessageAttachment>({ it.name }, { it.mime }) { opener?.invoke(it) }
    val fileActions = LocalFileActions.current
    val (photos, others) = files.partition { !it.deleted && (it.mime.startsWith("image/") || it.mime.startsWith("video/")) }
    Column(Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
        if (photos.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs, Alignment.End), verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs)) {
                // 동영상은 앱 안에서 튼다. 보관함 동작이 없는 자리에서만 밖에서 연다.
                photos.forEach { PhotoTile(it, ui) { if (it.mime.startsWith("video/") && fileActions == null) open(it) else viewing = it } }
            }
        }
        // 아직 보내는 중인 말은 서버의 검사 결과가 없어 표시를 두지 않는다.
        others.forEach { file -> FileCell(file, scanned = seq != null) { open(file) } }
    }
    val shown = viewing
    if (shown != null) {
        if (shown.mime.startsWith("video/")) {
            if (fileActions != null) VideoViewer(shown, fileActions, seq) { viewing = null }
        } else if (ui != null) {
            PhotoViewer(shown, ui, seq, onOpenOutside = { open(shown) }) { viewing = null }
        }
    }
}

@Composable
private fun PhotoTile(file: MessageAttachment, ui: AttachmentUi?, onView: () -> Unit) {
    // second 는 서버가 지운 파일이라고 답했는가.
    val thumb by produceState<Pair<ImageBitmap?, Boolean>>(null to false, file.artifactId, ui) {
        value = when (val t = ui?.library?.thumbnail(file.artifactId)) {
            is Thumbnail.Ready -> decodeImage(t.bytes, PREVIEW_SIDE) to false
            Thumbnail.Gone -> null to true
            else -> null to false
        }
    }
    val (bitmap, gone) = thumb
    if (gone) return FileCell(file.copy(deleted = true)) {}
    Box(
        Modifier
            .size(PickleTheme.sizes.avatarLg + PickleTheme.sizes.touchTarget)
            .clip(PickleTheme.shapes.card)
            .background(PickleTheme.colors.surfaceRaised)
            .combinedClickable(role = Role.Button, onLongClick = LocalBubbleHold.current, onClick = onView)
            .semantics { contentDescription = file.name },
        contentAlignment = Alignment.Center,
    ) {
        if (bitmap != null) Image(bitmap, contentDescription = null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        else FileIcon(file.mime)
        if (file.mime.startsWith("video/")) Text("▶", style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.primary)
    }
}

@Composable
private fun FileCell(file: MessageAttachment, scanned: Boolean = false, onOpen: () -> Unit) {
    Row(
        Modifier
            .widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
            .background(PickleTheme.colors.surfaceRaised, PickleTheme.shapes.card)
            .border(PickleTheme.sizes.divider, MaterialTheme.colorScheme.outlineVariant, PickleTheme.shapes.card)
            .combinedClickable(enabled = !file.deleted, role = Role.Button, onLongClick = LocalBubbleHold.current, onClick = onOpen)
            .heightIn(min = PickleTheme.sizes.touchTarget)
            .padding(PickleTheme.spacing.cardPadding),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FileIcon(file.mime)
        Column {
            Text(if (file.deleted) stringResource(Res.string.attach_deleted) else file.name, style = MaterialTheme.typography.titleSmall)
            Text(if (file.deleted) file.name else formatBytes(file.size), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (scanned && !file.deleted) ScanLabel(file.scan)
        }
    }
}

/** 채팅의 동영상: 보관함과 같은 재생 화면에서 틀고, 저장과 채팅에서 보기를 둔다. */
@Composable
private fun VideoViewer(file: MessageAttachment, actions: ArchiveActions, seq: Long?, onClose: () -> Unit) {
    var loadFailed by remember(file.artifactId) { mutableStateOf(false) }
    val artifact = Artifact(file.artifactId, name = file.name, mime = file.mime, size = file.size, scan = file.scan)
    val showInChat = LocalBubbleActions.current?.onOpenQuote
    PickleDialog(onDismissRequest = onClose) {
        // 낮은 화면(가로·큰 글자)에서도 저장 단추에 닿게 민다.
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card).verticalScroll(rememberScrollState())) {
            Row(Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.header), verticalAlignment = Alignment.CenterVertically) {
                SheetButton(PickleIcons.Close, stringResource(Res.string.artifact_close), onClose)
            }
            if (seq != null) ScanLabel(file.scan, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
            VideoBox(artifact, actions) { loadFailed = true }
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
                if (!loadFailed && NotYet.Files !in LocalNotYet.current) TextButton({ actions.onSave(artifact) }) { Text(stringResource(Res.string.video_save)) }
                if (seq != null && showInChat != null) TextButton({ onClose(); showInChat(seq) }) { Text(stringResource(Res.string.artifact_show_in_chat)) }
            }
        }
    }
}

/** 사진 크게 보기. 누르면 닫는다. 그릴 수 없으면 시스템에서 연다. */
@Composable
private fun PhotoViewer(file: MessageAttachment, ui: AttachmentUi, seq: Long?, onOpenOutside: () -> Unit, onClose: () -> Unit) {
    var loadFailed by remember(file.artifactId) { mutableStateOf(false) }
    val image by produceState<ImageBitmap?>(null, file.artifactId) {
        val bytes = (ui.library.original(file.artifactId) as? ApiResult.Ok)?.value
        value = bytes?.let { decodeImage(it, VIEW_SIDE) }
        if (bytes == null) {
            loadFailed = true
        } else if (value == null) {
            onOpenOutside()
            onClose()
        }
    }
    val close = stringResource(Res.string.artifact_close)
    PickleDialog(onDismissRequest = onClose) {
        Column(Modifier.fillMaxWidth()) {
            Box(Modifier.fillMaxWidth().clickable(role = Role.Button, onClickLabel = close, onClick = onClose), contentAlignment = Alignment.Center) {
                val bitmap = image
                if (bitmap != null) Image(bitmap, contentDescription = file.name, Modifier.fillMaxWidth(), contentScale = ContentScale.Fit)
                else if (loadFailed) PhotoLoadFailed()
                else CircularProgressIndicator(Modifier.size(PickleTheme.sizes.iconLg))
            }
            val actions = LocalFileActions.current
            val showInChat = LocalBubbleActions.current?.onOpenQuote
            if (actions != null && !loadFailed && NotYet.Files !in LocalNotYet.current) {
                val artifact = Artifact(file.artifactId, name = file.name, mime = file.mime, size = file.size)
                FlowRow(
                    Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.card),
                    horizontalArrangement = Arrangement.Center,
                ) {
                    TextButton({ actions.onSave(artifact) }) { Text(stringResource(Res.string.photo_save)) }
                    TextButton({ actions.onCopy(artifact) }) { Text(stringResource(Res.string.artifact_copy)) }
                    if (seq != null && showInChat != null) TextButton({ onClose(); showInChat(seq) }) { Text(stringResource(Res.string.artifact_show_in_chat)) }
                }
            }
        }
    }
}

private const val PREVIEW_SIDE = 1024
private const val VIEW_SIDE = 8192
