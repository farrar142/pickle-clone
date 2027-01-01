package app.pickleclone

/** 원격 푸시와 잠금 화면 현황의 Swift 구현. 빌드 값(`PICKLE_PUSH`)이 없는 빌드에는 없다. */
interface PushBridge {
    /** 원격 알림에 등록하고, FCM 토큰을 받거나 바뀔 때마다 [onToken] 을 부른다. */
    fun register(onToken: (String) -> Unit)

    /** 작업·통화의 현황을 띄우거나 고친다. 새로 띄운 현황의 푸시 토큰은 [onToken] 으로 온다. */
    fun activity(key: String, state: String, title: String, body: String, ended: Boolean, onToken: (String) -> Unit)

    fun endActivities()

    /** 떠 있는 현황을 다시 그린다(내용 숨기기가 바뀌었을 때). */
    fun redrawActivities()

    /** FCM 토큰을 버리고 새로 받는다. 새 것은 [register] 의 `onToken` 으로 온다. */
    fun forget()
}
