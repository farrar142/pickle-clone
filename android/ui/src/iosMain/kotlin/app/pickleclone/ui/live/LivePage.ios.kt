package app.pickleclone.ui.live

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.UIKitInteropProperties
import androidx.compose.ui.viewinterop.UIKitView
import app.pickleclone.live.LiveCall
import app.pickleclone.protocol.LivePageLoad
import app.pickleclone.protocol.LiveViewEngine
import kotlinx.cinterop.ExperimentalForeignApi
import kotlinx.cinterop.ObjCSignatureOverride
import kotlinx.cinterop.readValue
import platform.CoreGraphics.CGRectZero
import platform.Foundation.NSError
import platform.Foundation.NSHTTPURLResponse
import platform.Foundation.NSURL
import platform.Foundation.NSURLComponents
import platform.Foundation.NSURLRequest
import platform.Foundation.NSURLRequestReloadIgnoringLocalCacheData
import platform.UIKit.UIColor
import platform.UIKit.UIPasteboard
import platform.UIKit.UIScrollViewContentInsetAdjustmentBehavior
import platform.UIKit.UIView
import platform.UIKit.endEditing
import platform.WebKit.WKAudiovisualMediaTypeNone
import platform.WebKit.WKContentRuleListStore
import platform.WebKit.WKFrameInfo
import platform.WebKit.WKMediaCaptureType
import platform.WebKit.WKNavigation
import platform.WebKit.WKNavigationAction
import platform.WebKit.WKNavigationActionPolicy
import platform.WebKit.WKNavigationDelegateProtocol
import platform.WebKit.WKNavigationResponse
import platform.WebKit.WKNavigationResponsePolicy
import platform.WebKit.WKPermissionDecision
import platform.WebKit.WKScriptMessage
import platform.WebKit.WKScriptMessageHandlerProtocol
import platform.WebKit.WKSecurityOrigin
import platform.WebKit.WKUIDelegateProtocol
import platform.WebKit.WKUserContentController
import platform.WebKit.WKUserScript
import platform.WebKit.WKUserScriptInjectionTime
import platform.WebKit.WKWebView
import platform.WebKit.WKWebViewConfiguration
import platform.WebKit.WKWebsiteDataStore
import platform.darwin.NSObject

@Composable
internal actual fun rememberLivePage(key: Any, allowed: (String) -> Boolean): LivePage =
    remember(key) { IosLivePage(allowed) }

/**
 * 직접 조작 영상의 WKWebView 하나를 붙든다. 화면을 잠깐 떠나도 남아 있어야 해서 컴포지션의 뷰보다 오래 산다.
 * 토큰이 한 번이라 주소가 바뀔 때마다 새 WKWebView 를 만든다. WebRTC 는 페이지가 돌린다.
 */
private class IosLivePage(private val allowed: (String) -> Boolean) : LivePage {
    override val iphone = true
    private var web: WKWebView? = null
    private var delegate: LiveDelegate? = null
    private var generation = 0
    private var engine: LiveViewEngine? = null

    @Composable
    override fun View(engine: LiveViewEngine, page: LivePageLoad, modifier: Modifier) {
        UIKitView(
            modifier = modifier,
            factory = { obtain(engine, page) },
            // 손짓은 위의 Compose 가 받는다. 영상은 접근성 트리에 넣지 않는다.
            properties = UIKitInteropProperties(interactionMode = null),
        )
    }

    private fun obtain(engine: LiveViewEngine, page: LivePageLoad): UIView {
        val current = web
        if (current != null && this.engine === engine && generation == page.generation) return current
        release()
        this.engine = engine
        generation = page.generation
        if (!engine.claim(page.generation)) {
            // 쓴 토큰이다.
            engine.pageLost(page.generation)
            return UIView()
        }
        val delegate = LiveDelegate(allowed, engine, page.generation, gone = ::release)
        this.delegate = delegate
        return liveWebView(delegate).also {
            web = it
            load(it, engine, page)
        }
    }

    /** 막는 규칙이 준비된 뒤에만 연다. */
    private fun load(web: WKWebView, engine: LiveViewEngine, page: LivePageLoad) {
        val url = NSURL.URLWithString(page.url)
        val rules = blockRules(page.url)
        val store = WKContentRuleListStore.defaultStore()
        if (url == null || rules == null || store == null || !allowed(page.url)) return engine.pageLost(page.generation)
        store.compileContentRuleListForIdentifier("live-view", rules) { list, _ ->
            if (this.web !== web) return@compileContentRuleListForIdentifier
            if (list == null) return@compileContentRuleListForIdentifier engine.pageLost(page.generation)
            web.configuration.userContentController.addContentRuleList(list)
            web.loadRequest(NSURLRequest.requestWithURL(url, NSURLRequestReloadIgnoringLocalCacheData, 30.0))
        }
    }

    override fun call(call: LiveCall, then: () -> Unit) {
        web?.evaluateJavaScript(call.toJs()) { _, _ -> then() }
    }

    override fun showKeyboard() {
        val web = web ?: return
        web.becomeFirstResponder()
        call(LiveCall.keyboard(true))
    }

    override fun hideKeyboard() {
        val web = web ?: return
        call(LiveCall.keyboard(false))
        web.endEditing(true)
    }

    override fun clipboardText(): String = UIPasteboard.generalPasteboard.string.orEmpty()

    override fun release() {
        web?.let {
            it.stopLoading()
            it.navigationDelegate = null
            it.UIDelegate = null
            // 컨트롤러가 처리기를 붙들고 있다.
            it.configuration.userContentController.removeScriptMessageHandlerForName(BRIDGE)
            it.removeFromSuperview()
        }
        web = null
        delegate = null
        engine = null
    }
}

