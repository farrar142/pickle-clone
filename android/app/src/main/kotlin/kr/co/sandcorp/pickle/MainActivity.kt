package kr.co.sandcorp.pickle

import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.browser.customtabs.CustomTabsIntent
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.push.AppForeground
import kr.co.sandcorp.pickle.push.PushNotifier
import kr.co.sandcorp.pickle.ui.PickleRoot
import kr.co.sandcorp.pickle.ui.call.CALL_READY
import kr.co.sandcorp.pickle.ui.matchSystemBarIcons
import kr.co.sandcorp.pickle.ui.repaintSystemBars
import kr.co.sandcorp.pickle.ui.peer.GmsQrScanner

class MainActivity : ComponentActivity() {
    private val controller get() = (application as PickleApp).controller

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        matchSystemBarIcons()
        // 셀프 서버를 정하기 전에는 컨트롤러를 만들지 않는다.
        if (BuildConfig.SELF_SERVER && !SelfServer.saved(this)) {
            startActivity(Intent(this, SelfServerActivity::class.java))
            finish()
            return
        }
        val contacts = (application as PickleApp).contacts.withScanner(GmsQrScanner(this))
        setContent {
            PickleTheme {
                PickleRoot(controller, vault = (application as PickleApp).vault, contacts = contacts, calls = if (CALL_READY) (application as PickleApp).calls else null, pcs = (application as PickleApp).pcs, onChangeServer = if (BuildConfig.SELF_SERVER) ::changeServer else null)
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
        if (savedInstanceState == null) openFromNotification(intent)
        else if (intent?.action == PushNotifier.ACTION_OPEN_CHAT) controller.showChat()
        // 처음 열린 주소가 로그인 복귀면 그것부터, 아니면 저장된 세션으로 시작한다. 프로세스가 죽었다 복원돼도(savedInstanceState 가 있어도) 컨트롤러는 새로라 시작해야 한다.
        lifecycleScope.launch { controller.open(intent?.data?.toString(), restored = savedInstanceState != null) }
    }

    /** 밝기·글씨·화면 크기가 바뀌어도 다시 만들지 않는다: 넣던 비밀 값은 메모리에만 있어 같이 사라진다. */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        repaintSystemBars()
    }

    override fun onStart() {
        super.onStart()
        // 어느 탭이든 돌아오면 바로 다시 맞춘다(#347).
        if (AppForeground.onStart()) controller.chat.resume()
    }

    override fun onResume() {
        super.onResume()
        AppForeground.resumed = true
    }

    override fun onPause() {
        AppForeground.resumed = false
        super.onPause()
    }

    override fun onStop() {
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

    /** 다른 서버로: 로그아웃하고 저장한 주소를 지운 뒤 프로세스를 새로 연다(클라이언트가 옛 주소를 쥐고 있다). */
    private fun changeServer() {
        controller.launch {
            signOut()
            SelfServer.clear(this@MainActivity)
            startActivity(Intent.makeRestartActivityTask(componentName))
            Runtime.getRuntime().exit(0)
        }
    }

    private fun openFromNotification(intent: Intent?) {
        when (intent?.action) {
            PushNotifier.ACTION_OPEN_CHAT -> controller.showChat()
            PushNotifier.ACTION_OPEN_CARD -> controller.showChat(intent.getStringExtra(PushNotifier.EXTRA_CARD_ID))
            PushNotifier.ACTION_OPEN_PHONE -> {
                controller.showChat()
                intent.getStringExtra(PushNotifier.EXTRA_PHONE_CALL_ID)?.let { (application as PickleApp).calls.phone?.open(it, tapped = true) }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        openFromNotification(intent)
        lifecycleScope.launch { controller.onLink(intent.data?.toString()) }
    }
}
