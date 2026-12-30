package app.pickleclone.designsystem

import app.pickleclone.protocol.PickleLook
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertTrue

class PickleLookPngTest {
    @Test
    fun 모습을_PNG_로_만든다() {
        val png = pickleLookPng(PickleLook("shape", "blue", "ㅎ", "knit"), 64)
        assertContentEquals(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47), png.copyOf(4))
        assertTrue(png.size > 200)
    }
}
