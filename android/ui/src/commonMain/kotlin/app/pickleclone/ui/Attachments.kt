package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import app.pickleclone.protocol.AttachmentLibrary
import app.pickleclone.protocol.AttachmentTray
import app.pickleclone.protocol.MessageAttachment
import app.pickleclone.protocol.PickSource

/** 채팅의 첨부: 입력칸 위의 올리는 것과 보낸 것 다시 읽기. */
class AttachmentUi(val tray: AttachmentTray, val library: AttachmentLibrary)

/** 없으면 입력칸에 첨부 단추를 두지 않는다. */
val LocalAttachments = staticCompositionLocalOf<AttachmentUi?> { null }

/** 「연결된 앱 및 서비스」가 여는 화면. */
val LocalOpenConnections = staticCompositionLocalOf<(() -> Unit)?> { null }

internal const val CONNECTIONS_PAGE = "ConnectedApps"

/** 시스템 고르기. [remaining] 은 더 붙일 수 있는 수다. */
interface AttachmentPicker {
    fun photos(remaining: Int)

    fun files(remaining: Int)

    /** 앱 안 촬영. 사진 한 장을 찍는다. */
    fun camera(remaining: Int)
}

/**
 * 고른 것은 [onPicked] 로 온다. 사진은 읽을 때 긴 변 1600px JPEG 로 바꾸고 위치·기기 정보를 지운다.
 * 동영상은 서버 정책대로 줄이고 위치 정보를 지운다.
 */
@Composable
expect fun rememberAttachmentPicker(onPicked: (List<PickSource>) -> Unit): AttachmentPicker

/** 보낸 파일을 받아 시스템에서 연다. */
@Composable
expect fun rememberAttachmentOpener(library: AttachmentLibrary): (MessageAttachment) -> Unit
