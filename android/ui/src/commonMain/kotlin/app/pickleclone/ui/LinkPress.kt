package app.pickleclone.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import app.pickleclone.designsystem.LinkTarget
import app.pickleclone.designsystem.PickleConfirmDialog
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.findLinks
import app.pickleclone.designsystem.linkTarget
import app.pickleclone.protocol.LinkPreview
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.cancel
import app.pickleclone.ui.resources.link_blocked_body
import app.pickleclone.ui.resources.link_build_production
import app.pickleclone.ui.resources.link_build_staging
import app.pickleclone.ui.resources.link_blocked_title
import app.pickleclone.ui.resources.link_call
import app.pickleclone.ui.resources.link_call_title
import app.pickleclone.ui.resources.link_mail
import app.pickleclone.ui.resources.link_mail_title
import app.pickleclone.ui.resources.link_open
import app.pickleclone.ui.resources.link_open_title
import app.pickleclone.ui.resources.link_sms
import app.pickleclone.ui.resources.link_sms_title
import app.pickleclone.ui.resources.link_warning
import app.pickleclone.protocol.OtherBuild
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.stringResource

val LocalLinkPreviews = staticCompositionLocalOf<(suspend (messageId: String, url: String) -> LinkPreview?)?> { null }

/** 링크·번호·메일을 누르면 할 일을 묻고, 그렇다고 하면 휴대폰의 화면을 연다. */
@Composable
internal fun rememberLinkPress(): (LinkTarget) -> Unit {
    var pressed by remember { mutableStateOf<LinkTarget?>(null) }
    val uris = LocalUriHandler.current
    val close = { pressed = null }
    fun open(uri: String) {
        close()
        runCatching { uris.openUri(uri) }
    }
    val cancel = stringResource(Res.string.cancel)
    when (val target = pressed) {
        null -> {}
        is LinkTarget.Web -> PickleConfirmDialog(
            stringResource(Res.string.link_open_title), stringResource(Res.string.link_open), { open(target.url) }, close,
            message = if (target.suspicious) stringResource(Res.string.link_warning) + "\n\n" + target.address else target.address,
            dismiss = cancel, danger = target.suspicious,
        )
        is LinkTarget.Phone -> PickleConfirmDialog(stringResource(Res.string.link_sms_title), stringResource(Res.string.link_sms), { open("sms:${target.number}") }, close, message = target.number, dismiss = cancel)
        is LinkTarget.Call -> PickleConfirmDialog(stringResource(Res.string.link_call_title), stringResource(Res.string.link_call), { open("tel:${target.number}") }, close, message = target.number, dismiss = cancel)
        is LinkTarget.Mail -> PickleConfirmDialog(stringResource(Res.string.link_mail_title), stringResource(Res.string.link_mail), { open("mailto:${target.address}") }, close, message = target.address, dismiss = cancel)
        is LinkTarget.Unsupported -> PickleConfirmDialog(stringResource(Res.string.link_blocked_title), confirm = null, onConfirm = {}, onDismiss = close, message = stringResource(Res.string.link_blocked_body) + "\n\n" + target.url)
    }
    return remember { { pressed = it } }
}

/** 다른 빌드의 링크를 열었다(앱 링크·QR). 열 수 없는 링크와 같은 창으로 알린다. */
@Composable
internal fun OtherBuildDialog(other: OtherBuild, onDismiss: () -> Unit) {
    PickleConfirmDialog(stringResource(Res.string.link_blocked_title), confirm = null, onConfirm = {}, onDismiss = onDismiss, message = stringResource(other.linkNotice))
}

/** 「… 빌드의 링크예요」. */
internal val OtherBuild.linkNotice: StringResource
    get() = if (staging) Res.string.link_build_staging else Res.string.link_build_production

/** 글의 첫 웹 링크에 붙는 카드. 수상한 주소는 붙이지 않는다. */
@Composable
internal fun LinkPreviewCard(messageId: String, text: String, width: Modifier, onPress: (LinkTarget) -> Unit) {
    val load = LocalLinkPreviews.current ?: return
    val link = remember(text) {
        findLinks(text).firstNotNullOfOrNull { found -> (linkTarget(found.raw) as? LinkTarget.Web)?.takeIf { !it.suspicious && it.url.startsWith("https://") } }
    } ?: return
    val preview by produceState<Pair<LinkPreview, ImageBitmap?>?>(null, messageId, link.url) {
        value = load(messageId, link.url)?.let { it to it.image?.let { bytes -> decodeImage(bytes, PREVIEW_SIDE) } }
    }
    val (shown, image) = preview ?: return
    Surface(shape = PickleTheme.shapes.card, color = MaterialTheme.colorScheme.surfaceContainer, modifier = width.padding(top = PickleTheme.spacing.xs).clickable(role = Role.Button) { onPress(link) }) {
        Column {
            if (image != null) Image(image, contentDescription = null, Modifier.fillMaxWidth().aspectRatio(PREVIEW_RATIO), contentScale = ContentScale.Crop)
            Column(Modifier.padding(horizontal = PickleTheme.spacing.lg, vertical = PickleTheme.spacing.sm)) {
                Text(shown.title, style = PickleTheme.type.emphasis, maxLines = 2, overflow = TextOverflow.Ellipsis)
                shown.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis) }
            }
        }
    }
}

private const val PREVIEW_SIDE = 800
private const val PREVIEW_RATIO = 1.91f
