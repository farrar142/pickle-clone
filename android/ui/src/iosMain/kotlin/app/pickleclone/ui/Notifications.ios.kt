package app.pickleclone.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import platform.Foundation.NSURL
import platform.UIKit.UIApplication
import platform.UIKit.UIApplicationOpenSettingsURLString
import platform.UserNotifications.UNAuthorizationOptionAlert
import platform.UserNotifications.UNAuthorizationOptionBadge
import platform.UserNotifications.UNAuthorizationOptionSound
import platform.UserNotifications.UNAuthorizationStatusAuthorized
import platform.UserNotifications.UNAuthorizationStatusDenied
import platform.UserNotifications.UNAuthorizationStatusProvisional
import platform.UserNotifications.UNMutableNotificationContent
import platform.UserNotifications.UNNotification
import platform.UserNotifications.UNNotificationRequest
import platform.UserNotifications.UNNotificationSound
import platform.UserNotifications.UNUserNotificationCenter
import platform.darwin.dispatch_async
import platform.darwin.dispatch_get_main_queue

/** 아이폰의 알림. 원격 푸시가 없는 빌드에서도 앱이 켜져 있는 동안의 알림은 뜬다. */
object IosNotifications : Notifier {
    private val center get() = UNUserNotificationCenter.currentNotificationCenter()
    private var denied by mutableStateOf(false)

    /** 작업 진행을 잠금 화면 현황으로 보인다. */
    var liveActivities = false

    override val showsTaskProgress: Boolean get() = liveActivities

    /** 「작업 진행」을 껐을 때 떠 있는 현황을 끝낸다. */
    var endActivities: () -> Unit = {}

    override fun clearTaskProgress() = endActivities()

    /** 처음 한 번만 시스템이 묻는다. */
    fun ask() {
        center.requestAuthorizationWithOptions(UNAuthorizationOptionAlert or UNAuthorizationOptionSound or UNAuthorizationOptionBadge) { _, _ -> refresh() }
    }

    /** 설정 앱에서 바꾼 것을 다시 읽는다. */
    fun refresh() {
        center.getNotificationSettingsWithCompletionHandler { settings ->
            val off = settings?.authorizationStatus == UNAuthorizationStatusDenied
            dispatch_async(dispatch_get_main_queue()) { denied = off }
        }
    }

    /** 알림이 실제로 뜨는 때만(허용됨) [block] 을 메인에서 부른다. */
    fun ifShown(block: () -> Unit) {
        center.getNotificationSettingsWithCompletionHandler { settings ->
            val status = settings?.authorizationStatus
            if (status == UNAuthorizationStatusAuthorized || status == UNAuthorizationStatusProvisional) dispatch_async(dispatch_get_main_queue()) { block() }
        }
    }

    /** [hidden] 이면(앱 잠금·「알림 내용 숨기기」) 내용 대신 고정 문구를 싣는다. */
    fun post(notice: NoticeContent, hidden: Boolean, hiddenText: String) {
        val content = UNMutableNotificationContent()
        content.setTitle(if (hidden) hiddenText else notice.title)
        if (!hidden) notice.body?.let(content::setBody)
        content.setSound(UNNotificationSound.defaultSound)
        // 답장 단추는 Swift 가 등록한 분류가 붙인다. 내용을 숨기는 중에는 달지 않는다.
        if (notice.replies && !hidden) content.setCategoryIdentifier("reply")
        content.setUserInfo(
            buildMap<Any?, Any?> {
                put("type", notice.type)
                notice.cardId?.let { put("cardId", it) }
                if (notice.type == "phone") put("phoneCallId", notice.id)
            },
        )
        center.addNotificationRequest(UNNotificationRequest.requestWithIdentifier(notice.id, content, null), null)
    }

    /** 같은 것이 이미 떠 있으면 다시 울리지 않는다. */
    fun postOnce(notice: NoticeContent, hidden: Boolean, hiddenText: String) {
        center.getDeliveredNotificationsWithCompletionHandler { delivered ->
            val shown = delivered.orEmpty().filterIsInstance<UNNotification>().any { it.request.identifier == notice.id }
            if (!shown) dispatch_async(dispatch_get_main_queue()) { post(notice, hidden, hiddenText) }
        }
    }

    /** 로그아웃: 앞 계정의 알림을 남기지 않는다. */
    fun removeAll() {
        center.removeAllDeliveredNotifications()
        center.removeAllPendingNotificationRequests()
    }

    fun remove(ids: List<String>) {
        if (ids.isEmpty()) return
        center.removeDeliveredNotificationsWithIdentifiers(ids)
    }

    override fun cancelSeen(cardIds: Set<String>) {
        if (cardIds.isEmpty()) return
        center.getDeliveredNotificationsWithCompletionHandler { delivered ->
            val seen = delivered.orEmpty().filterIsInstance<UNNotification>()
                .filter { it.request.content.userInfo["cardId"] in cardIds && it.request.content.userInfo["type"] != "permission_request" }
                .map { it.request.identifier }
            if (seen.isNotEmpty()) center.removeDeliveredNotificationsWithIdentifiers(seen)
        }
    }

    override fun seenPhone(phoneCallId: String) = remove(listOf(phoneCallId))

    override fun cancelRinging(phoneCallId: String) = remove(listOf(phoneCallId))

    override fun blockedSettings(): (() -> Unit)? = unblock(NotificationKind.TaskDone)

    override fun unblock(kind: NotificationKind): (() -> Unit)? {
        refresh()
        if (!denied) return null
        return {
            NSURL.URLWithString(UIApplicationOpenSettingsURLString)?.let {
                UIApplication.sharedApplication.openURL(it, emptyMap<Any?, Any>(), null)
            }
        }
    }
}
