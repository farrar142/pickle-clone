package kr.co.sandcorp.pickle.ui.proactive

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDecoration
import java.util.UUID
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.ButtonKind
import kr.co.sandcorp.pickle.designsystem.EmptyView
import kr.co.sandcorp.pickle.designsystem.ErrorBox
import kr.co.sandcorp.pickle.designsystem.LoadFailed
import kr.co.sandcorp.pickle.designsystem.PickleButton
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.designsystem.ScreenHeader
import kr.co.sandcorp.pickle.designsystem.SectionTitle
import kr.co.sandcorp.pickle.designsystem.TabHeader
import kr.co.sandcorp.pickle.designsystem.Text
import kr.co.sandcorp.pickle.protocol.ApiResult
import kr.co.sandcorp.pickle.protocol.Explore
import kr.co.sandcorp.pickle.protocol.ExploreCard
import kr.co.sandcorp.pickle.protocol.ProactiveServer
import kr.co.sandcorp.pickle.protocol.dismissExplore
import kr.co.sandcorp.pickle.protocol.explore
import kr.co.sandcorp.pickle.protocol.refreshExplore
import kr.co.sandcorp.pickle.protocol.restoreExplore
import kr.co.sandcorp.pickle.protocol.startExplore

internal const val EXPLORE_READY = true

private const val UNDO_MS = 5_000L
private const val PENDING_POLL_MS = 3_000L
/** 「제안」은 최대 30초 + 모델 시간 뒤에 온다. 서버의 만드는 중 표시는 5분이면 없어진다. */
private const val PENDING_POLLS = 100

/** 서버에 둘러보기가 없다(연결 기능이 꺼진 배포·옛 서버). */
private class ExploreLoad(val explore: Explore?, val off: Boolean = false)

private suspend fun ProactiveServer.load(): ExploreLoad {
    var result = sessions.authorized { api.explore(it) }
    // 꺼진 서버의 빈 목록은 다 지운 사람의 것과 같다. 새로 고침은 꺼진 서버에서만 404 다(횟수가 남지 않았으면 만들지 않는다).
    val first = (result as? ApiResult.Ok)?.value
    if (first != null && first.cards.isEmpty() && !first.pending && first.refreshesLeft == 0) {
        result = sessions.authorized { api.refreshExplore(it) }
    }
    return result.toLoad()
}

private fun ApiResult<Explore>.toLoad(): ExploreLoad = when {
    this is ApiResult.Ok -> ExploreLoad(value)
    this is ApiResult.Failure && status == 404 -> ExploreLoad(null, off = true)
    else -> ExploreLoad(null)
}

