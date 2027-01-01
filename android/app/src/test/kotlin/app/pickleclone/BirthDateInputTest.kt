package app.pickleclone

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import kotlinx.datetime.LocalDate
import app.pickleclone.ui.BirthDateInput
import app.pickleclone.ui.BirthIssue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BirthDateInputTest {
    private val today = LocalDate(2026, 12, 21)

    @Test
    fun 올바른_날짜는_YYYY_MM_DD로_한_자리_월일도_채운다() {
        assertEquals("1990-01-31", BirthDateInput.isoOrNull("1990", "01", "31", today))
        assertEquals("1990-01-05", BirthDateInput.isoOrNull("1990", "1", "5", today))
        assertEquals("2000-02-29", BirthDateInput.isoOrNull("2000", "2", "29", today))
    }

    @Test
    fun 덜_채우면_검사도_보내기도_하지_않는다() {
        assertNull(BirthDateInput.issue("199", "1", "1", today))
        assertNull(BirthDateInput.isoOrNull("199", "1", "1", today))
        assertNull(BirthDateInput.isoOrNull("1990", "", "1", today))
    }

    @Test
    fun 없는_날짜는_막는다() {
        assertEquals(BirthIssue.Invalid, BirthDateInput.issue("1990", "13", "01", today))
        assertEquals(BirthIssue.Invalid, BirthDateInput.issue("1990", "02", "30", today))
        assertEquals(BirthIssue.Invalid, BirthDateInput.issue("1999", "02", "29", today))
        assertEquals(BirthIssue.Invalid, BirthDateInput.issue("1990", "00", "10", today))
        assertEquals(BirthIssue.Invalid, BirthDateInput.issue("1899", "12", "31", today))
        assertNull(BirthDateInput.isoOrNull("1990", "02", "30", today))
    }

    @Test
    fun 오늘_이후는_미래로_막는다() {
        assertEquals(BirthIssue.Future, BirthDateInput.issue("2026", "12", "22", today))
        assertNull(BirthDateInput.issue("2026", "12", "21", today))
    }

    @Test
    fun 숫자만_받고_길이를_자른다() {
        assertEquals("1990", BirthDateInput.digits("19a90-1", BirthDateInput.YEAR_LENGTH))
        assertEquals("12", BirthDateInput.digits("123", BirthDateInput.PART_LENGTH))
    }

    @Test
    fun `한국의 만 19세 미만만 저장 전에 확인받는다`() {
        val today = kotlinx.datetime.LocalDate(2027, 1, 2)
        assertTrue(BirthDateInput.locks("2008-01-03", "KR", today))
        assertFalse(BirthDateInput.locks("2008-01-02", "KR", today))
        assertFalse(BirthDateInput.locks("2010-01-01", "JP", today))
    }
}
