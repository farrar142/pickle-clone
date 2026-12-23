package kr.co.sandcorp.pickle.ui.live

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import java.io.ByteArrayInputStream
import kr.co.sandcorp.pickle.live.LiveCall
import kr.co.sandcorp.pickle.protocol.LivePageLoad
import kr.co.sandcorp.pickle.protocol.LiveViewEngine

/**
 * 직접 조작 영상의 WebView 하나를 붙든다. 화면을 잠깐 떠나도 남아 있어야 해서 컴포지션의 뷰보다 오래 산다.
 * 토큰이 한 번이라 주소가 바뀔 때마다 새 WebView 를 만든다.
 */
internal class LiveWebHolder(private val allowed: (String) -> Boolean) {
    private var web: WebView? = null
    private var generation = 0
    private var engine: LiveViewEngine? = null

    fun obtain(context: Context, engine: LiveViewEngine, page: LivePageLoad): View {
        val current = web
        if (current != null && this.engine === engine && generation == page.generation) {
            (current.parent as? ViewGroup)?.removeView(current)
            return current
        }
        release()
        this.engine = engine
        generation = page.generation
        if (!engine.claim(page.generation)) {
            // 쓴 토큰이다(액티비티가 다시 만들어졌다).
            engine.pageLost(page.generation)
            return View(context)
        }
        return LiveWebView(context).also {
            configureLiveWebView(it, allowed, engine, page.generation, onGone = ::release)
            web = it
            it.loadUrl(page.url)
        }
    }

    fun call(call: LiveCall, then: () -> Unit = {}) {
        web?.evaluateJavascript(call.toJs()) { then() }
    }

    fun view(): WebView? = web

    fun release() {
        web?.let {
            (it.parent as? ViewGroup)?.removeView(it)
            it.destroy()
        }
        web = null
        engine = null
    }
}

/** 여기서 친 글은 남의 사이트에 넣는 값이라 키보드가 배우지도 추천하지도 않게 한다. 입력 종류는 그대로다(비밀번호 형식이면 한글이 막힌다). */
internal class LiveWebView(context: Context) : WebView(context) {
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        // 페이지의 값이 먼저 채워져야 덮이지 않는다.
        val connection = super.onCreateInputConnection(outAttrs)
        outAttrs.imeOptions = outAttrs.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        if (outAttrs.inputType and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT) {
            outAttrs.inputType = outAttrs.inputType or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        return connection
    }
}

/** 페이지가 부르는 `PickleLiveNative`. JavaBridge 스레드에서 와서 메인으로 옮긴다. */
internal class LiveBridge(
    private val engine: LiveViewEngine,
    private val generation: Int,
    private val post: (() -> Unit) -> Unit = { block -> Handler(Looper.getMainLooper()).post(block) },
) {
    @JavascriptInterface
    fun state(value: String) = post { engine.pageState(generation, value) }

    @JavascriptInterface
    fun deadline(remainingSec: Double, capped: Boolean) = post { engine.deadline(generation, remainingSec.toLong(), capped) }

    @JavascriptInterface
    fun host(host: String) = post { engine.host(generation, host) }
}

/** JavaScript 만 켜고, 빌드한 live 출처 밖·파일·저장소·새 창·권한은 모두 막는다(명세 §9). */
@SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
internal fun configureLiveWebView(web: WebView, allowed: (String) -> Boolean, engine: LiveViewEngine, generation: Int, onGone: () -> Unit) {
    with(web.settings) {
        javaScriptEnabled = true
        allowFileAccess = false
        allowContentAccess = false
        domStorageEnabled = false
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        setGeolocationEnabled(false)
        mediaPlaybackRequiresUserGesture = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        cacheMode = WebSettings.LOAD_NO_CACHE
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)
    web.addJavascriptInterface(LiveBridge(engine, generation), "PickleLiveNative")
    web.webViewClient = LiveWebClient(allowed, lost = { engine.pageLost(generation) }, gone = onGone)
    web.webChromeClient = object : WebChromeClient() {
        // 첫 프레임 전의 video 에 WebView 가 그리는 회색 재생 그림을 비운다.
        override fun getDefaultVideoPoster(): Bitmap = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)

        override fun onPermissionRequest(request: PermissionRequest) = request.deny()

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            callback.onReceiveValue(null)
            return true
        }
    }
}

internal class LiveWebClient(private val allowed: (String) -> Boolean, private val lost: () -> Unit, private val gone: () -> Unit) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = !allowed(request.url.toString())

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        if (allowed(request.url.toString())) null else WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) lost()
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
        if (request.isForMainFrame) lost()
    }

    /** 렌더러가 죽으면 앱은 두고 WebView 만 새로 만든다. */
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        gone()
        lost()
        return true
    }
}
