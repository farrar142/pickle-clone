package kr.co.sandcorp.pickle

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.browser.customtabs.CustomTabsIntent
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kotlinx.coroutines.launch
import kr.co.sandcorp.pickle.ui.PickleRoot

class MainActivity : ComponentActivity() {
    private val controller get() = (application as PickleApp).controller

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            PickleTheme {
                PickleRoot(controller)
            }
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                controller.effects.collect { effect ->
                    if (effect is Effect.OpenUrl) CustomTabsIntent.Builder().build().launchUrl(this@MainActivity, Uri.parse(effect.url))
                }
            }
        }
        // 처음 열린 주소가 로그인 복귀면 그것부터, 아니면 저장된 세션으로 시작한다. 프로세스가 죽었다 복원돼도(savedInstanceState 가 있어도) 컨트롤러는 새로라 시작해야 한다.
        lifecycleScope.launch { controller.open(intent?.data?.toString(), restored = savedInstanceState != null) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        lifecycleScope.launch { controller.onLink(intent.data?.toString()) }
    }
}
