package app.pickleclone.vault

import kotlin.test.Test
import kotlin.test.assertEquals

/** 접근 기록의 작업 이름에서 기호를 빼는 일은 아이폰에서도 같아야 한다. */
class SymbolsTest {
    @Test
    fun 이모지와_이음_문자를_빼고_글은_남긴다() {
        assertEquals(" 우유 주문", "\uD83D\uDED2 우유 주문".withoutSymbols())
        // 변형 선택자(U+FE0F)와 ZWJ(U+200D)로 이어진 이모지, BMP 밖 한자.
        assertEquals(" 장보기 \uD840\uDC00", "\u2764\uFE0F\u200D\uD83D\uDD25 장보기 \uD840\uDC00".withoutSymbols())
    }
}
