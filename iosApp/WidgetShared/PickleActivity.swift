import ActivityKit

/// 작업·통화 하나의 잠금 화면 현황. `ContentState` 의 이름은 서버가 푸시에 싣는 `content-state` 와 같다.
struct PickleActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var state: String
        var title: String
        var body: String
    }

    /// 작업이나 통화의 id.
    var key: String
    /// 앱 잠금이 켜져 있으면 상태만 보인다.
    var locked: Bool
}
