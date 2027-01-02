package app.pickleclone

import org.junit.Assert.assertEquals
import org.junit.Test
import app.pickleclone.ui.objectParticle
import app.pickleclone.ui.subjectParticle

class KoreanTest {
    @Test
    fun 받침이_있으면_을_없으면_를() {
        assertEquals("을", objectParticle("피클"))
        assertEquals("를", objectParticle("피피"))
        assertEquals("를", objectParticle("삐뺘"))
        assertEquals("를", objectParticle("나무 "))
    }

    @Test
    fun 한글로_안_끝나면_조사를_뺀다() {
        assertEquals("", objectParticle("Bob"))
        assertEquals("", objectParticle("피클2"))
    }

    @Test
    fun 받침이_있으면_이_없으면_가_한글이_아니면_뺀다() {
        assertEquals("이", subjectParticle("피클"))
        assertEquals("가", subjectParticle("콩이"))
        assertEquals("", subjectParticle("Bob"))
    }
}
