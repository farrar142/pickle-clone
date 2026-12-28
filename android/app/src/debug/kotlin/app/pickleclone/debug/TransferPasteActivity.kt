package app.pickleclone.debug

import android.app.KeyguardManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import app.pickleclone.PickleApp
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.push.PushNotifier
import app.pickleclone.ui.LocalTransferDevice
import app.pickleclone.ui.PickleRoot

/**
 * debug 빌드 전용: 키 옮기기를 붙여 넣기로 돌린다(명세 13). 로그인은 앱에서 먼저 하고
 * `adb shell am start -n <패키지>/app.pickleclone.debug.TransferPasteActivity` 로 연다.
 */
class TransferPasteActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as PickleApp
        val keyguard = getSystemService(KeyguardManager::class.java)
        val device = PasteTransferDevice { keyguard.isDeviceSecure }
        setContent {
            PickleTheme {
                CompositionLocalProvider(LocalTransferDevice provides device) {
                    PastePanelLayout(device) {
                        PickleRoot(app.controller, notifier = remember { PushNotifier(this@TransferPasteActivity) }, vault = app.vault, contacts = app.contacts, calls = app.calls, pcs = app.pcs)
                    }
                }
            }
        }
    }
}
