package app.pickleclone.vault

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertFailsWith

class ChaChaKeyWrapperTest {
    private val wrapper = ChaChaKeyWrapper { ByteArray(32) { 7 } }
    private val master = ByteArray(32) { it.toByte() }

    @Test
    fun 감싼_키는_같은_aad_로만_풀린다() {
        val wrapped = wrapper.wrap(master, "a".encodeToByteArray())

        assertContentEquals(master, wrapper.unwrap(wrapped, "a".encodeToByteArray()))
        assertFailsWith<VaultCryptoException> { wrapper.unwrap(wrapped, "b".encodeToByteArray()) }
        assertFailsWith<VaultCryptoException> { wrapper.unwrap(ByteArray(3), "a".encodeToByteArray()) }
    }
}
