package app.pickleclone.ui.peer

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CreatedInviteLink
import app.pickleclone.protocol.InviteLinks
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.contact_copy
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.invite_link_create
import app.pickleclone.ui.resources.invite_link_failed
import app.pickleclone.ui.resources.invite_link_limit
import app.pickleclone.ui.resources.invite_link_new
import app.pickleclone.ui.resources.invite_link_none
import app.pickleclone.ui.resources.invite_link_remaining
import app.pickleclone.ui.resources.invite_link_revoke
import app.pickleclone.ui.resources.invite_link_share_again
import app.pickleclone.ui.resources.invite_link_too_new
import app.pickleclone.ui.resources.invite_link_until
import app.pickleclone.ui.resources.list_failed
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val DAY = DateTimeFormatter.ofPattern("M월 d일")

/**
 * 「초대 링크 만들기」: 만들자마자 공유한다. 코드는 이때만 내려온다(명세 05 §12).
 * 방금 만든 링크는 이 화면에 있는 동안만 들고 있다(기기에 저장하지 않는다).
 */
@Composable
fun InviteLinkButton(
    ui: ContactsUi,
    modifier: Modifier = Modifier,
    links: Loader<InviteLinks> = rememberLoad(Unit) { ui.service.inviteLinks() },
    /** 말풍선 아래에서는 글자 버튼, 초대 링크 화면에서는 목록 아래 버튼이다. */
    asLink: Boolean = false,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf<String?>(null) }
    val fallback = stringResource(Res.string.invite_link_failed)
    var created by remember { mutableStateOf<CreatedInviteLink?>(null) }
    val blocked = when (links.value?.blockedReason) {
        "invite_too_new" -> Res.string.invite_link_too_new
        "invite_limit" -> Res.string.invite_link_limit
        else -> null
    }
    Column(modifier) {
        val create = stringResource(Res.string.invite_link_create)
        val enabled = !busy && blocked == null && links.state !is Load.Loading
        val onCreate: () -> Unit = {
            busy = true
            failed = null
            scope.launch {
                when (val r = ui.service.createInviteLink()) {
                    is ApiResult.Ok -> {
                        created = r.value
                        share(context, r.value.url)
                        links.reload()
                    }
                    // 한도·30일 제한은 서버의 문구를 그대로 보인다.
                    is ApiResult.Failure -> failed = r.error?.message?.takeIf { r.status == 403 || r.status == 409 } ?: fallback
                    is ApiResult.NetworkError -> failed = fallback
                }
                busy = false
            }
        }
        if (asLink) PickleButton(create, onCreate, kind = ButtonKind.Text, enabled = enabled) else AddButton(create, onCreate, enabled = enabled)
        val side = if (asLink) Modifier else Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)
        blocked?.let {
            Text(
                stringResource(it), side.fillMaxWidth(), textAlign = if (asLink) TextAlign.Start else TextAlign.Center,
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        failed?.let { ErrorBox(it, side) }
        // 취소한 링크는 다시 내놓지 않는다.
        created?.takeIf { c -> links.value?.items.orEmpty().none { it.id == c.id && it.status != "active" } }?.let { link ->
            if (!asLink) SectionTitle(stringResource(Res.string.invite_link_new))
            Row(side.fillMaxWidth().padding(top = PickleTheme.spacing.sm), horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                PickleButton(stringResource(Res.string.invite_link_share_again), { share(context, link.url) }, Modifier.weight(1f), ButtonKind.Outline)
                PickleButton(stringResource(Res.string.contact_copy), { copy(context, link.url) }, Modifier.weight(1f), ButtonKind.Outline)
            }
        }
    }
}

/** 살아 있는 초대 링크와 「취소」. */
@Composable
internal fun InviteLinksPage(ui: ContactsUi) {
    val scope = rememberCoroutineScope()
    val loader = rememberLoad<InviteLinks>(Unit) { ui.service.inviteLinks() }
    var revokeFailed by remember { mutableStateOf(false) }
    LoadContent(loader, Res.string.list_failed) { links ->
        val active = links.items.filter { it.status == "active" }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = PickleTheme.spacing.md)) {
            Text(
                stringResource(Res.string.invite_link_remaining, links.remaining),
                Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (revokeFailed) ErrorBox(stringResource(Res.string.error_save_failed), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
            if (active.isEmpty()) {
                Text(
                    stringResource(Res.string.invite_link_none),
                    Modifier.fillMaxWidth().padding(PickleTheme.spacing.xxl),
                    textAlign = TextAlign.Center,
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            for (link in active) {
                val until = DAY.format(Instant.parse(link.expiresAt).atZone(ZoneId.systemDefault()))
                ListRow(stringResource(Res.string.invite_link_until, until), trailing = {
                    PickleButton(
                        stringResource(Res.string.invite_link_revoke),
                        {
                            scope.launch {
                                revokeFailed = ui.service.revokeInviteLink(link.id) !is ApiResult.Ok
                                loader.reload()
                            }
                        },
                        kind = ButtonKind.TextDanger,
                    )
                })
            }
            InviteLinkButton(ui, links = loader)
        }
    }
}
