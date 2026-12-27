package app.pickleclone.designsystem

import kotlin.test.assertEquals
import kotlin.test.Test

class RevealTest {
    private fun shown(s: String) = revealText(s).text

    private fun hex(cp: Int) = cp.toString(16).uppercase().padStart(4, '0')

    private fun string(cp: Int): String =
        if (cp < 0x10000) cp.toChar().toString()
        else charArrayOf((0xD800 + ((cp - 0x10000) shr 10)).toChar(), (0xDC00 + ((cp - 0x10000) and 0x3FF)).toChar()).concatToString()

    @Test
    fun 보통_글은_그대로다() {
        assertEquals("""git commit -m "정리 — 끝"  && ls""", shown("""git commit -m "정리 — 끝"  && ls"""))
        assertEquals(emptyList<IntRange>(), revealText("ls -al").marks)
    }

    @Test
    fun 줄바꿈과_탭은_표시한_뒤에도_줄을_바꾼다() {
        assertEquals("a↵\nb⇥c[U+000D]↵\n", shown("a\nb\tc\r\n"))
    }

    @Test
    fun 보이지_않는_글자와_방향을_바꾸는_글자는_코드로_보인다() {
        val hidden = listOf(0x202E, 0x2066, 0x200B, 0x200D, 0xFEFF, 0x00AD, 0x00A0, 0x3000, 0x2028, 0x3164, 0x2800, 0xFE0F, 0x034F, 0x001B, 0xE0041, 0xE000, 0xD800)
        for (cp in hidden) {
            assertEquals("a[U+${hex(cp)}]b", shown("a" + string(cp) + "b"))
        }
    }

    @Test
    fun 표시한_자리를_알려_준다() {
        val r = revealText("a‮b")
        assertEquals(listOf("[U+202E]"), r.marks.map { r.text.substring(it) })
    }

    @Test
    fun 오른쪽에서_왼쪽으로_쓰는_글자는_순서를_바꾸지_못한다() {
        assertEquals("‎א‎‎ב‎ 1", shown("אב 1"))
    }

    @Test
    fun 경로는_구분자_뒤에서_줄을_바꿀_수_있다() {
        assertEquals("C:\\\u200BUsers\\\u200B피클", breakAtSeparators(revealText("C:\\Users\\피클")).text)
        assertEquals("dir /s", breakAtSeparators(revealText("dir /s")).text)
        val r = breakAtSeparators(revealText("a/b\u202E"))
        assertEquals(listOf("[U+202E]"), r.marks.map { r.text.substring(it) })
    }
}
