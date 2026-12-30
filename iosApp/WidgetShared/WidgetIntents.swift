import AppIntents

// 앱과 위젯 확장 두 타깃에 들어간다. 인텐트는 앱 프로세스에서 돌고 처리기는 앱만 채운다.

/** 위젯의 kind. 몸통을 누르면 앱이 이 이름의 `NSUserActivity` 를 받는다. */
let pickleWidgetKind = "PickleWidget"

enum WidgetRequests {
    enum Open { case chat, call }

    @MainActor static var handler: ((Open) -> Void)?
}

struct OpenPickleChatIntent: AppIntent {
    static let title: LocalizedStringResource = "widget.chat"
    static let isDiscoverable = false
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        WidgetRequests.handler?(.chat)
        return .result()
    }
}

struct StartPickleCallIntent: AppIntent {
    static let title: LocalizedStringResource = "widget.call"
    static let isDiscoverable = false
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        WidgetRequests.handler?(.call)
        return .result()
    }
}

@available(iOS 26.0, *)
extension OpenPickleChatIntent {
    static var supportedModes: IntentModes { .foreground }
}

@available(iOS 26.0, *)
extension StartPickleCallIntent {
    static var supportedModes: IntentModes { .foreground }
}
