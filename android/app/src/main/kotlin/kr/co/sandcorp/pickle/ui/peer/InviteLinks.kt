package kr.co.sandcorp.pickle.ui.peer

import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.PickleButton
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.CreatedInviteLink
import kr.co.sandcorp.pickle.protocol.InviteLinks
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val DAY = DateTimeFormatter.ofPattern("M월 d일")

/**
 * 「초대 링크 만들기」: 만들자마자 공유한다. 코드는 이때만 내려온다(명세 05 §12).
 * 방금 만든 링크는 이 화면에 있는 동안만 들고 있다(기기에 저장하지 않는다).
 */
@Composable
internal fun InviteLinkButton(
    ui: ContactsUi,
    modifier: Modifier = Modifier,
    links: Loader<InviteLinks> = rememberLoad(Unit) { ui.service.inviteLinks() },
    /** 말풍선 아래에서는 글자 버튼이다. */
    asLink: Boolean = false,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf<String?>(null) }
    val fallback = stringResource(R.string.invite_link_failed)
    var created by remember { mutableStateOf<CreatedInviteLink?>(null) }
    val blocked = when (links.value?.blockedReason) {
        "invite_too_new" -> R.string.invite_link_too_new
        "invite_limit" -> R.string.invite_link_limit
        else -> null
    }
    Column(modifier) {
        val create: () -> Unit = {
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
        val canCreate = !busy && blocked == null && links.state !is Load.Loading
        val label = stringResource(R.string.invite_link_create)
        if (asLink) {
            PickleButton(label, create, kind = ButtonKind.Text, enabled = canCreate)
        } else {
            Button(onClick = create, enabled = canCreate, modifier = Modifier.fillMaxWidth()) { Text(label) }
        }
        blocked?.let { Note(stringResource(it)) }
        failed?.let { ErrorText(it) }
        // 취소한 링크는 다시 내놓지 않는다.
        created?.takeIf { c -> links.value?.items.orEmpty().none { it.id == c.id && it.status != "active" } }?.let { link ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { share(context, link.url) }) { Text(stringResource(R.string.invite_link_share_again)) }
                TextButton(onClick = { copy(context, link.url) }) { Text(stringResource(R.string.contact_copy)) }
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
    Column(Modifier.fillMaxSize()) {
        InviteLinkButton(ui, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal), loader)
        if (revokeFailed) ErrorText(stringResource(R.string.error_save_failed))
        LoadContent(loader, R.string.list_failed) { links ->
            Column {
                Note(stringResource(R.string.invite_link_remaining, links.remaining), Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal))
                LazyColumn(Modifier.fillMaxSize()) {
                    items(links.items.filter { it.status == "active" }, key = { it.id }) { link ->
                        val until = DAY.format(Instant.parse(link.expiresAt).atZone(ZoneId.systemDefault()))
                        PeerRow(stringResource(R.string.invite_link_until, until)) {
                            TextButton(onClick = {
                                scope.launch {
                                    revokeFailed = ui.service.revokeInviteLink(link.id) !is ApiResult.Ok
                                    loader.reload()
                                }
                            }) { Text(stringResource(R.string.invite_link_revoke)) }
                        }
                    }
                }
            }
        }
    }
}
