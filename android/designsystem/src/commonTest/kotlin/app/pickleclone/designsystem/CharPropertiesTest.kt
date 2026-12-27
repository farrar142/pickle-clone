package app.pickleclone.designsystem

import kotlin.test.Test
import kotlin.test.assertEquals

/** 안드로이드(java.lang.Character)와 iOS(ICU)가 같이 맞춰야 하는 판정. */
class CharPropertiesTest {
    private val kinds = mapOf(
        CharKind.Invisible to listOf(
            0x0000, 0x0007, 0x001B, 0x007F, 0x0085, // Cc
            0x00AD, 0x061C, 0x180E, 0x200B, 0x200E, 0x202A, 0x202E, 0x2060, 0x2066, 0x2069, 0xFEFF, 0xFFF9, 0x1D173, 0xE0001, 0xE0041, // Cf
            0x2028, 0x2029, // Zl, Zp
            0xE000, 0xF8FF, 0xF0000, 0x10FFFD, // Co
            0x0378, 0xFFFE, 0xFFFF, 0x2FFFF, 0x10FFFF, // Cn
            0xD800, 0xDFFF, // Cs
        ),
        CharKind.Space to listOf(0x0020, 0x00A0, 0x1680, 0x2000, 0x2007, 0x200A, 0x202F, 0x205F, 0x3000),
        CharKind.Visible to listOf(0x0041, 0x00E9, 0x0301, 0x05D0, 0x0627, 0x0E01, 0x3164, 0xAC00, 0xD7A3, 0x2800, 0xFE0F, 0x034F, 0x1F600, 0x20000),
    )

    private val rightToLeft = listOf(0x05D0, 0x05EA, 0x0627, 0x0628, 0x0660, 0x066B, 0x0710, 0x07C0, 0x200F, 0xFB1D, 0xFE8D, 0x10800, 0x1E900, 0x1EE00)

    private val notRightToLeft = listOf(0x0041, 0x0030, 0x0020, 0x002F, 0x0301, 0x05B0, 0x064B, 0x200E, 0x202B, 0x202E, 0x2067, 0x3042, 0xAC00, 0x1F600)

    @Test
    fun 글자_종류() {
        val wrong = kinds.flatMap { (kind, points) -> points.filter { charKind(it) != kind }.map { "${it.toString(16)} $kind != ${charKind(it)}" } }
        assertEquals(emptyList(), wrong)
    }

    @Test
    fun 오른쪽에서_왼쪽으로_쓰는_글자() {
        assertEquals(emptyList(), rightToLeft.filterNot(::isRightToLeft).map { it.toString(16) })
        assertEquals(emptyList(), notRightToLeft.filter(::isRightToLeft).map { it.toString(16) })
    }
}
