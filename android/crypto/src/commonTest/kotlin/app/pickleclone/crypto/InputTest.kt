package app.pickleclone.crypto

import kotlin.test.Test
import kotlin.test.assertFailsWith

/** 두 플랫폼이 같은 입력을 같게 거절한다. */
class InputTest {
    @Test
    fun `서명 시드는 32바이트만 받는다`() {
        for (size in listOf(0, 31, 33, 64)) {
            assertFailsWith<IllegalArgumentException> { ed25519Sign(ByteArray(size), ByteArray(1)) }
            assertFailsWith<IllegalArgumentException> { ed25519Public(ByteArray(size)) }
        }
    }

    @Test
    fun `빈 HMAC 키는 받지 않는다`() {
        assertFailsWith<IllegalArgumentException> { hmacSha256(ByteArray(0), ByteArray(1)) }
    }
}
