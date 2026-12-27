package app.pickleclone.designsystem

/** 유니코드 일반 범주에서 원문 표시에 필요한 구분. */
internal enum class CharKind {
    /** Cc, Cf, Zl, Zp, Co, Cn, Cs */
    Invisible,

    /** Zs */
    Space,
    Visible,
}

internal expect fun charKind(codePoint: Int): CharKind

/** 양방향 속성이 R, AL, AN. */
internal expect fun isRightToLeft(codePoint: Int): Boolean
