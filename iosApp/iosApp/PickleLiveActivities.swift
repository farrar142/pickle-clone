import ActivityKit
import PickleShared

/// 잠금 화면·다이내믹 아일랜드 현황을 띄우고 고치고 끝내는 곳. 푸시 빌드는 토큰을 받아 서버가 잠든 앱의 것도 고친다.
final class PickleLiveActivities: LiveActivityBridge {
    private let push: Bool
    private var onToken: ((String, String) -> Void)?
    private var watched: Set<String> = []
    /// ActivityKit 이 새 내용을 돌려주기 전에도 방금 고친 것을 읽는다.
    private var sent: [String: PickleActivity.ContentState] = [:]
    private var closing: Set<String> = []
    private var chain: Task<Void, Never>?

    init(push: Bool) {
        self.push = push
    }

    func watchTokens(onToken: @escaping (String, String) -> Void) {
        self.onToken = onToken
    }

    func tasks() -> [LiveTask] {
        Activity<PickleActivity>.activities.filter { $0.attributes.task == true && running($0) }.map { activity in
            let state = sent[activity.id] ?? activity.content.state
            return LiveTask(
                taskId: activity.attributes.key,
                cardId: activity.attributes.cardId ?? "",
                state: state.state,
                title: state.title,
                body: state.body,
                segments: (state.segments ?? []).map(String.init).joined(separator: ","),
                done: Int32(state.done ?? 0),
                hidden: state.hidden ?? false
            )
        }
    }

    func show(task: LiveTask) -> Bool {
        let state = content(task)
        let attributes = PickleActivity(key: task.taskId, task: true, cardId: task.cardId)
        return put(attributes, state, start: true)
    }

    func end(task: LiveTask, dismissAtMs: Int64) {
        let policy: ActivityUIDismissalPolicy = dismissAtMs > 0 ? .after(Date(timeIntervalSince1970: Double(dismissAtMs) / 1000)) : .immediate
        finish(task.taskId, content(task), policy)
    }

    func clearEnded() {
        for activity in Activity<PickleActivity>.activities where activity.activityState == .ended {
            enqueue { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    func call(key: String, state: String, title: String, body: String, ended: Bool) {
        let content = PickleActivity.ContentState(state: state, title: title, body: body)
        if ended {
            finish(key, content, state == "removed" ? .immediate : .default)
        } else {
            _ = put(PickleActivity(key: key), content, start: true)
        }
    }

    func redrawCalls() {
        for activity in Activity<PickleActivity>.activities where activity.attributes.task != true && running(activity) {
            let content = activity.content
            enqueue { await activity.update(content) }
        }
    }

    func endAll() {
        for activity in Activity<PickleActivity>.activities {
            closing.insert(activity.id)
            enqueue { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    private func content(_ task: LiveTask) -> PickleActivity.ContentState {
        let segments = task.segments.split(separator: ",").compactMap { Int($0) }
        return PickleActivity.ContentState(
            state: task.state, title: task.title, body: task.body,
            segments: segments.isEmpty ? nil : segments, done: segments.isEmpty ? nil : Int(task.done), hidden: task.hidden
        )
    }

    private func running(_ activity: Activity<PickleActivity>) -> Bool {
        !closing.contains(activity.id) && (activity.activityState == .active || activity.activityState == .stale)
    }

    private func put(_ attributes: PickleActivity, _ state: PickleActivity.ContentState, start: Bool) -> Bool {
        let content = ActivityContent(state: state, staleDate: nil)
        if let activity = Activity<PickleActivity>.activities.first(where: { $0.attributes.key == attributes.key && running($0) }) {
            sent[activity.id] = state
            watch(activity)
            enqueue { await activity.update(content) }
            return true
        }
        // 앱이 뒤에 있거나 사용자가 현황을 껐으면 새로 띄우지 못한다.
        guard start, let activity = try? Activity.request(attributes: attributes, content: content, pushType: push ? .token : nil) else { return false }
        sent[activity.id] = state
        watch(activity)
        return true
    }

    private func finish(_ key: String, _ state: PickleActivity.ContentState, _ policy: ActivityUIDismissalPolicy) {
        let content = ActivityContent(state: state, staleDate: nil)
        for activity in Activity<PickleActivity>.activities where activity.attributes.key == key && running(activity) {
            closing.insert(activity.id)
            enqueue { await activity.end(content, dismissalPolicy: policy) }
        }
    }

    private func watch(_ activity: Activity<PickleActivity>) {
        guard push, watched.insert(activity.id).inserted else { return }
        let key = activity.attributes.key
        Task { @MainActor in
            for await token in activity.pushTokenUpdates {
                onToken?(key, token.map { String(format: "%02x", $0) }.joined())
            }
        }
    }

    /// 고치기와 끝내기가 부른 순서대로 닿게 한다.
    private func enqueue(_ work: @escaping () async -> Void) {
        let previous = chain
        chain = Task { @MainActor in
            await previous?.value
            await work()
        }
    }
}
