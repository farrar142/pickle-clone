import ActivityKit

/// 작업·통화 하나의 잠금 화면 현황. `ContentState` 의 이름은 서버가 푸시에 싣는 `content-state` 와 같다.
struct PickleActivity: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var state: String
        var title: String
        var body: String
        /// 단계마다의 구간 길이와 채운 구간 수. 단계를 모르면 없다.
        var segments: [Int]?
        var done: Int?
        /// 앱 잠금·「알림 내용 숨기기」. 서버의 푸시에는 없어 확장이 설정을 읽는다.
        var hidden: Bool?
    }

    /// 작업이나 통화의 id.
    var key: String
    var task: Bool?
    var cardId: String?
}
