package kr.co.sandcorp.pickle.ui

import android.annotation.SuppressLint
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import kr.co.sandcorp.pickle.designsystem.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayInputStream
import kr.co.sandcorp.pickle.R
import kr.co.sandcorp.pickle.designsystem.PickleIcons
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kr.co.sandcorp.pickle.interpreter.FileBadge
import kr.co.sandcorp.pickle.interpreter.formatBytes
import kr.co.sandcorp.pickle.protocol.Artifact
import kr.co.sandcorp.pickle.protocol.ArchiveState
import kr.co.sandcorp.pickle.protocol.ViewerState

/** 보관함·md 시트가 화면 밖으로 알리는 일. 화면 시험에서는 기록만 하는 것을 끼운다. */
class ArchiveActions(
    val onRefresh: () -> Unit = {},
    val onLoadMore: () -> Unit = {},
    val onOpen: (artifactId: String, name: String?) -> Unit = { _, _ -> },
    val onCloseViewer: () -> Unit = {},
    val onSave: (Artifact) -> Unit = {},
    val onShare: (Artifact) -> Unit = {},
    val onOpenLink: (String) -> Unit = {},
)

/** 보관함 > 아티팩트 목록(비었을 때 빈 상태). */
@Composable
fun ArtifactList(state: ArchiveState, actions: ArchiveActions) {
    LaunchedEffect(Unit) { actions.onRefresh() }
    Box(Modifier.fillMaxSize()) {
        when {
            !state.loaded && state.error -> Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
                Text(stringResource(R.string.artifact_list_error), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = actions.onRefresh) { Text(stringResource(R.string.artifact_retry)) }
            }
            !state.loaded -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
            state.items.isEmpty() -> Box(Modifier.fillMaxSize(), Alignment.Center) {
                Text(stringResource(R.string.archive_empty_artifacts), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = PickleTheme.spacing.sm)) {
                items(state.shown, key = { it.id }) { a -> ArtifactRow(a, actions) }
                // 맨 끝에 닿으면 다음 쪽을 받는다.
                if (state.next != null) item(key = "more:${state.next}") { LaunchedEffect(state.next) { actions.onLoadMore() } }
            }
        }
    }
}

/** 파일 카드 한 줄(MD, 크기). 탭하면 md 시트, 오른쪽 「더 보기」에서 저장·공유. */
@Composable
fun ArtifactRow(a: Artifact, actions: ArchiveActions) {
    var menu by rememberSaveable(a.id) { mutableStateOf(false) }
    val more = stringResource(R.string.artifact_more)
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = PickleTheme.sizes.touchTarget)
            .clickable(role = Role.Button) { actions.onOpen(a.id, a.name) }
            .padding(start = PickleTheme.spacing.screenHorizontal, top = PickleTheme.spacing.sm, bottom = PickleTheme.spacing.sm),
        horizontalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        FileBadge(a.mime)
        Column(Modifier.weight(1f)) {
            Text(a.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(fileSubtitle(a), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Box {
            Box(
                Modifier
                    .size(PickleTheme.sizes.touchTarget)
                    .clickable(role = Role.Button) { menu = true }
                    .semantics { contentDescription = more },
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(PickleIcons.MoreVert), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text(stringResource(R.string.artifact_save)) }, onClick = { menu = false; actions.onSave(a) })
                DropdownMenuItem(text = { Text(stringResource(R.string.artifact_share)) }, onClick = { menu = false; actions.onShare(a) })
            }
        }
    }
}

/** 「MD · 1.2 KB」. 채팅 파일 카드도 같은 글을 쓴다. */
@Composable
fun fileSubtitle(a: Artifact): String {
    val kind = if (a.mime.startsWith("text/markdown") || a.name.endsWith(".md", ignoreCase = true)) stringResource(R.string.artifact_kind_md) else a.mime
    val date = createdLabel(a.createdAt)
    return listOfNotNull(kind, formatBytes(a.size), date).joinToString(" · ")
}

/** 만든 때를 이 기기 시간대로 「12월 3일 09:00」처럼. 이름이 같은 문서를 가른다. 읽지 못하면 뺀다. */
internal fun createdLabel(iso: String, zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): String? =
    runCatching { java.time.Instant.parse(iso).atZone(zone).format(CREATED_FORMAT) }.getOrNull()

private val CREATED_FORMAT = java.time.format.DateTimeFormatter.ofPattern("M월 d일 HH:mm", java.util.Locale.KOREAN)

