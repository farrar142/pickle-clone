package app.pickleclone.ui.proactive

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectCatalogLink
import app.pickleclone.protocol.ConnectCatalogService
import app.pickleclone.protocol.Connections
import app.pickleclone.protocol.McpServer
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.connectCatalog
import app.pickleclone.protocol.connectCatalogIcon
import app.pickleclone.protocol.connections
import app.pickleclone.protocol.features
import app.pickleclone.protocol.mcpServers
import app.pickleclone.ui.decodeImage
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_status_disconnecting
import app.pickleclone.ui.resources.connect_status_reconnect
import app.pickleclone.vault.Vault
import app.pickleclone.vault.VaultError
import app.pickleclone.vault.VaultItemView
import app.pickleclone.vault.VaultResult
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.jetbrains.compose.resources.StringResource

// 「연결된 앱 및 서비스」의 `editing` 값. 안쪽에서 연 화면은 줄바꿈으로 쌓여 뒤로가 하나씩 걷는다.

/** 「연결됨」(명세 25 §6). 뒤에 서비스 id 를 붙이면 그 서비스의 짝만 담는다. */
internal const val LINKED_PAGE = "linked:"

/** 계정 한 건의 화면. 뒤는 연결의 id. */
internal const val ACCOUNT_PAGE = "account:"

/** MCP 서버 한 건의 화면. 뒤는 서버의 id. */
internal const val MCP_PAGE = "mcp:"

/** 서비스 소개 화면(명세 25 §5). 뒤는 서비스의 id. */
internal const val INTRO_PAGE = "intro:"

/** 연결된 사이트(저장한 로그인) 한 건의 화면(명세 25 §6). 뒤는 항목의 id, 서비스 줄로 들어왔으면 `:` 와 서비스의 id. */
internal const val SITE_PAGE = "site:"

/** [SITE_PAGE] 값의 항목 id 와 들어온 서비스의 id. */
internal fun siteOf(page: String): Pair<String, String?> {
    val rest = page.removePrefix(SITE_PAGE)
    return rest.substringBefore(':') to rest.substringAfter(':', "").ifEmpty { null }
}

internal fun currentPage(editing: String?): String? = editing?.substringAfterLast('\n')

internal fun pushPage(editing: String?, page: String): String = if (editing == null) page else "$editing\n$page"

internal fun popPage(editing: String?): String? = editing?.substringBeforeLast('\n', "")?.ifEmpty { null }

/** 「연결됨」·한 건·소개·연결된 사이트 화면. 머리에 닫기가 있다. */
internal fun connectedPage(page: String?): Boolean =
    page != null && (page.startsWith(LINKED_PAGE) || page.startsWith(ACCOUNT_PAGE) || page.startsWith(MCP_PAGE) || page.startsWith(INTRO_PAGE) || page.startsWith(SITE_PAGE))

/** 연결 하나가 여는 화면. [serviceId] 는 서비스 줄로 들어왔을 때 그 줄이다. */
internal fun pageOf(link: ConnectCatalogLink, serviceId: String? = null): String = when (link.kind) {
    "account" -> ACCOUNT_PAGE + link.id
    "mcp" -> MCP_PAGE + link.id
    else -> SITE_PAGE + link.id + serviceId?.let { ":$it" }.orEmpty()
}

/** 서비스 줄이 여는 화면. 짝이 없으면 null. */
internal fun pageOf(service: ConnectCatalogService): String? = when (service.linked.size) {
    0 -> null
    1 -> pageOf(service.linked.single(), service.id)
    else -> LINKED_PAGE + service.id
}

/** 「연결됨」의 줄. [status] 는 다시 연결할 것이거나 끊는 중일 때만, [service] 는 짝인 줄이 하나일 때만 있다. */
data class ConnectedRow(
    val link: ConnectCatalogLink,
    val name: String,
    val detail: String,
    val status: StringResource?,
    val service: ConnectCatalogService?,
)

/**
 * 연결 화면이 메모리에 둔 서비스 목록·연결·아이콘(명세 25 §4). [MyTab] 이 하나를 두어 화면을 오가도 남는다.
 * [Watch] 를 부른 화면이 떠 있는 동안 사건·저장한 로그인의 변경·화면 복귀에 다시 받는다.
 * [accounts] 가 거짓이면 기본 연결 계정을 받지 않는다.
 */
@Stable
class ConnectHub(private val server: ProactiveServer?, private val vault: Vault, private val accounts: Boolean) {
    /** `features.connectCatalog`. 아직 모르면 null. */
    var catalogOn by mutableStateOf(if (server == null) false else null)
        private set
    var mcpUserServers by mutableStateOf(false)
        private set
    var connectRequests by mutableStateOf(false)
        private set

    /** 마지막으로 받은 서비스 목록. 한 번도 못 받았으면 null. */
    var services by mutableStateOf<List<ConnectCatalogService>?>(null)
        private set
    var catalogFailed by mutableStateOf(false)
        private set
    var connections by mutableStateOf<Connections?>(null)
        private set
    var mcp by mutableStateOf<List<McpServer>?>(null)
        private set
    var logins by mutableStateOf<List<VaultItemView>?>(null)
        private set
    var accessOff by mutableStateOf(false)
        private set

    /** 목록들을 한 번 다 물었다. 못 받은 것은 null 인 채다. */
    var settled by mutableStateOf(false)
        private set
    private var attempt by mutableIntStateOf(0)

    private val icons = mutableMapOf<String, ImageBitmap>()
    private val loading = mutableMapOf<String, Mutex>()

