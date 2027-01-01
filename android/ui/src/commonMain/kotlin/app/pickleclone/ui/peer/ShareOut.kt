package app.pickleclone.ui.peer

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.ImageBitmap

/** 연락처 ID·링크를 앱 밖으로 내보낸다. */
internal interface ShareOut {
    fun copy(text: String)

    /** 시스템 공유 창을 연다. */
    fun share(link: String)

    /** 초대 카드 그림과 말을 함께 공유 창으로. [card] 를 못 만들었으면 말만. */
    fun invite(card: ImageBitmap?, message: String)

    /** 문자 앱을 [message] 를 채워 연다. */
    fun sms(message: String)
}

@Composable
internal expect fun rememberShareOut(): ShareOut

/** QR 의 칸. `[x][y]` 가 참이면 어두운 칸이고 바깥 여백까지 든다. null 이면 만들 수 없다. */
internal expect fun qrCells(value: String): List<BooleanArray>?
