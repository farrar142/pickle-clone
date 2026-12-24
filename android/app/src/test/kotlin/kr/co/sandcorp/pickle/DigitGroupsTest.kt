package kr.co.sandcorp.pickle

import androidx.compose.ui.text.AnnotatedString
import kr.co.sandcorp.pickle.ui.CARD_EXPIRY_GROUPS
import kr.co.sandcorp.pickle.ui.CARD_NUMBER_GROUPS
import kr.co.sandcorp.pickle.ui.DigitGroups
import org.junit.Assert.assertEquals
import org.junit.Test

class DigitGroupsTest {
    private fun DigitGroups.shown(raw: String) = filter(AnnotatedString(raw)).text.text

    @Test
    fun 카드_번호와_유효기간을_나눠_보이고_마지막_칸_뒤에는_붙이지_않는다() {
        assertEquals("1234 5678 9012 3456", CARD_NUMBER_GROUPS.shown("1234567890123456"))
        assertEquals("1234", CARD_NUMBER_GROUPS.shown("1234"))
        assertEquals("1234 5", CARD_NUMBER_GROUPS.shown("12345"))
        assertEquals("12/30", CARD_EXPIRY_GROUPS.shown("1230"))
        assertEquals("12", CARD_EXPIRY_GROUPS.shown("12"))
    }

    @Test
    fun 직접_나눠_넣은_값은_그대로_보인다() {
        assertEquals("12/2030", CARD_EXPIRY_GROUPS.shown("12/2030"))
        assertEquals("1234-5678", CARD_NUMBER_GROUPS.shown("1234-5678"))
    }

    @Test
    fun 커서는_나눔표를_건너_제자리를_지킨다() {
        val raw = "1234567890123456"
        val mapping = CARD_NUMBER_GROUPS.filter(AnnotatedString(raw)).offsetMapping
        val shown = CARD_NUMBER_GROUPS.shown(raw)
        for (at in 0..raw.length) assertEquals(at, mapping.transformedToOriginal(mapping.originalToTransformed(at)))
        // 나눔표 바로 뒤에 커서를 놓으면 앞 묶음 끝으로 간다 — 지우면 숫자 하나가 지워진다.
        assertEquals(4, mapping.transformedToOriginal(5))
        for (at in 0..shown.length) assertEquals(true, mapping.transformedToOriginal(at) in 0..raw.length)
    }
}
