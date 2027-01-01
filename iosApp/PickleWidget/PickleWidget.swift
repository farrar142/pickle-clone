import AppIntents
import Security
import SwiftUI
import UIKit
import WidgetKit

@main
struct PickleWidgets: WidgetBundle {
    var body: some Widget {
        PickleHomeWidget()
        PickleLiveActivity()
    }
}

struct PickleHomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: pickleWidgetKind, provider: PickleProvider()) { entry in
            PickleWidgetView(entry: entry)
        }
        .configurationDisplayName("widget.name")
        .description("widget.description")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

/** 앱이 쓴 사본. 없거나 읽지 못하면 「피클」과 기본 그림이다. */
struct PickleEntry: TimelineEntry {
    var date = Date()
    var name = String(localized: "widget.pickle")
    var plain: String?
    var image: UIImage?
    var sounds: [String: String] = [:]

    var timerEnd: Date? {
        guard (Int(sounds["timer"] ?? "") ?? 0) > 0, let millis = Double(sounds["timerEndsAt"] ?? "") else { return nil }
        return Date(timeIntervalSince1970: millis / 1000)
    }

    static func read() -> PickleEntry {
        if let group = setting("PickleKeychainGroup") {
            var entry = fromKeychain(group)
            if let values = keychain(group, "sounds"), values["install"] == installStamp { entry.sounds = values }
            return entry
        }
        var entry = PickleEntry()
        guard let group = setting("PickleAppGroup"),
              let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("widget")
        else { return entry }
        if let data = try? Data(contentsOf: folder.appendingPathComponent("widget.json")),
           let values = try? JSONDecoder().decode([String: String].self, from: data) {
            entry.apply(values)
        }
        entry.image = UIImage(contentsOfFile: folder.appendingPathComponent("look.png").path)
        if let data = try? Data(contentsOf: folder.appendingPathComponent("sounds.json")),
           let values = try? JSONDecoder().decode([String: String].self, from: data) {
            entry.sounds = values
        }
        return entry
    }

    private static func fromKeychain(_ group: String) -> PickleEntry {
        var entry = PickleEntry()
        guard let values = keychain(group, "snapshot"), values["install"] == installStamp
        else { return entry }
        entry.apply(values)
        entry.image = values["look"].flatMap { Data(base64Encoded: $0) }.flatMap(UIImage.init(data:))
        return entry
    }

    private static func keychain(_ group: String, _ account: String) -> [String: String]? {
        let query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrService: "app.pickleclone.widget",
            kSecAttrAccount: account,
            kSecAttrAccessGroup: group,
            kSecReturnData: true,
            kSecMatchLimit: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode([String: String].self, from: data)
    }

    /** 앱 번들이 든 폴더 이름. 지웠다 다시 깔면 바뀌어, 키체인에 남은 전 설치의 사본을 쓰지 않는다. */
    private static var installStamp: String {
        // <폴더>/iosApp.app/PlugIns/PickleWidget.appex
        Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().lastPathComponent
    }

    private static func setting(_ key: String) -> String? {
        (Bundle.main.object(forInfoDictionaryKey: key) as? String).flatMap { $0.isEmpty ? nil : $0 }
    }

    private mutating func apply(_ values: [String: String]) {
        if let value = values["name"], !value.isEmpty { name = value }
        plain = values["plain"]
    }
}

/** 값은 앱이 새로 그리라고 할 때만 바뀐다. */
struct PickleProvider: TimelineProvider {
    func placeholder(in context: Context) -> PickleEntry { PickleEntry() }

