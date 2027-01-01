package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.MessageAttachment

/** 말풍선에서 앱 밖으로 내보내는 것. 모두 시스템 공유 창을 연다. */
internal interface BubbleShare {
    fun text(text: String)

    /** 받아서 함께 내보낸다. */
    fun files(files: List<MessageAttachment>)

    /** 지금 앱 화면의 그림. */
    fun screen()
}

@Composable
internal expect fun rememberBubbleShare(library: AttachmentLibrary?): BubbleShare
