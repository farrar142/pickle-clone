package app.pickleclone.ui

import kotlin.test.Test
import kotlin.test.assertEquals

/** 접근 기록의 글 다듬기는 아이폰의 정규식 엔진에서도 돌아야 한다. */
class AccessLogTextTest {
    @Test
    fun 작업_제목의_이모지와_주소를_뺀다() {
        assertEquals("우유 주문 · pay.example", rowDetail("「🛒 https://shop.example/a 에서 우유 주문」 작업에서 pay.example에 저장한 값을 넣음"))
        // 변형 선택자(U+FE0F)와 ZWJ(U+200D)로 이어진 이모지도 남기지 않는다.
        assertEquals("장보기 · pay.example", rowDetail("「❤️‍🔥 장보기」 작업에서 pay.example에 저장한 값을 넣음"))
    }
}
