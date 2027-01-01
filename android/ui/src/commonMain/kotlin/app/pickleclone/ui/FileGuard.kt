package app.pickleclone.ui

import org.jetbrains.compose.resources.StringResource
import app.pickleclone.ui.resources.video_saved
import app.pickleclone.ui.resources.video_save_failed
import app.pickleclone.ui.resources.artifact_saved
import app.pickleclone.ui.resources.artifact_save_failed
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.protocol.Artifact
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.file_open_confirm
import app.pickleclone.ui.resources.file_open_message
import app.pickleclone.ui.resources.file_open_title
import app.pickleclone.ui.resources.file_save_denied
import app.pickleclone.ui.resources.file_save_denied_hint
import app.pickleclone.ui.resources.file_save_denied_settings
import org.jetbrains.compose.resources.stringResource

/** 열면 무언가 실행하거나 설치할 수 있는 형식. */
private val RISKY_EXTENSIONS = setOf(
    "apk", "apks", "aab", "ipa", "exe", "msi", "com", "scr", "bat", "cmd", "ps1", "vbs", "js", "jar", "sh", "command", "py",
    "dmg", "pkg", "deb", "rpm", "mobileconfig", "docm", "xlsm", "pptm", "zip", "7z", "rar", "iso", "img", "lnk", "htm", "html", "svg",
)
private val RISKY_MIMES = setOf(
    "application/vnd.android.package-archive", "application/x-msdownload", "application/x-sh", "application/zip",
    "application/x-apple-diskimage", "image/svg+xml",
)

fun isRiskyFile(name: String, mime: String): Boolean = name.trimEnd('.', ' ').substringAfterLast('.', "").lowercase() in RISKY_EXTENSIONS || mime in RISKY_MIMES

/** [open] 앞에 위험할 수 있는 형식이면 한 번 묻는다. */
@Composable
internal fun <T> confirmRisky(nameOf: (T) -> String, mimeOf: (T) -> String, open: (T) -> Unit): (T) -> Unit {
    var asking by remember { mutableStateOf<T?>(null) }
    val current by rememberUpdatedState(open)
    asking?.let { item ->
        PickleConfirmDialog(
            stringResource(Res.string.file_open_title, nameOf(item)),
            confirm = stringResource(Res.string.file_open_confirm),
            onConfirm = { asking = null; current(item) },
            onDismiss = { asking = null },
            message = stringResource(Res.string.file_open_message),
        )
    }
    return remember { { item: T -> if (isRiskyFile(nameOf(item), mimeOf(item))) asking = item else current(item) } }
}

/** 시스템 앱으로 여는 길에 확인을 끼운 것. */
@Composable
internal fun ArchiveActions.confirmingRisky(): ArchiveActions {
    val outside = confirmRisky<Artifact>({ it.name }, { it.mime }, onOpenOutside)
    return ArchiveActions(onRefresh, onLoadMore, onOpen, onCloseViewer, onSave, onShare, onDelete, onOpenLink, outside, onCopy, onForgetExports, onFetch)
}

/** 권한이 없어 저장하지 못했을 때 설정으로 안내한다. */
@Composable
internal fun SaveDeniedDialog(onOpenSettings: () -> Unit, onDismiss: () -> Unit) {
    PickleConfirmDialog(
        stringResource(Res.string.file_save_denied),
        confirm = stringResource(Res.string.file_save_denied_settings),
        onConfirm = { onDismiss(); onOpenSettings() },
        onDismiss = onDismiss,
        message = stringResource(Res.string.file_save_denied_hint),
    )
}

/** 저장이 끝난 뒤 알리는 말. 동영상은 동영상이라고 말한다. */
fun savedNotice(a: Artifact, ok: Boolean): StringResource = when {
    a.mime.startsWith("video/") -> if (ok) Res.string.video_saved else Res.string.video_save_failed
    else -> if (ok) Res.string.artifact_saved else Res.string.artifact_save_failed
}
