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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayInputStream

/** 서버가 정화한 HTML 을 격리 WebView 로 보여 준다(링크는 `onLink` 로, 외부 요청은 막는다). */
@Composable
internal actual fun IsolatedHtml(html: String, onLink: (String) -> Unit) {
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
actual fun rememberOpenLink(): (String) -> Unit {
    val ctx = LocalContext.current
    return remember(ctx) { { url -> openExternalLink(ctx, url) } }
}