/** md 보기 시트: 닫기·파일에 저장·공유와 격리 WebView. */
@Composable
fun ArtifactSheet(viewer: ViewerState, actions: ArchiveActions) {
    val artifact = when (viewer) {
        is ViewerState.Ready -> viewer.artifact
        is ViewerState.Loading -> viewer.artifact
        is ViewerState.Failed -> null
    }
    val name = artifact?.name ?: (viewer as? ViewerState.Failed)?.name
    val ready = viewer is ViewerState.Ready
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.sheet),
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.sm), verticalAlignment = Alignment.CenterVertically) {
            SheetButton(PickleIcons.Close, stringResource(R.string.artifact_close), true, actions.onCloseViewer)
            Text(
                name.orEmpty(),
                modifier = Modifier.weight(1f).padding(horizontal = PickleTheme.spacing.sm),
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            // 내용을 받기 전(불러오는 중·실패)에는 저장·공유를 감춘다: 눌러도 아무 일이 없는 단추를 두지 않는다(S18).
            if (ready) {
                SheetButton(PickleIcons.Download, stringResource(R.string.artifact_save), true) { artifact?.let(actions.onSave) }
                SheetButton(PickleIcons.Share, stringResource(R.string.artifact_share), true) { artifact?.let(actions.onShare) }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (viewer) {
                is ViewerState.Loading -> Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
                    CircularProgressIndicator()
                    Text(stringResource(R.string.artifact_loading), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                is ViewerState.Failed -> Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
                    Text(
                        stringResource(if (viewer.notFound) R.string.artifact_not_found else if (viewer.offline) R.string.artifact_offline else R.string.artifact_failed),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (!viewer.notFound) TextButton(onClick = { actions.onOpen(viewer.artifactId, viewer.name) }) { Text(stringResource(R.string.artifact_retry)) }
                }
                is ViewerState.Ready -> IsolatedHtml(viewer.html, actions.onOpenLink)
            }
        }
    }
}

@Composable
private fun SheetButton(icon: Int, label: String, enabled: Boolean, onClick: () -> Unit) {
    Box(
        Modifier
            .size(PickleTheme.sizes.touchTarget)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(PickleTheme.sizes.icon), tint = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** 서버가 정화한 HTML 을 격리 WebView 로 보여 준다(링크는 `onLink` 로, 외부 요청은 막는다). */
@Composable
private fun IsolatedHtml(html: String, onLink: (String) -> Unit) {
    val background = MaterialTheme.colorScheme.surface.toArgb()
    var loaded by remember { mutableStateOf<String?>(null) }
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { ctx ->
            WebView(ctx).apply {
                configureIsolatedWebView(this, onLink)
                setBackgroundColor(background)
            }
        },
        update = { web ->
            if (loaded != html) {
                loaded = html
                web.loadDataWithBaseURL(ARTIFACT_BASE_URL, html, "text/html", "utf-8", null)
            }
        },
    )
}

/** 문서의 기준 주소. 이름이 풀리지 않는 `.invalid` 라 어떤 상대 주소도 실제 서버로 가지 않는다. */
const val ARTIFACT_BASE_URL = "https://artifact-host.invalid/"

/**
 * md 보기용 WebView 설정(명세 §10): JS 끔, 네트워크 요청 막음, 파일·콘텐츠 접근 끔, 링크는 앱이 Custom Tabs 로 연다.
 * 서버가 이미 정화하지만 앱도 따로 막아 둔다(둘 중 하나가 뚫려도 외부로 나가지 않게).
 */
@SuppressLint("SetJavaScriptEnabled")
fun configureIsolatedWebView(web: WebView, onLink: (String) -> Unit) {
    with(web.settings) {
        javaScriptEnabled = false
        blockNetworkLoads = true
        blockNetworkImage = true
        allowFileAccess = false
        allowContentAccess = false
        domStorageEnabled = false
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        setGeolocationEnabled(false)
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        cacheMode = WebSettings.LOAD_NO_CACHE
    }
    web.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            // 사용자가 누른 링크만 바깥(Custom Tabs)으로. 이 화면에서는 어떤 이동도 하지 않는다.
            if (request.hasGesture()) onLink(request.url.toString())
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (isLoadedDocument(request)) null else blockedResponse()
    }
}

/**
 * `loadDataWithBaseURL` 로 실은 본문 문서 자체인가. WebView 는 그 문서를 `data:` 주소로 싣고 이 요청도
 * `shouldInterceptRequest` 로 넘기므로, 이것까지 막으면 본문이 ERR_HTTP_RESPONSE_CODE_FAILURE 로 바뀐다.
 * 바깥 이동은 `shouldOverrideUrlLoading` 이 막으니, 최상위 프레임의 `data:` 만 통과시킨다.
 */
internal fun isLoadedDocument(request: WebResourceRequest): Boolean =
    request.isForMainFrame && request.url.scheme == "data"

private fun blockedResponse() =
    WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))

/** http(s) 링크만 Custom Tabs 로 연다(javascript:·intent: 같은 것은 버린다). */
fun openExternalLink(context: android.content.Context, url: String) {
    val uri = Uri.parse(url)
    if (uri.scheme == "http" || uri.scheme == "https") CustomTabsIntent.Builder().build().launchUrl(context, uri)
}

@Composable
fun rememberOpenLink(): (String) -> Unit {
    val ctx = LocalContext.current
    return remember(ctx) { { url -> openExternalLink(ctx, url) } }
}
