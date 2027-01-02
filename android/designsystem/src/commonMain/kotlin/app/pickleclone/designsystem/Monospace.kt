package app.pickleclone.designsystem

import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily

/** 주소·확인 코드처럼 글자 그대로 대조해야 하는 글의 고정폭 글꼴. */
val MonospaceSpan = SpanStyle(fontFamily = FontFamily.Monospace)

fun TextStyle.monospace(): TextStyle = copy(fontFamily = FontFamily.Monospace)
