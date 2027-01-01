package app.pickleclone

import app.pickleclone.protocol.DeepLink
import androidx.core.app.NotificationManagerCompat
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.runtime.remember
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import app.pickleclone.ui.DisplayTheme
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import app.pickleclone.push.AppForeground
import app.pickleclone.push.PushNotifier
import app.pickleclone.push.TaskProgressNotifier
import app.pickleclone.ui.PickleRoot
import app.pickleclone.ui.matchSystemBarIcons
import app.pickleclone.ui.repaintSystemBars
import app.pickleclone.scan.GmsQrScanner
import app.pickleclone.ui.LocalPairScanner
import app.pickleclone.ui.LocalStoreCheckout
import androidx.compose.runtime.CompositionLocalProvider

class MainActivity : ComponentActivity() {
    private val controller get() = (application as PickleApp).controller
    private val lock get() = (application as PickleApp).lock

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        matchSystemBarIcons()
        val scanner = GmsQrScanner(this)
        val contacts = (application as PickleApp).contacts.withScanner(scanner)
        setContent {
            DisplayTheme((application as PickleApp).display) {
                CompositionLocalProvider(LocalPairScanner provides scanner, LocalStoreCheckout provides remember { PlayCheckout(this@MainActivity) }) {
                    val notifier = remember { PushNotifier(this@MainActivity) }
                    val review = remember { playStoreReview(this@MainActivity) }
                    val passkeys = remember { AndroidPasskeys(this@MainActivity) }
                    PickleRoot(controller, passkeys = passkeys, review = review, notifier = notifier, vault = (application as PickleApp).vault, contacts = contacts, calls = (application as PickleApp).calls, pcs = (application as PickleApp).pcs, lock = lock)
                }
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                controller.effects.collect { effect ->
                    if (effect is Effect.OpenUrl) CustomTabsIntent.Builder().build().launchUrl(this@MainActivity, Uri.parse(effect.url))
                }
            }
        }
        // 금고: 채팅에 들어온 때와 다시 앞으로 올 때마다 접근을 이어 간다(명세 03 §4).
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                controller.screen.map { it is Screen.Chat }.distinctUntilChanged().collect { inChat ->
                    if (inChat) controller.launch { (application as PickleApp).vault.onForeground() }
                }
            }
        }
        // 복원된 화면에는 같은 인텐트가 다시 온다: 이미 간 카드로 또 끌고 가지 않는다.
        if (savedInstanceState == null) openFromOutside(intent)
        if (savedInstanceState == null) openFromNotification(intent)
        else if (intent?.action == PushNotifier.ACTION_OPEN_CHAT) lock.afterUnlock { controller.showChat() }
        // 처음 열린 주소가 로그인 복귀면 그것부터, 아니면 저장된 세션으로 시작한다. 프로세스가 죽었다 복원돼도(savedInstanceState 가 있어도) 컨트롤러는 새로라 시작해야 한다.
        // 최근 앱 목록에서 다시 연 것이면 `pickle://` 을 또 하지 않는다.
        val replayed = (intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        val link = intent?.data?.toString()?.takeUnless { replayed && DeepLink.parse(it) != null }
        val restored = savedInstanceState != null
        // 잠겨 있으면 링크는 해제 뒤에 연다. 시작은 그대로 한다.
        val held = lock.locked && !restored && link != null
        if (held) openLink(link)
        lifecycleScope.launch { controller.open(link.takeUnless { held }, restored) }
    }

    /** 밝기·글씨·화면 크기·휴대폰 언어가 바뀌어도 다시 만들지 않는다: 넣던 비밀 값은 메모리에만 있어 같이 사라진다. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        repaintSystemBars()
        (application as PickleApp).display.refreshLanguage()
    }

    private fun openLink(link: String?) = lock.afterUnlock { controller.launch { onLink(link) } }

    override fun onStart() {
        lock.comeBack()
        super.onStart()
        // 어느 탭이든 돌아오면 바로 다시 맞춘다(#347).
        if (AppForeground.onStart()) controller.chat.resume()
        TaskProgressNotifier.cancelEnded(this)
    }

    override fun onResume() {
        super.onResume()
        // 휴대폰은 Activity 를 띄울 때 프로세스 기본 언어(Compose 문구가 읽는다)를 앱 설정으로 되돌린다. 화면을 그리기 전에 다시 넣는다.
        (application as PickleApp).display.refreshLanguage()
        AppForeground.resumed = true
        restoreLiveNotices()
        reportTaskProgress()
    }

    private var taskProgressOn: Boolean? = null

    /** 알림 설정에서 「작업 진행」을 바꾸고 돌아오면 서버에 다시 알린다. 처음 값은 로그인할 때의 등록이 싣는다. */
    private fun reportTaskProgress() {
        val on = TaskProgressNotifier.channelOn(this)
        if (taskProgressOn != null && taskProgressOn != on) controller.launch { syncPushToken() }
        taskProgressOn = on
    }

    private var notificationsEnabled = false

    /** 권한 창·설정에서 알림을 켜고 돌아온 때에 도는 전화의 알림을 띄운다. */
    private fun restoreLiveNotices() {
        val enabled = NotificationManagerCompat.from(this).areNotificationsEnabled()
        if (enabled && !notificationsEnabled) {
            val app = application as PickleApp
            controller.launch { PushNotifier(app).restoreLive(app.api, app.sessions, controller.chat.state.value.cards) }
        }
        notificationsEnabled = enabled
    }

    override fun onPause() {
        AppForeground.resumed = false
        super.onPause()
    }

    override fun onStop() {
        // 설정 변경으로 다시 만드는 것은 뒤로 간 것이 아니다.
        if (!isChangingConfigurations) lock.leave()
        if (AppForeground.onStop(isChangingConfigurations)) {
            val chat = controller.chat.state.value
            PushNotifier(this).notifyPending(chat.cards, chat.answering)
            // 받는 화면을 두고 나갔다.
            (application as PickleApp).calls.phone?.let { phone ->
                phone.ringingId?.let { PushNotifier(this).notifyRinging(it, phone.ringingLabel.orEmpty()) }
            }
        }
        super.onStop()
    }

    private fun openFromNotification(intent: Intent?) {
        when (intent?.action) {
            PushNotifier.ACTION_OPEN_CHAT -> lock.afterUnlock { controller.showChat() }
            PushNotifier.ACTION_OPEN_CARD -> lock.afterUnlock { controller.showChat(intent.getStringExtra(PushNotifier.EXTRA_CARD_ID)) }
            PushNotifier.ACTION_OPEN_CONTACTS -> lock.afterUnlock { controller.showContacts() }
            PushNotifier.ACTION_OPEN_PHONE -> {
                lock.afterUnlock { controller.showChat() }
                // 걸려 온 통화는 덮개 위에 바로 뜬다.
                intent.getStringExtra(PushNotifier.EXTRA_PHONE_CALL_ID)?.let { (application as PickleApp).calls.phone?.open(it, tapped = true) }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openFromNotification(intent)
        openLink(intent.data?.toString())
        openFromOutside(intent)
    }

    /** 다른 앱의 공유와 어시스턴트 부르기. 잠겨 있으면 푼 뒤에 받는다. */
    private fun openFromOutside(intent: Intent?) {
        if (intent == null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        val incoming = incomingOf(this, intent) ?: return
        lock.afterUnlock { controller.receive(incoming) }
    }
}