    fun refresh() {
        attempt++
    }

    /** 못 받은 목록의 「다시 시도」. 다 물을 때까지 받는 중([settled] 가 거짓)이다. */
    fun retry() {
        settled = false
        refresh()
    }

    @Composable
    fun Watch() {
        val server = server ?: return
        val mcpRevision by server.connect.mcpRevision.collectAsState()
        val revision by vault.revision.collectAsState()
        LaunchedEffect(this) {
            server.events.collect { if (it.type == "connection.updated" || it.type == "connection.failed" || it.type == "mcp.changed") refresh() }
        }
        LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { refresh() }
        LaunchedEffect(this, attempt, mcpRevision, revision) { load(server) }
    }

    private suspend fun load(server: ProactiveServer) {
        val features = server.sessions.authorized { server.api.features(it) }
        if (features is ApiResult.Ok) {
            catalogOn = features.value.connectCatalog
            mcpUserServers = features.value.mcpUserServers
            connectRequests = features.value.connectRequests
        } else if (catalogOn == null) {
            catalogOn = false
        }
        if (catalogOn != true) return
        coroutineScope {
            launch {
                val r = server.sessions.authorized { server.api.connectCatalog(it) }
                if (r is ApiResult.Ok) services = r.value.services
                catalogFailed = r !is ApiResult.Ok
            }
            if (accounts) launch {
                (server.sessions.authorized { server.api.connections(it) } as? ApiResult.Ok)?.let { connections = it.value }
            }
            launch {
                (server.sessions.authorized { server.api.mcpServers(it) } as? ApiResult.Ok)?.let { mcp = it.value.servers }
            }
            launch {
                (vault.status() as? VaultResult.Ok)?.let { status -> logins = status.value.overview.items.filter { it.kind == "login" } }
                accessOff = vault.accessOff()
            }
        }
        settled = true
    }

    suspend fun turnOnAccess() {
        if (vault.turnOn() == VaultError.NoKey) vault.openSetup()
        refresh()
    }

    /** 짝인 서비스 줄이 하나일 때 그 줄. */
    fun serviceOf(link: ConnectCatalogLink): ConnectCatalogService? = services?.singleOrNull { link in it.linked }

    /** 기본 연결 목록을 아직 못 받았다. 받지 않는 앱([accounts] 가 거짓)은 빈 것으로 본다. */
    val accountsUnknown: Boolean get() = accounts && connections == null

    /** 「연결됨」의 줄을 이루는 목록을 모두 받았다. 거짓이면 [connected] 가 비어도 연결이 없다는 뜻이 아니다. */
    val connectedKnown: Boolean get() = !accountsUnknown && mcp != null && logins != null

    /** 연결된 사이트 화면의 이름(명세 25 §6): 들어온 서비스 줄의 이름, 아니면 짝인 줄이 하나일 때 그 이름, 그 밖에는 `site`. */
    fun siteName(page: String): String? {
        val (itemId, serviceId) = siteOf(page)
        return (services?.firstOrNull { it.id == serviceId } ?: serviceOf(ConnectCatalogLink("login", itemId)))?.name
            ?: logins?.firstOrNull { it.id == itemId }?.site
    }

    /** 「연결됨」의 줄: 기본 연결 계정, 연결한 적 있는 MCP 서버, 저장한 로그인 순서. 이 수가 연결된 것의 개수다. */
    @Composable
    fun connected(): List<ConnectedRow> {
        val rows = mutableListOf<ConnectedRow>()
        for (c in connections?.connections.orEmpty()) {
            val link = ConnectCatalogLink("account", c.id)
            val status = when (c.status) {
                "reconnect" -> Res.string.connect_status_reconnect
                "disconnecting" -> Res.string.connect_status_disconnecting
                else -> null
            }
            rows += ConnectedRow(link, providerLabel(c.provider), c.accountEmail, status, serviceOf(link))
        }
        for (s in mcp.orEmpty().filter { it.status != "none" }) {
            val link = ConnectCatalogLink("mcp", s.id)
            rows += ConnectedRow(link, s.name, s.host.orEmpty(), Res.string.connect_status_reconnect.takeIf { s.status == "reconnect" }, serviceOf(link))
        }
        for (item in logins.orEmpty()) {
            val link = ConnectCatalogLink("login", item.id)
            rows += ConnectedRow(link, item.site.orEmpty(), item.username.orEmpty(), null, serviceOf(link))
        }
        return rows
    }

    /** 받아 둔 그림. */
    fun cachedIcon(serviceId: String, hash: String): ImageBitmap? = icons["$serviceId:$hash"]

    /** 그림을 피클 서버에서 받는다. 같은 그림은 한 번만 받는다. 못 받으면 null 이고 다음에 다시 받는다. */
    suspend fun icon(serviceId: String, hash: String): ImageBitmap? {
        val server = server ?: return null
        val key = "$serviceId:$hash"
        return loading.getOrPut(key) { Mutex() }.withLock {
            icons[key] ?: (server.sessions.authorized { server.api.connectCatalogIcon(it, serviceId) } as? ApiResult.Ok)
                ?.let { decodeImage(it.value, ICON_MAX_SIDE) }
                ?.also { icons[key] = it }
        }
    }
}

private const val ICON_MAX_SIDE = 1024

@Composable
fun rememberConnectHub(vault: Vault): ConnectHub {
    val ui = LocalProactive.current
    return remember(ui.server, vault) { ConnectHub(ui.server, vault, ui.ready.connections) }
}
