import AppIntents
import SwiftUI
import UIKit
import WidgetKit

@main
struct PickleWidgets: WidgetBundle {
    var body: some Widget {
        PickleHomeWidget()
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

/** 앱이 App Group 에 쓴 사본. 없거나 열지 못하면 「피클」과 기본 그림이다. */
struct PickleEntry: TimelineEntry {
    var date = Date()
    var name = String(localized: "widget.pickle")
    var plain: String?
    var image: UIImage?

    static func read() -> PickleEntry {
        var entry = PickleEntry()
        guard let group = Bundle.main.object(forInfoDictionaryKey: "PickleAppGroup") as? String,
              let folder = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("widget")
        else { return entry }
        if let data = try? Data(contentsOf: folder.appendingPathComponent("widget.json")),
           let values = try? JSONDecoder().decode([String: String].self, from: data) {
            if let name = values["name"], !name.isEmpty { entry.name = name }
            entry.plain = values["plain"]
        }
        entry.image = UIImage(contentsOfFile: folder.appendingPathComponent("look.png").path)
        return entry
    }
}

/** 값은 앱이 새로 그리라고 할 때만 바뀐다. */
struct PickleProvider: TimelineProvider {
    func placeholder(in context: Context) -> PickleEntry { PickleEntry() }

    func getSnapshot(in context: Context, completion: @escaping (PickleEntry) -> Void) {
        completion(.read())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<PickleEntry>) -> Void) {
        completion(Timeline(entries: [.read()], policy: .never))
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
                    picture
                    VStack(spacing: 8) {
                        name
                        buttons
                    }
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
]
