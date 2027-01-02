package app.pickleclone.ui.proactive

import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import app.pickleclone.designsystem.AddButton
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.Chevron
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleField
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ConnectCatalogService
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_access_off
import app.pickleclone.ui.resources.connect_access_on
import app.pickleclone.ui.resources.connect_add
import app.pickleclone.ui.resources.connect_catalog_failed
import app.pickleclone.ui.resources.connect_category_all
import app.pickleclone.ui.resources.connect_category_culture
import app.pickleclone.ui.resources.connect_category_finance
import app.pickleclone.ui.resources.connect_category_food
import app.pickleclone.ui.resources.connect_category_health
import app.pickleclone.ui.resources.connect_category_living
import app.pickleclone.ui.resources.connect_category_shopping
import app.pickleclone.ui.resources.connect_category_travel
import app.pickleclone.ui.resources.connect_category_work
import app.pickleclone.ui.resources.connect_footer_body
import app.pickleclone.ui.resources.connect_footer_title
import app.pickleclone.ui.resources.connect_protected
import app.pickleclone.ui.resources.connect_protected_detail
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.connect_search
import app.pickleclone.ui.resources.connect_see_all
import app.pickleclone.ui.resources.connect_status_connected
import app.pickleclone.ui.resources.connect_title
import app.pickleclone.ui.resources.connections_empty
import app.pickleclone.ui.resources.mcp_failed
import app.pickleclone.ui.resources.mcp_user_add
import app.pickleclone.ui.resources.mcp_user_connect_say
import app.pickleclone.ui.resources.mcp_user_say
import app.pickleclone.ui.resources.my_connected_apps
import app.pickleclone.ui.resources.vault_load_failed
import app.pickleclone.ui.subjectParticle
import app.pickleclone.vault.Vault
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.StringResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource

/** 갈래와 거르기 단추의 차례(명세 25 §4). */
private val CATEGORIES = listOf(
    "travel" to Res.string.connect_category_travel,
    "food" to Res.string.connect_category_food,
    "shopping" to Res.string.connect_category_shopping,
    "finance" to Res.string.connect_category_finance,
    "living" to Res.string.connect_category_living,
    "health" to Res.string.connect_category_health,
    "culture" to Res.string.connect_category_culture,
    "work" to Res.string.connect_category_work,
)

/** 「전체 보기」 앞에 보이는 서비스의 수. */
private const val PREVIEW = 3

/** 「연결된 앱 및 서비스」 줄에 보이는 아이콘의 수. */
private const val SUMMARY_ICONS = 5

private fun ConnectCatalogService.matches(query: String) =
    name.found(query) || tagline.found(query) || provider?.found(query) == true || domain?.found(query) == true

/**
 * `connectCatalog` 가 참일 때의 연결 화면(명세 25 §4). [onOpen] 은 안쪽 화면을 연다.
 * [query]·[filter]·[state] 는 안쪽 화면에서 돌아와도 남도록 부르는 쪽이 갖는다. [below] 는 아래에 두는 지금의 구획이다.
 */
