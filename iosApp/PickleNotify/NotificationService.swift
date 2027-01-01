import UserNotifications

/// 원격 알림의 고정 문구를 데이터로 채운다. 못 채우거나 내용 숨기기가 켜져 있으면 고정 문구 그대로 둔다.
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let group = Bundle.main.object(forInfoDictionaryKey: "PickleAppGroup") as? String ?? ""
        let hidden = UserDefaults(suiteName: group)?.bool(forKey: "hideNotifications") ?? true
        guard !hidden,
              let content = request.content.mutableCopy() as? UNMutableNotificationContent,
              let text = noticeText(request.content.userInfo)
        else { return contentHandler(request.content) }
        content.title = text.title
        content.body = text.body
        let data = request.content.userInfo
        let type = data["type"] as? String ?? ""
        if ["task_done", "schedule", "briefing", "suggestion"].contains(type) || (type == "peer" && data["ask"] as? String != "1") {
            content.categoryIdentifier = "reply"
        }
        contentHandler(content)
    }
}

/// 앱의 `noticeContent` 와 같은 글이다.
private func noticeText(_ data: [AnyHashable: Any]) -> (title: String, body: String)? {
    func value(_ key: String) -> String { data[key] as? String ?? "" }
    let title = value("title")
    switch value("type") {
    case "task_done":
        var summary = value("summary")
        let unable = ["하지 못했어요", "Couldn’t do it", "できませんでした"].first(where: summary.hasPrefix)
        if let unable {
            summary.removeFirst(unable.count)
            if summary.hasPrefix(" · ") { summary.removeFirst(3) }
        }
        let failed = unable != nil || value("status") == "failed"
        let heading = failed ? String(localized: "push.failed") : title
        return heading.isEmpty ? nil : (heading, summary.isEmpty ? title : summary)
    case "permission_request":
        let heading = value("choice") == "1" ? String(localized: "push.choice")
            : value("input") == "1" ? String(localized: "push.input") : String(localized: "push.permission")
        return (heading, title)
    default:
        return title.isEmpty ? nil : (title, value("body"))
    }
}
