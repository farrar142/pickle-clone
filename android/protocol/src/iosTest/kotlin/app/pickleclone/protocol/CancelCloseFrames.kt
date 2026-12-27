package app.pickleclone.protocol

// `NSURLSessionWebSocketTask` 는 취소해도 빈 닫기 프레임 하나를 보낸다. 답은 기다리지 않는다.
internal actual val cancelCloseFrames: List<Int> = listOf(0)
