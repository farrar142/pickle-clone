import ActivityKit
import FirebaseCore
import FirebaseMessaging
import PickleShared
import UIKit
import UserNotifications

/// 알림을 누른 것과 APNs 토큰을 받는다. 원격 푸시가 없는 빌드에서도 앱이 띄운 알림은 이곳으로 온다.
final class PickleAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// 앱이 만들어지기 전에 누른 알림은 여기 담아 둔다.
    static var open: ((String, String, String) -> Void)?
    static var presents: ((String, String) -> KotlinBoolean)?
    static var reply: ((String, @escaping (KotlinBoolean) -> Void) -> Void)?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        // 잠금 화면에서는 기기 인증을 거쳐 보낸다.
        let label = String(localized: "push_reply")
        let reply = UNTextInputNotificationAction(identifier: "reply", title: label, options: .authenticationRequired, textInputButtonTitle: label, textInputPlaceholder: "")
        center.setNotificationCategories([UNNotificationCategory(identifier: "reply", actions: [reply], intentIdentifiers: [])])
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        if FirebaseApp.app() != nil { Messaging.messaging().apnsToken = deviceToken }
    }

    // 앞에 있는 동안의 원격 알림은 화면이 보여 준다. 받는 화면이 안 보이는 전화와 앱이 직접 띄운 것은 보인다.
    @MainActor
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let data = notification.request.content.userInfo
        let type = data["type"] as? String ?? ""
        let phone = data["phoneCallId"] as? String ?? ""
        let shown = !(notification.request.trigger is UNPushNotificationTrigger) || PickleAppDelegate.presents?(type, phone).boolValue == true
        return shown ? [.banner, .sound] : []
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        if let input = response as? UNTextInputNotificationResponse {
            await send(input.userText.trimmingCharacters(in: .whitespacesAndNewlines))
            return
        }
        let data = response.notification.request.content.userInfo
        func value(_ key: String) -> String { data[key] as? String ?? "" }
        let (type, card, phone) = (value("type"), value("cardId"), value("phoneCallId"))
        await MainActor.run { PickleAppDelegate.open?(type, card, phone) }
    }

    /** 보내지 못하면 알림으로 알린다. */
    @MainActor
    private func send(_ text: String) async {
        guard !text.isEmpty, let reply = PickleAppDelegate.reply else { return }
        let sent = await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            reply(text) { done.resume(returning: $0.boolValue) }
        }
        if sent { return }
        let content = UNMutableNotificationContent()
        content.title = String(localized: "push_reply_failed")
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "reply-failed", content: content, trigger: nil))
    }
}

/// 원격 푸시(FCM)와 잠금 화면 현황. `PICKLE_PUSH=1` 로 짓고 `GoogleService-Info.plist` 를 넣은 빌드에만 있다.
final class PicklePush: NSObject, PushBridge, MessagingDelegate {
    private var onToken: ((String) -> Void)?
    private var watched: Set<String> = []

    static func make() -> PicklePush? {
        guard Bundle.main.object(forInfoDictionaryKey: "PicklePush") as? String == "1",
              Bundle.main.path(forResource: "GoogleService-Info", ofType: "plist") != nil
        else { return nil }
        FirebaseApp.configure()
        return PicklePush()
    }

    func register(onToken: @escaping (String) -> Void) {
        self.onToken = onToken
        Messaging.messaging().delegate = self
        DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() }
    }

    func messaging(_ messaging: Messaging, didReceiveRegistrationToken fcmToken: String?) {
        if let fcmToken { onToken?(fcmToken) }
    }

    func activity(key: String, state: String, title: String, body: String, ended: Bool, onToken: @escaping (String) -> Void) {
        let content = ActivityContent(state: PickleActivity.ContentState(state: state, title: title, body: body), staleDate: nil)
        var current = Activity<PickleActivity>.activities.first { $0.attributes.key == key }
        if current == nil, !ended {
            current = try? Activity.request(attributes: PickleActivity(key: key), content: content, pushType: .token)
        }
        guard let activity = current else { return }
        if watched.insert(activity.id).inserted {
            Task { @MainActor in
                for await token in activity.pushTokenUpdates {
                    onToken(token.map { String(format: "%02x", $0) }.joined())
                }
            }
        }
        Task {
            if ended {
                await activity.end(content, dismissalPolicy: state == "removed" ? .immediate : .default)
            } else {
                await activity.update(content)
            }
        }
    }

    func redrawActivities() {
        for activity in Activity<PickleActivity>.activities {
            Task { await activity.update(activity.content) }
        }
    }

    func forget() {
        Messaging.messaging().deleteToken { [weak self] _ in
            Messaging.messaging().token { token, _ in
                if let token { self?.onToken?(token) }
            }
        }
    }

    func endActivities() {
        for activity in Activity<PickleActivity>.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
}
