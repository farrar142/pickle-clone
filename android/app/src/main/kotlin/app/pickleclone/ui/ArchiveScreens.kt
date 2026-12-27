package app.pickleclone.ui

import android.annotation.SuppressLint
import android.net.Uri
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.viewinterop.AndroidView
import app.pickleclone.designsystem.EmptyView
import app.pickleclone.designsystem.FileName
import app.pickleclone.designsystem.ListRow
import app.pickleclone.designsystem.LoadFailed
import app.pickleclone.designsystem.PickleIcons
import app.pickleclone.designsystem.PickleMenu
import app.pickleclone.designsystem.PickleMenuItem
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.designsystem.Progress
import app.pickleclone.designsystem.Text
import app.pickleclone.designsystem.TopTabs
import app.pickleclone.designsystem.isLargeText
import app.pickleclone.interpreter.formatBytes
import app.pickleclone.protocol.ArchiveState
import app.pickleclone.protocol.Artifact
import app.pickleclone.protocol.ViewerState
import app.pickleclone.ui.resources.Res
import app.pickleclone.ui.resources.archive_artifacts
import app.pickleclone.ui.resources.archive_empty_artifacts
import app.pickleclone.ui.resources.archive_empty_media
import app.pickleclone.ui.resources.archive_media
import app.pickleclone.ui.resources.artifact_close
import app.pickleclone.ui.resources.artifact_failed
import app.pickleclone.ui.resources.artifact_kind_md
import app.pickleclone.ui.resources.artifact_list_error
import app.pickleclone.ui.resources.artifact_loading
import app.pickleclone.ui.resources.artifact_more
import app.pickleclone.ui.resources.artifact_not_found
import app.pickleclone.ui.resources.artifact_offline
import app.pickleclone.ui.resources.artifact_save
import app.pickleclone.ui.resources.artifact_share
import app.pickleclone.ui.resources.tab_archive
import org.jetbrains.compose.resources.DrawableResource
import org.jetbrains.compose.resources.painterResource
import org.jetbrains.compose.resources.stringResource
import java.io.ByteArrayInputStream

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
            !state.loaded && state.error -> LoadFailed(stringResource(Res.string.artifact_list_error), actions.onRefresh)
            !state.loaded -> Progress(Modifier.align(Alignment.Center))
            state.items.isEmpty() -> EmptyView(stringResource(Res.string.archive_empty_artifacts))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = PickleTheme.spacing.sm)) {
                items(state.shown, key = { it.id }) { a -> ArtifactRow(a, actions) }
                // 맨 끝에 닿으면 다음 쪽을 받는다.
                if (state.next != null) item(key = "more:${state.next}") { LaunchedEffect(state.next) { actions.onLoadMore() } }
            }
        }
    }
}

/** 문서 한 줄(MD, 크기). 탭하면 md 시트, 오른쪽 「더 보기」에서 저장·공유. */
@Composable
fun ArtifactRow(a: Artifact, actions: ArchiveActions) {
    var menu by rememberSaveable(a.id) { mutableStateOf(false) }
    ListRow(
        a.name,
        detail = fileSubtitle(a),
        onClick = { actions.onOpen(a.id, a.name) },
        leading = {
            Icon(
                painterResource(if (a.mime.startsWith("image/")) PickleIcons.FileImage else PickleIcons.File),
                contentDescription = null,
                modifier = Modifier.size(PickleTheme.sizes.icon),
                tint = MaterialTheme.colorScheme.primary,
            )
        },
        trailing = {
            Box {
                IconButton(onClick = { menu = true }) {
                    Icon(painterResource(PickleIcons.MoreVert), stringResource(Res.string.artifact_more), Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                PickleMenu(menu, { menu = false }) {
                    PickleMenuItem(stringResource(Res.string.artifact_save), { menu = false; actions.onSave(a) })
                    PickleMenuItem(stringResource(Res.string.artifact_share), { menu = false; actions.onShare(a) })
                }
            }
        },
    )
}

/** 「MD · 1.2 KB」. 채팅 파일 카드도 같은 글을 쓴다. */
@Composable
fun fileSubtitle(a: Artifact): String {
    val kind = if (a.mime.startsWith("text/markdown") || a.name.endsWith(".md", ignoreCase = true)) stringResource(Res.string.artifact_kind_md) else a.mime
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
    val large = isLargeText()
    Column(
        Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.surface, PickleTheme.shapes.sheet)
            .navigationBarsPadding(),
    ) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = PickleTheme.sizes.header).padding(horizontal = PickleTheme.spacing.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SheetButton(PickleIcons.Close, stringResource(Res.string.artifact_close), actions.onCloseViewer)
            // 큰 글씨는 단추 사이가 좁아 이름을 머리 아래 줄에 온 폭으로 둔다.
            if (large) {
                Spacer(Modifier.weight(1f))
            } else {
                FileName(name.orEmpty(), MaterialTheme.typography.titleLarge, Modifier.weight(1f).padding(horizontal = PickleTheme.spacing.sm))
            }
            // 내용을 받기 전(불러오는 중·실패)에는 저장·공유를 감춘다: 눌러도 아무 일이 없는 단추를 두지 않는다(S18).
            if (ready) {
                SheetButton(PickleIcons.Download, stringResource(Res.string.artifact_save)) { artifact?.let(actions.onSave) }
                SheetButton(PickleIcons.Share, stringResource(Res.string.artifact_share)) { artifact?.let(actions.onShare) }
            }
        }
        if (large) {
            FileName(name.orEmpty(), MaterialTheme.typography.titleLarge, Modifier.fillMaxWidth().padding(horizontal = PickleTheme.spacing.screenHorizontal).padding(bottom = PickleTheme.spacing.sm))
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (viewer) {
                is ViewerState.Loading -> Column(
                    Modifier.fillMaxSize().padding(PickleTheme.spacing.screenHorizontal),
                    Arrangement.spacedBy(PickleTheme.spacing.md, Alignment.CenterVertically),
                    Alignment.CenterHorizontally,
                ) {
                    Progress()
                    Text(stringResource(Res.string.artifact_loading), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                }
                is ViewerState.Failed -> {
                    val message = stringResource(if (viewer.notFound) Res.string.artifact_not_found else if (viewer.offline) Res.string.artifact_offline else Res.string.artifact_failed)
                    LoadFailed(message, if (viewer.notFound) null else ({ actions.onOpen(viewer.artifactId, viewer.name) }))
                }
                is ViewerState.Ready -> IsolatedHtml(viewer.html, actions.onOpenLink)
            }
        }
    }
}

@Composable
private fun SheetButton(icon: DrawableResource, label: String, onClick: () -> Unit) {
    IconButton(onClick = onClick) {
        Icon(painterResource(icon), label, Modifier.size(PickleTheme.sizes.icon), tint = MaterialTheme.colorScheme.onSurface)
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

@Composable
internal fun ArchiveTab(archive: ArchiveState, actions: ArchiveActions) {
    var sub by rememberSaveable { mutableStateOf(0) }
    Column(Modifier.fillMaxSize()) {
        TabTitle(Res.string.tab_archive)
        TopTabs(listOf(stringResource(Res.string.archive_artifacts), stringResource(Res.string.archive_media)), sub, { sub = it })
        Box(Modifier.weight(1f)) {
            if (sub == 0) ArtifactList(archive, actions) else EmptyView(stringResource(Res.string.archive_empty_media))
        }
    }
}
