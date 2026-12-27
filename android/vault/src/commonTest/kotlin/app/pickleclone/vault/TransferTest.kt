package app.pickleclone.vault

import kotlin.test.Test

class TransferTest {
    private val v = Vectors.transfer
    private val requestId = v.str("request_id")
    private val userId = v.str("user_id")
    private val keyId = v.str("key_id")
    private val secret = bytes(v.str("secret"))
    private val masterKey = bytes(v.str("master_key"))
    private val keys = TransferKeyPair(bytes(v.str("private_key")))
    private val publicKey = keys.publicKey
    private val challenge = bytes(v.str("challenge"))
    private val sealed = SealedMasterKey(bytes(v.str("sealed_enc")), bytes(v.str("sealed_ct")))

    private fun open(sealed: SealedMasterKey = this.sealed, secret: ByteArray = this.secret, userId: String = this.userId, requestId: String = this.requestId, keyId: String = this.keyId) =
        VaultTransfer.openMasterKey(keys, secret, userId, requestId, keyId, sealed)

    @Test
    fun `벡터와 바이트까지 같다`() {
        assertEquals(v.str("public_key"), B64u.encode(publicKey))
        assertEquals(v.str("service_uuid"), VaultTransfer.serviceUuid(publicKey, requestId))
        assertArrayEquals(challenge, VaultTransfer.sealChallenge(publicKey, requestId, secret, bytes(v.str("challenge_seed"))))
        assertArrayEquals(secret, VaultTransfer.openChallenge(keys, requestId, challenge))
        assertEquals(v.str("proof"), B64u.encode(VaultTransfer.proof(secret, requestId)))
        val made = VaultTransfer.sealMasterKey(publicKey, secret, userId, requestId, keyId, masterKey, bytes(v.str("seal_seed")))
        assertArrayEquals(sealed.enc, made.enc)
        assertArrayEquals(sealed.ct, made.ct)
        assertArrayEquals(masterKey, open())
    }

    @Test
    fun `QR 은 다섯 줄만 받는다`() {
        val text = v.str("qr")
        val qr = TransferQr.parse(text)!!
        assertEquals(requestId, qr.requestId)
        assertEquals(userId, qr.userId)
        assertArrayEquals(publicKey, qr.publicKey)
        assertEquals(text, TransferQr(requestId, userId, publicKey).encode())
        val lines = text.split('\n')
        val bad = listOf(
            "",
            "$text\n",
            lines.dropLast(1).joinToString("\n"),
            (listOf("pickle.vault.other") + lines.drop(1)).joinToString("\n"),
            (lines.take(1) + "2" + lines.drop(2)).joinToString("\n"),
            (lines.take(2) + "" + lines.drop(3)).joinToString("\n"),
            (lines.take(4) + B64u.encode(ByteArray(31))).joinToString("\n"),
            (lines.take(4) + "${lines[4]}=").joinToString("\n"),
            text.replace("\n", "\r\n"),
        )
        for (candidate in bad) assertNull(candidate, TransferQr.parse(candidate))
        assertThrows(VaultCryptoException::class) { TransferQr("a\nb", userId, publicKey).encode() }
    }

    @Test
    fun `r 이나 aad 가 다르면 열지 못한다`() {
        assertThrows(VaultCryptoException::class) { open(secret = ByteArray(16)) }
        assertThrows(VaultCryptoException::class) { open(userId = "other") }
        assertThrows(VaultCryptoException::class) { open(requestId = "other") }
        assertThrows(VaultCryptoException::class) { open(keyId = "other") }
        assertThrows(VaultCryptoException::class) { VaultTransfer.openChallenge(keys, "other", challenge) }
        assertThrows(VaultCryptoException::class) { VaultTransfer.openChallenge(keys, requestId, challenge.copyOf(63)) }
        assertThrows(VaultCryptoException::class) { VaultTransfer.openChallenge(TransferKeyPair(), requestId, challenge) }
    }

    @Test
    fun `MK 가 32바이트가 아니면 버린다`() {
        val info = "pickle.vault.v1.transfer\n${B64u.encode(secret)}"
        val aad = "pickle.vault.v1.transfer\n$userId\n$requestId\n$keyId".encodeToByteArray()
        val short = Hpke.seal(publicKey, info, aad, ByteArray(31) { 1 }, ByteArray(32) { 2 })
        assertThrows(VaultCryptoException::class) { open(SealedMasterKey(short.enc, short.ct)) }
    }

    @Test
    fun `차수가 작은 공개 키에는 봉인하지 않는다`() {
        assertThrows(VaultCryptoException::class) { VaultTransfer.sealChallenge(ByteArray(32), requestId, secret) }
    }

    @Test
    fun `proof 는 r 과 요청이 모두 같아야 맞다`() {
        val proof = VaultTransfer.proof(secret, requestId)
        assertTrue(VaultTransfer.proofMatches(secret, requestId, proof))
        assertFalse(VaultTransfer.proofMatches(secret, "other", proof))
        assertFalse(VaultTransfer.proofMatches(ByteArray(16), requestId, proof))
        assertFalse(VaultTransfer.proofMatches(secret, requestId, proof.copyOf(15)))
    }
}
