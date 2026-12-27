package app.pickleclone.debug

import android.app.KeyguardManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.pickleclone.PickleApp
import app.pickleclone.push.PushNotifier
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.LocalTransferDevice
import app.pickleclone.ui.PickleRoot
import app.pickleclone.ui.TransferDevice
import app.pickleclone.ui.TransferRole
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.vault.ProximityException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow

/** 카메라와 블루투스 없이 QR·challenge·proof 를 글로 옮긴다. QR 의 줄바꿈은 `|` 로 적는다. */
private class PasteTransferDevice(private val keyguard: KeyguardManager) : TransferDevice {
    override val link = PasteProximityLink()
    override val model = "붙여 넣기 기기"
    val qr = MutableStateFlow<String?>(null)
    private val scanned = Channel<String>(Channel.CONFLATED)
    override val scanner = QrScanner { scanned.receive() }

    fun scan(text: String) {
        scanned.trySend(text.trim().replace('|', '\n'))
    }

    override suspend fun prepare(role: TransferRole): ProximityException.Reason? = null
    override fun hasScreenLock() = keyguard.isDeviceSecure
    override fun openSettings(reason: ProximityException.Reason) = Unit
    override fun qrShown(qr: String?) {
        this.qr.value = qr
    }
}

/**
 * debug 빌드 전용: 키 옮기기를 붙여 넣기로 돌린다(명세 13). 로그인은 앱에서 먼저 하고
 * `adb shell am start -n <패키지>/app.pickleclone.debug.TransferPasteActivity` 로 연다.
 */
class TransferPasteActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val app = application as PickleApp
        val device = PasteTransferDevice(getSystemService(KeyguardManager::class.java))
        setContent {
            PickleTheme {
                CompositionLocalProvider(LocalTransferDevice provides device) {
                    Box {
                        PickleRoot(app.controller, notifier = remember { PushNotifier(this@TransferPasteActivity) }, vault = app.vault, contacts = app.contacts, calls = app.calls, pcs = app.pcs)
                        PastePanel(device, Modifier.align(Alignment.TopCenter))
                    }
                }
            }
        }
    }
}

@androidx.compose.runtime.Composable
private fun PastePanel(device: PasteTransferDevice, modifier: Modifier) {
    val qr by device.qr.collectAsState()
    val shown by device.link.shown.collectAsState()
    var input by remember { mutableStateOf("") }
    Surface(modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.surfaceVariant) {
        Column(Modifier.statusBarsPadding()) {
            SelectionContainer {
                Column {
                    qr?.let { Text(it.replace('\n', '|'), style = MaterialTheme.typography.labelSmall) }
                    shown?.let { Text(it, style = MaterialTheme.typography.labelSmall) }
                }
            }
            OutlinedTextField(input, { input = it }, Modifier.fillMaxWidth(), label = { Text("붙여 넣기") }, singleLine = true)
            TextButton({
                if (input.startsWith("pickle.vault.transfer")) device.scan(input) else device.link.paste(input)
                input = ""
            }) { Text("넣기") }
        }
    }
}
