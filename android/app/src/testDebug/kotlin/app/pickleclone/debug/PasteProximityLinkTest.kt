package app.pickleclone.debug

import app.pickleclone.vault.ProximityException
import app.pickleclone.vault.TransferKeyPair
import app.pickleclone.vault.confirmNearby
import app.pickleclone.vault.proveNearby
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PasteProximityLinkTest {
    private val keys = TransferKeyPair()

    @Test
    fun `글을 서로 붙여 넣으면 두 쪽이 같은 r 을 얻는다`() = runTest {
        val holder = PasteProximityLink()
        val newDevice = PasteProximityLink()
        val confirmed = async { holder.confirmNearby(keys.publicKey, "tr-fake") }
        var received: ByteArray? = null
        launch { newDevice.proveNearby(keys, "tr-fake") { received = it } }
        runCurrent()
        newDevice.paste(holder.shown.value!!)
        runCurrent()
        holder.paste(newDevice.shown.value!!)
        assertArrayEquals(confirmed.await()!!, received!!)
    }

    @Test
    fun `틀린 proof 는 받지 않고 30초가 지나면 끝난다`() = runTest {
        val holder = PasteProximityLink()
        val confirmed = async { holder.confirmNearby(keys.publicKey, "tr-fake") }
        runCurrent()
        holder.paste("AAAAAAAAAAAAAAAAAAAAAA")
        assertNull(confirmed.await())
    }

    @Test
    fun `넣어 둔 실패를 낸다`() = runTest {
        for (reason in ProximityException.Reason.entries) {
            val link = PasteProximityLink(reason)
            val thrown = runCatching { link.confirmNearby(keys.publicKey, "tr-fake") }.exceptionOrNull()
            assertEquals(reason, (thrown as ProximityException).reason)
        }
    }
}
