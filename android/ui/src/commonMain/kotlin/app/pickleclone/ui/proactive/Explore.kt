package app.pickleclone.ui.proactive

import kotlin.uuid.Uuid
import app.pickleclone.ui.BackHandler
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
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.first
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextDecoration
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.ScreenHeader
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.TabHeader
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.Explore
import app.pickleclone.protocol.ExploreCard
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.dismissExplore
import app.pickleclone.protocol.likeExplore
import app.pickleclone.ui.LocalSwipeDelete
import app.pickleclone.designsystem.TopTabs
import app.pickleclone.ui.resources.explore_category_empty
import app.pickleclone.ui.resources.explore_go
import app.pickleclone.ui.resources.explore_like
import app.pickleclone.ui.resources.explore_tab_family
import app.pickleclone.ui.resources.explore_tab_recommended
import app.pickleclone.ui.resources.explore_tab_schedule
import app.pickleclone.ui.resources.explore_tab_shopping
import app.pickleclone.ui.resources.explore_tab_travel
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.FilterChip
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.mutableIntStateOf
import app.pickleclone.protocol.explore
import app.pickleclone.protocol.refreshExplore
import app.pickleclone.protocol.restoreExplore
import app.pickleclone.protocol.startExplore
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.empty_explore
import app.pickleclone.ui.resources.explore_delete
import app.pickleclone.ui.resources.explore_empty
import app.pickleclone.ui.resources.explore_failed
import app.pickleclone.ui.resources.explore_load_failed
import app.pickleclone.ui.resources.explore_none
import app.pickleclone.ui.resources.explore_popular
import app.pickleclone.ui.resources.explore_removed
import app.pickleclone.ui.LocalUsage
import app.pickleclone.ui.UsageBlockedLine
import app.pickleclone.ui.resources.explore_start
import app.pickleclone.ui.resources.explore_start_failed
import app.pickleclone.ui.resources.explore_starter
import app.pickleclone.ui.resources.explore_suggestion
import app.pickleclone.ui.resources.explore_undo
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import org.jetbrains.compose.resources.StringResource

internal const val EXPLORE_READY = true