    func getSnapshot(in context: Context, completion: @escaping (PickleEntry) -> Void) {
        completion(.read())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<PickleEntry>) -> Void) {
        var entries = [PickleEntry.read()]
        // 타이머가 끝나는 때에 앱이 죽어 있어도 남은 시간을 거둔다.
        if let end = entries[0].timerEnd, end > Date() {
            var done = entries[0]
            done.date = end
            done.sounds["timer"] = "0"
            entries.append(done)
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

struct PickleWidgetView: View {
    let entry: PickleEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Group {
            if family == .systemMedium {
                HStack(spacing: 12) {
                    VStack(spacing: 6) {
                        picture
                        name
                        buttons
                    }
                    sounds
                }
            } else {
                // 글자를 키워 자리가 모자라면 이름을 먼저 숨긴다.
                ViewThatFits(in: .vertical) {
                    VStack(spacing: 6) {
                        picture
                        name
                        buttons
                    }
                    VStack(spacing: 6) {
                        picture
                        buttons
                    }
                }
            }
        }
        .containerBackground(for: .widget) { background }
    }

    private var picture: some View {
        let image = entry.image.map { Image(uiImage: $0) } ?? Image("Pickle")
        return Group {
            // 색 입힌 홈 화면에서도 그림이 보이게 한다.
            if #available(iOS 18.0, *) {
                image.resizable().widgetAccentedRenderingMode(.fullColor).scaledToFit()
            } else {
                image.resizable().scaledToFit()
            }
        }
        .frame(minHeight: 32, idealHeight: 32, maxHeight: .infinity)
        .accessibilityHidden(true)
    }

    private var name: some View {
        Text(entry.name).font(.headline).lineLimit(1)
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            Button(intent: OpenPickleChatIntent()) { label("widget.chat") }
                .accessibilityLabel(Text(chatDescription))
            Button(intent: StartPickleCallIntent()) { label("widget.call") }
                .accessibilityLabel(Text(callDescription))
        }
        .buttonStyle(.bordered)
        .tint(accent)
    }

    private var sounds: some View {
        let music = entry.sounds["music"] == "1"
        let ambient = entry.sounds["ambient"] ?? ""
        let volume = entry.sounds["volume"] ?? "3"
        let minutes = Int(entry.sounds["timer"] ?? "") ?? 0
        let end = entry.timerEnd ?? .distantPast
        let counting = end > entry.date
        let sound: LocalizedStringKey = ambient == "rain" ? "widget.sound.rain" : ambient == "waves" ? "widget.sound.waves" : "widget.sound"
        return VStack(spacing: 8) {
            if counting {
                Text(end, style: .timer).font(.footnote).monospacedDigit().multilineTextAlignment(.center)
            }
            HStack(spacing: 6) {
                Button(intent: PickleSoundIntent("music")) { label(music ? "widget.music.on" : "widget.music") }
                Button(intent: PickleSoundIntent("sound")) { label(sound) }
            }
            Button(intent: PickleSoundIntent("timer")) {
                label(counting ? "widget.timer.minutes \(minutes)" : "widget.timer")
            }
            HStack(spacing: 6) {
                Button(intent: PickleSoundIntent("volume_down")) { label("−") }
                    .accessibilityLabel(Text("widget.volume.down"))
                Text("widget.volume \(volume)").font(.footnote).lineLimit(1).minimumScaleFactor(0.7)
                Button(intent: PickleSoundIntent("volume_up")) { label("+") }
                    .accessibilityLabel(Text("widget.volume.up"))
            }
        }
        .buttonStyle(.bordered)
        .controlSize(.mini)
        .tint(accent)
    }

    /** `designsystem/Color.kt` 의 `primary`(밝게·어둡게). */
    private var accent: Color {
        scheme == .dark ? Color(red: 0x8F / 255.0, green: 0xD5 / 255.0, blue: 0xA9 / 255.0) : Color(red: 0x1E / 255.0, green: 0x6B / 255.0, blue: 0x45 / 255.0)
    }

    private func label(_ key: LocalizedStringKey) -> some View {
        Text(key)
            .font(.subheadline.weight(.semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(maxWidth: .infinity, minHeight: 30)
            .frame(minWidth: 30)
    }

    private var chatDescription: String {
        // 한국어는 받침에 따라 「과」·「와」가 갈린다.
        let key = endsWithBatchim(entry.name) ? "widget.chat.with.batchim" : "widget.chat.with"
        return String(format: NSLocalizedString(key, comment: ""), entry.name)
    }

    private var callDescription: String {
        String(format: NSLocalizedString("widget.call.to", comment: ""), entry.name)
    }

    private func endsWithBatchim(_ text: String) -> Bool {
        guard let last = text.unicodeScalars.last?.value, (0xAC00...0xD7A3).contains(last) else { return false }
        return (last - 0xAC00) % 28 != 0
    }

    private var background: Color {
        let surface = Color(uiColor: .systemBackground)
        guard let plain = entry.plain, let color = lookColors[plain] else { return surface }
        let amount = scheme == .dark ? 0.28 : 0.14
        let base: Double = scheme == .dark ? 0.11 : 1
        func mix(_ shift: Int) -> Double { base + (Double((color >> shift) & 0xFF) / 255 - base) * amount }
        return Color(red: mix(16), green: mix(8), blue: mix(0))
    }
}

/** `designsystem/Color.kt` 의 `LookPalette` 와 같은 값. */
private let lookColors: [String: Int] = [
    "green": 0x1F7047,
    "blue": 0x2F6FC4,
    "purple": 0x7E57C2,
    "pink": 0xC2477E,
    "red": 0xC94A3F,
    "orange": 0xB8651A,
    "yellow": 0x96741A,
    "gray": 0x6E7370,
    "brown": 0x8D6A5A,
    "indigo": 0x5C6BC0,
    "teal": 0x00857A,
    "olive": 0x6B7F22,
    "sky": 0x8ACDEA,
    "mint": 0x93D9BC,
    "beige": 0xD9C4A1,
    "lavender": 0xC2B0E8,
    "lightpink": 0xF2B3C8,
    "lightblue": 0xAAC6F0,
    "grass": 0x55902E,
]
