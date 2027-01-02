package app.pickleclone

/** 원격 푸시의 Swift 구현. 빌드 값(`PICKLE_PUSH`)이 없는 빌드에는 없다. */
interface PushBridge {
    /** 원격 알림에 등록하고, FCM 토큰을 받거나 바뀔 때마다 [onToken] 을 부른다. */
    fun register(onToken: (String) -> Unit)

    /** FCM 토큰을 버리고 새로 받는다. 새 것은 [register] 의 `onToken` 으로 온다. */
    fun forget()
}
