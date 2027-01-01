package app.pickleclone.vault

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** 값은 서버의 `hpkeSeal` 로 만들었다(비공개 키는 0x07 32바이트). */
class NaverSetupKeyTest {
    private val key = NaverSetupKey.decode("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc")!!
    private val enc = "cS0M9q26GYRs1xJMjOHSjreZBWZl-CAQJ0nqk6rRNjw"
    private val ct = "PGSX27YrtM_hhZWIfIq9MRj-AxpS71kk2A6H9Q"

    @Test
    fun 서버가_잠근_글을_그_작업에서만_푼다() {
        assertEquals("E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20", key.publicKey)
        assertEquals("ABCD1234EFGH", key.open(enc, ct, "user-1", "task-1"))
        assertNull(key.open(enc, ct, "user-1", "task-2"))
        assertNull(NaverSetupKey().open(enc, ct, "user-1", "task-1"))
    }
}
