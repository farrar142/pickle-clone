package app.pickleclone.vault

import app.pickleclone.crypto.sha256
import kotlin.test.Test

/** 두 플랫폼이 같은 입력을 같게 거절한다. */
class RejectionTest {
    private val private = ByteArray(32) { 3 }
    private val seed = ByteArray(32) { 1 }
    private val keys = AccountKeys.derive(sha256("fake-master-key".encodeToByteArray()))

    @Test
    fun `HPKE 가 받지 않는 입력`() {
        assertThrows(VaultCryptoException::class) { Hpke.seal(ByteArray(32), "fake", ByteArray(0), ByteArray(1), seed) }
        assertThrows(VaultCryptoException::class) { Hpke.seal(ByteArray(31), "fake", ByteArray(0), ByteArray(1), seed) }
        assertThrows(VaultCryptoException::class) { Hpke.seal(x25519Public(private), "fake", ByteArray(0), ByteArray(0), seed) }
        val sealed = Hpke.seal(x25519Public(private), "fake", ByteArray(0), ByteArray(1), seed)
        assertEquals(1, Hpke.open(private, sealed.enc, "fake", ByteArray(0), sealed.ct).size)
        assertThrows(VaultCryptoException::class) { Hpke.open(private, ByteArray(32), "fake", ByteArray(0), sealed.ct) }
        assertThrows(VaultCryptoException::class) { Hpke.open(private, sealed.enc, "other", ByteArray(0), sealed.ct) }
        assertThrows(VaultCryptoException::class) { Hpke.open(private, sealed.enc, "fake", ByteArray(0), sealed.ct.copyOf(16)) }
    }

    @Test
    fun `짝 없는 대리 문자는 어디에 들어와도 받지 않는다`() {
        val lone = "a\uD800"
        assertFalse(VaultValues.isStoredValue(lone))
        assertThrows(VaultCryptoException::class) { Bind.item(keys, lone, listOf("r1"), emptyList(), false) }
        assertThrows(VaultCryptoException::class) { Bind.cardSite(keys, "user-fake", "r1", listOf(lone)) }
        assertThrows(VaultCryptoException::class) { Bind.keyProof(keys, "user-fake", lone) }
        assertThrows(VaultCryptoException::class) { ListRequests.sign(keys, LogFamily.SETTING, after = lone) }
    }

    @Test
    fun `짝 없는 대리 문자가 든 접근 기록 이름은 건너뛴다`() {
        val log = AccessLog(keys)
        val tag = B64u.encode(ByteArray(32))
        assertNull(log.readSetting("a\uD800.b.c.d.e.$tag"))
        assertNull(log.readEvent("a\uD800.b.c.$tag"))
        assertEquals(emptyList<AccessEntry>(), log.settingChanges(listOf("a\uD800.b.c.d.e.$tag")))
    }
}
