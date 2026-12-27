package app.pickleclone.vault

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.datetime.YearMonth

class CardNumbersTest {
    @Test
    fun 카드_번호는_묶어_적거나_다른_숫자를_붙여도_알아본다() {
        assertTrue(containsCardNumber("4111 1111 1111 1111"))
        assertTrue(containsCardNumber("내 카드 4111-1111-1111-1111 야"))
        assertTrue(containsCardNumber("2 4111111111111111 03"))
        assertFalse(containsCardNumber("4111 1111 1111 1112"))
        assertFalse(containsCardNumber("전화 010-0000-0000, 금액 1,000,000,000,000원"))
        assertFalse(containsCardNumber("주문번호 000000000000"))
    }

    @Test
    fun 카드는_적힌_달의_끝까지_쓴다() {
        val today = YearMonth(2030, 12)
        assertFalse(cardExpired("12/30", today))
        assertTrue(cardExpired("11/2030", today))
        assertEquals(CardProblem.EXPIRED, cardProblems(CardInput("4111111111111111", "11/30", "000", "FAKE"), today)[CardField.EXPIRY])
    }
}
