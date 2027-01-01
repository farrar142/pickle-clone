import Foundation
import PickleShared
import SwiftUI
#if canImport(AlarmKit)
import AlarmKit
#endif

/// 말로 맞추는 알람·타이머(명세 21 §16.31). AlarmKit 은 iOS 26 부터 있다.
/// 타이머는 그 시각에 한 번 울리는 알람이라 남은 시간 화면(Live Activity)이 없다.
final class PickleAlarms: NSObject, AlarmBridge, @unchecked Sendable {
    /// 피클이 맞춘 알람. AlarmKit 은 이름을 돌려주지 않아 여기 적어 둔다.
    private let key = "pickle.alarms"

    private var saved: [String: String] {
        get { UserDefaults.standard.dictionary(forKey: key) as? [String: String] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    func supported() -> Bool {
        if #available(iOS 26.0, *) { return true }
        return false
    }

    func allowed() -> Bool {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) { return AlarmManager.shared.authorizationState == .authorized }
        #endif
        return false
    }

    func authorize(done: @escaping () -> Void) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            Task {
                _ = try? await AlarmManager.shared.requestAuthorization()
                done()
            }
            return
        }
        #endif
        done()
    }

    func setAlarm(hour: Int32, minute: Int32, label: String?, done: @escaping (KotlinBoolean) -> Void) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            let time = Alarm.Schedule.Relative.Time(hour: Int(hour), minute: Int(minute))
            schedule(.relative(.init(time: time, repeats: .never)), entry: "\(hour);\(minute);\(label ?? "")", label: label ?? "Pickle", done: done)
            return
        }
        #endif
        done(false)
    }

    func startTimer(seconds: Int32, label: String?, done: @escaping (KotlinBoolean) -> Void) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            schedule(.fixed(Date().addingTimeInterval(TimeInterval(seconds))), entry: "-1;0;\(label ?? "")", label: label ?? "Pickle", done: done)
            return
        }
        #endif
        done(false)
    }

    func cancelAlarm(hour: Int32, minute: Int32, label: String?, done: @escaping (KotlinBoolean) -> Void) {
        #if canImport(AlarmKit)
        if #available(iOS 26.0, *) {
            let live = Set(((try? AlarmManager.shared.alarms) ?? []).map { $0.id.uuidString })
            var entries = saved.filter { live.contains($0.key) }
            let found = entries.filter { _, entry in
                let parts = entry.split(separator: ";", maxSplits: 2, omittingEmptySubsequences: false)
                if hour >= 0 { return parts[0] == "\(hour)" && parts[1] == "\(minute)" }
                if let label { return parts[2].localizedCaseInsensitiveContains(label) }
                return true
            }
            // 시각도 이름도 없으면 하나만 있을 때 끈다.
            let chosen = (hour >= 0 || label != nil) ? Array(found.keys) : (found.count == 1 ? Array(found.keys) : [])
            var cancelled = false
            for id in chosen {
                guard let uuid = UUID(uuidString: id), (try? AlarmManager.shared.cancel(id: uuid)) != nil else { continue }
                entries[id] = nil
                cancelled = true
            }
            saved = entries
            done(KotlinBoolean(bool: cancelled))
            return
        }
        #endif
        done(false)
    }

    #if canImport(AlarmKit)
    @available(iOS 26.0, *)
    private func schedule(_ schedule: Alarm.Schedule, entry: String, label: String, done: @escaping (KotlinBoolean) -> Void) {
        let title = LocalizedStringResource(stringLiteral: label)
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = AlarmPresentation.Alert(title: title)
        } else {
            // 26.0 은 끄는 단추를 직접 준다.
            let stop = AlarmButton(text: LocalizedStringResource(stringLiteral: "OK"), textColor: .white, systemImageName: "stop.fill")
            alert = AlarmPresentation.Alert(title: title, stopButton: stop)
        }
        let attributes = AlarmAttributes<PickleAlarmMetadata>(presentation: AlarmPresentation(alert: alert), tintColor: .accentColor)
        let id = UUID()
        Task {
            do {
                _ = try await AlarmManager.shared.schedule(id: id, configuration: .alarm(schedule: schedule, attributes: attributes))
                saved[id.uuidString] = entry
                done(true)
            } catch {
                done(false)
            }
        }
    }
    #endif
}

#if canImport(AlarmKit)
@available(iOS 26.0, *)
private struct PickleAlarmMetadata: AlarmMetadata {}
#endif
