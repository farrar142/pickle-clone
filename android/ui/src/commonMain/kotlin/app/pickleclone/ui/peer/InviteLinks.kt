package app.pickleclone.ui.peer

import app.pickleclone.ui.monthDay
import app.pickleclone.ui.localOf
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.CreatedInviteLink
import app.pickleclone.protocol.InviteLinks
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.invite_card_title
import app.pickleclone.ui.resources.invite_copied
import app.pickleclone.ui.resources.invite_copy_link
import app.pickleclone.ui.resources.invite_message
import app.pickleclone.ui.resources.invite_kakao
import app.pickleclone.ui.resources.invite_line
import app.pickleclone.ui.resources.invite_messenger
import app.pickleclone.ui.resources.invite_sms
import app.pickleclone.ui.resources.invite_threads
import app.pickleclone.ui.resources.error_save_failed
import app.pickleclone.ui.resources.invite_link_create
import app.pickleclone.ui.resources.invite_link_failed
import app.pickleclone.ui.resources.invite_link_limit
import app.pickleclone.ui.resources.invite_link_new
import app.pickleclone.ui.resources.invite_link_no_expiry
import app.pickleclone.ui.resources.invite_link_none
import app.pickleclone.ui.resources.invite_link_remaining
import app.pickleclone.ui.resources.invite_link_revoke
import app.pickleclone.ui.resources.invite_link_until
import app.pickleclone.ui.resources.list_failed
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource


/**
 * 「초대 링크 만들기」: 만들면 초대 카드와 보낼 곳(메신저·문자·링크)을 보인다. 코드는 이때만 내려온다(명세 05 §12).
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
    val out = rememberShareOut()
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf<String?>(null) }
    val fallback = stringResource(Res.string.invite_link_failed)
    var created by remember { mutableStateOf<CreatedInviteLink?>(null) }
    val blocked = Res.string.invite_link_limit.takeIf { links.value?.blockedReason == "invite_limit" }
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
                        links.reload()
                    }
                    // 한도는 서버의 문구를 그대로 보인다.
                    is ApiResult.Failure -> failed = r.error?.message?.takeIf { r.status == 409 } ?: fallback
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
            // 초대 링크 화면에서는 구분선 없이 단추 바로 아래에 이름을 붙인다.
            if (!asLink) Text(stringResource(Res.string.invite_link_new), side.fillMaxWidth(), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurface)
            InviteShare(out, link.url, side)
        }
    }
}

private const val COPIED_MILLIS = 2_000L

/** 초대 카드와 그것을 보내는 단추. 카드는 보이는 그대로 그림이 된다. */
@Composable
private fun InviteShare(out: ShareOut, url: String, modifier: Modifier) {
    val scope = rememberCoroutineScope()
    val layer = rememberGraphicsLayer()
    val message = stringResource(Res.string.invite_message, url)
    val title = stringResource(Res.string.invite_card_title)
    // 그림을 못 만들면 null 을 넘겨 말만 보낸다.
    fun withCard(send: (ImageBitmap?) -> Unit) {
        scope.launch {
            val card = try {
                layer.toImageBitmap()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                null
            }
            send(card)
        }
    }
    Column(modifier.fillMaxWidth().padding(top = PickleTheme.spacing.sm), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(
            Modifier
                .drawWithContent {
                    layer.record { this@drawWithContent.drawContent() }
                    drawLayer(layer)
                }
                .background(MaterialTheme.colorScheme.surfaceVariant)
                .padding(PickleTheme.spacing.xl),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
            QrImage(url, title)
        }
        FlowRow(
            Modifier.padding(top = PickleTheme.spacing.sm),
            horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm, Alignment.CenterHorizontally),
            verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
        ) {
            for (app in out.apps) {
                val name = when (app) {
                    InviteApp.KakaoTalk -> Res.string.invite_kakao
                    InviteApp.Line -> Res.string.invite_line
                    InviteApp.Threads -> Res.string.invite_threads
                }
                PickleButton(stringResource(name), { withCard { out.send(app, it, message) } }, kind = ButtonKind.Outline)
            }
            PickleButton(stringResource(Res.string.invite_messenger), { withCard { out.invite(it, message) } }, kind = ButtonKind.Outline)
            PickleButton(stringResource(Res.string.invite_sms), { out.sms(message) }, kind = ButtonKind.Outline)
            // 누른 것이 보이게 잠깐 이름을 바꾼다.
            var copied by remember { mutableIntStateOf(0) }
            var shown by remember { mutableStateOf(false) }
            LaunchedEffect(copied) {
                if (copied == 0) return@LaunchedEffect
                shown = true
                delay(COPIED_MILLIS)
                shown = false
            }
            PickleButton(stringResource(if (shown) Res.string.invite_copied else Res.string.invite_copy_link), {
                out.copy(url)
                copied++
            }, kind = ButtonKind.Outline)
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
                val until = localOf(link.expiresAt)?.date?.monthDay()
                ListRow(until?.let { stringResource(Res.string.invite_link_until, it) } ?: stringResource(Res.string.invite_link_no_expiry), trailing = {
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
