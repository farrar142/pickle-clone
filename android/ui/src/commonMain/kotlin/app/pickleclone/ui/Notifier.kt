package app.pickleclone.ui

import androidx.compose.runtime.staticCompositionLocalOf

/** 기기 설정에서 막힐 수 있는 알림 종류. */
enum class NotificationKind { TaskDone, Peer, TaskProgress, Friend }

/** 화면이 알림을 거두고 기기의 알림 설정을 여는 곳. */
interface Notifier {
    /** 이 기기가 작업 진행 알림을 띄운다(안드로이드). 아니면 그 설정 줄을 두지 않는다. */
    val showsTaskProgress: Boolean get() = false

    /** 「작업 진행」을 껐다: 떠 있는 진행 알림을 지운다. */
    fun clearTaskProgress() {}

    /** 채팅에서 본 카드의 알림을 거둔다. */
    fun cancelSeen(cardIds: Set<String>)

    /** 그 용건의 대화를 열었다: 대화 시작 알림을 거둔다. */
    fun cancelStart(errandId: String) {}

    /** 그 전화의 결과·기록을 봤다. 늦게 온 푸시도 띄우지 않는다. */
    fun seenPhone(phoneCallId: String)

    /** 받는 화면이 보여 걸려 온 전화의 알림을 거둔다. */
    fun cancelRinging(phoneCallId: String)

    /** 기기에서 막혀 있으면 푸는 설정 화면을 여는 동작, 아니면 null. */
    fun unblock(kind: NotificationKind): (() -> Unit)?

    /** 휴대폰이 앱의 알림을 모두 막고 있으면 그것을 푸는 설정을 여는 동작, 아니면 null. */
    fun blockedSettings(): (() -> Unit)? = null

    /** 알림이 없는 곳(화면 테스트·미리보기). */
    object None : Notifier {
        override fun cancelSeen(cardIds: Set<String>) {}
        override fun seenPhone(phoneCallId: String) {}
        override fun cancelRinging(phoneCallId: String) {}
        override fun unblock(kind: NotificationKind): (() -> Unit)? = null
    }
}

val LocalNotifier = staticCompositionLocalOf<Notifier> { Notifier.None }
