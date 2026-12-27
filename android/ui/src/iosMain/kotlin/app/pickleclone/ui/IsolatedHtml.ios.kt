package app.pickleclone.ui

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.UIKitView
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.readValue
import platform.CoreGraphics.CGRectZero
import platform.Foundation.NSURL
import platform.UIKit.UIApplication
import platform.UIKit.UIColor
import platform.WebKit.WKContentRuleList
import platform.WebKit.WKContentRuleListStore
import platform.WebKit.WKNavigationAction
import platform.WebKit.WKNavigationActionPolicy
import platform.WebKit.WKNavigationDelegateProtocol
import platform.WebKit.WKNavigationTypeLinkActivated
import platform.WebKit.WKWebView
import platform.WebKit.WKWebViewConfiguration
import platform.WebKit.WKWebsiteDataStore
import platform.darwin.NSObject

/** 문서의 기준 주소. 이름이 풀리지 않는 `.invalid` 라 어떤 상대 주소도 실제 서버로 가지 않는다(안드로이드와 같다). */
private const val BASE_URL = "https://artifact-host.invalid/"

/** 문서에 실린 `data:` 말고는 어떤 것도 가져오지 않는다. */
private const val BLOCK_RULES = """[
{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
{"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}
]"""

/** 폭 지정이 없으면 WKWebView 는 데스크톱 폭으로 그려 글자가 작아진다. */
private const val VIEWPORT = """<meta name="viewport" content="width=device-width, initial-scale=1">"""

private class LinkGate(var onLink: (String) -> Unit) : NSObject(), WKNavigationDelegateProtocol {
    var loaded: String? = null

    override fun webView(
        webView: WKWebView,
        decidePolicyForNavigationAction: WKNavigationAction,
        decisionHandler: (WKNavigationActionPolicy) -> Unit,
    ) {
        val url = decidePolicyForNavigationAction.request.URL?.absoluteString
        val tapped = decidePolicyForNavigationAction.navigationType == WKNavigationTypeLinkActivated
        // 사용자가 누른 링크는 앱 밖으로만 나가고, 이 화면은 처음 실은 문서에서 움직이지 않는다.
        if (tapped && url != null) onLink(url)
        decisionHandler(
            if (!tapped && url == BASE_URL) WKNavigationActionPolicy.WKNavigationActionPolicyAllow
            else WKNavigationActionPolicy.WKNavigationActionPolicyCancel,
        )
    }
}

@OptIn(ExperimentalForeignApi::class)
private fun isolatedWebView(): WKWebView {
    val configuration = WKWebViewConfiguration()
    configuration.defaultWebpagePreferences.allowsContentJavaScript = false
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore()
    return WKWebView(frame = CGRectZero.readValue(), configuration = configuration).also {
        it.allowsLinkPreview = false
        it.opaque = false
    }
}

/**
 * 서버가 정화한 HTML 을 격리 WKWebView 로 보여 준다(명세 10): 스크립트 끔, 바깥 요청 막음, 링크는 `onLink` 로.
 * 막는 규칙이 준비되지 않으면 문서를 싣지 않는다.
 */
@Composable
internal actual fun IsolatedHtml(html: String, onLink: (String) -> Unit) {
    val background = MaterialTheme.colorScheme.surface
    val gate = remember { LinkGate(onLink) }
    gate.onLink = onLink
    var rules by remember { mutableStateOf<WKContentRuleList?>(null) }
    LaunchedEffect(Unit) {
        WKContentRuleListStore.defaultStore()?.compileContentRuleListForIdentifier("isolated-html", BLOCK_RULES) { list, _ -> rules = list }
    }
    val ready = rules ?: return
    UIKitView(
        modifier = Modifier.fillMaxSize(),
        factory = {
            isolatedWebView().also {
                it.configuration.userContentController.addContentRuleList(ready)
                it.navigationDelegate = gate
                val color = UIColor(
                    red = background.red.toDouble(),
                    green = background.green.toDouble(),
                    blue = background.blue.toDouble(),
                    alpha = 1.0,
                )
                it.backgroundColor = color
                it.scrollView.backgroundColor = color
            }
        },
        update = { web ->
            if (gate.loaded != html) {
                gate.loaded = html
                web.loadHTMLString(VIEWPORT + html, NSURL.URLWithString(BASE_URL))
            }
        },
    )
}

@Composable
actual fun rememberOpenLink(): (String) -> Unit = remember {
    { url ->
        val target = NSURL.URLWithString(url)
        if (target != null && target.scheme?.lowercase() in setOf("http", "https")) {
            UIApplication.sharedApplication.openURL(target, emptyMap<Any?, Any>(), null)
        }
    }
}
