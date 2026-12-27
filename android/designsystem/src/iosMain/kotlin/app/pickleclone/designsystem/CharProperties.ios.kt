package app.pickleclone.designsystem

import app.pickleclone.designsystem.icu.U_ARABIC_NUMBER
import app.pickleclone.designsystem.icu.U_CONTROL_CHAR
import app.pickleclone.designsystem.icu.U_FORMAT_CHAR
import app.pickleclone.designsystem.icu.U_LINE_SEPARATOR
import app.pickleclone.designsystem.icu.U_PARAGRAPH_SEPARATOR
import app.pickleclone.designsystem.icu.U_PRIVATE_USE_CHAR
import app.pickleclone.designsystem.icu.U_RIGHT_TO_LEFT
import app.pickleclone.designsystem.icu.U_RIGHT_TO_LEFT_ARABIC
import app.pickleclone.designsystem.icu.U_SPACE_SEPARATOR
import app.pickleclone.designsystem.icu.U_SURROGATE
import app.pickleclone.designsystem.icu.U_UNASSIGNED
import app.pickleclone.designsystem.icu.u_charDirection
import app.pickleclone.designsystem.icu.u_charType

// Apple 의 ICU 는 사용자 정의 영역의 U+F8FF(Apple 로고)를 기호로 본다.
private const val APPLE_LOGO = 0xF8FF

internal actual fun charKind(codePoint: Int): CharKind = if (codePoint == APPLE_LOGO) CharKind.Invisible else when (u_charType(codePoint).toUInt()) {
    U_CONTROL_CHAR, U_FORMAT_CHAR, U_LINE_SEPARATOR, U_PARAGRAPH_SEPARATOR,
    U_PRIVATE_USE_CHAR, U_UNASSIGNED, U_SURROGATE,
    -> CharKind.Invisible
    U_SPACE_SEPARATOR -> CharKind.Space
    else -> CharKind.Visible
}

internal actual fun isRightToLeft(codePoint: Int): Boolean = u_charDirection(codePoint).let {
    it == U_RIGHT_TO_LEFT || it == U_RIGHT_TO_LEFT_ARABIC || it == U_ARABIC_NUMBER
}
