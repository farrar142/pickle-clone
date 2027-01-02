package app.pickleclone.ui.proactive

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import app.pickleclone.designsystem.BottomDock
import app.pickleclone.designsystem.ButtonKind
import app.pickleclone.designsystem.ErrorBox
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleButton
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.SectionTitle
import app.pickleclone.designsystem.Text
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ConnectCatalogDetail
import app.pickleclone.protocol.ConnectCatalogExample
import app.pickleclone.protocol.ConnectCatalogService
import app.pickleclone.protocol.McpServer
import app.pickleclone.protocol.ProactiveServer
import app.pickleclone.protocol.connectCatalogDetail
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.connect_abilities_title
import app.pickleclone.ui.resources.connect_ability_say
import app.pickleclone.ui.resources.connect_catalog_failed
import app.pickleclone.ui.resources.connect_detail_failed
import app.pickleclone.ui.resources.connect_example_n
import app.pickleclone.ui.resources.connect_provided_by
import app.pickleclone.ui.resources.connect_retry
import app.pickleclone.ui.resources.connect_safety_ask
import app.pickleclone.ui.resources.connect_safety_card
import app.pickleclone.ui.resources.connect_safety_scope
import app.pickleclone.ui.resources.connect_safety_title
import app.pickleclone.ui.resources.connect_say
import app.pickleclone.ui.resources.mcp_connect
import app.pickleclone.ui.resources.mcp_failed
import app.pickleclone.vault.Vault
import org.jetbrains.compose.resources.stringResource

/** 맨 아래 「연결」 단추의 testTag. */
private const val CONNECT_BUTTON = "intro-connect"

/**
 * 서비스 소개 화면(명세 25 §5). 머리(뒤로·이름·닫기)는 부르는 쪽이 그린다.
 * [onOpen] 은 안쪽 화면을 연다. 목록에서 그 서비스가 빠지거나 짝이 생기면 [onGone] 이다.
 */
@Composable
internal fun ServiceIntroScreen(
    hub: ConnectHub,
    vault: Vault,
    serviceId: String,
    onOpen: (String) -> Unit,
    onGone: () -> Unit,
    naverReady: Boolean = NAVER_CONNECT_READY,
) {
    val server = LocalProactive.current.server ?: return
    val services = hub.services
    val service = services?.firstOrNull { it.id == serviceId }
    // 짝이 있는 서비스의 줄은 연결을 여는 것이라(명세 25 §4), 연결에 성공하면 이 화면은 닫고 목록으로 간다.
    // 실패·취소에는 짝이 생기지 않고, 못 받은 목록은 앞의 것이 남아 화면이 그대로다.
    LaunchedEffect(serviceId, services) { if (services != null && (service == null || service.linked.isNotEmpty())) onGone() }
    if (service == null) {
        Box(Modifier.fillMaxSize()) {
            if (services == null && hub.catalogFailed) {
                LoadFailed(stringResource(Res.string.connect_catalog_failed), hub::refresh)
            } else {
                Progress(Modifier.align(Alignment.Center))
            }
        }
        return
    }
    var detail by remember(serviceId) { mutableStateOf<ApiResult<ConnectCatalogDetail>?>(null) }
    var attempt by remember(serviceId) { mutableIntStateOf(0) }
    LaunchedEffect(serviceId, attempt) {
        detail = null
        detail = server.sessions.authorized { server.api.connectCatalogDetail(it, serviceId) }
    }
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)

    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = PickleTheme.spacing.lg)) {
            IntroHead(hub, service)
            when (val r = detail) {
                null -> Box(side, Alignment.Center) { Progress() }
                is ApiResult.Ok -> IntroDetail(r.value)
                else -> Column(side, Arrangement.spacedBy(PickleTheme.spacing.sm)) {
                    ErrorBox(stringResource(Res.string.connect_detail_failed))
                    PickleButton(stringResource(Res.string.connect_retry), { attempt++ }, Modifier.fillMaxWidth(), ButtonKind.Outline)
                }
            }
            Safety()
        }
        ConnectAction(server, hub, vault, service, onOpen, naverReady)
    }
}

/** 아이콘, 이름, 제공자. 제공자가 없으면 도메인, 둘 다 없으면 이름만이다. */
@Composable
private fun IntroHead(hub: ConnectHub, service: ConnectCatalogService) {
    val by = service.provider?.let { stringResource(Res.string.connect_provided_by, it) } ?: service.domain
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.lg),
        Arrangement.spacedBy(PickleTheme.spacing.sm),
        Alignment.CenterHorizontally,
    ) {
        CatalogIcon(hub, service, service.name, Modifier.size(PickleTheme.sizes.avatarLg))
        Text(service.name, style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurface)
        if (by != null) Text(by, Modifier.testTag("intro-by"), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** 소개 글, 예시 대화, 할 수 있는 일. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun IntroDetail(detail: ConnectCatalogDetail) {
    val side = Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal)
    var picked by remember(detail) { mutableIntStateOf(0) }
    Text(detail.intro, side, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurface)
    val example = detail.examples.getOrNull(picked)
    if (example != null) {
        Example(example)
        FlowRow(side, horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.sm)) {
            for (i in detail.examples.indices) {
                FilterChip(i == picked, { picked = i }, { Text(stringResource(Res.string.connect_example_n, i + 1)) }, Modifier.testTag("example:$i"))
            }
        }
    }
    if (detail.abilities.isNotEmpty()) {
        SectionTitle(stringResource(Res.string.connect_abilities_title))
        for (ability in detail.abilities) {
            ListRow(ability.title, detail = stringResource(Res.string.connect_ability_say, ability.say))
        }
    }
}

