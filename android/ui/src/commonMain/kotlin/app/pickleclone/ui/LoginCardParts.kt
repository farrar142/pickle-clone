package app.pickleclone.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleSheet
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.vault_collapse
import app.pickleclone.ui.resources.vault_expand
import app.pickleclone.ui.resources.vault_forgot
import app.pickleclone.ui.resources.vault_forgot_id
import app.pickleclone.ui.resources.vault_no_info
import app.pickleclone.ui.resources.vault_protect_admin
import app.pickleclone.ui.resources.vault_protect_encrypted
import app.pickleclone.ui.resources.vault_protect_title
import app.pickleclone.ui.resources.vault_skip_login
import org.jetbrains.compose.resources.DrawableResource
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import kotlin.io.encoding.Base64

private const val ICON_MAX_CHARS = 24_000
private const val ICON_MAX_SIDE = 512

/** 아이콘, 제목, 주소, 접기. [collapsed] 가 null 이면 접지 못하는 카드다. */
@Composable
internal fun CardHeader(title: String, address: String?, icon: (@Composable () -> Unit)?, collapsed: Boolean?, onCollapse: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md), verticalAlignment = Alignment.CenterVertically) {
        icon?.invoke()
        Column(Modifier.weight(1f)) {
            Text(title, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
            if (address != null) Text(address, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (collapsed != null) {
            val label = stringResource(if (collapsed) Res.string.vault_expand else Res.string.vault_collapse)
            IconButton(onClick = { onCollapse(!collapsed) }, Modifier.size(PickleTheme.sizes.touchTarget)) {
                Icon(painterResource(PickleIcons.ChevronRight), label, Modifier.size(PickleTheme.sizes.iconMd).rotate(if (collapsed) 90f else -90f))
            }
        }
    }
}

/**
 * 목록의 서비스면 서버가 넘긴 파비콘([encoded], PNG 의 base64), 없거나 못 읽으면 글자 원. 목록에 없으면 지구.
 * 장식이라 읽지 않는다.
 */
@Composable
internal fun ServiceIcon(service: LoginService?, encoded: String?) {
    if (service == null) return GlyphIcon(PickleIcons.Web)
    val image by produceState<ImageBitmap?>(null, encoded) {
        val bytes = encoded?.takeIf { it.length <= ICON_MAX_CHARS }?.let { runCatching { Base64.decode(it.substringAfter("base64,")) }.getOrNull() }
        value = bytes?.let { decodeImage(it, ICON_MAX_SIDE) }
    }
    val size = Modifier.size(PickleTheme.sizes.avatar).clearAndSetSemantics {}
    image?.let { return Image(it, null, size) }
    Box(size.clip(CircleShape).background(Color(0xFF000000 or service.rgb)), Alignment.Center) {
        Text(service.name.take(1), color = Color.White, style = MaterialTheme.typography.titleSmall)
    }
}

@Composable
internal fun GlyphIcon(icon: DrawableResource) {
    Icon(painterResource(icon), null, Modifier.size(PickleTheme.sizes.avatar).padding(PickleTheme.spacing.xs), tint = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** 「로그인 정보를 모르겠어요」 펼침. */
@Composable
internal fun ForgotMenu(draft: CardDraft, actions: CardActions, requestId: String, forgetsUsername: Boolean) {
    val open = draft.menu
    val armed = LocalCardArmed.current
    val enabled = !actions.busy && armed()
    val state = stringResource(if (open) Res.string.vault_collapse else Res.string.vault_expand)
    Column {
        Row(
            Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button) { draft.menu = !open }.semantics { stateDescription = state },
            horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val color = MaterialTheme.colorScheme.primary
            Text(stringResource(Res.string.vault_no_info), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelLarge, color = color)
            Icon(painterResource(PickleIcons.ChevronRight), null, Modifier.size(PickleTheme.sizes.iconMd).rotate(if (open) -90f else 90f), tint = color)
        }
        if (open) {
            PickleButton(stringResource(Res.string.vault_forgot), { actions.dismiss(requestId, "forgot") }, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = enabled)
            if (forgetsUsername) {
                PickleButton(stringResource(Res.string.vault_forgot_id), { actions.dismiss(requestId, "forgot", "username") }, Modifier.fillMaxWidth(), ButtonKind.Outline, enabled = enabled)
            }
        }
    }
}

@Composable
internal fun SkipLogin(actions: CardActions, requestId: String) {
    val armed = LocalCardArmed.current
    PickleButton(stringResource(Res.string.vault_skip_login), { actions.dismiss(requestId) }, Modifier.fillMaxWidth(), ButtonKind.Text, enabled = !actions.busy && armed())
}

/** 맨 아래 자물쇠 한 줄. 누르면 자세히. */
@Composable
internal fun Protection(line: StringResource, vararg details: StringResource) {
    var shown by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.touchTarget).clickable(role = Role.Button) { shown = true },
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val tint = MaterialTheme.colorScheme.onSurfaceVariant
        Icon(painterResource(PickleIcons.Lock), null, Modifier.size(PickleTheme.sizes.iconMd), tint = tint)
        Text(stringResource(line), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = tint)
        Icon(painterResource(PickleIcons.ChevronRight), null, Modifier.size(PickleTheme.sizes.iconMd), tint = tint)
    }
    if (shown) {
        PickleSheet(stringResource(Res.string.vault_protect_title), { shown = false }) {
            Column(
                Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
            ) {
                for (detail in listOf(Res.string.vault_protect_encrypted) + details + Res.string.vault_protect_admin) {
                    Text(stringResource(detail), style = MaterialTheme.typography.bodyLarge)
                }
            }
        }
    }
}