/** 「추천」 다음의 분류 탭(명세 21 §16.19). */
private val CATEGORY_TABS = listOf(
    "shopping" to Res.string.explore_tab_shopping,
    "travel" to Res.string.explore_tab_travel,
    "family" to Res.string.explore_tab_family,
    "schedule" to Res.string.explore_tab_schedule,
)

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
fun ExploreTab(title: StringResource, pickleName: String, onOpenChat: () -> Unit) {
    val server = LocalProactive.current.server
    if (server == null) {
        Column(Modifier.fillMaxSize()) {
            TabHeader(stringResource(title))
            EmptyView(stringResource(Res.string.explore_none), Modifier.weight(1f), hint = stringResource(Res.string.explore_empty))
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
    var tab by rememberSaveable { mutableIntStateOf(0) }
    val blocked = LocalUsage.current?.blocked == true
    /** 서버의 답이 오기 전에 보이는 좋아요. */
    var likes by remember { mutableStateOf(emptyMap<String, Boolean>()) }
    // 답을 못 받고 다시 눌러도 말이 한 번만 들어가게 카드마다 같은 값을 쓴다.
    val clientIds = remember { mutableMapOf<String, String>() }
    val loadFailed = stringResource(Res.string.explore_load_failed)
    val actionFailed = stringResource(Res.string.explore_failed)
    val startFailed = stringResource(Res.string.explore_start_failed)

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
            EmptyView(stringResource(Res.string.empty_explore), Modifier.weight(1f))
        }
        return
    }

    val cards = explore?.cards.orEmpty().filter { it.id !in removed }
    val categoryCards = explore?.categoryCards.orEmpty().filter { it.id !in removed }

    fun start(card: ExploreCard) {
        starting = true
        error = null
        scope.launch {
            val clientId = clientIds.getOrPut(card.id) { Uuid.random().toString() }
            val result = server.sessions.authorized { server.api.startExplore(it, card.id, clientId) }
            starting = false
            if (result is ApiResult.Ok) {
                clientIds.remove(card.id)
                openId = null
                onOpenChat()
            } else {
                error = (result as? ApiResult.Failure)?.error?.message?.ifBlank { null } ?: startFailed
            }
        }
    }

    fun like(card: ExploreCard) {
        val before = likes[card.id] ?: card.liked
        error = null
        likes = likes + (card.id to !before)
        scope.launch {
            if (server.sessions.authorized { server.api.likeExplore(it, card.id, !before) } !is ApiResult.Ok) {
                likes = likes + (card.id to before)
                error = actionFailed
            }
        }
    }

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

    val opened = (cards + categoryCards).firstOrNull { it.id == openId }
    if (opened != null) {
        val close = { openId = null; error = null }
        BackHandler(onBack = close)
        ExploreDetail(opened, starting, error, close, onDelete = {
            openId = null
            dismiss(opened)
        }) { start(opened) }
        return
    }

    Column(Modifier.fillMaxSize()) {
        TabHeader(stringResource(title))
        val failed = error
        if (explore == null && failed != null) {
            LoadFailed(failed, { error = null; scope.launch { apply(server.load()) } }, Modifier.weight(1f))
            return@Column
        }
        TopTabs(listOf(stringResource(Res.string.explore_tab_recommended)) + CATEGORY_TABS.map { stringResource(it.second) }, tab, { tab = it })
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
                val row: @Composable (ExploreCard) -> Unit = { card ->
                    ExploreRow(
                        card,
                        liked = likes[card.id] ?: card.liked,
                        startable = !starting && !blocked,
                        onOpen = { error = null; openId = card.id },
                        onStart = { start(card) },
                        onLike = { like(card) },
                        onDismiss = { dismiss(card) },
                    )
                }
                if (blocked) item { Box(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) { UsageBlockedLine() } }
                val category = CATEGORY_TABS.getOrNull(tab - 1)?.first
                val shown = if (category == null) cards else (categoryCards + cards).filter { it.category == category }
                // 당기려면 비어 있어도 목록이 있어야 한다.
                if (shown.isEmpty() && explore != null) {
                    item {
                        if (category == null) EmptyView(stringResource(Res.string.explore_none), Modifier.fillParentMaxSize(), hint = stringResource(Res.string.explore_empty))
                        else EmptyView(stringResource(Res.string.explore_category_empty), Modifier.fillParentMaxSize())
                    }
                }
                val (suggested, fixed) = shown.partition { it.group == "suggestion" }
                if (fixed.isNotEmpty()) {
                    if (category == null) item { SectionTitle(stringResource(if (fixed.first().group == "popular") Res.string.explore_popular else Res.string.explore_starter)) }
                    items(fixed, key = { it.id }) { row(it) }
                }
                if (suggested.isNotEmpty()) {
                    item { SectionTitle(stringResource(Res.string.explore_suggestion, pickleName)) }
                    items(suggested, key = { it.id }) { row(it) }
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
                    Text(stringResource(Res.string.explore_removed), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.inverseOnSurface)
                    TextButton(onClick = { restore(id, dismissal) }) {
                        Text(
                            stringResource(Res.string.explore_undo),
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
private fun ExploreRow(card: ExploreCard, liked: Boolean, startable: Boolean, onOpen: () -> Unit, onStart: () -> Unit, onLike: () -> Unit, onDismiss: () -> Unit) {
    val content: @Composable () -> Unit = {
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
            Row(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.md)) {
                Column(Modifier.weight(1f), Arrangement.spacedBy(PickleTheme.spacing.cardGap)) {
                    Column(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onOpen), Arrangement.spacedBy(PickleTheme.spacing.cardGap)) {
                        Text(card.title, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurface)
                        Text(card.body, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Row(Modifier.padding(top = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.sm), Alignment.CenterVertically) {
                        PickleButton(stringResource(Res.string.explore_go), onStart, kind = ButtonKind.Outline, enabled = startable)
                        if (card.group == "suggestion") FilterChip(selected = liked, onClick = onLike, label = { Text(stringResource(Res.string.explore_like)) })
                    }
                }
                IconButton(onClick = onDismiss) {
                    Icon(painterResource(PickleIcons.Close), stringResource(Res.string.explore_delete), Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
    if (!LocalSwipeDelete.current) return content()
    val swipe = rememberSwipeToDismissBoxState()
    LaunchedEffect(swipe) {
        snapshotFlow { swipe.currentValue }.first { it == SwipeToDismissBoxValue.EndToStart }
        // 되돌린 줄이 밀린 채로 돌아오지 않게 먼저 제자리에 둔다.
        // 밀기가 끝나 가는 중이면 끊길 수 있다.
        try {
            swipe.snapTo(SwipeToDismissBoxValue.Settled)
        } finally {
            onDismiss()
        }
    }
    SwipeToDismissBox(
        swipe,
        backgroundContent = {
            Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.errorContainer).padding(horizontal = PickleTheme.spacing.screenHorizontal), Alignment.CenterEnd) {
                Icon(painterResource(PickleIcons.Delete), null, Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onErrorContainer)
            }
        },
        enableDismissFromStartToEnd = false,
    ) { content() }
}

@Composable
private fun ExploreDetail(card: ExploreCard, starting: Boolean, error: String?, onBack: () -> Unit, onDelete: () -> Unit, onStart: () -> Unit) {
    val scroll = rememberScrollState()
    Column(Modifier.fillMaxSize()) {
        ScreenHeader(card.title, onBack = onBack, actions = {
            IconButton(onClick = onDelete) {
                Icon(painterResource(PickleIcons.Delete), stringResource(Res.string.explore_delete), Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        })
        ScrollLine(scroll)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).padding(PickleTheme.spacing.screenHorizontal)) {
            Text(card.message, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
        }
        Dock {
            error?.let { ErrorBox(it) }
            UsageBlockedLine()
            PickleButton(stringResource(Res.string.explore_start), onStart, Modifier.fillMaxWidth(), enabled = !starting && LocalUsage.current?.blocked != true)
        }
    }
}
