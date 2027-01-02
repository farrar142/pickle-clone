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
                if let steps = steps(context.state) {
                    Text(verbatim: "\(steps.done)/\(steps.segments.count)").monospacedDigit()
                } else {
                    Text(stateName(context))
                }
            } minimal: {
                Image(systemName: "sparkles")
            }
        }
    }
}

private struct PickleActivityView: View {
    let context: ActivityViewContext<PickleActivity>
    @Environment(\.colorScheme) private var scheme

    /// 앱 잠금·「알림 내용 숨기기」면 상태와 단계만 보인다.
    private var hidden: Bool {
        if let hidden = context.state.hidden { return hidden }
        let group = Bundle.main.object(forInfoDictionaryKey: "PickleAppGroup") as? String ?? ""
        return UserDefaults(suiteName: group)?.bool(forKey: "hideNotifications") ?? true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(stateName(context)).font(.caption).foregroundStyle(.secondary)
            if !hidden {
                Text(context.state.title).font(.headline).lineLimit(1)
                // 작업의 「지금 하는 일」은 도는 동안만 보인다(안드로이드와 같다).
                if !context.state.body.isEmpty, context.attributes.task != true || context.state.state == "running" {
                    Text(context.state.body).font(.subheadline).lineLimit(2)
                }
            }
            if let steps = steps(context.state) {
                HStack(spacing: 8) {
                    StepBar(segments: steps.segments, done: steps.done, color: accent)
                    Text(verbatim: "\(steps.done)/\(steps.segments.count)").font(.caption).monospacedDigit().foregroundStyle(.secondary)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /** `designsystem/Color.kt` 의 `primary`(밝게·어둡게). */
    private var accent: Color {
        scheme == .dark ? Color(red: 0x8F / 255.0, green: 0xD5 / 255.0, blue: 0xA9 / 255.0) : Color(red: 0x1E / 255.0, green: 0x6B / 255.0, blue: 0x45 / 255.0)
    }
}

/// 단계마다 구간 하나와 끝의 점 하나. 끝난 구간까지만 채운다(작업 카드의 `StepDots` 와 같은 모양).
private struct StepBar: View {
    let segments: [Int]
    let done: Int
    let color: Color

    var body: some View {
        GeometryReader { space in
            let total = CGFloat(max(segments.reduce(0, +), 1))
            let room = space.size.width - CGFloat(segments.count) * (8 + 4 * 2)
            HStack(spacing: 4) {
                ForEach(segments.indices, id: \.self) { i in
                    let fill = i < done ? color : Color.secondary.opacity(0.35)
                    Capsule().fill(fill).frame(width: max(room * CGFloat(segments[i]) / total, 0), height: 4)
                    Circle().fill(fill).frame(width: 8, height: 8)
                }
            }
        }
        .frame(height: 8)
        .accessibilityHidden(true)
    }
}

private func steps(_ state: PickleActivity.ContentState) -> (segments: [Int], done: Int)? {
    guard let segments = state.segments, !segments.isEmpty else { return nil }
    return (segments, min(max(state.done ?? 0, 0), segments.count))
}

/// 작업의 상태 말은 안드로이드의 작업 진행 알림과 같다.
private func stateName(_ context: ActivityViewContext<PickleActivity>) -> LocalizedStringKey {
    let task = context.attributes.task == true
    switch context.state.state {
    case "input": return task ? "task.input" : "activity.input"
    case "choice": return "task.choice"
    case "approval": return task ? "task.approval" : "activity.approval"
    case "done": return task ? "task.done" : "activity.done"
    case "failed": return task ? "task.failed" : "activity.failed"
    case "removed": return "activity.removed"
    default: return task ? "task.running" : "activity.running"
    }
}
