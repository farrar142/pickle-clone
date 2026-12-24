package kr.co.sandcorp.pickle.ui

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation

/**
 * 숫자만 있는 값을 [breaks] 자리에서 [separator] 로 끊어 **보이기만** 한다. 값은 그대로다.
 * 구분자를 직접 넣은 값은 손대지 않는다.
 */
internal data class DigitGroups(val breaks: List<Int>, val separator: Char) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val raw = text.text
        if (!raw.all { it in '0'..'9' }) return TransformedText(text, OffsetMapping.Identity)
        val used = breaks.filter { it < raw.length }
        val shown = buildString {
            raw.forEachIndexed { i, c ->
                if (i in used) append(separator)
                append(c)
            }
        }
        return TransformedText(
            AnnotatedString(shown),
            object : OffsetMapping {
                override fun originalToTransformed(offset: Int) = offset + used.count { it < offset }
                override fun transformedToOriginal(offset: Int) = offset - used.indices.count { used[it] + it < offset }
            },
        )
    }
}

internal val CARD_NUMBER_GROUPS = DigitGroups(listOf(4, 8, 12, 16), ' ')
internal val CARD_EXPIRY_GROUPS = DigitGroups(listOf(2), '/')