/** 예시 대화 하나: 사용자 말, 하는 중 표시, 피클의 답. */
@Composable
private fun Example(example: ConnectCatalogExample) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.lg),
        Arrangement.spacedBy(PickleTheme.spacing.sm),
    ) {
        Text(
            example.user,
            Modifier.align(Alignment.End).widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
                .background(PickleTheme.colors.bubbleMine, PickleTheme.shapes.bubbleMine)
                .padding(PickleTheme.spacing.lg, PickleTheme.spacing.md),
            style = MaterialTheme.typography.bodyMedium,
            color = PickleTheme.colors.onBubbleMine,
        )
        Text(example.doing, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            example.answer,
            Modifier.widthIn(max = PickleTheme.sizes.bubbleMaxWidth)
                .background(PickleTheme.colors.bubbleAgent, PickleTheme.shapes.bubbleAgent)
                .padding(PickleTheme.spacing.lg, PickleTheme.spacing.md),
            style = MaterialTheme.typography.bodyMedium,
            color = PickleTheme.colors.onBubbleAgent,
        )
    }
}

@Composable
private fun Safety() {
    SectionTitle(stringResource(Res.string.connect_safety_title))
    Column(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal, vertical = PickleTheme.spacing.sm), Arrangement.spacedBy(PickleTheme.spacing.sm)) {
        for (line in listOf(Res.string.connect_safety_card, Res.string.connect_safety_scope, Res.string.connect_safety_ask)) {
            Text(stringResource(line), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/**
 * 맨 아래 「연결」. 처음 쓸 수 있는 길로 간다: 기본 연결 → 운영자 MCP 서버 → 채팅에 「{이름} 연결해 줘」 → 「연결 부탁하기」.
 * 목록을 다 묻기 전에는 눌리지 않는다. 길을 가를 목록을 못 받았으면 다음 길로 넘기지 않고 「다시 시도」다.
 */
@Composable
private fun ConnectAction(
    server: ProactiveServer,
    hub: ConnectHub,
    vault: Vault,
    service: ConnectCatalogService,
    onOpen: (String) -> Unit,
    naverReady: Boolean,
) {
    val connect = stringResource(Res.string.mcp_connect)
    val button = Modifier.fillMaxWidth().testTag(CONNECT_BUTTON)
    val builtin = service.builtin?.takeIf { it in offeredProviders(hub.connections?.available.orEmpty(), naverReady) }
    val target = service.connectable?.let { id -> hub.mcp?.firstOrNull { it.id == id } }
    val say = LocalSayInChat.current.takeIf { hub.mcpUserServers }
    val unknown = (service.builtin != null && hub.accountsUnknown) ||
        (builtin == null && service.connectable != null && hub.mcp == null)
    when {
        !hub.settled -> BottomDock { PickleButton(connect, {}, button, enabled = false) }
        unknown -> BottomDock { ConnectionsFailed(hub::retry, Modifier.fillMaxWidth()) }
        builtin != null -> BottomDock { PickleButton(connect, { onOpen(consentPage(builtin)) }, button) }
        target != null -> ServerConnect(server, vault, target, hub::refresh)
        say != null -> {
            val words = stringResource(Res.string.connect_say, service.name)
            var sent by remember { mutableStateOf(false) }
            BottomDock {
                PickleButton(
                    connect,
                    {
                        // 다시 그리기 전의 둘째 누름은 enabled 로 막히지 않는다.
                        if (!sent) {
                            sent = true
                            say(words)
                        }
                    },
                    button,
                    enabled = !sent,
                )
            }
        }
        hub.connectRequests -> Column(Modifier.fillMaxWidth()) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            RequestRow(server, service.name)
        }
    }
}

/** 「다른 서비스」의 그 서버 「연결」과 같다: 로그인 창을 열거나 키 칸을 편다. */
@Composable
private fun ServerConnect(server: ProactiveServer, vault: Vault, target: McpServer, onChanged: () -> Unit) {
    val connector = rememberMcpConnector(vault, target, onChanged) ?: return
    val returnFailed by server.connect.mcpFailed.collectAsState()
    BottomDock {
        McpProblem(connector.attempt, Res.string.mcp_failed.takeIf { returnFailed })
        if (connector.typing) {
            McpTokenField(connector, Modifier.fillMaxWidth())
        } else {
            PickleButton(stringResource(Res.string.mcp_connect), connector.start, Modifier.fillMaxWidth().testTag(CONNECT_BUTTON), enabled = !connector.attempt.busy)
        }
    }
}
