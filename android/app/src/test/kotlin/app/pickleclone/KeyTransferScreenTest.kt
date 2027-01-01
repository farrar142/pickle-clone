package app.pickleclone

import androidx.compose.ui.test.hasText
import app.pickleclone.vault.TransferKeyPair
import app.pickleclone.vault.TransferQr
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.ui.KeySendScreen
import app.pickleclone.ui.KeySetupContent
import app.pickleclone.ui.KeySetupScreen
import app.pickleclone.ui.LocalTransferDevice
import androidx.compose.runtime.CompositionLocalProvider
import app.pickleclone.ui.SendConfirm
import app.pickleclone.ui.SetupState
import app.pickleclone.ui.TransferDevice
import app.pickleclone.ui.TransferRole
import app.pickleclone.ui.peer.QrScanner
import app.pickleclone.vault.KeyState
import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.ProximityLink
import app.pickleclone.vault.SendState
import app.pickleclone.vault.SetupSubject
import app.pickleclone.vault.TransferClaim
import app.pickleclone.debug.PasteProximityLink
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private class UnlockedOrNot(private val locked: Boolean) : TransferDevice {
    override val link: ProximityLink = PasteProximityLink()
    override val model = "test"
    override val scanner: QrScanner? = null
    override suspend fun prepare(role: TransferRole): ProximityException.Reason? = null
    override fun hasScreenLock() = locked
    override fun openSettings(reason: ProximityException.Reason) = Unit
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class KeyTransferScreenTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun `키가 다른 화면에서 다른 기기에서 가져오기를 고른다`() {
        var received = 0
        compose.setContent {
            PickleTheme {
                KeySetupContent(SetupState.Shown(KeyState.Mismatch), SetupSubject.LOGIN, {}, {}, {}, {}, onReceive = { received++ })
            }
        }
        compose.onNodeWithText("다른 기기에서 가져오기").performClick()
        compose.runOnIdle { assertEquals(1, received) }
    }

    @Test
    fun `이 기기에 다른 계정의 키만 있으면 계정이 다르다고 알리고 로그아웃한다`() {
        val server = FakeServer()
        val node = FakeVault(server)
        node.keyStore.keys["other-user"] = ByteArray(32)
        val vault = node.vault(Harness(server))
        var signedOut = 0
        compose.setContent { PickleTheme { KeySetupScreen(vault) { signedOut++ } } }
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("이 기기의 로그인 계정이 달라요", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("로그아웃").performClick()
        compose.runOnIdle {
            assertEquals(1, signedOut)
            // 키를 바꾸던 것으로 적어 두지 않는다.
            assertNull(node.pending.pending)
        }
        server.shutdown()
    }

    @Test
    fun `가까이 있는 것이 확인되고 화면 잠금이 있어야 보낸다`() {
        var state by mutableStateOf(SendState.Confirm(TransferClaim("새 휴대폰", "2026-01-02T03:04:00Z"), nearby = false))
        compose.setContent { PickleTheme { SendConfirm(state, UnlockedOrNot(locked = false), onCancel = {}, onSend = { error("보내면 안 된다") }) } }
        compose.onNodeWithText("보내기").assertIsNotEnabled()
        compose.runOnIdle { state = state.copy(nearby = true) }
        compose.onNodeWithText("보내기").assertIsEnabled().performClick()
        compose.onNodeWithText("키를 보내려면 화면 잠금을 켜 주세요").assertExists()
    }

    @Test
    fun `다른 계정의 QR 이면 로그아웃을 권한다`() {
        val server = FakeServer()
        val vault = FakeVault(server).vault(Harness(server))
        val other = TransferQr("request-1", "user-other", TransferKeyPair().publicKey).encode()
        val device = object : TransferDevice by UnlockedOrNot(locked = true) {
            override val scanner = QrScanner { other }
        }
        var signedOut = 0
        compose.setContent { PickleTheme { CompositionLocalProvider(LocalTransferDevice provides device) { KeySendScreen(vault, onClose = {}, onSignOut = { signedOut++ }) } } }
        compose.waitUntil(5_000) { compose.onAllNodes(hasText("로그아웃")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("로그아웃").performClick()
        compose.runOnIdle { assertEquals(1, signedOut) }
        server.shutdown()
    }

    @Test
    fun `흐름 안의 다시 찍기는 블루투스부터 다시 확인한다`() {
        val server = FakeServer()
        val vault = FakeVault(server).vault(Harness(server))
        var off: ProximityException.Reason? = null
        var scans = 0
        val device = object : TransferDevice by UnlockedOrNot(locked = true) {
            override val scanner = QrScanner { scans++; "옮기기 QR 이 아닌 글" }
            override suspend fun prepare(role: TransferRole) = off
        }
        compose.setContent { PickleTheme { CompositionLocalProvider(LocalTransferDevice provides device) { KeySendScreen(vault, onClose = {}) } } }
        compose.waitForIdle()
        off = ProximityException.Reason.OFF
        compose.onNodeWithText("다시 찍기").performClick()
        compose.onNodeWithText("블루투스를 켜 주세요", substring = true).assertExists()
        compose.runOnIdle { assertEquals(1, scans) }
        server.shutdown()
    }
}
