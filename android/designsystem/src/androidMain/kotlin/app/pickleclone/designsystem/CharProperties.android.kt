package app.pickleclone.designsystem

internal actual fun charKind(codePoint: Int): CharKind = when (Character.getType(codePoint).toByte()) {
    Character.CONTROL, Character.FORMAT, Character.LINE_SEPARATOR, Character.PARAGRAPH_SEPARATOR,
    Character.PRIVATE_USE, Character.UNASSIGNED, Character.SURROGATE,
    -> CharKind.Invisible
    Character.SPACE_SEPARATOR -> CharKind.Space
    else -> CharKind.Visible
}

internal actual fun isRightToLeft(codePoint: Int): Boolean = Character.getDirectionality(codePoint).let {
    it == Character.DIRECTIONALITY_RIGHT_TO_LEFT || it == Character.DIRECTIONALITY_RIGHT_TO_LEFT_ARABIC || it == Character.DIRECTIONALITY_ARABIC_NUMBER
}
