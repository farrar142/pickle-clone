import ActivityKit
import SwiftUI
import WidgetKit

struct PickleLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PickleActivity.self) { context in
            PickleActivityView(context: context)
                .padding()
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) {
                    PickleActivityView(context: context)
                }
            } compactLeading: {
                Image(systemName: "sparkles")
            } compactTrailing: {
                Text(stateName(context.state.state))
            } minimal: {
                Image(systemName: "sparkles")
            }
        }
    }
}

private struct PickleActivityView: View {
    let context: ActivityViewContext<PickleActivity>

    /// 앱 잠금·「알림 내용 숨기기」면 상태만 보인다.
    private var hidden: Bool {
        let group = Bundle.main.object(forInfoDictionaryKey: "PickleAppGroup") as? String ?? ""
        return UserDefaults(suiteName: group)?.bool(forKey: "hideNotifications") ?? true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(stateName(context.state.state)).font(.caption).foregroundStyle(.secondary)
            if !hidden {
                Text(context.state.title).font(.headline).lineLimit(1)
                if !context.state.body.isEmpty {
                    Text(context.state.body).font(.subheadline).lineLimit(2)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private func stateName(_ state: String) -> LocalizedStringKey {
    switch state {
    case "input": "activity.input"
    case "approval": "activity.approval"
    case "done": "activity.done"
    case "failed": "activity.failed"
    case "removed": "activity.removed"
    default: "activity.running"
    }
}
