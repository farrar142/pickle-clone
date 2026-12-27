package app.pickleclone.protocol

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import platform.AuthenticationServices.ASPresentationAnchor
import platform.AuthenticationServices.ASWebAuthenticationPresentationContextProvidingProtocol
import platform.AuthenticationServices.ASWebAuthenticationSession
import platform.AuthenticationServices.ASWebAuthenticationSessionCallback
import platform.AuthenticationServices.ASWebAuthenticationSessionErrorCodeCanceledLogin
import platform.AuthenticationServices.ASWebAuthenticationSessionErrorDomain
import platform.Foundation.NSURL
import platform.darwin.NSObject

/**
 * 로그인에 쓰는 시스템 브라우저(`ASWebAuthenticationSession`). 콜백은 서버 호스트의 주소만 받는다.
 * `scheme` 이 `null` 이면 https 콜백(Associated Domains 필요), 아니면 개발용 앱 스킴 콜백이다.
 */
class LoginBrowser(private val serverBaseUrl: String, private val anchor: () -> ASPresentationAnchor, private val scheme: String? = null) {
    /** 콜백 주소. 사람이 닫았거나 다른 호스트의 주소면 `null`. 로그인 창이 이미 열려 있어도 `null` 이다. */
    suspend fun open(url: String, path: String = AuthLink.PATH): String? {
        if (!opening.tryLock()) return null
        try {
            return authenticate(url, path)
        } finally {
            opening.unlock()
        }
    }

    private suspend fun authenticate(url: String, path: String): String? = withContext(Dispatchers.Main) {
        val host = checkNotNull(parseUri(serverBaseUrl)?.host) { "서버 주소에 호스트가 없다" }
        val start = checkNotNull(NSURL.URLWithString(url)) { "열 수 없는 주소다" }
        val callback = scheme?.let { ASWebAuthenticationSessionCallback.callbackWithCustomScheme(it) }
            ?: ASWebAuthenticationSessionCallback.callbackWithHTTPSHost(host, path = path)
        // provider 는 약한 참조라 끝날 때까지 들고 있는다.
        val provider = Provider(anchor)
        suspendCancellableCoroutine { continuation ->
            val session = ASWebAuthenticationSession(uRL = start, callback = callback) { result, error ->
                provider.hashCode()
                if (!continuation.isActive) return@ASWebAuthenticationSession
                when {
                    result != null -> continuation.resume(result.absoluteString?.takeIf { fromServer(it, serverBaseUrl) })
                    error?.domain == ASWebAuthenticationSessionErrorDomain && error?.code == ASWebAuthenticationSessionErrorCodeCanceledLogin ->
                        continuation.resume(null)
                    else -> continuation.resumeWithException(IllegalStateException(error?.localizedDescription ?: "로그인 창을 열지 못했다"))
                }
            }
            session.presentationContextProvider = provider
            continuation.invokeOnCancellation { session.cancel() }
            if (!session.start() && continuation.isActive) continuation.resumeWithException(IllegalStateException("로그인 창을 열지 못했다"))
        }
    }

    private companion object {
        val opening = Mutex()
    }

    private class Provider(private val anchor: () -> ASPresentationAnchor) : NSObject(), ASWebAuthenticationPresentationContextProvidingProtocol {
        override fun presentationAnchorForWebAuthenticationSession(session: ASWebAuthenticationSession): ASPresentationAnchor = anchor()
    }
}

internal fun fromServer(callback: String, serverBaseUrl: String): Boolean {
    val host = parseUri(callback)?.host ?: return false
    return host == parseUri(serverBaseUrl)?.host
}