@Composable
internal fun ConnectCatalogScreen(
    hub: ConnectHub,
    vault: Vault,
    pickleName: String,
    query: String,
    onQuery: (String) -> Unit,
    filter: String?,
    onFilter: (String?) -> Unit,
    state: LazyListState,
    onAccessLog: () -> Unit,
    onOpen: (String) -> Unit,
    naverReady: Boolean = NAVER_CONNECT_READY,
    below: LazyListScope.() -> Unit,
) {
    val server = LocalProactive.current.server
    val scope = rememberCoroutineScope()
    val wanted = query.trim()
    val searching = wanted.isNotEmpty()
    val all = hub.connected()
    val connected = all.filter { it.name.found(wanted) || it.detail.found(wanted) }
    val services = hub.services.orEmpty()
    val categories = CATEGORIES.filter { (id, _) -> services.any { it.category == id } }
    val picked = filter?.takeIf { id -> categories.any { it.first == id } }
    val shown = categories.mapNotNull { (id, title) ->
        val rows = services.filter { it.category == id && (!searching || it.matches(wanted)) }
        when {
            rows.isEmpty() || (!searching && picked != null && picked != id) -> null
            else -> Triple(id, title, rows)
        }
    }
    val newRows = newConnectRows(hub.connections?.available.orEmpty(), naverReady, onOpen = onOpen).filter { it.name.found(wanted) }
    val say = LocalSayInChat.current.takeIf { hub.mcpUserServers }
    val listed = hub.services != null || hub.catalogFailed
    val nowhere = searching && listed && hub.connectedKnown && connected.isEmpty() && shown.isEmpty() && newRows.isEmpty() && hub.mcp.orEmpty().none { it.name.found(wanted) }
    var turningOn by remember { mutableStateOf(false) }
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm)

    LazyColumn(Modifier.fillMaxSize(), state) {
        item("search") { PickleField(query, onQuery, stringResource(Res.string.connect_search), side) }
        item("protected") { ProtectedBox(onAccessLog) }
        if (hub.accessOff) item("access-off") {
            Column(side, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                ErrorBox(stringResource(Res.string.connect_access_off))
                PickleButton(
                    stringResource(Res.string.connect_access_on),
                    {
                        turningOn = true
                        scope.launch {
                            hub.turnOnAccess()
                            turningOn = false
                        }
                    },
                    Modifier.fillMaxWidth(),
                    ButtonKind.Outline,
                    !turningOn,
                )
            }
        }
        if (!searching && categories.isNotEmpty()) item("filter") {
            CategoryChips(categories, picked, onFilter)
        }
        item("connected-title") { SectionTitle(stringResource(Res.string.my_connected_apps)) }
        if (!hub.connectedKnown) {
            // 다 받기 전에는 「나의 피클」처럼 개수 없는 줄이다.
            item("connected-summary") { ConnectedSummary(hub, null) { onOpen(LINKED_PAGE) } }
            if (hub.settled) item("connected-failed") { ConnectionsFailed(hub::retry, side) }
        } else if (all.isNotEmpty()) {
            item("connected-summary") { ConnectedSummary(hub, all) { onOpen(LINKED_PAGE) } }
        } else {
            item("connected-empty") {
                Text(stringResource(Res.string.connections_empty), side, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (searching) items(connected, key = { "match:${it.link.kind}:${it.link.id}" }) { row -> ConnectedListRow(hub, row) { onOpen(pageOf(row.link)) } }
        if (hub.services == null && hub.catalogFailed) item("catalog-failed") {
            Column(side, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                ErrorBox(stringResource(Res.string.connect_catalog_failed))
                PickleButton(stringResource(Res.string.connect_retry), hub::refresh, Modifier.fillMaxWidth(), ButtonKind.Outline)
            }
        }
        for ((category, title, rows) in shown) {
            item("title:$category") { SectionTitle(stringResource(title)) }
            val whole = searching || picked != null
            items(if (whole) rows else rows.take(PREVIEW), key = { "service:${it.id}" }) { service -> ServiceRow(hub, service, onOpen) }
            if (!whole && rows.size > PREVIEW) item("all:$category") {
                Box(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.sm), Alignment.CenterEnd) {
                    PickleButton(
                        stringResource(Res.string.connect_see_all),
                        {
                            onFilter(category)
                            scope.launch { state.scrollToItem(0) }
                        },
                        Modifier.testTag("see-all:$category"),
                        ButtonKind.Text,
                    )
                }
            }
        }
        if (newRows.isNotEmpty()) {
            item("new-title") { SectionTitle(stringResource(Res.string.connect_title)) }
            items(newRows, key = { "new:${it.name}" }) { row -> NewConnectRow(row) }
        }
        item("others") { McpSection(vault, query, onChanged = hub::refresh, known = hub.mcp.orEmpty()) }
        if (nowhere && server != null) item("nowhere") {
            Column(Modifier.fillMaxWidth()) {
                if (say != null) {
                    val words = stringResource(Res.string.mcp_user_say, wanted)
                    ListRow(stringResource(Res.string.mcp_user_add, wanted), onClick = { say(words) })
                }
                if (hub.connectRequests) RequestRow(server, wanted)
            }
        }
        if (say != null) item("footer") { Footer(pickleName, say) }
        below()
    }
}

/** 「암호화로 보호 중이에요」 칸. 누르면 접근 기록이다. */
@Composable
private fun ProtectedBox(onClick: () -> Unit) {
    ListRow(
        stringResource(Res.string.connect_protected),
        detail = stringResource(Res.string.connect_protected_detail),
        onClick = onClick,
        leading = { Icon(painterResource(PickleIcons.Lock), null, Modifier.size(PickleTheme.sizes.iconMd), tint = MaterialTheme.colorScheme.primary) },
        trailing = { Chevron() },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CategoryChips(categories: List<Pair<String, StringResource>>, picked: String?, onPick: (String?) -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        FilterChip(picked == null, { onPick(null) }, { Text(stringResource(Res.string.connect_category_all)) }, Modifier.testTag("category:all"))
        for ((id, label) in categories) {
            FilterChip(picked == id, { onPick(id) }, { Text(stringResource(label)) }, Modifier.testTag("category:$id"))
        }
    }
}

/** 연결 목록을 못 받았을 때의 오류와 「다시 시도」. */
@Composable
internal fun ConnectionsFailed(onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Column(modifier, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        ErrorBox(stringResource(Res.string.vault_load_failed))
        PickleButton(stringResource(Res.string.connect_retry), onRetry, Modifier.fillMaxWidth(), ButtonKind.Outline)
    }
}

/** 「연결됨」 한 줄: 연결된 것의 아이콘 다섯까지와 개수. [rows] 가 null 이면 둘 다 없다. */
@Composable
private fun ConnectedSummary(hub: ConnectHub, rows: List<ConnectedRow>?, onClick: () -> Unit) {
    ListRow(
        stringResource(Res.string.connect_status_connected),
        modifier = Modifier.testTag("connected-summary"),
        onClick = onClick,
        trailing = {
            Row(horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs), verticalAlignment = Alignment.CenterVertically) {
                if (rows != null) {
                    ConnectedIcons(hub, rows)
                    Text(rows.size.toString(), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Chevron()
            }
        },
    )
}

/** 「연결된 앱 및 서비스」와 「나의 피클」이 같이 보이는 아이콘 다섯까지. */
@Composable
private fun ConnectedIcons(hub: ConnectHub, rows: List<ConnectedRow>) {
    for (row in rows.take(SUMMARY_ICONS)) CatalogIcon(hub, row.service, row.name, Modifier.size(PickleTheme.sizes.avatarSm))
}

/**
 * 「나의 피클」의 연결 칸(명세 25 §6): 제목 옆 개수, 아래에 아이콘 다섯까지와 + 단추.
 * 제목과 + 는 [onConnect], 아이콘 묶음은 [onLinked] 다. 연결이 없으면 개수 없이 + 만 있다.
 */
@Composable
internal fun MyConnectedApps(hub: ConnectHub, onConnect: () -> Unit, onLinked: () -> Unit) {
    val rows = hub.connected()
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)) {
        Row(
            Modifier.fillMaxWidth().testTag("my-connected-title").clickable(role = Role.Button, onClick = onConnect).heightIn(min = PickleTheme.sizes.touchTarget),
            horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(stringResource(Res.string.my_connected_apps), color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.bodyLarge)
            if (rows.isNotEmpty()) Text(rows.size.toString(), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge)
        }
        Row(
            Modifier.fillMaxWidth().padding(bottom = PickleTheme.spacing.sm),
            horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (rows.isNotEmpty()) {
                val label = stringResource(Res.string.connect_status_connected)
                Row(
                    Modifier.testTag("my-connected-icons").clickable(role = Role.Button, onClick = onLinked)
                        .semantics { contentDescription = label }.heightIn(min = PickleTheme.sizes.touchTarget),
                    horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) { ConnectedIcons(hub, rows) }
            }
            IconButton(onConnect) {
                Icon(painterResource(PickleIcons.Add), stringResource(Res.string.connect_add), Modifier.size(PickleTheme.sizes.iconMd), tint = MaterialTheme.colorScheme.primary)
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
    }
}

/** 연결된 것 한 줄. */
@Composable
private fun ConnectedListRow(hub: ConnectHub, row: ConnectedRow, onClick: () -> Unit) {
    ListRow(
        row.name,
        detail = listOfNotNull(row.detail.ifEmpty { null }, row.status?.let { stringResource(it) }).joinToString(" · "),
        onClick = onClick,
        leading = { CatalogIcon(hub, row.service, row.name) },
        trailing = { Chevron() },
    )
}

/** 서비스 줄. 짝이 없는 줄은 소개 화면을 연다. */
@Composable
private fun ServiceRow(hub: ConnectHub, service: ConnectCatalogService, onOpen: (String) -> Unit) {
    val page = pageOf(service)
    ListRow(
        service.name,
        modifier = Modifier.testTag("service:${service.id}"),
        detail = service.tagline,
        onClick = { onOpen(page ?: (INTRO_PAGE + service.id)) },
        leading = { CatalogIcon(hub, service, service.name) },
        trailing = {
            if (page == null) {
                Icon(painterResource(PickleIcons.Add), null, Modifier.size(PickleTheme.sizes.iconMd), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
                Text(stringResource(Res.string.connect_status_connected), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        },
    )
}

@Composable
private fun Footer(pickleName: String, say: (String) -> Unit) {
    val words = stringResource(Res.string.mcp_user_connect_say)
    Column(Modifier.fillMaxWidth().padding(top = PickleTheme.spacing.lg)) {
        SectionTitle(stringResource(Res.string.connect_footer_title))
        Text(
            stringResource(Res.string.connect_footer_body, pickleName, subjectParticle(pickleName)),
            Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Box(Modifier.fillMaxWidth()) { AddButton(stringResource(Res.string.connect_add), { say(words) }) }
    }
}

/** 「연결됨」 화면(명세 25 §6). [serviceId] 가 있으면 그 서비스의 짝만 담는다. [state] 는 부르는 쪽이 갖는다. */
@Composable
internal fun LinkedScreen(hub: ConnectHub, serviceId: String?, state: LazyListState, onOpen: (String) -> Unit) {
    val links = serviceId?.let { id -> hub.services?.firstOrNull { it.id == id }?.linked.orEmpty() }
    val rows = hub.connected().filter { links == null || it.link in links }
    // 짝만 담을 때는 어느 것이 짝인지 서비스 목록이 말한다.
    val known = hub.connectedKnown && (serviceId == null || hub.services != null)
    LazyColumn(Modifier.fillMaxSize(), state) {
        if (!known) item("unknown") {
            if (hub.settled) {
                ConnectionsFailed(hub::retry, Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm))
            } else {
                Box(Modifier.fillMaxWidth().padding(vertical = PickleTheme.spacing.md), Alignment.Center) { Progress() }
            }
        } else if (rows.isEmpty()) item("empty") {
            Text(
                stringResource(Res.string.connections_empty),
                Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.md),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        items(rows, key = { "${it.link.kind}:${it.link.id}" }) { row -> ConnectedListRow(hub, row) { onOpen(pageOf(row.link, serviceId)) } }
    }
}

/**
 * 계정·MCP 서버 한 건의 화면(명세 25 §6): 지금 목록에 펼쳐 있는 내용 그대로.
 * [page] 는 [ACCOUNT_PAGE]·[MCP_PAGE] 값이다. 그 연결이 없어지면 [onGone] 이다.
 */
@Composable
internal fun ConnectionScreen(
    hub: ConnectHub,
    vault: Vault,
    page: String,
    onOpen: (String) -> Unit,
    onGone: () -> Unit,
    naverReady: Boolean = NAVER_CONNECT_READY,
) {
    val server = LocalProactive.current.server ?: return
    val returnFailed by server.connect.mcpFailed.collectAsState()
    val account = page.startsWith(ACCOUNT_PAGE)
    val id = page.removePrefix(if (account) ACCOUNT_PAGE else MCP_PAGE)
    val connections = hub.connections?.connections
    val connection = if (account) connections?.firstOrNull { it.id == id } else null
    val target = if (account) null else hub.mcp?.firstOrNull { it.id == id && it.status != "none" }
    val gone = if (account) connections != null && connection == null else hub.mcp != null && target == null
    LaunchedEffect(page, gone) { if (gone) onGone() }
    if (if (account) connections == null else hub.mcp == null) {
        Box(Modifier.fillMaxSize()) {
            if (hub.settled) {
                LoadFailed(stringResource(Res.string.vault_load_failed), hub::retry)
            } else {
                Progress(Modifier.align(Alignment.Center))
            }
        }
        return
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        if (connection != null) key(id) {
            val sameService = connections.orEmpty().filter { it.provider == connection.provider }.map { it.id }
            ConnectionRow(server, connection, sameService, naverReady, onReconnect = { onOpen(consentPage(connection.provider, connection.id, connection.accountEmail)) }) { hub.refresh() }
        }
        if (target != null) key(id) {
            McpServerRow(vault, target) { hub.refresh() }
            if (returnFailed) Column(Modifier.padding(horizontal = PickleTheme.spacing.screenHorizontal)) { ErrorBox(stringResource(Res.string.mcp_failed)) }
        }
    }
}

/** 「연결됨」·한 건·소개·연결된 사이트 화면의 머리 제목. */
@Composable
internal fun connectedTitle(hub: ConnectHub?, page: String): String {
    val name = when {
        page.startsWith(ACCOUNT_PAGE) -> hub?.connections?.connections?.firstOrNull { it.id == page.removePrefix(ACCOUNT_PAGE) }?.let { providerLabel(it.provider) }
        page.startsWith(MCP_PAGE) -> hub?.mcp?.firstOrNull { it.id == page.removePrefix(MCP_PAGE) }?.name
        page.startsWith(INTRO_PAGE) -> hub?.services?.firstOrNull { it.id == page.removePrefix(INTRO_PAGE) }?.name
        page.startsWith(SITE_PAGE) -> hub?.siteName(page)
        else -> null
    }
    return name ?: stringResource(Res.string.connect_status_connected)
}