private const val BRIDGE = "pickle"

/** 페이지가 부르는 이름(`window.PickleLiveNative`)은 안드로이드와 같다. */
private const val BRIDGE_SCRIPT = """window.PickleLiveNative={
state:function(v){window.webkit.messageHandlers.$BRIDGE.postMessage(['state',v])},
deadline:function(s,c){window.webkit.messageHandlers.$BRIDGE.postMessage(['deadline',s,c])},
host:function(h){window.webkit.messageHandlers.$BRIDGE.postMessage(['host',h])}
};"""

/** 받은 주소의 출처(http(s)·ws(s))만 두고 모두 막는다. */
private fun blockRules(url: String): String? {
    val parts = NSURLComponents.componentsWithString(url) ?: return null
    val scheme = parts.scheme?.lowercase() ?: return null
    val host = parts.host?.takeIf { it.isNotEmpty() } ?: return null
    val port = parts.port?.let { ":${it.intValue}" }.orEmpty()
    val socket = if (scheme == "https") "wss" else "ws"
    fun allow(scheme: String): String {
        val filter = "^$scheme://$host$port/".replace(".", "\\\\.").replace("[", "\\\\[").replace("]", "\\\\]")
        return """{"trigger":{"url-filter":"$filter"},"action":{"type":"ignore-previous-rules"}}"""
    }
    return """[{"trigger":{"url-filter":".*"},"action":{"type":"block"}},${allow(scheme)},${allow(socket)}]"""
}

/** JavaScript 만 켜고 저장소·새 창·권한은 모두 막는다(명세 04 §9). */
@OptIn(ExperimentalForeignApi::class)
private fun liveWebView(delegate: LiveDelegate): WKWebView {
    val configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone
    configuration.userContentController.addUserScript(
        WKUserScript(BRIDGE_SCRIPT, WKUserScriptInjectionTime.WKUserScriptInjectionTimeAtDocumentStart, forMainFrameOnly = true),
    )
    configuration.userContentController.addScriptMessageHandler(delegate, BRIDGE)
    return WKWebView(frame = CGRectZero.readValue(), configuration = configuration).also {
        it.navigationDelegate = delegate
        it.UIDelegate = delegate
        it.allowsLinkPreview = false
        it.opaque = false
        it.backgroundColor = UIColor.blackColor
        it.scrollView.backgroundColor = UIColor.blackColor
        // 확대·이동은 페이지가 한다. 자판이 떠도 웹 뷰가 스스로 밀지 않는다.
        it.scrollView.scrollEnabled = false
        it.scrollView.contentInsetAdjustmentBehavior =
            UIScrollViewContentInsetAdjustmentBehavior.UIScrollViewContentInsetAdjustmentNever
    }
}

private class LiveDelegate(
    private val allowed: (String) -> Boolean,
    private val engine: LiveViewEngine,
    private val generation: Int,
    private val gone: () -> Unit,
) : NSObject(), WKNavigationDelegateProtocol, WKUIDelegateProtocol, WKScriptMessageHandlerProtocol {
    override fun userContentController(userContentController: WKUserContentController, didReceiveScriptMessage: WKScriptMessage) {
        val message = didReceiveScriptMessage.body as? List<*> ?: return
        when (message.getOrNull(0)) {
            "state" -> engine.pageState(generation, message.getOrNull(1) as? String ?: return)
            "deadline" -> {
                val remaining = message.getOrNull(1) as? Number ?: return
                val capped = message.getOrNull(2) as? Boolean ?: return
                engine.deadline(generation, remaining.toLong(), capped)
            }
            "host" -> engine.host(generation, message.getOrNull(1) as? String ?: return)
        }
    }

    override fun webView(
        webView: WKWebView,
        decidePolicyForNavigationAction: WKNavigationAction,
        decisionHandler: (WKNavigationActionPolicy) -> Unit,
    ) {
        val url = decidePolicyForNavigationAction.request.URL?.absoluteString
        decisionHandler(
            if (url != null && allowed(url)) WKNavigationActionPolicy.WKNavigationActionPolicyAllow
            else WKNavigationActionPolicy.WKNavigationActionPolicyCancel,
        )
    }

    override fun webView(
        webView: WKWebView,
        decidePolicyForNavigationResponse: WKNavigationResponse,
        decisionHandler: (WKNavigationResponsePolicy) -> Unit,
    ) {
        val status = (decidePolicyForNavigationResponse.response as? NSHTTPURLResponse)?.statusCode ?: 200
        if (decidePolicyForNavigationResponse.forMainFrame && status >= 400) {
            decisionHandler(WKNavigationResponsePolicy.WKNavigationResponsePolicyCancel)
            engine.pageLost(generation)
        } else {
            decisionHandler(WKNavigationResponsePolicy.WKNavigationResponsePolicyAllow)
        }
    }

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailProvisionalNavigation: WKNavigation?, withError: NSError) =
        engine.pageLost(generation)

    @ObjCSignatureOverride
    override fun webView(webView: WKWebView, didFailNavigation: WKNavigation?, withError: NSError) =
        engine.pageLost(generation)

    /** 렌더러가 죽으면 앱은 두고 WKWebView 만 새로 만든다. */
    override fun webViewWebContentProcessDidTerminate(webView: WKWebView) {
        gone()
        engine.pageLost(generation)
    }

    override fun webView(
        webView: WKWebView,
        requestMediaCapturePermissionForOrigin: WKSecurityOrigin,
        initiatedByFrame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: (WKPermissionDecision) -> Unit,
    ) = decisionHandler(WKPermissionDecision.WKPermissionDecisionDeny)
}
