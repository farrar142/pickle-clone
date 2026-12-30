package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.ChatItem

/** 말풍선 메뉴 자리: 답장, 이 말부터 지우기(명세 18 §5). */
@Composable
internal fun BubbleMenu(item: ChatItem, bubble: @Composable () -> Unit) {
    bubble()
}
