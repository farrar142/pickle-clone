package app.pickleclone.debug

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import app.pickleclone.ui.TransferDevice
import app.pickleclone.ui.TransferRole
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.vault.ProximityException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow

/** 카메라와 블루투스 없이 QR·challenge·proof 를 글로 옮긴다. QR 의 줄바꿈은 `|` 로 적는다. */
class PasteTransferDevice(private val screenLock: () -> Boolean) : TransferDevice {
    override val link = PasteProximityLink()
    override val model = "붙여 넣기 기기"
    val qr = MutableStateFlow<String?>(null)
    private val scanned = Channel<String>(Channel.CONFLATED)
    override val scanner = QrScanner { scanned.receive() }

    fun scan(text: String) {
        scanned.trySend(text.trim().replace('|', '\n'))
    }

    override suspend fun prepare(role: TransferRole): ProximityException.Reason? = null
    override fun hasScreenLock() = screenLock()
    override fun openSettings(reason: ProximityException.Reason) = Unit
    override fun qrShown(qr: String?) {
        this.qr.value = qr
    }
}

/** 옮길 글과 붙여 넣는 칸을 [content] 위에 둔다. */
@Composable
fun PastePanelLayout(device: PasteTransferDevice, content: @Composable () -> Unit) {
    val qr by device.qr.collectAsState()
    val shown by device.link.shown.collectAsState()
    var input by remember { mutableStateOf("") }
    Column {
        Surface(Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.surfaceVariant) {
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
        Box(Modifier.weight(1f).consumeWindowInsets(WindowInsets.statusBars)) { content() }
    }
}
