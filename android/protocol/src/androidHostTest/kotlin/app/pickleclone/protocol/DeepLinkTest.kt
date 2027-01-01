package app.pickleclone.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class DeepLinkTest {
    @Test
    fun `통화·채팅·계정·초안을 읽고, 그 밖은 버린다`() {
        assertEquals(DeepLink.Chat, DeepLink.parse("pickle://chat"))
        assertEquals(DeepLink.Call, DeepLink.parse("pickle://call/"))
        assertEquals(DeepLink.Account, DeepLink.parse("PICKLE://account"))
        assertEquals(DeepLink.Draft("장보기 목록"), DeepLink.parse("pickle://draft?text=%EC%9E%A5%EB%B3%B4%EA%B8%B0+%EB%AA%A9%EB%A1%9D"))
        assertEquals(DeepLink.Draft(""), DeepLink.parse("pickle://draft"))
        assertNull(DeepLink.parse("pickle://pay?amount=1"))
        assertNull(DeepLink.parse("https://pickle.example.com/chat"))
    }
}
