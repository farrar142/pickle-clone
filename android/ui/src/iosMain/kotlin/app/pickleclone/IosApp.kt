package app.pickleclone

import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.uikit.OnFocusBehavior
import androidx.compose.ui.window.ComposeUIViewController
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ApiResult
import app.pickleclone.protocol.ChatEngine
import app.pickleclone.protocol.LoginBrowser
import app.pickleclone.protocol.PcLinks
import app.pickleclone.protocol.PcsApi
import app.pickleclone.protocol.PhoneKey
import app.pickleclone.protocol.PickleApi
import app.pickleclone.protocol.SessionManager
import app.pickleclone.protocol.StoreChatCache
import app.pickleclone.protocol.WebSocketChatTransport
import app.pickleclone.storage.AppStorage
import app.pickleclone.storage.IosOutboxStore
import app.pickleclone.storage.IosPcStore
import app.pickleclone.storage.IosSessionStore
import app.pickleclone.storage.SecureEnclavePhoneKey
import app.pickleclone.ui.LocalNotYet
import app.pickleclone.ui.NotYet
import app.pickleclone.call.CallEngine
import app.pickleclone.call.CallForeground
import app.pickleclone.call.iosCallTransport
import app.pickleclone.ui.call.callEntry
import app.pickleclone.ui.elapsedMillis
import app.pickleclone.ui.Notifier
import app.pickleclone.ui.PickleRoot
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import platform.Foundation.NSNotificationCenter
import platform.Foundation.NSOperationQueue
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationWillEnterForegroundNotification
import platform.UIKit.UIViewController
import platform.UIKit.UIWindow
import platform.UIKit.UIWindowScene

/** 아이폰에 아직 없는 것(#992). 채운 것은 여기서 뺀다. */
private val NOT_YET = setOf(NotYet.Vault, NotYet.Notifications, NotYet.Takeover, NotYet.Files, NotYet.Contacts, NotYet.Pc)

/**
 * 아이폰의 앱 조립(안드로이드의 `PickleApp`). 앱에 하나만 만든다.
 *
 * [phoneKey] 는 Secure Enclave 가 없는 개발 빌드의 대체 키다. 없으면 Secure Enclave 를 쓴다.
 * [newCallEngine] 은 Swift 의 LiveKit 구현이다. 통화마다 새로 만든다.
 */
class IosApp(
    serverUrl: String,
    appScheme: String,
    allowLocalHttp: Boolean,
    appVersion: String,
    model: String,
    phoneKey: PhoneKey?,
    newCallEngine: () -> CallEngine,
) {
    private val baseUrl = serverUrl(serverUrl, allowLocalHttp)
    private val storage = AppStorage()
    private val store = IosSessionStore(storage)
    private val api = PickleApi(baseUrl, platform = "ios")
    private val sessions = SessionManager(api, store)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val browser = LoginBrowser(baseUrl, ::keyWindow, appScheme.ifEmpty { null })

    private val controller = AppController(
        api = api,
        sessions = sessions,
        store = store,
        install = InstallInfo(store.deviceId(), model, appVersion),
        serverBaseUrl = baseUrl,
        scope = scope,
        chat = ChatEngine(
            api,
            sessions,
            WebSocketChatTransport(baseUrl),
            CoroutineScope(SupervisorJob() + Dispatchers.IO),
            outboxStore = IosOutboxStore(storage),
            cache = StoreChatCache(store),
        ),
    )

    /** PC 연결. PC 화면을 켤 때(#992) 잇는다. */
    internal val pcLinks by lazy {
        PcLinks(
            PcsApi(baseUrl, sessions),
            phoneKey ?: SecureEnclavePhoneKey(),
            IosPcStore(storage),
            displayName = { (sessions.authorized { api.me(it) } as? ApiResult.Ok)?.value?.user?.let { it.name.orEmpty() } },
        )
    }

    /** 통화는 앱이 떠 있을 때만 받는다. 통화 중에 뒤로 가면 오디오 배경 모드가 잇는다. */
    private val calls = callEntry(
        scope,
        api,
        sessions,
        controller,
        { openMic -> iosCallTransport(newCallEngine(), openMic) },
        object : CallForeground {
            override fun start(pickleName: String) = Unit

            override fun stop() = Unit
        },
        foregroundName = "",
        now = ::elapsedMillis,
    )

    init {
        scope.launch { controller.effects.collect { if (it is Effect.OpenUrl) signInWithBrowser(it.url) } }
        NSNotificationCenter.defaultCenter.addObserverForName(UIApplicationWillEnterForegroundNotification, null, NSOperationQueue.mainQueue) {
            controller.chat.resume()
        }
        scope.launch { controller.open(null, restored = false) }
    }

    fun viewController(): UIViewController = ComposeUIViewController(
        // 키보드는 화면의 `imePadding` 이 피한다. 여기서 화면을 또 밀면 두 번 올라간다.
        configure = { onFocusBehavior = OnFocusBehavior.DoNothing },
    ) {
        PickleTheme {
            CompositionLocalProvider(LocalNotYet provides NOT_YET) {
                // 아이폰 키보드에는 닫는 키가 없다. 누를 것이 없는 곳을 누르면 닫는다.
                val focus = LocalFocusManager.current
                Box(Modifier.pointerInput(focus) { detectTapGestures { focus.clearFocus() } }) {
                    PickleRoot(controller, Notifier.None, calls = calls)
                }
            }
        }
    }

    /** 개발용 앱 스킴 링크로 열렸을 때. */
    fun openUrl(url: String) {
        scope.launch { controller.onLink(url) }
    }

    private fun signInWithBrowser(url: String) {
        scope.launch {
            try {
                browser.open(url)?.let { controller.onLink(it) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: IllegalStateException) {
                // 창을 열지 못했다. 로그인 화면이 그대로라 다시 누를 수 있다.
            }
        }
    }

    private fun keyWindow(): UIWindow = UIApplication.sharedApplication.connectedScenes
        .filterIsInstance<UIWindowScene>()
        .flatMap { scene -> scene.windows.filterIsInstance<UIWindow>() }
        .first { it.isKeyWindow() }
}