/** 둘러보기 탭(#482). 「시작하기」를 보낸 뒤 [onOpenChat] 으로 채팅 탭에 간다. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ExploreTab(title: Int, pickleName: String, onOpenChat: () -> Unit) {
    val server = LocalProactive.current.server
    if (server == null) {
        Column(Modifier.fillMaxSize()) {
            TabHeader(stringResource(title))
            EmptyView(stringResource(R.string.explore_none), Modifier.weight(1f), hint = stringResource(R.string.explore_empty))
        }
        return
    }
    val scope = rememberCoroutineScope()
    var explore by remember { mutableStateOf<Explore?>(null) }
    var off by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var openId by remember { mutableStateOf<String?>(null) }
    var removed by remember { mutableStateOf(emptySet<String>()) }
    /** 되돌릴 수 있는 마지막 카드와 그 지우기 호출. */
    var undo by remember { mutableStateOf<Pair<String, Deferred<Boolean>>?>(null) }
    var starting by remember { mutableStateOf(false) }
    // 답을 못 받고 다시 눌러도 말이 한 번만 들어가게 카드마다 같은 값을 쓴다.
    val clientIds = remember { mutableMapOf<String, String>() }
    val loadFailed = stringResource(R.string.explore_load_failed)
    val actionFailed = stringResource(R.string.explore_failed)
    val startFailed = stringResource(R.string.explore_start_failed)

    fun apply(load: ExploreLoad) {
        off = load.off
        if (load.explore != null) explore = load.explore
        error = if (load.explore == null && !load.off) loadFailed else null
    }

    LaunchedEffect(server) { apply(server.load()) }
    LaunchedEffect(explore?.pending) {
        var polls = 0
        while (explore?.pending == true && polls++ < PENDING_POLLS) {
            delay(PENDING_POLL_MS)
            apply(server.load())
        }
    }
    LaunchedEffect(undo) {
        if (undo != null) {
            delay(UNDO_MS)
            undo = null
        }
    }

    if (off) {
        Column(Modifier.fillMaxSize()) {
            TabHeader(stringResource(title))
            EmptyView(stringResource(R.string.empty_explore), Modifier.weight(1f))
        }
        return
    }

    val cards = explore?.cards.orEmpty().filter { it.id !in removed }

    fun dismiss(card: ExploreCard) {
        error = null
        removed = removed + card.id
        val call = scope.async {
            val ok = server.sessions.authorized { server.api.dismissExplore(it, card.id) } is ApiResult.Ok
            if (!ok) {
                removed = removed - card.id
                if (undo?.first == card.id) undo = null
                error = actionFailed
            }
            ok
        }
        undo = card.id to call
    }

    fun restore(id: String, dismissal: Deferred<Boolean>) {
        undo = null
        removed = removed - id
        scope.launch {
            // 지우기보다 먼저 닿으면 되돌린 것이 다시 지워진다.
            if (!dismissal.await()) return@launch
            if (server.sessions.authorized { server.api.restoreExplore(it, id) } !is ApiResult.Ok) {
                removed = removed + id
                error = actionFailed
            }
        }
    }

    val opened = cards.firstOrNull { it.id == openId }
    if (opened != null) {
        val close = { openId = null; error = null }
        BackHandler(onBack = close)
        ExploreDetail(opened, starting, error, close) {
            starting = true
            error = null
            scope.launch {
                val clientId = clientIds.getOrPut(opened.id) { UUID.randomUUID().toString() }
                val result = server.sessions.authorized { server.api.startExplore(it, opened.id, clientId) }
                starting = false
                if (result is ApiResult.Ok) {
                    clientIds.remove(opened.id)
                    openId = null
                    onOpenChat()
                } else {
                    error = (result as? ApiResult.Failure)?.error?.message?.ifBlank { null } ?: startFailed
                }
            }
        }
        return
    }

    Column(Modifier.fillMaxSize()) {
        TabHeader(stringResource(title))
        val failed = error
        if (explore == null && failed != null) {
            LoadFailed(failed, { error = null; scope.launch { apply(server.load()) } }, Modifier.weight(1f))
            return@Column
        }
        PullToRefreshBox(
            isRefreshing = refreshing || explore?.pending == true,
            onRefresh = {
                refreshing = true
                scope.launch {
                    val result = server.sessions.authorized { server.api.refreshExplore(it) }
                    refreshing = false
                    apply(result.toLoad())
                }
            },
            modifier = Modifier.weight(1f).fillMaxWidth(),
        ) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = PickleTheme.spacing.lg)) {
                failed?.let { item { ErrorBox(it, Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)) } }
                // 당기려면 비어 있어도 목록이 있어야 한다.
                if (cards.isEmpty() && explore != null) {
                    item { EmptyView(stringResource(R.string.explore_none), Modifier.fillParentMaxSize(), hint = stringResource(R.string.explore_empty)) }
                }
                val (suggested, fixed) = cards.partition { it.group == "suggestion" }
                if (fixed.isNotEmpty()) {
                    item { SectionTitle(stringResource(if (fixed.first().group == "popular") R.string.explore_popular else R.string.explore_starter)) }
                    items(fixed, key = { it.id }) { card -> ExploreRow(card, { error = null; openId = card.id }) { dismiss(card) } }
                }
                if (suggested.isNotEmpty()) {
                    item { SectionTitle(stringResource(R.string.explore_suggestion, pickleName)) }
                    items(suggested, key = { it.id }) { card -> ExploreRow(card, { error = null; openId = card.id }) { dismiss(card) } }
                }
            }
        }
        undo?.let { (id, dismissal) ->
            Surface(
                Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm),
                shape = PickleTheme.shapes.field,
                color = MaterialTheme.colorScheme.inverseSurface,
                contentColor = MaterialTheme.colorScheme.inverseOnSurface,
            ) {
                Row(Modifier.padding(start = PickleTheme.spacing.lg), verticalAlignment = Alignment.CenterVertically) {
                    Text(stringResource(R.string.explore_removed), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.inverseOnSurface)
                    TextButton(onClick = { restore(id, dismissal) }) {
                        Text(
                            stringResource(R.string.explore_undo),
                            color = MaterialTheme.colorScheme.inversePrimary,
                            style = MaterialTheme.typography.labelLarge.copy(textDecoration = TextDecoration.Underline),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ExploreRow(card: ExploreCard, onOpen: () -> Unit, onDismiss: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        Row(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.md)) {
            Column(Modifier.weight(1f).clickable(role = Role.Button, onClick = onOpen), Arrangement.spacedBy(PickleTheme.spacing.cardGap)) {
                Text(card.title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                Text(card.body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                PickleButton(stringResource(R.string.explore_give), onOpen, Modifier.padding(top = PickleTheme.spacing.sm), ButtonKind.Outline)
            }
            IconButton(onClick = onDismiss) {
                Icon(painterResource(PickleIcons.Close), stringResource(R.string.explore_delete), Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

@Composable
private fun ExploreDetail(card: ExploreCard, starting: Boolean, error: String?, onBack: () -> Unit, onStart: () -> Unit) {
    val scroll = rememberScrollState()
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(card.title, onBack = onBack)
        ScrollLine(scroll)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(PickleTheme.spacing.screenHorizontal)) {
            Text(card.message, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        }
        Dock {
            error?.let { ErrorBox(it) }
            PickleButton(stringResource(R.string.explore_start), onStart, Modifier.fillMaxWidth(), enabled = !starting)
        }
    }
}
